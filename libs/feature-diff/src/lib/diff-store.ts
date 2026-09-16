import { Service, computed, inject, signal } from '@angular/core';
import {
  GitError,
  IpcTransport,
  type DiffTarget,
  type FileDiff,
  type StatusEntry,
} from '@gitide/ipc';
import { RefreshCoordinator, RepoStore } from '@gitide/state';

/** What the centre pane is currently showing. */
export interface DiffSelection {
  readonly target: DiffTarget;
  /** Label for the header, usually the path. */
  readonly title: string;
}

/**
 * The diff of the selected file.
 *
 * Refetched whenever the selection changes or the repository does, with a
 * generation guard so a slow read for a file the user has moved away from
 * cannot overwrite the current one.
 */
@Service()
export class DiffStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly coordinator = inject(RefreshCoordinator);

  private readonly _selection = signal<DiffSelection | null>(null);
  private readonly _diff = signal<FileDiff | null>(null);
  private readonly _loading = signal(false);
  private readonly _error = signal<GitError | null>(null);
  private readonly _forceLarge = signal(false);
  /** Incremented on every load, so only the newest result is kept. */
  private token = 0;

  readonly selection = this._selection.asReadonly();
  readonly diff = this._diff.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();

  readonly isOpen = computed(() => this._selection() !== null);

  /** Which side is shown, which decides the actions the hunk headers offer. */
  readonly side = computed<'worktree' | 'index' | 'readonly'>(() => {
    const target = this._selection()?.target;
    if (!target) return 'readonly';
    if (target.kind === 'worktree' || target.kind === 'untracked') return 'worktree';
    if (target.kind === 'index') return 'index';
    return 'readonly';
  });

  constructor() {
    // A file being diffed can change under us, in the worktree or the index.
    this.coordinator.register(['worktree', 'index', 'head'], () => this.reload());
  }

  /** Show the diff of a working-tree entry, staged or unstaged. */
  openEntry(entry: StatusEntry, staged: boolean): void {
    const target: DiffTarget =
      !staged && entry.worktreeStatus === 'untracked'
        ? { kind: 'untracked', path: entry.path }
        : staged
          ? { kind: 'index', path: entry.path, origPath: entry.origPath }
          : { kind: 'worktree', path: entry.path, origPath: entry.origPath };

    this.open({ target, title: entry.path });
  }

  /** Show the diff of a file inside a commit. */
  openCommitFile(oid: string, parent: string | null, path: string, origPath: string | null): void {
    this.open({
      target: { kind: 'commit', oid, parent, path, origPath },
      title: path,
    });
  }

  open(selection: DiffSelection): void {
    this._selection.set(selection);
    this._forceLarge.set(false);
    void this.reload();
  }

  close(): void {
    this._selection.set(null);
    this._diff.set(null);
    this._error.set(null);
  }

  /** Load a file the size guard refused. */
  loadAnyway(): void {
    this._forceLarge.set(true);
    void this.reload();
  }

  async reload(): Promise<void> {
    const selection = this._selection();
    const repoId = this.repos.id();
    if (!selection || !repoId) {
      this._diff.set(null);
      return;
    }

    const token = ++this.token;
    this._loading.set(true);
    try {
      const diff = await this.ipc.invoke('get_diff', {
        repoId,
        target: selection.target,
        options: {
          context: 3,
          ignoreWhitespace: false,
          forceLarge: this._forceLarge(),
        },
      });
      // A newer selection already started loading; this result is obsolete.
      if (token !== this.token) return;
      this._diff.set(diff);
      this._error.set(null);
    } catch (thrown) {
      if (token !== this.token) return;
      this._diff.set(null);
      this._error.set(GitError.from(thrown));
    } finally {
      if (token === this.token) this._loading.set(false);
    }
  }
}
