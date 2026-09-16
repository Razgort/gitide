import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ToastService } from './toast-service';

/** Renders the toast stack. Mounted once, at the app shell. */
@Component({
  selector: 'gi-toast-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (toast of toasts.toasts(); track toast.id) {
      <div class="toast" [attr.data-tone]="toast.tone" role="status">
        <div class="body">
          <p class="message">{{ toast.message }}</p>
          @if (toast.detail; as detail) {
            <details>
              <summary>Details</summary>
              <pre>{{ detail }}</pre>
            </details>
          }
        </div>
        <button type="button" class="close" aria-label="Dismiss" (click)="toasts.dismiss(toast.id)">
          &times;
        </button>
      </div>
    }
  `,
  styles: `
    :host {
      position: fixed;
      right: var(--space-4);
      bottom: calc(var(--statusbar-height) + var(--space-4));
      z-index: 50;
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      max-width: min(440px, calc(100vw - 2 * var(--space-4)));
      pointer-events: none;
    }

    .toast {
      pointer-events: auto;
      display: flex;
      align-items: flex-start;
      gap: var(--space-2);
      padding: var(--space-3);
      border-radius: var(--radius-md);
      background: var(--bg-3);
      border: 1px solid var(--border-strong);
      border-left: 3px solid var(--fg-2);
      box-shadow: var(--shadow-2);
      font-size: var(--text-md);
      color: var(--fg-0);
    }

    .toast[data-tone='success'] {
      border-left-color: var(--ok);
    }
    .toast[data-tone='warning'] {
      border-left-color: var(--warn);
    }
    .toast[data-tone='error'] {
      border-left-color: var(--danger);
    }
    .toast[data-tone='info'] {
      border-left-color: var(--accent);
    }

    .body {
      flex: 1 1 auto;
      min-width: 0;
    }

    .message {
      margin: 0;
      overflow-wrap: anywhere;
    }

    details {
      margin-top: var(--space-2);
      font-size: var(--text-sm);
      color: var(--fg-1);
    }

    summary {
      cursor: pointer;
      user-select: none;
    }

    pre {
      margin: var(--space-2) 0 0;
      padding: var(--space-2);
      max-height: 180px;
      overflow: auto;
      background: var(--bg-1);
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .close {
      flex: 0 0 auto;
      background: none;
      border: none;
      color: var(--fg-2);
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      padding: 0 var(--space-1);
      border-radius: var(--radius-sm);
    }

    .close:hover {
      color: var(--fg-0);
      background: var(--bg-hover);
    }
  `,
})
export class ToastHost {
  protected readonly toasts = inject(ToastService);
}
