import { DestroyRef, Service, computed, inject, signal } from '@angular/core';
import {
  GitError,
  IpcTransport,
  type CheckoutTarget,
  type MergeMode,
  type OperationOutcome,
  type ProgressEvent,
  type PullMode,
  type ResetMode,
  type Unlisten,
} from '@gitide/ipc';
import { RefreshCoordinator, RepoStore } from '@gitide/state';
import { ConfirmService, ToastService } from '@gitide/ui';

/** A network operation currently running. */
export interface RunningOperation {
  readonly id: string;
  readonly kind: 'fetch' | 'pull' | 'push';
  readonly label: string;
  readonly phase: string;
  readonly percent: number | null;
  readonly message: string | null;
}

/**
 * Every action that changes the repository, and the progress of the ones that
 * take long enough to watch.
 *
 * Network operations report progress through events rather than through their
 * return value, because the useful part arrives while they are still running.
 */
@Service()
export class OperationsStore {
  private readonly ipc = inject(IpcTransport);
  private readonly repos = inject(RepoStore);
  private readonly coordinator = inject(RefreshCoordinator);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);

  private readonly _running = signal<readonly RunningOperation[]>([]);
  private readonly _busy = signal(false);
  private unlisten: Unlisten[] = [];

  readonly running = this._running.asReadonly();
  /** True while any action is in flight, for disabling destructive buttons. */
  readonly busy = computed(() => this._busy() || this._running().length > 0);

  readonly fetching = computed(() => this.isRunning('fetch'));
  readonly pulling = computed(() => this.isRunning('pull'));
  readonly pushing = computed(() => this.isRunning('push'));

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
    void this.listen();
  }

  private async listen(): Promise<void> {
    this.unlisten.push(
      await this.ipc.listen('git://progress', (event) => this.onProgress(event)),
      await this.ipc.listen('git://operation', (event) => {
        if (event.state === 'started') return;
        this.clearOperation(event.operationId);
      }),
    );
  }

  private stop(): void {
    for (const off of this.unlisten) off();
    this.unlisten = [];
  }

  // ------------------------------------------------------------- branches

  async checkout(target: CheckoutTarget, stashDirty = false): Promise<boolean> {
    return this.run('checkout', async (repoId) => {
      const result = await this.ipc.invoke('checkout', { repoId, target, stashDirty });
      if (result.stashed) {
        this.toasts.info('Local changes were stashed and restored on the new branch.');
      }
      await this.repos.refreshInfo();
      return true;
    });
  }

  async createBranch(name: string, startPoint: string | null, checkout: boolean): Promise<boolean> {
    return this.run('create branch', async (repoId) => {
      await this.ipc.invoke('create_branch', { repoId, name, startPoint, checkout });
      if (checkout) await this.repos.refreshInfo();
      this.toasts.success(`Branch ${name} created.`);
      return true;
    });
  }

  async deleteBranch(name: string, force: boolean): Promise<boolean> {
    return this.run('delete branch', async (repoId) => {
      await this.ipc.invoke('delete_branch', { repoId, name, force });
      this.toasts.success(`Branch ${name} deleted.`);
      return true;
    });
  }

  async renameBranch(oldName: string, newName: string): Promise<boolean> {
    return this.run('rename branch', async (repoId) => {
      await this.ipc.invoke('rename_branch', { repoId, old: oldName, new: newName });
      await this.repos.refreshInfo();
      return true;
    });
  }

  async setUpstream(branch: string, upstream: string | null): Promise<boolean> {
    return this.run('set upstream', async (repoId) => {
      await this.ipc.invoke('set_upstream', { repoId, branch, upstream });
      return true;
    });
  }

  async createTag(name: string, oid: string | null, message: string | null): Promise<boolean> {
    return this.run('create tag', async (repoId) => {
      await this.ipc.invoke('create_tag', { repoId, name, oid, message });
      this.toasts.success(`Tag ${name} created.`);
      return true;
    });
  }

  async deleteTag(name: string): Promise<boolean> {
    return this.run('delete tag', async (repoId) => {
      await this.ipc.invoke('delete_tag', { repoId, name });
      return true;
    });
  }

  async reset(target: string, mode: ResetMode): Promise<boolean> {
    return this.run('reset', async (repoId) => {
      await this.ipc.invoke('reset', { repoId, target, mode });
      await this.repos.refreshInfo();
      return true;
    });
  }

  // -------------------------------------------------------------- network

  async fetch(remote: string | null, prune = true): Promise<boolean> {
    const id = newOperationId();
    this.begin(id, 'fetch', remote ? `Fetching ${remote}` : 'Fetching all remotes');
    return this.run('fetch', async (repoId) => {
      const outcome = await this.ipc.invoke('fetch', { repoId, operationId: id, remote, prune });
      const changed = outcome.updates.filter((u) => u.flag !== 'upToDate').length;
      this.toasts.success(changed === 0 ? 'Already up to date.' : `${changed} ref(s) updated.`);
      return true;
    });
  }

  /**
   * Pull, offering to get the working tree out of the way if git refuses.
   *
   * Rebasing will not start over uncommitted changes, and a pull that
   * rebases inherits that. Reporting git's refusal and stopping there
   * leaves nowhere to go, so the refusal becomes a question instead.
   */
  async pull(remote: string | null, mode: PullMode = 'config'): Promise<boolean> {
    const first = await this.attemptPull(remote, mode, false);
    if (first !== 'blocked') return first;

    const confirmed = await this.confirm.ask({
      title: 'Your changes are in the way',
      message:
        'Git will not pull over uncommitted changes. They can be stashed for the ' +
        'pull and put back straight afterwards.',
      confirmLabel: 'Stash, pull, restore',
    });
    if (!confirmed) return false;

    const second = await this.attemptPull(remote, mode, true);
    return second === true;
  }

  /** One pull attempt. `blocked` means the working tree was in the way. */
  private async attemptPull(
    remote: string | null,
    mode: PullMode,
    autostash: boolean,
  ): Promise<boolean | 'blocked'> {
    const repoId = this.repos.id();
    if (!repoId) return false;

    const id = newOperationId();
    this.begin(id, 'pull', autostash ? 'Stashing and pulling' : 'Pulling');
    this._busy.set(true);
    try {
      const outcome = await this.coordinator.track(
        this.ipc.invoke('pull', { repoId, operationId: id, remote, mode, autostash }),
      );
      await this.repos.refreshInfo();
      if (outcome.conflicted) {
        this.toasts.warning('The pull stopped on conflicts. Resolve them to continue.');
      } else if (autostash) {
        this.toasts.success('Pulled, and your changes are back.');
      }
      return true;
    } catch (thrown) {
      const error = GitError.from(thrown);
      // Handed back to the caller, which has somewhere to go with it.
      if (error.is('localChangesInTheWay')) return 'blocked';
      // A cancelled operation is a decision, not a failure to report.
      if (!error.is('cancelled')) this.toasts.error(error, 'The pull failed.');
      return false;
    } finally {
      this.coordinator.requestAll();
      this._busy.set(false);
    }
  }

  async push(options: {
    remote: string;
    source: string;
    destination?: string | null;
    setUpstream?: boolean;
    forceWithLease?: boolean;
    delete?: boolean;
  }): Promise<boolean> {
    const id = newOperationId();
    this.begin(id, 'push', `Pushing to ${options.remote}`);
    return this.run('push', async (repoId) => {
      await this.ipc.invoke('push', {
        repoId,
        operationId: id,
        remote: options.remote,
        source: options.source,
        destination: options.destination ?? null,
        setUpstream: options.setUpstream ?? false,
        forceWithLease: options.forceWithLease ?? false,
        delete: options.delete ?? false,
      });
      this.toasts.success(options.delete ? 'Remote branch deleted.' : 'Pushed.');
      return true;
    });
  }

  async cancel(operationId: string): Promise<void> {
    try {
      await this.ipc.invoke('cancel_operation', { operationId });
    } finally {
      this.clearOperation(operationId);
    }
  }

  // -------------------------------------------------------------- history

  async merge(source: string, mode: MergeMode): Promise<OperationOutcome | null> {
    return this.runOperation('merge', (repoId) =>
      this.ipc.invoke('merge', { repoId, source, mode }),
    );
  }

  async rebase(branch: string | null, onto: string): Promise<OperationOutcome | null> {
    return this.runOperation('rebase', (repoId) =>
      this.ipc.invoke('rebase', { repoId, branch, onto }),
    );
  }

  async cherryPick(oids: string[]): Promise<OperationOutcome | null> {
    return this.runOperation('cherry-pick', (repoId) =>
      this.ipc.invoke('cherry_pick', { repoId, oids }),
    );
  }

  async revert(oids: string[], mainline: number | null = null): Promise<OperationOutcome | null> {
    return this.runOperation('revert', (repoId) =>
      this.ipc.invoke('revert', { repoId, oids, mainline }),
    );
  }

  async continueOperation(): Promise<OperationOutcome | null> {
    return this.runOperation('continue', (repoId) =>
      this.ipc.invoke('continue_operation', { repoId }),
    );
  }

  async abortOperation(): Promise<OperationOutcome | null> {
    return this.runOperation('abort', (repoId) => this.ipc.invoke('abort_operation', { repoId }));
  }

  async skipOperation(): Promise<OperationOutcome | null> {
    return this.runOperation('skip', (repoId) => this.ipc.invoke('skip_operation', { repoId }));
  }

  // ---------------------------------------------------------------- stash

  async stashPush(options: {
    message?: string | null;
    includeUntracked?: boolean;
    keepIndex?: boolean;
    paths?: string[] | null;
  }): Promise<boolean> {
    return this.run('stash', async (repoId) => {
      await this.ipc.invoke('stash_push', {
        repoId,
        message: options.message ?? null,
        includeUntracked: options.includeUntracked ?? true,
        keepIndex: options.keepIndex ?? false,
        paths: options.paths ?? null,
      });
      this.toasts.success('Changes stashed.');
      return true;
    });
  }

  async stashApply(oid: string, pop: boolean): Promise<boolean> {
    return this.run('stash apply', async (repoId) => {
      const outcome = await this.ipc.invoke('stash_apply', { repoId, oid, pop });
      if (outcome.conflicted.length > 0) {
        this.toasts.warning(
          `${outcome.conflicted.length} file(s) conflicted; the stash was kept.`,
        );
      }
      return true;
    });
  }

  async stashDrop(oid: string): Promise<boolean> {
    return this.run('stash drop', async (repoId) => {
      await this.ipc.invoke('stash_drop', { repoId, oid });
      return true;
    });
  }

  // --------------------------------------------------------------- shared

  /**
   * Run an action, keeping refreshes behind it and reporting failures once.
   *
   * Everything refreshes afterwards: an action can move HEAD, rewrite the
   * index and change refs at the same time, and working out which is cheaper
   * than being wrong.
   */
  private async run(label: string, action: (repoId: string) => Promise<boolean>): Promise<boolean> {
    const repoId = this.repos.id();
    if (!repoId) return false;

    this._busy.set(true);
    try {
      const done = await this.coordinator.track(action(repoId));
      this.coordinator.requestAll();
      return done;
    } catch (thrown) {
      const error = GitError.from(thrown);
      // A cancelled operation is a decision, not a failure to report.
      if (!error.is('cancelled')) this.toasts.error(error, `The ${label} failed.`);
      this.coordinator.requestAll();
      return false;
    } finally {
      this._busy.set(false);
    }
  }

  private async runOperation(
    label: string,
    action: (repoId: string) => Promise<OperationOutcome>,
  ): Promise<OperationOutcome | null> {
    const repoId = this.repos.id();
    if (!repoId) return null;

    this._busy.set(true);
    try {
      const outcome = await this.coordinator.track(action(repoId));
      await this.repos.refreshInfo();
      this.coordinator.requestAll();

      if (outcome.status === 'conflicted') {
        this.toasts.warning(
          `The ${label} stopped on ${outcome.conflicted.length} conflicted file(s).`,
        );
      } else if (outcome.status === 'alreadyUpToDate') {
        this.toasts.info('Already up to date.');
      }
      return outcome;
    } catch (thrown) {
      this.toasts.error(thrown, `The ${label} failed.`);
      this.coordinator.requestAll();
      return null;
    } finally {
      this._busy.set(false);
    }
  }

  private isRunning(kind: RunningOperation['kind']): boolean {
    return this._running().some((op) => op.kind === kind);
  }

  private begin(id: string, kind: RunningOperation['kind'], label: string): void {
    this._running.update((all) => [
      ...all,
      { id, kind, label, phase: 'Starting', percent: null, message: null },
    ]);
  }

  private onProgress(event: ProgressEvent): void {
    this._running.update((all) =>
      all.map((op) =>
        op.id === event.operationId
          ? {
              ...op,
              phase: event.phase || op.phase,
              percent: event.overall ?? event.percent ?? op.percent,
              message: event.message ?? op.message,
            }
          : op,
      ),
    );
  }

  private clearOperation(id: string): void {
    this._running.update((all) => all.filter((op) => op.id !== id));
  }
}

function newOperationId(): string {
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
