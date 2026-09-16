import { ChangeDetectionStrategy, Component, Service, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

/** One field of a prompt. */
export interface PromptField {
  readonly name: string;
  readonly label: string;
  readonly kind?: 'text' | 'textarea' | 'checkbox' | 'select';
  readonly value?: string | boolean;
  readonly placeholder?: string;
  readonly hint?: string;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  /** Rejects a value, returning the reason to show under the field. */
  readonly validate?: (value: string) => string | null;
}

export interface PromptRequest {
  readonly title: string;
  readonly message?: string | null;
  readonly fields: readonly PromptField[];
  readonly confirmLabel?: string;
  readonly destructive?: boolean;
}

export type PromptValues = Record<string, string | boolean>;

interface PendingPrompt extends PromptRequest {
  readonly resolve: (values: PromptValues | null) => void;
}

/**
 * A small form in a dialog, for the many actions that need one or two values:
 * a branch name, a tag message, a merge mode.
 *
 * One generic prompt rather than a dialog component per action: they would all
 * be the same three fields and the same two buttons, and the differences live
 * better as data.
 */
@Service()
export class PromptService {
  private readonly _pending = signal<PendingPrompt | null>(null);
  readonly pending = this._pending.asReadonly();

  ask(request: PromptRequest): Promise<PromptValues | null> {
    this._pending()?.resolve(null);
    return new Promise((resolve) => this._pending.set({ ...request, resolve }));
  }

  answer(values: PromptValues | null): void {
    const pending = this._pending();
    if (!pending) return;
    this._pending.set(null);
    pending.resolve(values);
  }
}

@Component({
  selector: 'gi-prompt-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  host: { '(document:keydown.escape)': 'cancel()' },
  template: `
    @if (request(); as request) {
      <div class="backdrop" (click)="cancel()"></div>
      <form class="dialog" role="dialog" aria-modal="true" (ngSubmit)="submit()">
        <h2>{{ request.title }}</h2>
        @if (request.message) {
          <p class="message">{{ request.message }}</p>
        }

        @for (field of request.fields; track field.name) {
          <label class="field" [class.inline]="field.kind === 'checkbox'">
            @switch (field.kind ?? 'text') {
              @case ('checkbox') {
                <input
                  type="checkbox"
                  [ngModel]="boolValue(field.name)"
                  [ngModelOptions]="{ standalone: true }"
                  (ngModelChange)="set(field.name, $event)"
                />
                <span class="label">{{ field.label }}</span>
              }
              @case ('textarea') {
                <span class="label">{{ field.label }}</span>
                <textarea
                  rows="3"
                  [placeholder]="field.placeholder ?? ''"
                  [ngModel]="textValue(field.name)"
                  [ngModelOptions]="{ standalone: true }"
                  (ngModelChange)="set(field.name, $event)"
                ></textarea>
              }
              @case ('select') {
                <span class="label">{{ field.label }}</span>
                <select
                  [ngModel]="textValue(field.name)"
                  [ngModelOptions]="{ standalone: true }"
                  (ngModelChange)="set(field.name, $event)"
                >
                  @for (option of field.options ?? []; track option.value) {
                    <option [value]="option.value">{{ option.label }}</option>
                  }
                </select>
              }
              @default {
                <span class="label">{{ field.label }}</span>
                <input
                  type="text"
                  [placeholder]="field.placeholder ?? ''"
                  [ngModel]="textValue(field.name)"
                  [ngModelOptions]="{ standalone: true }"
                  (ngModelChange)="set(field.name, $event)"
                />
              }
            }
            @if (errorFor(field); as error) {
              <span class="error">{{ error }}</span>
            } @else if (field.hint) {
              <span class="hint">{{ field.hint }}</span>
            }
          </label>
        }

        <div class="actions">
          <button type="button" class="cancel" (click)="cancel()">Cancel</button>
          <button
            type="submit"
            class="confirm"
            [class.destructive]="request.destructive"
            [disabled]="!valid()"
          >
            {{ request.confirmLabel ?? 'OK' }}
          </button>
        </div>
      </form>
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
      top: 18%;
      left: 50%;
      transform: translateX(-50%);
      width: min(480px, calc(100vw - 48px));
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      padding: var(--space-4);
      border-radius: var(--radius-lg);
      background: var(--bg-2);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-2);
      color: var(--fg-0);
    }

    h2 {
      margin: 0;
      font-size: var(--text-lg);
    }

    .message {
      margin: 0;
      color: var(--fg-1);
      font-size: var(--text-md);
      line-height: 1.5;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      font-size: var(--text-sm);
    }

    .field.inline {
      flex-direction: row;
      align-items: center;
      gap: var(--space-2);
    }

    .label {
      color: var(--fg-1);
    }

    input[type='text'],
    textarea,
    select {
      width: 100%;
      background: var(--bg-0);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      color: var(--fg-0);
      font: inherit;
      font-size: var(--text-md);
      padding: var(--space-2);
    }

    textarea {
      font-family: var(--font-mono);
      resize: vertical;
    }

    input[type='checkbox'] {
      accent-color: var(--accent);
      margin: 0;
    }

    input:focus,
    textarea:focus,
    select:focus {
      outline: none;
      border-color: var(--accent);
    }

    .hint {
      color: var(--fg-2);
      font-size: var(--text-xs);
    }

    .error {
      color: var(--danger);
      font-size: var(--text-xs);
    }

    .actions {
      display: flex;
      justify-content: flex-end;
      gap: var(--space-2);
      margin-top: var(--space-1);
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

    button:hover:not(:disabled) {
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

    .confirm:disabled {
      opacity: 0.5;
      cursor: default;
    }
  `,
})
export class PromptDialog {
  private readonly service = inject(PromptService);
  private readonly values = signal<PromptValues>({});
  private lastRequest: PromptRequest | null = null;

  protected readonly request = computed(() => {
    const pending = this.service.pending();
    // Seed the form the first time this request is seen; reading the signal
    // here keeps it in sync without an effect writing to another signal.
    if (pending && pending !== this.lastRequest) {
      this.lastRequest = pending;
      const seeded: PromptValues = {};
      for (const field of pending.fields) {
        seeded[field.name] = field.value ?? (field.kind === 'checkbox' ? false : '');
      }
      queueMicrotask(() => this.values.set(seeded));
    }
    if (!pending) this.lastRequest = null;
    return pending;
  });

  protected textValue(name: string): string {
    const value = this.values()[name];
    return typeof value === 'string' ? value : '';
  }

  protected boolValue(name: string): boolean {
    return this.values()[name] === true;
  }

  protected set(name: string, value: string | boolean): void {
    this.values.update((current) => ({ ...current, [name]: value }));
  }

  protected errorFor(field: PromptField): string | null {
    if (!field.validate) return null;
    const value = this.textValue(field.name);
    // An untouched field should not shout before the user has typed.
    if (value === '' && field.value === undefined) return null;
    return field.validate(value);
  }

  protected readonly valid = computed(() => {
    const request = this.request();
    if (!request) return false;
    return request.fields.every((field) => {
      if (!field.validate) return true;
      return field.validate(this.textValue(field.name)) === null;
    });
  });

  protected submit(): void {
    if (!this.valid()) return;
    this.service.answer(this.values());
  }

  protected cancel(): void {
    this.service.answer(null);
  }
}
