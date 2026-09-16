import { computed, inject, Injectable, signal } from '@angular/core';
import { GitError, IpcTransport, type RepoStatus, type StatusEntry } from '@gitide/ipc';
import { RefreshCoordinator, RepoStore } from '@gitide/state';

/** A file as the staging panel shows it, in one of three sections. */
export interface StagedFile {
  readonly entry: StatusEntry;
  readonly section: 'conflicted' | 'staged' | 'unstaged';
}

/**
 * The working tree, split into the three lists the staging panel renders.
 *
 * A file can be both staged and modified again, so it legitimately appears in
 * two sections at once; the entry is the same object either way.
 */
@Injectable({ providedIn: 'root' })
export class StatusStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly coordinator = inject(RefreshCoordinator);

  private readonly _status = signal<RepoStatus | null>(null);
  private readonly _loading = signal(false);
  private readonly _error = signal<GitError | null>(null);

  readonly status = this._status.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();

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
    this.entries().filter(
      (e) => e.conflict === null && e.worktreeStatus !== 'unmodified',
    ),
  );

  readonly isClean = computed(() => this.entries().length === 0);
  readonly ahead = computed(() => this._status()?.ahead ?? 0);
  readonly behind = computed(() => this._status()?.behind ?? 0);
  readonly stashCount = computed(() => this._status()?.stashCount ?? 0);
  readonly upstream = computed(() => this._status()?.upstream ?? null);
  readonly operation = computed(() => this._status()?.operation ?? null);

  constructor() {
    // Anything that touches the index, the worktree, HEAD or an operation
    // changes what this panel shows.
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

  clear(): void {
    this._status.set(null);
    this._error.set(null);
  }
}
