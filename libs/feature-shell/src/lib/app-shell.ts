import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  OnInit,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { ConflictResolver, ConflictStore } from '@gitide/feature-conflicts';
import { DiffStore, DiffViewer, type HunkActionEvent } from '@gitide/feature-diff';
import {
  CommitDetail,
  CommitDetailStore,
  CommitGraph,
  DragRefs,
  LogStore,
  RefsSidebar,
  RefsStore,
  type CommitFileSelection,
  type LaidOutRow,
  type RefDrop,
} from '@gitide/feature-graph';
import type { RefDecoration } from '@gitide/ipc';
import {
  branchMenuItems,
  dropMenuItems,
  GitActions,
  OperationBanner,
  OperationsStore,
  tagMenuItems,
  type DropLanding,
} from '@gitide/feature-operations';
import { StagingPanel, StatusStore, type FileSelection } from '@gitide/feature-staging';
import { isTauri } from '@gitide/ipc';
import { RepoEvents, RepoStore, SettingsStore } from '@gitide/state';
import {
  ConfirmDialog,
  ConfirmService,
  ContextMenu,
  ContextMenuService,
  PromptDialog,
  SplitPane,
  ToastHost,
  ToastService,
} from '@gitide/ui';
import { StatusBar } from './status-bar';
import { Toolbar } from './toolbar';
import { Welcome } from './welcome';

/** What the centre pane is showing. */
type CentreView = 'graph' | 'diff' | 'conflicts';

/**
 * The application frame.
 *
 * Owns startup, the top-level layout and which view the centre pane shows.
 * Everything below is a feature that reads from a store.
 */
