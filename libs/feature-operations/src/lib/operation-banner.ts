import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';
import { StatusStore } from '@gitide/feature-staging';
import { ConfirmService } from '@gitide/ui';
import { OperationsStore } from './operations-store';

/**
 * The banner shown while a merge, rebase, cherry-pick or revert is waiting.
 *
 * It is the only place that says what the repository is in the middle of, so
 * it also owns the three ways out: continue, skip, abort.
 */
@Component({
  selector: 'gi-operation-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[hidden]': '!operation()' },
  template: `
    @if (operation(); as operation) {
      <span class="label">{{ headline() }}</span>

      @if (conflictCount() > 0) {
        <button type="button" class="link" (click)="resolve.emit()">
          Resolve {{ conflictCount() }} file(s)
        </button>
      }

      <span class="spacer"></span>

      <button
        type="button"
        class="primary"
        [disabled]="!canContinue()"
        [attr.title]="continueHint()"
        (click)="operations.continueOperation()"
      >
        Continue
      </button>

      @if (canSkip()) {
        <button type="button" (click)="operations.skipOperation()" title="Skip this commit">
          Skip
        </button>
      }

      <button type="button" class="danger" (click)="abort()">Abort</button>
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      flex: 0 0 auto;
      padding: var(--space-2) var(--space-3);
      background: color-mix(in srgb, var(--warn) 16%, var(--bg-2));
      border-bottom: 1px solid var(--border);
      font-size: var(--text-md);
      color: var(--fg-0);
      user-select: none;
    }

    :host([hidden]) {
      display: none;
    }

    .label {
      font-weight: 600;
    }

    .spacer {
      flex: 1 1 auto;
    }

    .link {
      background: none;
      border: none;
      color: var(--accent);
      text-decoration: underline;
      cursor: pointer;
      font: inherit;
      padding: 0;
    }

    button {
      padding: var(--space-1) var(--space-3);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      background: var(--bg-3);
      color: var(--fg-1);
      font-size: var(--text-sm);
      cursor: pointer;
    }

    button:hover:not(:disabled) {
      background: var(--bg-hover);
      color: var(--fg-0);
    }

    button:disabled {
      opacity: 0.5;
      cursor: default;
    }

    .primary {
      border-color: transparent;
      background: var(--accent);
      color: var(--accent-fg);
      font-weight: 600;
    }

    .danger {
      border-color: color-mix(in srgb, var(--danger) 60%, transparent);
      color: var(--danger);
    }
  `,
})
export class OperationBanner {
  protected readonly operations = inject(OperationsStore);
  private readonly status = inject(StatusStore);
  private readonly confirm = inject(ConfirmService);

  /** The user asked to open the conflict resolver. */
  readonly resolve = output<void>();

  protected readonly operation = computed(() => this.status.operation());
  protected readonly conflictCount = computed(() => this.status.conflicted().length);

  protected readonly headline = computed(() => {
    const operation = this.operation();
    if (!operation) return '';
    switch (operation.kind) {
      case 'rebase': {
        const where =
          operation.total > 0 ? ` — step ${operation.current} of ${operation.total}` : '';
        const what = operation.headName ? ` of ${operation.headName}` : '';
        return `Rebase${what} in progress${where}`;
      }
      case 'merge':
        return `Merging ${operation.theirsLabel} into ${operation.oursLabel}`;
      case 'cherryPick':
        return `Cherry-picking ${operation.oid.slice(0, 7)}`;
      case 'revert':
        return `Reverting ${operation.oid.slice(0, 7)}`;
      case 'bisect':
        return 'Bisecting';
    }
  });

  /** Git refuses to continue while anything is still conflicted. */
  protected readonly canContinue = computed(
    () => this.conflictCount() === 0 && !this.operations.busy(),
  );

  protected readonly continueHint = computed(() =>
    this.conflictCount() > 0 ? 'Resolve every conflict first.' : null,
  );

  protected readonly canSkip = computed(() => {
    const kind = this.operation()?.kind;
    // Only the operations that replay a series of commits have something to
    // skip; a merge is one step.
    return kind === 'rebase' || kind === 'cherryPick' || kind === 'revert';
  });

  protected async abort(): Promise<void> {
    const operation = this.operation();
    if (!operation) return;
    const confirmed = await this.confirm.ask({
      title: `Abort the ${operation.kind}?`,
      message:
        'The repository goes back to where it was before this started. Any conflict resolution done so far is lost.',
      confirmLabel: 'Abort',
      destructive: true,
    });
    if (confirmed) await this.operations.abortOperation();
  }
}
