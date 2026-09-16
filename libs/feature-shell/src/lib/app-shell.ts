import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  OnInit,
} from '@angular/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { DiffStore, DiffViewer, type HunkActionEvent } from '@gitide/feature-diff';
import { CommitGraph, LogStore, RefsSidebar, RefsStore } from '@gitide/feature-graph';
import { StagingPanel, StatusStore, type FileSelection } from '@gitide/feature-staging';
import { isTauri } from '@gitide/ipc';
import { RepoEvents, RepoStore, SettingsStore } from '@gitide/state';
import { ConfirmDialog, SplitPane, ToastHost, ToastService } from '@gitide/ui';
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
    ConfirmDialog,
    DiffViewer,
    RefsSidebar,
    SplitPane,
    StagingPanel,
    StatusBar,
    ToastHost,
    Toolbar,
    Welcome,
  ],
  host: { '(document:keydown.escape)': 'onEscape()' },
  template: `
    @if (repos.isOpen()) {
      <gi-toolbar />
      <div class="body">
        <gi-split-pane
          [size]="settings.sidebarWidth()"
          [min]="180"
          [max]="420"
          label="Resize the branches panel"
          (sizeChange)="settings.sidebarWidth.set($event)"
        >
          <gi-refs-sidebar giSplitFixed />

          <gi-split-pane
            side="end"
            [size]="settings.detailWidth()"
            [min]="300"
            [max]="720"
            label="Resize the changes panel"
            (sizeChange)="settings.detailWidth.set($event)"
          >
            <gi-staging-panel giSplitFixed (fileSelected)="openFile($event)" />

            @if (showDiff()) {
              <gi-diff-viewer (close)="closeDiff()" (hunkAction)="onHunkAction($event)" />
            } @else {
              <gi-commit-graph />
            }
          </gi-split-pane>
        </gi-split-pane>
      </div>
      <gi-status-bar />
    } @else {
      <gi-welcome />
    }
    <gi-toast-host />
    <gi-confirm-dialog />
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
  private readonly diff = inject(DiffStore);

  // Constructed here, not where they are used, because each store registers a
  // refresher on creation. A store built lazily by a component that only
  // appears once a repository is open would miss that repository's first
  // refresh.
  private readonly status = inject(StatusStore);
  private readonly refs = inject(RefsStore);
  private readonly log = inject(LogStore);

  protected readonly showDiff = computed(() => this.diff.isOpen());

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

  protected openFile(selection: FileSelection): void {
    this.diff.openEntry(selection.entry, selection.staged);
  }

  protected closeDiff(): void {
    this.diff.close();
  }

  protected onEscape(): void {
    if (this.diff.isOpen()) this.diff.close();
  }

  protected async onHunkAction(event: HunkActionEvent): Promise<void> {
    // Hunk and line staging land with the patch builder; until then the
    // buttons act on the whole file, which is honest about what they do.
    const selection = this.diff.selection();
    const path = selection?.target.path;
    if (!path) return;

    const entry = this.status.entries().find((e) => e.path === path);
    if (!entry) return;

    if (event.action === 'stage') await this.status.stage([path]);
    else if (event.action === 'unstage') await this.status.unstage([path]);
    else this.toasts.warning('Discarding a single hunk is not available yet.');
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
