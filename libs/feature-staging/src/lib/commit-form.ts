import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GitError } from '@gitide/ipc';
import { RepoStore, SettingsStore } from '@gitide/state';
import { ToastService } from '@gitide/ui';
import { StatusStore } from './status-store';

/** Conventional subject length: comfortable, then too long. */
const SUBJECT_IDEAL = 50;
const SUBJECT_MAX = 72;

/** The commit message editor and the commit button. */
@Component({
  selector: 'gi-commit-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <div class="subject-row">
      <input
        type="text"
        class="subject"
        placeholder="Summary"
        [ngModel]="subject()"
        (ngModelChange)="onSubjectChange($event)"
        (keydown.control.enter)="submit()"
        [attr.aria-label]="'Commit summary'"
      />
      <span class="counter" [attr.data-level]="counterLevel()">{{ subject().length }}</span>
    </div>

    <textarea
      class="body"
      rows="3"
      placeholder="Description (optional)"
      [ngModel]="body()"
      (ngModelChange)="onBodyChange($event)"
      (keydown.control.enter)="submit()"
      [attr.aria-label]="'Commit description'"
    ></textarea>

    @if (error(); as message) {
      <pre class="error" role="alert">{{ message }}</pre>
    }

    <div class="actions">
      <label class="amend">
        <input
          type="checkbox"
          [ngModel]="amend()"
          (ngModelChange)="onAmendChange($event)"
        />
        Amend
      </label>
      <button
        type="button"
        class="commit"
        [disabled]="!canSubmit()"
        [attr.title]="disabledReason()"
        (click)="submit()"
      >
        {{ buttonLabel() }}
      </button>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      padding: var(--space-3);
      border-top: 1px solid var(--border);
      background: var(--bg-1);
      flex: 0 0 auto;
    }

    .subject-row {
      display: flex;
      align-items: center;
      gap: var(--space-2);
    }

    input.subject,
    textarea.body {
      width: 100%;
      background: var(--bg-0);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      color: var(--fg-0);
      font-family: inherit;
      font-size: var(--text-md);
      padding: var(--space-2);
      resize: vertical;
    }

    textarea.body {
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      min-height: 54px;
    }

    input.subject:focus,
    textarea.body:focus {
      outline: none;
      border-color: var(--accent);
    }

    .counter {
      flex: 0 0 auto;
      min-width: 3ch;
      text-align: right;
      font-size: var(--text-xs);
      font-variant-numeric: tabular-nums;
      color: var(--fg-2);
    }

    .counter[data-level='warn'] {
      color: var(--warn);
    }

    .counter[data-level='over'] {
      color: var(--danger);
    }

    .error {
      margin: 0;
      padding: var(--space-2);
      max-height: 120px;
      overflow: auto;
      background: color-mix(in srgb, var(--danger) 12%, transparent);
      color: var(--danger);
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      white-space: pre-wrap;
    }

    .actions {
      display: flex;
      align-items: center;
      gap: var(--space-3);
    }

    .amend {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      font-size: var(--text-sm);
      color: var(--fg-1);
      user-select: none;
      cursor: pointer;
    }

    .commit {
      margin-left: auto;
      padding: var(--space-2) var(--space-4);
      border: none;
      border-radius: var(--radius-sm);
      background: var(--accent);
      color: var(--accent-fg);
      font-size: var(--text-md);
      font-weight: 600;
      cursor: pointer;
    }

    .commit:hover:not(:disabled) {
      filter: brightness(1.08);
    }

    .commit:disabled {
      opacity: 0.5;
      cursor: default;
    }
  `,
})
export class CommitForm {
  private readonly status = inject(StatusStore);
  private readonly repos = inject(RepoStore);
  private readonly settings = inject(SettingsStore);
  private readonly toasts = inject(ToastService);

  protected readonly subject = signal('');
  protected readonly body = signal('');
  protected readonly amend = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** The message the amend toggle replaced, restored when it is turned off. */
  private draftBeforeAmend: { subject: string; body: string } | null = null;

  constructor() {
    // Restore the unsent message when the repository changes.
    effect(() => {
      const repoId = this.repos.id();
      const saved = repoId ? this.settings.commitDraft(repoId) : '';
      const [first = '', ...rest] = saved.split('\n');
      this.subject.set(first);
      this.body.set(rest.join('\n').replace(/^\n/, ''));
      this.amend.set(false);
      this.error.set(null);
    });
  }

  protected readonly message = computed(() => {
    const subject = this.subject().trim();
    const body = this.body().trim();
    // A blank line between summary and description is what every git tool
    // expects, and what `%s` and `%b` split on.
    return body ? `${subject}\n\n${body}` : subject;
  });

  protected readonly counterLevel = computed(() => {
    const length = this.subject().length;
    if (length > SUBJECT_MAX) return 'over';
    if (length > SUBJECT_IDEAL) return 'warn';
    return 'ok';
  });

  protected readonly canSubmit = computed(
    () =>
      !this.busy() &&
      this.subject().trim().length > 0 &&
      (this.amend() || this.status.canCommit()),
  );

  protected readonly disabledReason = computed(() => {
    if (this.busy()) return 'Committing…';
    if (this.subject().trim().length === 0) return 'Write a summary first.';
    if (!this.amend() && this.status.conflicted().length > 0) {
      return 'Resolve the conflicts first.';
    }
    if (!this.amend() && this.status.staged().length === 0) {
      return 'Stage something first.';
    }
    return null;
  });

  protected readonly buttonLabel = computed(() => {
    if (this.busy()) return 'Committing…';
    if (this.amend()) return 'Amend commit';
    const count = this.status.staged().length;
    const branch = this.repos.headLabel();
    if (count === 0) return 'Commit';
    const files = count === 1 ? '1 file' : `${count} files`;
    return branch ? `Commit ${files} to ${branch}` : `Commit ${files}`;
  });

  protected onSubjectChange(value: string): void {
    this.subject.set(value);
    this.saveDraft();
  }

  protected onBodyChange(value: string): void {
    this.body.set(value);
    this.saveDraft();
  }

  /** Turning amend on prefills the previous message, off restores the draft. */
  protected async onAmendChange(enabled: boolean): Promise<void> {
    this.amend.set(enabled);
    this.error.set(null);

    if (!enabled) {
      if (this.draftBeforeAmend) {
        this.subject.set(this.draftBeforeAmend.subject);
        this.body.set(this.draftBeforeAmend.body);
        this.draftBeforeAmend = null;
      }
      return;
    }

    this.draftBeforeAmend = { subject: this.subject(), body: this.body() };
    // Only prefill an empty box; overwriting something the user typed would
    // lose work.
    if (this.subject().trim().length > 0) return;

    const previous = await this.status.headMessage();
    if (!previous || !this.amend()) return;
    const [first = '', ...rest] = previous.split('\n');
    this.subject.set(first);
    this.body.set(rest.join('\n').trim());
  }

  protected async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.status.commit(this.message(), this.amend());
      this.subject.set('');
      this.body.set('');
      this.amend.set(false);
      this.draftBeforeAmend = null;
      this.clearDraft();
      this.toasts.success('Commit created.');
    } catch (thrown) {
      const error = GitError.from(thrown);
      // Hook output is the useful part of a rejected commit, so show it in
      // place rather than truncating it into a toast.
      this.error.set(error.detail ?? error.message);
    } finally {
      this.busy.set(false);
    }
  }

  private saveDraft(): void {
    const repoId = this.repos.id();
    if (repoId) this.settings.setCommitDraft(repoId, this.message());
  }

  private clearDraft(): void {
    const repoId = this.repos.id();
    if (repoId) this.settings.setCommitDraft(repoId, '');
  }
}
