import { ChangeDetectionStrategy, Component, Service, computed, inject, signal } from '@angular/core';

export interface ConfirmRequest {
  readonly title: string;
  readonly message: string;
  /** Extra detail, such as the list of files affected. */
  readonly detail?: string | null;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  /** Marks the action as destructive, which colours the confirm button. */
  readonly destructive?: boolean;
}

interface PendingConfirm extends ConfirmRequest {
  readonly resolve: (confirmed: boolean) => void;
}

/**
 * A single confirmation prompt at a time.
 *
 * Deliberately promise-based: the caller stays a linear piece of code rather
 * than being split across a callback, which matters for actions that need to
 * do several things after the user agrees.
 */
@Service()
export class ConfirmService {
  private readonly _pending = signal<PendingConfirm | null>(null);
  readonly pending = this._pending.asReadonly();

  ask(request: ConfirmRequest): Promise<boolean> {
    // A second prompt would hide the first; answering it no is safer than
    // silently dropping it.
    this._pending()?.resolve(false);
    return new Promise((resolve) => {
      this._pending.set({ ...request, resolve });
    });
  }

  answer(confirmed: boolean): void {
    const pending = this._pending();
    if (!pending) return;
    this._pending.set(null);
    pending.resolve(confirmed);
  }
}

/** Renders the pending confirmation. Mounted once, at the app shell. */
@Component({
  selector: 'gi-confirm-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'cancel()' },
  template: `
    @if (request(); as request) {
      <div class="backdrop" (click)="cancel()"></div>
      <div
        class="dialog"
        role="alertdialog"
        aria-modal="true"
        [attr.aria-label]="request.title"
      >
        <h2>{{ request.title }}</h2>
        <p class="message">{{ request.message }}</p>
        @if (request.detail) {
          <pre class="detail">{{ request.detail }}</pre>
        }
        <div class="actions">
          <button type="button" class="cancel" (click)="cancel()">
            {{ request.cancelLabel ?? 'Cancel' }}
          </button>
          <button
            type="button"
            class="confirm"
            [class.destructive]="request.destructive"
            (click)="confirm()"
          >
            {{ request.confirmLabel ?? 'Confirm' }}
          </button>
        </div>
      </div>
    }
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 60;
      background: rgb(0 0 0 / 45%);
    }

    .dialog {
      position: fixed;
      z-index: 61;
      top: 25%;
      left: 50%;
      transform: translateX(-50%);
      width: min(460px, calc(100vw - 48px));
      padding: var(--space-4);
      border-radius: var(--radius-lg);
      background: var(--bg-2);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-2);
      color: var(--fg-0);
    }

    h2 {
      margin: 0 0 var(--space-2);
      font-size: var(--text-lg);
    }

    .message {
      margin: 0;
      color: var(--fg-1);
      font-size: var(--text-md);
      line-height: 1.5;
    }

    .detail {
      margin: var(--space-3) 0 0;
      padding: var(--space-2);
      max-height: 160px;
      overflow: auto;
      background: var(--bg-1);
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      color: var(--fg-1);
      white-space: pre-wrap;
    }

    .actions {
      display: flex;
      justify-content: flex-end;
      gap: var(--space-2);
      margin-top: var(--space-4);
    }

    button {
      padding: var(--space-2) var(--space-4);
      border-radius: var(--radius-sm);
      font-size: var(--text-md);
      cursor: pointer;
      border: 1px solid var(--border-strong);
      background: var(--bg-3);
      color: var(--fg-1);
    }

    button:hover {
      background: var(--bg-hover);
      color: var(--fg-0);
    }

    .confirm {
      border-color: transparent;
      background: var(--accent);
      color: var(--accent-fg);
      font-weight: 600;
    }

    .confirm.destructive {
      background: var(--danger);
      color: #fff;
    }
  `,
})
export class ConfirmDialog {
  private readonly service = inject(ConfirmService);
  protected readonly request = computed(() => this.service.pending());

  protected confirm(): void {
    this.service.answer(true);
  }

  protected cancel(): void {
    this.service.answer(false);
  }
}
