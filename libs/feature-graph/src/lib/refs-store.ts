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
  }
}

function byName(a: Ref, b: Ref): number {
  return a.shortName.localeCompare(b.shortName);
}
