import { Service, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  GitError,
  IpcTransport,
  type DiffOptions,
  type DiffTarget,
  type FileDiff,
  type StatusEntry,
} from '@gitide/ipc';
import { RefreshCoordinator, RepoStore, SettingsStore } from '@gitide/state';
import { supportsLineStaging } from './codemirror/diff-document';
import type { DiffSides } from './split-diff-view';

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
  private readonly settings = inject(SettingsStore);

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

  /** A line-level action is in flight. */
  private readonly _applying = signal(false);
  readonly applying = this._applying.asReadonly();

  /**
   * A line action that failed, kept apart from the load error: the diff
   * on screen is still perfectly readable, so replacing it with an error
   * page would throw away what the user was looking at.
   */
  private readonly _actionError = signal<GitError | null>(null);
  readonly actionError = this._actionError.asReadonly();

  /**
   * Whether part of this file can be thrown away.
   *
   * An untracked file has no committed or staged version to roll back to,
   * so there is nothing to discard part of it to.
   */
  readonly canDiscardLines = computed(
    () => this._selection()?.target.kind === 'worktree',
  );

  /**
   * Whether part of this file can be staged at all.
   *
   * A binary or oversized file has no lines to pick, and a file that did not
   * decode cleanly would be shown with replacement characters — staging from
   * what is on screen would not match the bytes git holds.
   */
  readonly canStageLines = computed(() => {
    const diff = this._diff();
    return diff !== null && supportsLineStaging(diff);
  });

  /** Which side is shown, which decides the actions the hunk headers offer. */
  readonly side = computed<'worktree' | 'index' | 'readonly'>(() => {
    const target = this._selection()?.target;
    if (!target) return 'readonly';
    if (target.kind === 'worktree' || target.kind === 'untracked') return 'worktree';
    if (target.kind === 'index') return 'index';
    return 'readonly';
  });

  /** The two whole versions, for the side-by-side view. */
  private readonly _sides = signal<DiffSides | null>(null);
  readonly sides = this._sides.asReadonly();
  /** Guards the pair the same way the token guards the diff. */
  private sidesToken = 0;

  constructor() {
    // A file being diffed can change under us, in the worktree or the index.
    this.coordinator.register(['worktree', 'index', 'head'], () => this.reload());

    // Two whole files are a much bigger read than a diff, so they are only
    // fetched while the side-by-side view is actually on screen.
    effect(() => {
      const selection = this._selection();
      const split = this.settings.diffMode() === 'split';
      untracked(() => void this.loadSides(split ? selection : null));
    });
  }

  private async loadSides(selection: DiffSelection | null): Promise<void> {
    const repoId = this.repos.id();
    const token = ++this.sidesToken;
    if (!selection || !repoId) {
      this._sides.set(null);
      return;
    }

    const [before, after] = sourcesFor(selection.target);
    try {
      const [oldText, newText] = await Promise.all([
        this.readSource(repoId, before),
        this.readSource(repoId, after),
      ]);
      if (token !== this.sidesToken) return;
      this._sides.set({ old: oldText, new: newText });
    } catch (thrown) {
      if (token !== this.sidesToken) return;
      this._sides.set(null);
      this._error.set(GitError.from(thrown));
    }
  }

  private readSource(repoId: string, source: FileSource): Promise<string> {
    switch (source.kind) {
      case 'missing':
        return Promise.resolve('');
      case 'worktree':
        return this.ipc.invoke('get_worktree_file', { repoId, path: source.path });
      case 'revision':
        return this.ipc.invoke('get_file_at', {
          repoId,
          revision: source.revision,
          path: source.path,
        });
    }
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
    this._actionError.set(null);
    this._forceLarge.set(false);
    void this.reload();
  }

  close(): void {
    this._selection.set(null);
    this._sides.set(null);
    this._diff.set(null);
    this._error.set(null);
  }

  /** Load a file the size guard refused. */
  loadAnyway(): void {
    this._forceLarge.set(true);
    void this.reload();
  }

  /**
   * The options the visible diff was read with.
   *
   * The backend re-runs the same diff to cut the patch from, so these have to
   * be the very same values: context lines are numbered too, and a different
   * `-U` would move every id.
   */
  private options(): DiffOptions {
    return {
      context: 3,
      ignoreWhitespace: false,
      forceLarge: this._forceLarge(),
    };
  }

  /** Move the given lines into the index. */
  async stageLines(lines: readonly number[]): Promise<void> {
    await this.applyLines('stage_lines', lines);
  }

  /** Take the given lines back out of the index. */
  async unstageLines(lines: readonly number[]): Promise<void> {
    await this.applyLines('unstage_lines', lines);
  }

  /** Throw the given lines away, leaving the index alone. */
  async discardLines(lines: readonly number[]): Promise<void> {
    await this.applyLines('discard_lines', lines);
  }

  private async applyLines(
    command: 'stage_lines' | 'unstage_lines' | 'discard_lines',
    lines: readonly number[],
  ): Promise<void> {
    const selection = this._selection();
    const repoId = this.repos.id();
    if (!selection || !repoId || lines.length === 0) return;

    this._applying.set(true);
    try {
      await this.coordinator.track(
        this.ipc.invoke(command, {
          repoId,
          target: selection.target,
          options: this.options(),
          lines: [...lines],
        }),
      );
      this._actionError.set(null);
    } catch (thrown) {
      this._actionError.set(GitError.from(thrown));
    } finally {
      this._applying.set(false);
      // Whether it worked or not, the truth is on disk now. The reload comes
      // through the coordinator, which also refreshes the file lists.
      this.coordinator.request(['index', 'worktree']);
    }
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
        options: this.options(),
      });
      // A newer selection already started loading; this result is obsolete.
      if (token !== this.token) return;
      this._diff.set(diff);
      this._error.set(null);
      // The two whole versions went stale for the same reason the diff did.
      if (this.settings.diffMode() === 'split') void this.loadSides(selection);
    } catch (thrown) {
      if (token !== this.token) return;
      this._diff.set(null);
      this._error.set(GitError.from(thrown));
    } finally {
      if (token === this.token) this._loading.set(false);
    }
  }
}

/** Where one side of the comparison is read from. */
type FileSource =
  | { readonly kind: 'revision'; readonly revision: string; readonly path: string }
  | { readonly kind: 'worktree'; readonly path: string }
  | { readonly kind: 'missing' };

/**
 * The before and after of a target.
 *
 * An empty revision is the index, which is how git spells `:path`. A side
 * that does not exist reads as an empty file, which is exactly how an added
 * or deleted file should look next to its other half.
 */
function sourcesFor(target: DiffTarget): [FileSource, FileSource] {
  switch (target.kind) {
    case 'worktree':
      return [
        { kind: 'revision', revision: '', path: target.origPath ?? target.path },
        { kind: 'worktree', path: target.path },
      ];
    case 'index':
      return [
        { kind: 'revision', revision: 'HEAD', path: target.origPath ?? target.path },
        { kind: 'revision', revision: '', path: target.path },
      ];
    case 'commit':
      return [
        target.parent === null
          ? { kind: 'missing' }
          : {
              kind: 'revision',
              revision: target.parent,
              path: target.origPath ?? target.path,
            },
        { kind: 'revision', revision: target.oid, path: target.path },
      ];
    case 'stash':
      return [
        { kind: 'revision', revision: `${target.oid}^1`, path: target.path },
        { kind: 'revision', revision: target.oid, path: target.path },
      ];
    case 'untracked':
      return [{ kind: 'missing' }, { kind: 'worktree', path: target.path }];
  }
}
