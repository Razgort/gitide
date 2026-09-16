import { computed, inject, Injectable, signal } from '@angular/core';
import {
  GitError,
  IpcTransport,
  type Ref,
  type RefDecoration,
  type Remote,
  type StashEntry,
} from '@gitide/ipc';
import { RefreshCoordinator, RepoStore } from '@gitide/state';

/**
 * Branches, remotes, tags and stashes.
 *
 * The graph needs these to decorate rows, and the sidebar renders them
 * directly, so they live in one store rather than being fetched twice.
 */
@Injectable({ providedIn: 'root' })
export class RefsStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly coordinator = inject(RefreshCoordinator);

  /**
   * Refs the user unticked in the sidebar.
   *
   * Stored as exclusions rather than inclusions so a branch created or fetched
   * later shows up by default, which is what anyone expects after a fetch.
   */
  private readonly _hidden = signal<ReadonlySet<string>>(new Set());

  private readonly _refs = signal<readonly Ref[]>([]);
  private readonly _remotes = signal<readonly Remote[]>([]);
  private readonly _stashes = signal<readonly StashEntry[]>([]);
  private readonly _error = signal<GitError | null>(null);

  readonly refs = this._refs.asReadonly();
  readonly remotes = this._remotes.asReadonly();
  readonly stashes = this._stashes.asReadonly();
  readonly error = this._error.asReadonly();

  readonly localBranches = computed(() =>
    this._refs()
      .filter((r) => r.kind === 'localBranch')
      .sort(byName),
  );

  readonly tags = computed(() =>
    this._refs()
      .filter((r) => r.kind === 'tag')
      .sort((a, b) => b.committerTime - a.committerTime),
  );

  /** Remote branches grouped by remote, for the sidebar's nested lists. */
  readonly remoteBranches = computed(() => {
    const groups = new Map<string, Ref[]>();
    for (const ref of this._refs()) {
      if (ref.kind !== 'remoteBranch') continue;
      const remote = ref.remote ?? 'origin';
      const group = groups.get(remote) ?? [];
      group.push(ref);
      groups.set(remote, group);
    }
    return [...groups.entries()]
      .map(([remote, branches]) => ({ remote, branches: branches.sort(byName) }))
      .sort((a, b) => a.remote.localeCompare(b.remote));
  });

  readonly currentBranch = computed(() => this._refs().find((r) => r.isHead) ?? null);

  readonly hidden = this._hidden.asReadonly();

  /** True when every ref is shown, which is the unfiltered graph. */
  readonly showsEverything = computed(() => this._hidden().size === 0);

  /**
   * True when the user has unticked every branch.
   *
   * This matters because an empty selection means "all refs" to git, so
   * without this the graph would come back showing everything, which is the
   * opposite of what was asked. One click on a section checkbox reaches it.
   */
  readonly showsNothing = computed(
    () => !this.showsEverything() && this.selectedRefNames().length === 0,
  );

  /**
   * The starting points to walk, or an empty list meaning "every ref".
   *
   * Tags are deliberately left out of the narrowed walk: a tag is a label on
   * a commit some branch already reaches, so including it would widen the
   * graph back out for no gain.
   */
  readonly selectedRefNames = computed<readonly string[]>(() => {
    const hidden = this._hidden();
    if (hidden.size === 0) return [];
    return this._refs()
      .filter((r) => r.kind !== 'tag' && !hidden.has(r.fullName))
      .map((r) => r.fullName);
  });

  isHidden(ref: Ref): boolean {
    return this._hidden().has(ref.fullName);
  }

  toggle(ref: Ref): void {
    this._hidden.update((current) => {
      const next = new Set(current);
      if (!next.delete(ref.fullName)) next.add(ref.fullName);
      return next;
    });
  }

  /** Show only this ref, the quickest way to isolate one branch. */
  showOnly(ref: Ref): void {
    const others = this._refs()
      .filter((r) => r.kind !== 'tag' && r.fullName !== ref.fullName)
      .map((r) => r.fullName);
    this._hidden.set(new Set(others));
  }

  showAll(): void {
    this._hidden.set(new Set());
  }

  /**
   * Show or hide a whole section at once.
   *
   * Acts on the refs it is given, which are the ones currently listed, so
   * while a filter is active the checkbox means "all of these" rather than
   * "all of them" — what the user can see is what they are toggling.
   */
  setGroupHidden(refs: readonly Ref[], hidden: boolean): void {
    if (refs.length === 0) return;
    this._hidden.update((current) => {
      const next = new Set(current);
      for (const ref of refs) {
        if (hidden) next.add(ref.fullName);
        else next.delete(ref.fullName);
      }
      return next;
    });
  }

  /** Whether a group is fully shown, fully hidden, or a mix of both. */
  groupState(refs: readonly Ref[]): 'all' | 'none' | 'some' {
    if (refs.length === 0) return 'all';
    const hidden = this._hidden();
    let shown = 0;
    for (const ref of refs) if (!hidden.has(ref.fullName)) shown += 1;
    if (shown === 0) return 'none';
    return shown === refs.length ? 'all' : 'some';
  }

  setHidden(names: Iterable<string>): void {
    this._hidden.set(new Set(names));
  }

  /**
   * Decorations indexed by the commit they point at.
   *
   * Built from the real ref list rather than from `%D` so a branch named
   * `origin/x` is not mistaken for a remote one.
   */
  readonly decorationsByCommit = computed(() => {
    const map = new Map<string, RefDecoration[]>();
    for (const ref of this._refs()) {
      const oid = ref.peeledOid ?? ref.oid;
      const list = map.get(oid) ?? [];
      list.push({ kind: ref.kind, name: ref.shortName, isHead: ref.isHead });
      map.set(oid, list);
    }
    return map;
  });

  constructor() {
    this.coordinator.register(['refs', 'head'], () => this.refresh());
  }

  async refresh(): Promise<void> {
    const repoId = this.repos.id();
    if (!repoId) {
      this.clear();
      return;
    }
    const generation = this.coordinator.currentGeneration();
    try {
      const [refs, remotes, stashes] = await Promise.all([
        this.ipc.invoke('list_refs', { repoId }),
        this.ipc.invoke('list_remotes', { repoId }),
        this.ipc.invoke('list_stashes', { repoId }),
      ]);
      if (this.coordinator.isStale(generation)) return;
      this._refs.set(refs);
      this._remotes.set(remotes);
      this._stashes.set(stashes);
      this._error.set(null);
    } catch (thrown) {
      if (this.coordinator.isStale(generation)) return;
      this._error.set(GitError.from(thrown));
    }
  }

  clear(): void {
    this._refs.set([]);
    this._remotes.set([]);
    this._stashes.set([]);
    this._error.set(null);
    // A selection belongs to one repository; carrying it over would hide
    // branches of the next one by name collision.
    this._hidden.set(new Set());
  }
}

function byName(a: Ref, b: Ref): number {
  return a.shortName.localeCompare(b.shortName);
}
