import { Service, computed, inject, signal } from '@angular/core';
import {
  GitError,
  IpcTransport,
  type ConflictVersions,
  type Resolution,
} from '@gitide/ipc';
import { StatusStore } from '@gitide/feature-staging';
import { RefreshCoordinator, RepoStore } from '@gitide/state';
import { ToastService } from '@gitide/ui';
import {
  countConflicts,
  isFullyResolved,
  parseConflicts,
  render,
  type BlockChoice,
  type Segment,
} from './conflict-parser';

/**
 * One conflicted file at a time: its three sides, the segments parsed out of
 * the working copy, and the text the user is building.
 *
 * The result is a plain editable string rather than a set of choices, because
 * a real conflict usually needs a line neither side wrote. Choices are a
 * shortcut that rewrites that string, not a replacement for editing it.
 */
@Service()
export class ConflictStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly status = inject(StatusStore);
  private readonly coordinator = inject(RefreshCoordinator);
  private readonly toasts = inject(ToastService);

  private readonly _path = signal<string | null>(null);
  private readonly _versions = signal<ConflictVersions | null>(null);
  private readonly _segments = signal<readonly Segment[]>([]);
  private readonly _choices = signal<ReadonlyMap<number, BlockChoice>>(new Map());
  private readonly _result = signal('');
  private readonly _loading = signal(false);
  private readonly _error = signal<GitError | null>(null);
  private readonly _busy = signal(false);
  /** Set once the user types, after which choices no longer rewrite the text. */
  private readonly _editedByHand = signal(false);

  readonly path = this._path.asReadonly();
  readonly versions = this._versions.asReadonly();
  readonly segments = this._segments.asReadonly();
  readonly choices = this._choices.asReadonly();
  readonly result = this._result.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();
  readonly busy = this._busy.asReadonly();
  readonly editedByHand = this._editedByHand.asReadonly();

  /** Every file still conflicted, which is the list the rail shows. */
  readonly files = computed(() => this.status.conflicted());
  readonly remaining = computed(() => this.files().length);

  readonly conflictCount = computed(() => countConflicts(this._segments()));
  readonly unresolvedCount = computed(
    () => this.conflictCount() - this._choices().size,
  );

  /** Whether the text still carries markers, which blocks marking it done. */
  readonly hasMarkers = computed(() => !isFullyResolved(this._result()));

  readonly oursLabel = computed(() => this._versions()?.oursLabel ?? 'ours');
  readonly theirsLabel = computed(() => this._versions()?.theirsLabel ?? 'theirs');
  readonly isBinary = computed(() => this._versions()?.isBinary ?? false);

  /** Open a file for resolution, or the first conflicted one. */
  async open(path?: string): Promise<void> {
    const repoId = this.repos.id();
    const target = path ?? this.files()[0]?.path ?? null;
    if (!repoId || !target) {
      this.close();
      return;
    }

    this._path.set(target);
    this._loading.set(true);
    this._error.set(null);
    try {
      const versions = await this.ipc.invoke('get_conflict_versions', {
        repoId,
        path: target,
      });
      this._versions.set(versions);

      const working = versions.worktree ?? '';
      const segments = parseConflicts(working);
      this._segments.set(segments);
      this._choices.set(new Map());
      this._editedByHand.set(false);
      this._result.set(working);
    } catch (thrown) {
      this._error.set(GitError.from(thrown));
    } finally {
      this._loading.set(false);
    }
  }

  close(): void {
    this._path.set(null);
    this._versions.set(null);
    this._segments.set([]);
    this._choices.set(new Map());
    this._result.set('');
    this._error.set(null);
    this._editedByHand.set(false);
  }

  /** Pick a side for one conflict block. */
  choose(index: number, choice: BlockChoice): void {
    // Once the text has been edited by hand, the segments no longer describe
    // it, so rewriting from them would throw that editing away.
    if (this._editedByHand()) {
      this.toasts.warning('The text was edited by hand; use the editor to change it.');
      return;
    }
    this._choices.update((current) => {
      const next = new Map(current);
      if (next.get(index) === choice) next.delete(index);
      else next.set(index, choice);
      return next;
    });
    this._result.set(render(this._segments(), this._choices()));
  }

  /** Apply the same side to every remaining block in this file. */
  chooseAll(choice: BlockChoice): void {
    if (this._editedByHand()) {
      this.toasts.warning('The text was edited by hand; use the editor to change it.');
      return;
    }
    const next = new Map<number, BlockChoice>();
    for (const segment of this._segments()) {
      if (segment.kind === 'conflict') next.set(segment.index, choice);
    }
    this._choices.set(next);
    this._result.set(render(this._segments(), next));
  }

  /** The editor reports the text the user is now responsible for. */
  edit(text: string): void {
    if (text === this._result()) return;
    this._result.set(text);
    this._editedByHand.set(true);
  }

  /** Go back to the file as git left it, markers and all. */
  reset(): void {
    const working = this._versions()?.worktree ?? '';
    this._segments.set(parseConflicts(working));
    this._choices.set(new Map());
    this._editedByHand.set(false);
    this._result.set(working);
  }

  /** Record the current text as the resolution and stage it. */
  async markResolved(): Promise<boolean> {
    return this.apply({ kind: 'content', text: this._result() });
  }

  /** Take one side whole, without going through the editor. */
  async takeSide(side: 'ours' | 'theirs'): Promise<boolean> {
    return this.apply({ kind: side });
  }

  /** Agree with the side that deleted the file. */
  async deleteFile(): Promise<boolean> {
    return this.apply({ kind: 'deleteFile' });
  }

  /** Undo a resolution, putting the markers back. */
  async restoreMarkers(): Promise<boolean> {
    const done = await this.apply({ kind: 'restore' }, false);
    if (done) await this.open(this._path() ?? undefined);
    return done;
  }

  /** Resolve every remaining file the same way. */
  async resolveAll(side: 'ours' | 'theirs'): Promise<void> {
    const repoId = this.repos.id();
    if (!repoId) return;
    this._busy.set(true);
    try {
      const paths = await this.coordinator.track(
        this.ipc.invoke('resolve_all_conflicts', { repoId, resolution: { kind: side } }),
      );
      this.toasts.success(`${paths.length} file(s) resolved.`);
      this.coordinator.request(['index', 'worktree', 'operation']);
      await this.advance();
    } catch (thrown) {
      this.toasts.error(thrown, 'The files could not be resolved.');
    } finally {
      this._busy.set(false);
    }
  }

  private async apply(resolution: Resolution, advance = true): Promise<boolean> {
    const repoId = this.repos.id();
    const path = this._path();
    if (!repoId || !path) return false;

    this._busy.set(true);
    try {
      await this.coordinator.track(
        this.ipc.invoke('resolve_conflict', { repoId, path, resolution }),
      );
      this.coordinator.request(['index', 'worktree', 'operation']);
      if (advance) await this.advance();
      return true;
    } catch (thrown) {
      this.toasts.error(thrown, `${path} could not be resolved.`);
      return false;
    } finally {
      this._busy.set(false);
    }
  }

  /** Move to the next conflicted file, or close when none are left. */
  private async advance(): Promise<void> {
    await this.status.refresh();
    const resolved = this._path();
    const next = this.files().find((file) => file.path !== resolved);
    if (next) await this.open(next.path);
    else this.close();
  }
}
