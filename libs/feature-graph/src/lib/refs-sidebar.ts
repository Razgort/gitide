import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Ref, StashEntry } from '@gitide/ipc';
import { GitActions } from '@gitide/feature-operations';
import { RepoStore } from '@gitide/state';
import { ContextMenuService } from '@gitide/ui';
import { RefsStore } from './refs-store';

type Section = 'local' | 'remotes' | 'tags' | 'stashes';

/**
 * Branches, remotes, tags and stashes.
 *
 * Each branch carries a checkbox that includes or excludes it from the graph.
 * Unticking is what narrows a busy history down to the two or three branches
 * actually being worked on, which is the whole point of the panel.
 */
@Component({
  selector: 'gi-refs-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <div class="filter">
      <input
        type="search"
        placeholder="Filter branches"
        aria-label="Filter branches"
        [ngModel]="query()"
        (ngModelChange)="query.set($event)"
      />
      @if (!refs.showsEverything()) {
        <button type="button" class="reset" (click)="refs.showAll()" title="Show every branch">
          Show all
        </button>
      }
    </div>

    <div class="scroll">
      <section>
        <header>
          <input
            type="checkbox"
            class="bulk"
            [checked]="localState() !== 'none'"
            [indeterminate]="localState() === 'some'"
            [disabled]="localBranches().length === 0"
            (change)="toggleAll(localBranches(), localState())"
            [attr.aria-label]="'Show every local branch in the graph'"
            [attr.title]="bulkTitle(localState())"
          />
          <button type="button" class="toggle" (click)="toggleSection('local')">
            <span class="chevron" [class.open]="isOpen('local')">▸</span>
            <h2>Local</h2>
            <span class="count">{{ localBranches().length }}</span>
          </button>
        </header>
        @if (isOpen('local')) {
          @for (ref of localBranches(); track ref.fullName) {
            <div
              class="row"
              [class.current]="ref.isHead"
              [class.hidden]="refs.isHidden(ref)"
              (contextmenu)="branchMenu(ref, $event)"
              (dblclick)="actions.checkoutBranch(ref)"
            >
              <input
                type="checkbox"
                [checked]="!refs.isHidden(ref)"
                (change)="refs.toggle(ref)"
                [attr.aria-label]="'Show ' + ref.shortName + ' in the graph'"
              />
              <span class="name" [attr.title]="titleFor(ref)">{{ ref.shortName }}</span>
              @if (ref.upstream; as upstream) {
                <span class="track">
                  @if (upstream.gone) {
                    <span class="gone" title="The upstream branch no longer exists">gone</span>
                  } @else {
                    @if (upstream.ahead > 0) {
                      <span class="ahead">↑{{ upstream.ahead }}</span>
                    }
                    @if (upstream.behind > 0) {
                      <span class="behind">↓{{ upstream.behind }}</span>
                    }
                  }
                </span>
              }
            </div>
          } @empty {
            <p class="none">No local branch matches.</p>
          }
        }
      </section>

      <section>
        <header>
          <input
            type="checkbox"
            class="bulk"
            [checked]="remotesState() !== 'none'"
            [indeterminate]="remotesState() === 'some'"
            [disabled]="remoteCount() === 0"
            (change)="toggleAll(allRemoteBranches(), remotesState())"
            [attr.aria-label]="'Show every remote branch in the graph'"
            [attr.title]="bulkTitle(remotesState())"
          />
          <button type="button" class="toggle" (click)="toggleSection('remotes')">
            <span class="chevron" [class.open]="isOpen('remotes')">▸</span>
            <h2>Remotes</h2>
            <span class="count">{{ remoteCount() }}</span>
          </button>
        </header>
        @if (isOpen('remotes')) {
          @for (group of remoteGroups(); track group.remote) {
            <div class="group">
              <input
                type="checkbox"
                class="bulk"
                [checked]="refs.groupState(group.branches) !== 'none'"
                [indeterminate]="refs.groupState(group.branches) === 'some'"
                (change)="toggleAll(group.branches, refs.groupState(group.branches))"
                [attr.aria-label]="'Show every branch of ' + group.remote"
                [attr.title]="bulkTitle(refs.groupState(group.branches))"
              />
              <span>{{ group.remote }}</span>
            </div>
            @for (ref of group.branches; track ref.fullName) {
              <div
                class="row remote"
                [class.hidden]="refs.isHidden(ref)"
                (contextmenu)="branchMenu(ref, $event)"
                (dblclick)="actions.checkoutBranch(ref)"
              >
                <input
                  type="checkbox"
                  [checked]="!refs.isHidden(ref)"
                  (change)="refs.toggle(ref)"
                  [attr.aria-label]="'Show ' + ref.shortName + ' in the graph'"
                />
                <span class="name" [attr.title]="titleFor(ref)">{{ shortRemote(ref) }}</span>
              </div>
            }
          } @empty {
            <p class="none">No remote branch matches.</p>
          }
        }
      </section>

      <section>
        <header>
          <button type="button" class="toggle" (click)="toggleSection('tags')">
            <span class="chevron" [class.open]="isOpen('tags')">▸</span>
            <h2>Tags</h2>
            <span class="count">{{ tags().length }}</span>
          </button>
        </header>
        @if (isOpen('tags')) {
          @for (ref of tags(); track ref.fullName) {
            <div class="row tag" (contextmenu)="tagMenu(ref, $event)">
              <span class="glyph" aria-hidden="true">⌂</span>
              <span class="name" [attr.title]="titleFor(ref)">{{ ref.shortName }}</span>
            </div>
          } @empty {
            <p class="none">No tag matches.</p>
          }
        }
      </section>

      <section>
        <header>
          <button type="button" class="toggle" (click)="toggleSection('stashes')">
            <span class="chevron" [class.open]="isOpen('stashes')">▸</span>
            <h2>Stashes</h2>
            <span class="count">{{ refs.stashes().length }}</span>
          </button>
        </header>
        @if (isOpen('stashes')) {
          @for (stash of refs.stashes(); track stash.oid) {
            <div class="row stash" (contextmenu)="stashMenu(stash, $event)">
              <span class="glyph" aria-hidden="true">≡</span>
              <span class="name" [attr.title]="stash.refName">{{ stash.message }}</span>
            </div>
          } @empty {
            <p class="none">Nothing stashed.</p>
          }
        }
      </section>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--bg-1);
      border-right: 1px solid var(--border);
      user-select: none;
    }

    .filter {
      display: flex;
      gap: var(--space-2);
      align-items: center;
      padding: var(--space-2);
      flex: 0 0 auto;
      border-bottom: 1px solid var(--border);
    }

    input[type='search'] {
      flex: 1 1 auto;
      min-width: 0;
      background: var(--bg-0);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      color: var(--fg-0);
      font: inherit;
      font-size: var(--text-sm);
      padding: 3px var(--space-2);
    }

    input[type='search']:focus {
      outline: none;
      border-color: var(--accent);
    }

    .reset {
      flex: 0 0 auto;
      background: var(--bg-3);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      color: var(--fg-1);
      font-size: var(--text-xs);
      padding: 3px 6px;
      cursor: pointer;
    }

    .reset:hover {
      color: var(--fg-0);
      background: var(--bg-hover);
    }

    .scroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
    }

    header {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding-left: var(--space-2);
      background: var(--bg-2);
      border-block: 1px solid var(--border);
    }

    .bulk {
      flex: 0 0 auto;
      margin: 0;
      accent-color: var(--accent);
      cursor: pointer;
    }

    .bulk:disabled {
      opacity: 0.4;
      cursor: default;
    }

    .toggle {
      width: 100%;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      height: 24px;
      padding-inline: var(--space-2);
      background: none;
      border: none;
      color: inherit;
      cursor: default;
    }

    .toggle:hover {
      background: var(--bg-3);
    }

    .chevron {
      color: var(--fg-2);
      font-size: 10px;
      transition: transform 120ms ease;
    }

    .chevron.open {
      transform: rotate(90deg);
    }

    h2 {
      margin: 0;
      font-size: var(--text-xs);
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--fg-1);
    }

    .count {
      margin-left: auto;
      font-size: var(--text-xs);
      color: var(--fg-2);
      font-variant-numeric: tabular-nums;
    }

    .row {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      height: 24px;
      padding-inline: var(--space-2);
      font-size: var(--text-md);
      color: var(--fg-1);
      min-width: 0;
    }

    .row:hover {
      background: var(--bg-hover);
    }

    .row.current .name {
      color: var(--accent);
      font-weight: 600;
    }

    .row.hidden .name {
      color: var(--fg-2);
      text-decoration: line-through;
      text-decoration-color: var(--border-strong);
    }

    .row.remote,
    .row.tag,
    .row.stash {
      padding-left: var(--space-4);
    }

    input[type='checkbox'] {
      flex: 0 0 auto;
      accent-color: var(--accent);
      margin: 0;
      cursor: pointer;
    }

    .glyph {
      flex: 0 0 auto;
      width: 13px;
      text-align: center;
      color: var(--fg-2);
      font-size: var(--text-sm);
    }

    .name {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      cursor: default;
    }

    .track {
      flex: 0 0 auto;
      display: inline-flex;
      gap: var(--space-1);
      font-size: var(--text-xs);
      font-variant-numeric: tabular-nums;
    }

    .ahead {
      color: var(--ok);
    }

    .behind {
      color: var(--warn);
    }

    .gone {
      color: var(--danger);
    }

    .group {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      margin: 0;
      padding: var(--space-1) var(--space-2) 0;
      font-size: var(--text-xs);
      color: var(--fg-2);
    }

    .none {
      margin: 0;
      padding: var(--space-2);
      font-size: var(--text-sm);
      color: var(--fg-2);
    }
  `,
})
export class RefsSidebar {
  protected readonly refs = inject(RefsStore);
  protected readonly actions = inject(GitActions);
  private readonly repos = inject(RepoStore);
  private readonly menu = inject(ContextMenuService);

  protected readonly query = signal('');
  private readonly collapsed = signal<ReadonlySet<Section>>(new Set(['tags']));

  private readonly needle = computed(() => this.query().trim().toLowerCase());

  protected readonly localBranches = computed(() =>
    this.refs.localBranches().filter((r) => this.matches(r)),
  );

  protected readonly remoteGroups = computed(() =>
    this.refs
      .remoteBranches()
      .map((group) => ({
        remote: group.remote,
        branches: group.branches.filter((r) => this.matches(r)),
      }))
      .filter((group) => group.branches.length > 0),
  );

  protected readonly remoteCount = computed(() =>
    this.remoteGroups().reduce((total, group) => total + group.branches.length, 0),
  );

  protected readonly tags = computed(() => this.refs.tags().filter((r) => this.matches(r)));

  /** Every remote branch currently listed, flattened across its groups. */
  protected readonly allRemoteBranches = computed(() =>
    this.remoteGroups().flatMap((group) => group.branches),
  );

  protected readonly localState = computed(() => this.refs.groupState(this.localBranches()));
  protected readonly remotesState = computed(() =>
    this.refs.groupState(this.allRemoteBranches()),
  );

  /**
   * A partially ticked section ticks fully, which is the less destructive of
   * the two readings: it reveals rather than hides.
   */
  protected toggleAll(refs: readonly Ref[], state: 'all' | 'none' | 'some'): void {
    this.refs.setGroupHidden(refs, state === 'all');
  }

  protected bulkTitle(state: 'all' | 'none' | 'some'): string {
    return state === 'all' ? 'Hide all of these' : 'Show all of these';
  }

  protected isOpen(section: Section): boolean {
    return !this.collapsed().has(section);
  }

  protected toggleSection(section: Section): void {
    this.collapsed.update((current) => {
      const next = new Set(current);
      if (!next.delete(section)) next.add(section);
      return next;
    });
  }

  /** Remote branches are listed under their remote, so drop the prefix. */
  protected shortRemote(ref: Ref): string {
    const remote = ref.remote;
    return remote && ref.shortName.startsWith(`${remote}/`)
      ? ref.shortName.slice(remote.length + 1)
      : ref.shortName;
  }

  protected titleFor(ref: Ref): string {
    const lines = [ref.fullName];
    if (ref.subject) lines.push(ref.subject);
    if (ref.worktreePath) lines.push(`Checked out in ${ref.worktreePath}`);
    lines.push('Double-click to check out, right-click for actions');
    return lines.join('\n');
  }

  protected branchMenu(ref: Ref, event: MouseEvent): void {
    const remote = ref.kind === 'remoteBranch';
    const current = this.repos.headLabel();
    const remoteBranches = this.refs.refs().filter((r) => r.kind === 'remoteBranch');

    this.menu.show(event, [
      {
        label: ref.isHead ? 'Already checked out' : `Check out ${ref.shortName}`,
        disabled: ref.isHead,
        run: () => this.actions.checkoutBranch(ref),
      },
      { label: 'Show only this branch', run: () => this.refs.showOnly(ref) },
      { separator: true, label: '' },
      {
        label: `Merge into ${current ?? 'HEAD'}`,
        disabled: ref.isHead || !current,
        run: () => this.actions.merge(ref.shortName),
      },
      {
        label: `Rebase ${current ?? 'HEAD'} onto this`,
        disabled: ref.isHead || !current,
        run: () => this.actions.rebase(null, ref.shortName),
      },
      {
        label: 'Create a branch here',
        run: () => this.actions.createBranch(ref.shortName, ref.shortName),
      },
      { label: 'Create a tag here', run: () => this.actions.createTag(ref.oid, ref.shortName) },
      {
        label: `Reset ${current ?? 'HEAD'} to this`,
        disabled: !current,
        destructive: true,
        run: () => this.actions.reset(ref.oid, ref.shortName),
      },
      { separator: true, label: '' },
      !remote && { label: 'Rename…', run: () => this.actions.renameBranch(ref) },
      !remote && {
        label: 'Set upstream…',
        run: () => this.actions.setUpstream(ref, remoteBranches),
      },
      !remote && {
        label: 'Delete…',
        disabled: ref.isHead,
        destructive: true,
        run: () => this.actions.deleteBranch(ref),
      },
      remote && {
        label: 'Delete on the remote…',
        destructive: true,
        run: () => this.actions.deleteRemoteBranch(ref),
      },
    ]);
  }

  protected tagMenu(ref: Ref, event: MouseEvent): void {
    this.menu.show(event, [
      {
        label: 'Check out this tag',
        run: () => this.actions.checkoutCommit(ref.peeledOid ?? ref.oid),
      },
      {
        label: 'Create a branch here',
        run: () => this.actions.createBranch(ref.shortName, ref.shortName),
      },
      { separator: true, label: '' },
      { label: 'Delete tag…', destructive: true, run: () => this.actions.deleteTag(ref) },
    ]);
  }

  protected stashMenu(stash: StashEntry, event: MouseEvent): void {
    this.menu.show(event, [
      { label: 'Apply, keeping the stash', run: () => this.actions.applyStash(stash, false) },
      { label: 'Pop', run: () => this.actions.applyStash(stash, true) },
      { separator: true, label: '' },
      { label: 'Drop…', destructive: true, run: () => this.actions.dropStash(stash) },
    ]);
  }

  private matches(ref: Ref): boolean {
    const needle = this.needle();
    return needle === '' || ref.shortName.toLowerCase().includes(needle);
  }
}