@Component({
  selector: 'gi-app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommitDetail,
    CommitGraph,
    ConfirmDialog,
    ConflictResolver,
    ContextMenu,
    DiffViewer,
    OperationBanner,
    PromptDialog,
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
            <div class="side" giSplitFixed>
              @if (showsCommit()) {
                <gi-commit-detail
                  (fileSelected)="openCommitFile($event)"
                  (goTo)="goToCommit($event)"
                />
              } @else {
                <gi-staging-panel (fileSelected)="openFile($event)" />
              }
            </div>

            <div class="centre">
              <gi-operation-banner (resolve)="openConflicts()" />

              @switch (view()) {
                @case ('conflicts') {
                  <gi-conflict-resolver />
                }
                @case ('diff') {
                  <gi-diff-viewer (close)="closeDiff()" (hunkAction)="onHunkAction($event)" />
                }
                @default {
                  <gi-commit-graph
                    #graph
                    (rowMenu)="commitMenu($event)"
                    (refMenu)="badgeMenu($event)"
                  />
                }
              }
            </div>
          </gi-split-pane>
        </gi-split-pane>
      </div>
      <gi-status-bar />
    } @else {
      <gi-welcome />
    }

    <gi-toast-host />
    <gi-confirm-dialog />
    <gi-prompt-dialog />
    <gi-context-menu />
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

    .centre {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
    }

    .centre > :last-child {
      flex: 1 1 auto;
      min-height: 0;
    }

    /* One projected element, so the split pane keeps a single fixed child
       whichever panel is showing. */
    .side {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
    }

    .side > * {
      flex: 1 1 auto;
      min-height: 0;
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
  private readonly conflicts = inject(ConflictStore);
  protected readonly actions = inject(GitActions);
  private readonly menu = inject(ContextMenuService);
  private readonly confirm = inject(ConfirmService);
  private readonly drags = inject(DragRefs);

  // Constructed here, not where they are used, because each store registers a
  // refresher on creation. A store built lazily by a component that only
  // appears once a repository is open would miss that repository's first
  // refresh.
  private readonly status = inject(StatusStore);
  protected readonly refs = inject(RefsStore);
  private readonly log = inject(LogStore);
  private readonly commitDetail = inject(CommitDetailStore);
  private readonly operations = inject(OperationsStore);

  private readonly graph = viewChild<CommitGraph>('graph');

  private readonly resolving = signal(false);

  /**
   * The right-hand panel answers "what is in this change". Which change that
   * is depends on the graph: a commit if one is selected, the working tree
   * otherwise, including when the uncommitted-changes row is the selection.
   */
  protected readonly showsCommit = computed(() => this.commitDetail.isOpen());

  protected readonly view = computed<CentreView>(() => {
    if (this.resolving() && this.status.conflicted().length > 0) return 'conflicts';
    return this.diff.isOpen() ? 'diff' : 'graph';
  });

  constructor() {
    this.drags.setHandler((drop) => this.onRefDropped(drop));

    // A diff belongs to the row it was opened from. Moving to another row
    // would leave a file from a commit that is no longer selected on screen.
    effect(() => {
      this.log.selectedRowId();
      untracked(() => this.diff.close());
    });

    // Leave the resolver as soon as the last conflict is gone, rather than
    // stranding the user on an empty pane.
    effect(() => {
      if (this.resolving() && this.status.conflicted().length === 0) {
        this.resolving.set(false);
      }
    });
  }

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
    // A conflicted file belongs to the resolver, not to the diff viewer.
    if (selection.entry.conflict !== null) {
      this.resolving.set(true);
      void this.conflicts.open(selection.entry.path);
      return;
    }
    this.diff.openEntry(selection.entry, selection.staged);
  }

  /** A file inside the selected commit; the diff opens in the centre. */
  protected openCommitFile(selection: CommitFileSelection): void {
    this.diff.openCommitFile(
      selection.oid,
      selection.parent,
      selection.path,
      selection.origPath,
    );
  }

  /** Follow a parent link out of the detail pane. */
  protected goToCommit(oid: string): void {
    const loaded = this.log.graphRows().some((row) => row.input.id === oid);
    if (!loaded) {
      this.toasts.warning('That commit is not in the current view.');
      return;
    }
    this.log.select(oid);
    this.graph()?.scrollTo(oid);
  }

  protected openConflicts(): void {
    this.resolving.set(true);
    void this.conflicts.open();
  }

  protected closeDiff(): void {
    this.diff.close();
  }

  protected onEscape(): void {
    if (this.diff.isOpen()) this.diff.close();
    else if (this.resolving()) this.resolving.set(false);
  }

  /**
   * Stage, unstage or discard the lines a hunk header or the selection
   * bar asked for. The backend cuts the patch from the same diff, so the
   * ids travel as they are.
   */
  protected async onHunkAction(event: HunkActionEvent): Promise<void> {
    if (event.lines.length === 0) return;

    if (event.action === 'discard') {
      const what =
        event.hunk === null
          ? `${event.lines.length} selected line(s)`
          : 'this hunk';
      const confirmed = await this.confirm.ask({
        title: `Discard ${what}?`,
        message: 'The changes are not staged anywhere, so they cannot be recovered.',
        confirmLabel: 'Discard',
        destructive: true,
      });
      if (!confirmed) return;
      await this.diff.discardLines(event.lines);
      return;
    }

    if (event.action === 'stage') await this.diff.stageLines(event.lines);
    else await this.diff.unstageLines(event.lines);
  }

  /**
   * The menu for a branch or tag label in the graph.
   *
   * The same entries as the sidebar, because the answer to "what can I do
   * with this branch" should not depend on where it was right-clicked.
   */
  protected badgeMenu({
    decoration,
    event,
  }: {
    decoration: RefDecoration;
    event: MouseEvent;
  }): void {
    // The graph carries decorations, not full refs; the real one has the
    // upstream and worktree information the menu needs.
    const ref = this.refs
      .refs()
      .find((r) => r.kind === decoration.kind && r.shortName === decoration.name);

    if (!ref) {
      // A detached HEAD decorates a commit without naming a branch.
      this.menu.show(event, [{ label: 'Detached HEAD', disabled: true }]);
      return;
    }

    const items =
      ref.kind === 'tag'
        ? tagMenuItems(ref, this.actions)
        : branchMenuItems(ref, {
            actions: this.actions,
            currentBranch: this.repos.headLabel(),
            remoteBranches: this.refs.refs().filter((r) => r.kind === 'remoteBranch'),
            onShowOnly: (target) => this.refs.showOnly(target),
          });

    this.menu.show(event, items);
  }

  /**
   * A branch was dragged onto something.
   *
   * The gesture says which two things are involved, not what to do with
   * them: dragging A onto B reads equally well as a rebase and as a merge,
   * and either one rewrites work. The menu opens where the pointer let go.
   */
  private onRefDropped(drop: RefDrop): void {
    const refs = this.refs.refs();
    const source = refs.find(
      (r) => r.kind === drop.source.kind && r.shortName === drop.source.name,
    );
    if (!source) return;

    // Bound once: a property read inside the closure below would lose the
    // narrowing the check above just gained.
    const target = drop.target;
    let landing: DropLanding | null = null;
    if (target.kind === 'commit') {
      landing = { kind: 'commit', oid: target.oid, label: target.label };
    } else {
      const onto = refs.find(
        (r) => r.kind === target.ref.kind && r.shortName === target.ref.name,
      );
      if (onto) landing = { kind: 'ref', ref: onto };
    }
    if (!landing) return;

    this.menu.show(
      drop.event,
      dropMenuItems(source, landing, {
        actions: this.actions,
        currentBranch: this.repos.headLabel(),
      }),
    );
  }

  /** The menu for a row of the graph. */
  protected commitMenu({ row, event }: { row: LaidOutRow; event: MouseEvent }): void {
    const commit = row.input.commit;
    if (!commit) {
      // The uncommitted-changes row and stash rows have their own actions.
      this.menu.show(event, [
        { label: 'Stash changes…', run: () => this.actions.stash() },
      ]);
      return;
    }

    const short = commit.oid.slice(0, 7);
    const current = this.repos.headLabel();

    this.menu.show(event, [
      { label: `Check out ${short}`, run: () => this.actions.checkoutCommit(commit.oid) },
      { label: 'Create a branch here…', run: () => this.actions.createBranch(commit.oid, short) },
      { label: 'Create a tag here…', run: () => this.actions.createTag(commit.oid, short) },
      { separator: true, label: '' },
      { label: 'Cherry-pick onto the current branch…', run: () => this.actions.cherryPick(commit) },
      { label: 'Revert…', run: () => this.actions.revert(commit) },
      {
        label: `Reset ${current ?? 'HEAD'} to here…`,
        disabled: !current,
        destructive: true,
        run: () => this.actions.reset(commit.oid, short),
      },
      { separator: true, label: '' },
      { label: 'Copy the commit id', run: () => copy(commit.oid) },
      { label: 'Copy the message', run: () => copy(commit.subject) },
    ]);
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

function copy(text: string): void {
  void navigator.clipboard?.writeText(text);
}
