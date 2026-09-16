import { Service, computed, inject, signal } from '@angular/core';
import { GitError, IpcTransport, type RepoStatus, type StatusEntry } from '@gitide/ipc';
import { RefreshCoordinator, RepoStore } from '@gitide/state';

/**
 * The working tree, split into the three lists the staging panel renders.
 *
 * A file can be both staged and modified again, so it legitimately appears in
 * two sections at once; the entry is the same object either way.
 */
@Service()
export class StatusStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly coordinator = inject(RefreshCoordinator);

  private readonly _status = signal<RepoStatus | null>(null);
  private readonly _loading = signal(false);
  private readonly _error = signal<GitError | null>(null);
  /** Paths with a staging action in flight, shown as busy and not re-sent. */
  private readonly _pending = signal<ReadonlySet<string>>(new Set());

  readonly status = this._status.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();
  readonly pending = this._pending.asReadonly();

  readonly entries = computed<readonly StatusEntry[]>(() => this._status()?.entries ?? []);

  readonly conflicted = computed(() => this.entries().filter((e) => e.conflict !== null));

  readonly staged = computed(() =>
    this.entries().filter(
      (e) =>
        e.conflict === null &&
        e.indexStatus !== 'unmodified' &&
        e.indexStatus !== 'untracked',
    ),
  );

  readonly unstaged = computed(() =>
    this.entries().filter((e) => e.conflict === null && e.worktreeStatus !== 'unmodified'),
  );

  readonly isClean = computed(() => this.entries().length === 0);
  readonly ahead = computed(() => this._status()?.ahead ?? 0);
  readonly behind = computed(() => this._status()?.behind ?? 0);
  readonly stashCount = computed(() => this._status()?.stashCount ?? 0);
  readonly upstream = computed(() => this._status()?.upstream ?? null);
  readonly operation = computed(() => this._status()?.operation ?? null);

  /** Commit is possible when something is staged and no conflict remains. */
  readonly canCommit = computed(
    () => this.staged().length > 0 && this.conflicted().length === 0,
  );

  constructor() {
    this.coordinator.register(['worktree', 'index', 'head', 'operation'], () =>
      this.refresh(),
    );
  }

  async refresh(): Promise<void> {
    const repoId = this.repos.id();
    if (!repoId) {
      this._status.set(null);
      return;
    }
    const generation = this.coordinator.currentGeneration();
    this._loading.set(true);
    try {
      const status = await this.ipc.invoke('get_status', { repoId });
      // The user may have switched repository while this was in flight.
      if (this.coordinator.isStale(generation)) return;
      this._status.set(status);
      this._error.set(null);
    } catch (thrown) {
      if (this.coordinator.isStale(generation)) return;
      this._error.set(GitError.from(thrown));
    } finally {
      if (!this.coordinator.isStale(generation)) this._loading.set(false);
    }
  }

  async stage(paths: readonly string[]): Promise<void> {
    await this.mutate(paths, (repoId) =>
      this.ipc.invoke('stage_files', { repoId, paths: [...paths] }),
    );
  }

  async unstage(paths: readonly string[]): Promise<void> {
    await this.mutate(paths, (repoId) =>
      this.ipc.invoke('unstage_files', { repoId, paths: [...paths] }),
    );
  }

  async stageAll(): Promise<void> {
    await this.mutate([], (repoId) => this.ipc.invoke('stage_all', { repoId }));
  }

  async unstageAll(): Promise<void> {
    await this.mutate([], (repoId) => this.ipc.invoke('unstage_all', { repoId }));
  }

  /**
   * Throw away worktree changes. Untracked files are deleted from disk, so
   * the caller is expected to have confirmed first.
   */
  async discard(entries: readonly StatusEntry[]): Promise<void> {
    const tracked = entries
      .filter((e) => e.worktreeStatus !== 'untracked')
      .map((e) => e.path);
    const untracked = entries
      .filter((e) => e.worktreeStatus === 'untracked')
      .map((e) => e.path);

    await this.mutate([...tracked, ...untracked], (repoId) =>
      this.ipc.invoke('discard_files', { repoId, paths: tracked, untracked }),
    );
  }

  async commit(message: string, amend: boolean, noVerify = false): Promise<string | null> {
    const repoId = this.repos.id();
    if (!repoId) return null;
    try {
      const oid = await this.coordinator.track(
        this.ipc.invoke('commit', { repoId, message, amend, noVerify }),
      );
      this._error.set(null);
      this.coordinator.request(['index', 'worktree', 'head', 'refs']);
      return oid;
    } catch (thrown) {
      this._error.set(GitError.from(thrown));
      throw GitError.from(thrown);
    }
  }

  async headMessage(): Promise<string | null> {
    const repoId = this.repos.id();
    if (!repoId) return null;
    try {
      return await this.ipc.invoke('get_head_message', { repoId });
    } catch {
      return null;
    }
  }

  async commitTemplate(): Promise<string | null> {
    const repoId = this.repos.id();
    if (!repoId) return null;
    try {
      return await this.ipc.invoke('get_commit_template', { repoId });
    } catch {
      return null;
    }
  }

  clearError(): void {
    this._error.set(null);
  }

  clear(): void {
    this._status.set(null);
    this._error.set(null);
    this._pending.set(new Set());
  }

  /**
   * Run a staging action, marking the affected paths busy meanwhile.
   *
   * The refresh is left to the coordinator: the index changed, the watcher
   * will say so, and `track` holds the refresh until this call settles so the
   * UI never reads a half-written index.
   */
  private async mutate(
    paths: readonly string[],
    action: (repoId: string) => Promise<unknown>,
  ): Promise<void> {
    const repoId = this.repos.id();
    if (!repoId) return;

    this.markPending(paths, true);
    try {
      await this.coordinator.track(action(repoId));
      this._error.set(null);
      this.coordinator.request(['index', 'worktree']);
    } catch (thrown) {
      this._error.set(GitError.from(thrown));
      // Whatever the failure, the truth is on disk; go and read it.
      this.coordinator.request(['index', 'worktree']);
    } finally {
      this.markPending(paths, false);
    }
  }

  private markPending(paths: readonly string[], busy: boolean): void {
    if (paths.length === 0) return;
    this._pending.update((current) => {
      const next = new Set(current);
      for (const path of paths) {
        if (busy) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  }
}
