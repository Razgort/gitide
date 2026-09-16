import { DestroyRef, Service, inject } from '@angular/core';
import { IpcTransport, type Unlisten } from '@gitide/ipc';
import { RefreshCoordinator } from './refresh-coordinator';
import { RepoStore } from './repo-store';

/**
 * Bridges backend events onto the coordinator.
 *
 * Started once at bootstrap. Events name only what changed, never what to
 * refetch, so the backend stays ignorant of which views exist.
 */
@Service()
export class RepoEvents {
  private readonly ipc = inject(IpcTransport);
  private readonly coordinator = inject(RefreshCoordinator);
  private readonly repos = inject(RepoStore);
  private unlisten: Unlisten | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  async start(): Promise<void> {
    if (this.unlisten) return;
    this.unlisten = await this.ipc.listen('repo://changed', (event) => {
      // Events for a repository we are no longer showing are not ours.
      if (event.repoId !== this.repos.id()) return;
      this.coordinator.request(event.kinds);
    });
  }

  stop(): void {
    this.unlisten?.();
    this.unlisten = null;
  }
}
