import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  OnInit,
} from '@angular/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { CommitGraph, LogStore, RefsStore } from '@gitide/feature-graph';
import { StagingPanel, StatusStore } from '@gitide/feature-staging';
import { isTauri } from '@gitide/ipc';
import { RepoEvents, RepoStore, SettingsStore } from '@gitide/state';
import { SplitPane, ToastHost, ToastService } from '@gitide/ui';
import { StatusBar } from './status-bar';
import { Toolbar } from './toolbar';
import { Welcome } from './welcome';

/**
 * The application frame.
 *
 * Owns startup (locate git, restore recents, subscribe to events) and the
 * top-level layout. Everything below is a feature that reads from a store.
 */
@Component({
  selector: 'gi-app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommitGraph,
    SplitPane,
    StagingPanel,
    StatusBar,
    ToastHost,
    Toolbar,
    Welcome,
  ],
  template: `
    @if (repos.isOpen()) {
      <gi-toolbar />
      <div class="body">
        <gi-split-pane
          side="end"
          [size]="settings.detailWidth()"
          [min]="280"
          [max]="640"
          label="Resize the changes panel"
          (sizeChange)="settings.detailWidth.set($event)"
        >
          <gi-staging-panel giSplitFixed />
          <gi-commit-graph />
        </gi-split-pane>
      </div>
      <gi-status-bar />
    } @else {
      <gi-welcome />
    }
    <gi-toast-host />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
      background: var(--bg-0);
      color: var(--fg-0);
      font-family: var(--font-ui);
      font-size: var(--text-md);
    }

    .body {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
    }

    gi-split-pane {
      flex: 1 1 auto;
      min-width: 0;
    }
  `,
})
export class AppShell implements OnInit {
  protected readonly repos = inject(RepoStore);
  protected readonly settings = inject(SettingsStore);
  private readonly events = inject(RepoEvents);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  // Constructed here, not where they are used, because each store registers a
  // refresher on creation. A store built lazily by a component that only
  // appears once a repository is open would miss that repository's first
  // refresh.
  private readonly status = inject(StatusStore);
  private readonly refs = inject(RefsStore);
  private readonly log = inject(LogStore);

  async ngOnInit(): Promise<void> {
    const git = await this.repos.checkGit();
    if (!git) {
      const error = this.repos.error();
      if (error) this.toasts.error(error);
    }
    await this.repos.loadRecent();
    await this.events.start();
    this.watchFolderDrops();
  }

  /**
   * Tauri intercepts file drops at the webview level, so the DOM `drop` event
   * never fires for them. This is the only way to accept a dropped folder.
   */
  private watchFolderDrops(): void {
    if (!isTauri()) return;
    const pending = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== 'drop') return;
      const first = event.payload.paths[0];
      if (first) void this.repos.open(first);
    });
    this.destroyRef.onDestroy(() => {
      void pending.then((unlisten) => unlisten());
    });
  }
}
