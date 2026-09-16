import { Service, computed, effect, inject, signal, untracked } from '@angular/core';
import { GitError, IpcTransport, type Commit } from '@gitide/ipc';
import { RefreshCoordinator, RepoStore, SettingsStore } from '@gitide/state';
import { StatusStore } from '@gitide/feature-staging';
import { emptyLayoutState, type GraphInput } from './layout/graph-types';
import { graphWidth, layoutGraph } from './layout/lane-layout';
import { RefsStore } from './refs-store';

const PAGE_SIZE = 500;
/** Start loading the next page this many rows before the end. */
export const PREFETCH_ROWS = 100;

/**
 * The commit log and its laid-out graph.
 *
 * Pages accumulate rather than replace, and the layout is a fold over them, so
 * loading more history never moves a row the user is already looking at.
 */
@Service()
export class LogStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly refs = inject(RefsStore);
  private readonly status = inject(StatusStore);
  private readonly settings = inject(SettingsStore);
  private readonly coordinator = inject(RefreshCoordinator);

  private readonly _commits = signal<readonly Commit[]>([]);
  private readonly _total = signal(0);
  private readonly _hasMore = signal(false);
  private readonly _loading = signal(false);
  private readonly _error = signal<GitError | null>(null);
  private generationToken: string | null = null;
  /** The selection the loaded pages were read with. */
  private selectionKey = '';
  /** Guards against two overlapping `loadMore` calls appending twice. */
  private loadingMore = false;

  readonly commits = this._commits.asReadonly();
  readonly total = this._total.asReadonly();
  readonly hasMore = this._hasMore.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();

  /**
   * The highlighted row. Not necessarily a commit: the uncommitted-changes
   * row and stash rows are selectable too, and the shell shows a different
   * panel for each.
   */
  private readonly _selectedRowId = signal<string | null>(null);
  readonly selectedRowId = this._selectedRowId.asReadonly();

  /**
   * The rows to draw: uncommitted changes first, then stashes woven in above
   * the commit they were taken from, then the commits themselves.
   */
  readonly rows = computed<readonly GraphInput[]>(() => {
    const commits = this._commits();
    const head = this.repos.head();
    const rows: GraphInput[] = [];

    if (!this.status.isClean() && head && head.kind !== 'unborn') {
      rows.push({
        id: 'WIP',
        kind: 'wip',
        parents: [head.oid],
        label: 'Uncommitted changes',
      });
    }

    const stashesByBase = new Map<string, GraphInput[]>();
    if (this.settings.showStashesInGraph()) {
      for (const stash of this.refs.stashes()) {
        const list = stashesByBase.get(stash.baseOid) ?? [];
        list.push({
          id: stash.oid,
          kind: 'stash',
          parents: [stash.baseOid],
          label: stash.message || stash.refName,
        });
        stashesByBase.set(stash.baseOid, list);
      }
    }

    const decorations = this.refs.decorationsByCommit();
    for (const commit of commits) {
      for (const stash of stashesByBase.get(commit.oid) ?? []) rows.push(stash);
      rows.push({
        id: commit.oid,
        kind: 'commit',
        parents: commit.parents,
        commit,
        refs: decorations.get(commit.oid) ?? commit.refs,
      });
    }
    return rows;
  });

  readonly layout = computed(() => layoutGraph(this.rows(), emptyLayoutState()));
  readonly graphRows = computed(() => this.layout().rows);
  readonly laneCount = computed(() => graphWidth(this.graphRows()));

  /** The selected row, whatever its kind. */
  readonly selectedRow = computed(() => {
    const id = this._selectedRowId();
    if (!id) return null;
    return this.rows().find((row) => row.id === id) ?? null;
  });

  /** The selected commit's id, or null when the selection is not a commit. */
  readonly selectedOid = computed(() => {
    const row = this.selectedRow();
    return row?.kind === 'commit' ? row.id : null;
  });

  readonly selectedCommit = computed(() => this.selectedRow()?.commit ?? null);

  constructor() {
    // Refs and HEAD change which commits exist and how they are decorated.
    this.coordinator.register(['refs', 'head'], () => this.reload());

    // Ticking a branch off in the sidebar changes the walk itself, so the
    // loaded pages no longer describe the same history.
    effect(() => {
      const selection = this.refs.selectedRefNames();
      untracked(() => {
        // A ref name cannot contain a space, so this joins unambiguously.
        const key = selection.join(' ');
        if (key === this.selectionKey) return;
        this.selectionKey = key;
        if (this.repos.id()) void this.reload();
      });
    });
  }

  /** Load the first page, discarding anything already loaded. */
  async reload(): Promise<void> {
    const repoId = this.repos.id();
    if (!repoId) {
      this.clear();
      return;
    }
    // Every branch unticked: an empty graph, without asking git for one.
    if (this.refs.showsNothing()) {
      this._commits.set([]);
      this._total.set(0);
      this._hasMore.set(false);
      this._error.set(null);
      this._selectedRowId.set(null);
      return;
    }

    const generation = this.coordinator.currentGeneration();
    this._loading.set(true);
    try {
      const page = await this.ipc.invoke('get_log_page', {
        repoId,
        offset: 0,
        limit: PAGE_SIZE,
        generation: null,
        refs: [...this.refs.selectedRefNames()],
      });
      if (this.coordinator.isStale(generation)) return;

      const previous = this._selectedRowId();
      this.generationToken = page.generation;
      this._commits.set(page.commits);
      this._total.set(page.total);
      this._hasMore.set(page.hasMore);
      this._error.set(null);

      // Keep the selection when the commit survived the reload. Otherwise
      // clear it rather than jumping to another commit: the pane falls back to
      // the working tree, which is where the user would have looked anyway.
      const stillThere = previous && page.commits.some((c) => c.oid === previous);
      if (!stillThere) this._selectedRowId.set(null);
    } catch (thrown) {
      if (!this.coordinator.isStale(generation)) this._error.set(GitError.from(thrown));
    } finally {
      if (!this.coordinator.isStale(generation)) this._loading.set(false);
    }
  }

  /** Append the next page. */
  async loadMore(): Promise<void> {
    if (this.loadingMore || !this._hasMore() || this.refs.showsNothing()) return;
    const repoId = this.repos.id();
    if (!repoId) return;

    this.loadingMore = true;
    const generation = this.coordinator.currentGeneration();
    try {
      const page = await this.ipc.invoke('get_log_page', {
        repoId,
        offset: this._commits().length,
        limit: PAGE_SIZE,
        generation: this.generationToken,
        refs: [...this.refs.selectedRefNames()],
      });
      if (this.coordinator.isStale(generation)) return;

      // History moved while we were paging; the offsets no longer line up.
      if (page.stale) {
        await this.reload();
        return;
      }
      this._commits.update((all) => [...all, ...page.commits]);
      this._total.set(page.total);
      this._hasMore.set(page.hasMore);
    } catch (thrown) {
      if (!this.coordinator.isStale(generation)) this._error.set(GitError.from(thrown));
    } finally {
      this.loadingMore = false;
    }
  }

  /** Highlight a row by its id, which is a commit oid for commit rows. */
  select(rowId: string | null): void {
    this._selectedRowId.set(rowId);
  }

  clear(): void {
    this._commits.set([]);
    this._total.set(0);
    this._hasMore.set(false);
    this._error.set(null);
    this._selectedRowId.set(null);
    this.generationToken = null;
  }
}
