import { Service, computed, inject, signal } from '@angular/core';
import {
  GitError,
  IpcTransport,
  type GitInfo,
  type RecentRepo,
  type RepoInfo,
} from '@gitide/ipc';
import { RefreshCoordinator } from './refresh-coordinator';

/**
 * The open repository and the list of recent ones.
 *
 * This is the only store that may change which repository the rest of the app
 * is looking at, and every switch resets the coordinator so stale reads from
 * the previous repository are discarded.
 */
@Service()
export class RepoStore {
  private readonly ipc = inject(IpcTransport);
  private readonly coordinator = inject(RefreshCoordinator);

  private readonly _info = signal<RepoInfo | null>(null);
  private readonly _recent = signal<readonly RecentRepo[]>([]);
  private readonly _git = signal<GitInfo | null>(null);
  private readonly _opening = signal(false);
  private readonly _error = signal<GitError | null>(null);

  readonly info = this._info.asReadonly();
  readonly recent = this._recent.asReadonly();
  readonly git = this._git.asReadonly();
  readonly opening = this._opening.asReadonly();
  readonly error = this._error.asReadonly();

  readonly isOpen = computed(() => this._info() !== null);
  readonly id = computed(() => this._info()?.id ?? null);
  readonly name = computed(() => this._info()?.name ?? null);
  readonly head = computed(() => this._info()?.head ?? null);

  /** The branch name, or a short oid when HEAD is detached. */
  readonly headLabel = computed(() => {
    const head = this._info()?.head;
    if (!head) return null;
    return head.kind === 'detached' ? head.oid.slice(0, 7) : head.name;
  });

  readonly isDetached = computed(() => this._info()?.head.kind === 'detached');

  /** Locate git; a failure here blocks everything and is shown up front. */
  async checkGit(): Promise<GitInfo | null> {
    try {
      const info = await this.ipc.invoke('check_git', {});
      this._git.set(info);
      this._error.set(null);
      return info;
    } catch (thrown) {
      this._error.set(GitError.from(thrown));
      this._git.set(null);
      return null;
    }
  }

  async loadRecent(): Promise<void> {
    try {
      this._recent.set(await this.ipc.invoke('list_recent_repos', {}));
    } catch {
      // A missing or unreadable list is not worth interrupting startup for.
      this._recent.set([]);
    }
  }

  /** Open the repository containing `path`, which may be a subdirectory. */
  async open(path: string): Promise<RepoInfo | null> {
    this._opening.set(true);
    this._error.set(null);
    try {
      const previous = this._info();
      const info = await this.ipc.invoke('open_repo', { path });

      if (previous && previous.id !== info.id) {
        await this.ipc.invoke('close_repo', { repoId: previous.id }).catch(() => undefined);
      }
      // Everything downstream is about to be refetched for a different
      // repository, so cancel whatever was in flight for the previous one.
      this.coordinator.reset();
      this._info.set(info);

      this._recent.set(
        await this.ipc.invoke('add_recent_repo', { path: info.path, name: info.name }),
      );
      this.coordinator.requestAll();
      return info;
    } catch (thrown) {
      const error = GitError.from(thrown);
      this._error.set(error);
      // A recent entry pointing at a deleted folder should not linger.
      if (error.is('notARepository')) {
        await this.forget(path);
      }
      return null;
    } finally {
      this._opening.set(false);
    }
  }

  async close(): Promise<void> {
    const current = this._info();
    if (!current) return;
    this.coordinator.reset();
    this._info.set(null);
    await this.ipc.invoke('close_repo', { repoId: current.id }).catch(() => undefined);
  }

  async forget(path: string): Promise<void> {
    try {
      this._recent.set(await this.ipc.invoke('remove_recent_repo', { path }));
    } catch {
      this._recent.update((all) => all.filter((r) => r.path !== path));
    }
  }

  /** Re-read HEAD, which moves under checkout, commit, merge and rebase. */
  async refreshInfo(): Promise<void> {
    const id = this.id();
    if (!id) return;
    const generation = this.coordinator.currentGeneration();
    try {
      const info = await this.ipc.invoke('get_repo_info', { repoId: id });
      if (!this.coordinator.isStale(generation)) this._info.set(info);
    } catch (thrown) {
      const error = GitError.from(thrown);
      // The repository was deleted or moved out from under us.
      if (error.is('repoNotOpen') || error.is('notARepository')) {
        this._info.set(null);
        this._error.set(error);
      }
    }
  }

  clearError(): void {
    this._error.set(null);
  }
}
