import { Service, signal } from '@angular/core';
import { GitError } from '@gitide/ipc';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface Toast {
  readonly id: number;
  readonly tone: ToastTone;
  readonly message: string;
  /** Raw git output, shown behind a disclosure so it never dominates. */
  readonly detail: string | null;
}

/** Auto-dismiss delay; errors stay until dismissed. */
const TIMEOUT_MS = 6000;

@Service()
export class ToastService {
  private nextId = 1;
  private readonly _toasts = signal<readonly Toast[]>([]);
  readonly toasts = this._toasts.asReadonly();

  info(message: string): void {
    this.push('info', message, null);
  }

  success(message: string): void {
    this.push('success', message, null);
  }

  warning(message: string, detail: string | null = null): void {
    this.push('warning', message, detail);
  }

  /** Report a failure, keeping the structured detail available. */
  error(error: unknown, fallback = 'Something went wrong.'): void {
    const git = error instanceof GitError ? error : GitError.from(error);
    this.push('error', git.message || fallback, git.detail);
  }

  dismiss(id: number): void {
    this._toasts.update((all) => all.filter((t) => t.id !== id));
  }

  clear(): void {
    this._toasts.set([]);
  }

  private push(tone: ToastTone, message: string, detail: string | null): void {
    const toast: Toast = { id: this.nextId++, tone, message, detail };
    this._toasts.update((all) => [...all, toast]);
    // An error usually needs reading and acting on, so it waits for the user.
    if (tone !== 'error') {
      setTimeout(() => this.dismiss(toast.id), TIMEOUT_MS);
    }
  }
}
