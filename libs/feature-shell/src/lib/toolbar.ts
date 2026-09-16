import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { StatusStore } from '@gitide/feature-staging';
import { GitActions, OperationsStore } from '@gitide/feature-operations';
import { RefsStore } from '@gitide/feature-graph';
import { RepoStore, SettingsStore } from '@gitide/state';
import { ContextMenuService } from '@gitide/ui';

/** Repository identity and the actions that apply to the whole repository. */
@Component({
  selector: 'gi-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="repo">
      <span class="name">{{ repos.name() }}</span>
      <span class="branch" [class.detached]="repos.isDetached()">
        {{ repos.headLabel() }}
      </span>
      @if (status.upstream()) {
        <span class="tracking">
          @if (status.ahead() > 0) {
            <span class="ahead" title="Commits to push">↑{{ status.ahead() }}</span>
          }
          @if (status.behind() > 0) {
            <span class="behind" title="Commits to pull">↓{{ status.behind() }}</span>
          }
        </span>
      }
    </div>

    <div class="actions">
      <button
        type="button"
        [disabled]="operations.busy()"
        [attr.title]="'Fetch every remote'"
        (click)="operations.fetch(null)"
      >
        {{ operations.fetching() ? progressLabel() : 'Fetch' }}
      </button>

      <button
        type="button"
        [disabled]="operations.busy()"
        [class.emphasis]="status.behind() > 0"
        (click)="operations.pull(null)"
      >
        {{ operations.pulling() ? progressLabel() : 'Pull' }}
      </button>

      <button
        type="button"
        [disabled]="operations.busy() || repos.isDetached()"
        [class.emphasis]="status.ahead() > 0"
        (click)="actions.push()"
        (contextmenu)="pushMenu($event)"
      >
        {{ operations.pushing() ? progressLabel() : 'Push' }}
      </button>

      <span class="divider"></span>

      <button type="button" [disabled]="operations.busy()" (click)="actions.createBranch(null)">
        Branch
      </button>
      <button type="button" [disabled]="operations.busy()" (click)="actions.stash()">
        Stash
      </button>
      <button type="button" (click)="branchMenu($event)">Merge…</button>
    </div>

    <span class="spacer"></span>

    @if (running(); as op) {
      <button type="button" class="cancel" (click)="operations.cancel(op.id)">
        Cancel {{ op.kind }}
      </button>
    }

    <button type="button" (click)="settings.toggleTheme()" title="Toggle theme">
      {{ settings.theme() === 'dark' ? 'Light' : 'Dark' }}
    </button>
    <button type="button" (click)="repos.close()" title="Close this repository">Close</button>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      height: var(--toolbar-height);
      flex: 0 0 auto;
      padding-inline: var(--space-3);
      background: var(--bg-2);
      border-bottom: 1px solid var(--border);
      user-select: none;
    }

    .repo {
      display: flex;
      align-items: baseline;
      gap: var(--space-2);
      min-width: 0;
    }

    .name {
      font-size: var(--text-lg);
      font-weight: 600;
      color: var(--fg-0);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .branch {
      font-size: var(--text-md);
      color: var(--accent);
      font-family: var(--font-mono);
      white-space: nowrap;
    }

    .branch.detached {
      color: var(--warn);
    }

    .tracking {
      display: inline-flex;
      gap: var(--space-2);
      font-size: var(--text-sm);
      font-variant-numeric: tabular-nums;
    }

    .ahead {
      color: var(--ok);
    }

    .behind {
      color: var(--warn);
    }

    .actions {
      display: flex;
      align-items: center;
      gap: var(--space-1);
    }

    .divider {
      width: 1px;
      height: 18px;
      background: var(--border);
      margin-inline: var(--space-1);
    }

    .spacer {
      flex: 1 1 auto;
    }

    button {
      padding: var(--space-1) var(--space-3);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      background: var(--bg-3);
      color: var(--fg-1);
      font-size: var(--text-md);
      cursor: pointer;
      white-space: nowrap;
    }

    button:hover:not(:disabled) {
      background: var(--bg-hover);
      color: var(--fg-0);
    }

    button:disabled {
      opacity: 0.5;
      cursor: default;
    }

    button.emphasis {
      border-color: var(--accent);
      color: var(--accent);
    }

    .cancel {
      border-color: color-mix(in srgb, var(--danger) 60%, transparent);
      color: var(--danger);
    }
  `,
})
export class Toolbar {
  protected readonly repos = inject(RepoStore);
  protected readonly status = inject(StatusStore);
  protected readonly settings = inject(SettingsStore);
  protected readonly operations = inject(OperationsStore);
  protected readonly actions = inject(GitActions);
  private readonly refs = inject(RefsStore);
  private readonly menu = inject(ContextMenuService);

  protected readonly running = computed(() => this.operations.running()[0] ?? null);

  /** Percent while a network operation is running, its name otherwise. */
  protected readonly progressLabel = computed(() => {
    const op = this.running();
    if (!op) return '';
    return op.percent === null ? op.phase : `${op.percent}%`;
  });

  protected pushMenu(event: MouseEvent): void {
    const branch = this.repos.headLabel();
    this.menu.show(event, [
      { label: 'Push', disabled: !branch, run: () => this.actions.push() },
      {
        label: 'Force push (with lease)',
        disabled: !branch,
        destructive: true,
        hint: 'Refused if someone else pushed since your last fetch',
        run: () => this.actions.forcePush(),
      },
    ]);
  }

  /** Every branch that can be merged into or rebased onto the current one. */
  protected branchMenu(event: MouseEvent): void {
    const current = this.repos.headLabel();
    const candidates = this.refs
      .refs()
      .filter((r) => r.kind !== 'tag' && r.shortName !== current)
      .slice(0, 30);

    if (candidates.length === 0) {
      this.menu.show(event, [{ label: 'No other branch', disabled: true }]);
      return;
    }

    this.menu.show(event, [
      { label: `Merge into ${current}`, disabled: true },
      ...candidates.map((ref) => ({
        label: ref.shortName,
        run: () => this.actions.merge(ref.shortName),
      })),
      { separator: true, label: '' },
      { label: `Rebase ${current} onto`, disabled: true },
      ...candidates.map((ref) => ({
        label: ref.shortName,
        run: () => this.actions.rebase(null, ref.shortName),
      })),
    ]);
  }
}
