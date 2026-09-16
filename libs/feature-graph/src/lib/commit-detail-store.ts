import { Service, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { GitError, IpcTransport, type CommitDetail } from '@gitide/ipc';
import { RepoStore } from '@gitide/state';
import { LogStore } from './log-store';

/**
 * The full detail of the commit selected in the graph: its message, its
 * signatures and the files it touched.
 *
 * A commit is immutable, so this never needs refreshing on repository change;
 * it only follows the selection. The graph already carries the subject and the
 * author, but not the body nor the file list, which is what this fetches.
 */
@Service()
export class CommitDetailStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly log = inject(LogStore);

  private readonly _detail = signal<CommitDetail | null>(null);
  private readonly _loading = signal(false);
  private readonly _error = signal<GitError | null>(null);
  /** Incremented on every load, so only the newest result is kept. */
  private token = 0;

  readonly detail = this._detail.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();

  /** The selected commit as the graph knows it, available before the fetch. */
  readonly commit = computed(() => this._detail()?.commit ?? this.log.selectedCommit());

  readonly isOpen = computed(() => this.log.selectedOid() !== null);

  /**
   * Which parent a merge is compared against.
   *
   * A merge has no single diff, so the pane shows it against the first parent
   * and lets the user switch. The choice resets whenever the commit does,
   * because parent 2 of one merge means nothing for the next.
   */
  readonly parentIndex = linkedSignal<string | null, number>({
    source: () => this.log.selectedOid(),
    computation: () => 0,
  });

  /**
   * The parents of the selected commit, for the merge selector.
   *
   * Read from the graph rather than from the fetched detail: the loader
   * depends on this, and a value that the loader also writes would make the
   * effect feed itself.
   */
  readonly parents = computed(() => this.log.selectedCommit()?.parents ?? []);

  readonly isMerge = computed(() => this.parents().length > 1);

  constructor() {
    effect(() => {
      const oid = this.log.selectedOid();
      const parent = this.parents()[this.parentIndex()] ?? null;
      untracked(() => void this.load(oid, parent));
    });
  }

  private async load(oid: string | null, parent: string | null): Promise<void> {
    const repoId = this.repos.id();
    const current = ++this.token;

    if (!oid || !repoId) {
      this._detail.set(null);
      this._error.set(null);
      this._loading.set(false);
      return;
    }

    this._loading.set(true);
    try {
      const detail = await this.ipc.invoke('get_commit', { repoId, oid, parent });
      // A newer selection already started loading; this result is obsolete.
      if (current !== this.token) return;
      this._detail.set(detail);
      this._error.set(null);
    } catch (thrown) {
      if (current !== this.token) return;
      this._detail.set(null);
      this._error.set(GitError.from(thrown));
    } finally {
      if (current === this.token) this._loading.set(false);
    }
  }
}
