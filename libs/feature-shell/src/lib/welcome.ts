import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { open } from '@tauri-apps/plugin-dialog';
import { isTauri } from '@gitide/ipc';
import { RepoStore } from '@gitide/state';
import { ToastService } from '@gitide/ui';

/** The landing screen: open a repository, or pick a recent one. */
@Component({
  selector: 'gi-welcome',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(dragover)': 'onDragOver($event)',
    '(dragleave)': 'dragging.set(false)',
    '(drop)': 'onDrop($event)',
    '[class.dragging]': 'dragging()',
  },
  template: `
    <div class="card">
      <h1>GitIDE</h1>
      <p class="tagline">A visual client for everyday Git.</p>

      <button type="button" class="primary" [disabled]="repos.opening()" (click)="browse()">
        {{ repos.opening() ? 'Opening…' : 'Open a repository' }}
      </button>
      <p class="hint">Or drop a project folder anywhere on this window.</p>

      @if (repos.error(); as error) {
        <p class="error" role="alert">{{ error.message }}</p>
      }

      @if (repos.recent().length > 0) {
        <section class="recent">
          <h2>Recent</h2>
          <ul>
            @for (repo of repos.recent(); track repo.path) {
              <li>
                <button type="button" class="entry" (click)="openPath(repo.path)">
                  <span class="name">{{ repo.name }}</span>
                  <span class="path">{{ repo.path }}</span>
                </button>
                <button
                  type="button"
                  class="forget"
                  aria-label="Remove from recent"
                  (click)="repos.forget(repo.path)"
                >
                  &times;
                </button>
              </li>
            }
          </ul>
        </section>
      }
    </div>
  `,
  styles: `
    :host {
      display: grid;
      place-items: center;
      height: 100%;
      background: var(--bg-0);
      padding: var(--space-5);
    }

    :host(.dragging) {
      outline: 2px dashed var(--accent);
      outline-offset: -8px;
    }

    .card {
      width: min(520px, 100%);
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: var(--space-3);
    }

    h1 {
      margin: 0;
      font-size: 28px;
      font-weight: 600;
      color: var(--fg-0);
      text-align: center;
    }

    .tagline {
      margin: 0 0 var(--space-3);
      text-align: center;
      color: var(--fg-2);
      font-size: var(--text-md);
    }

    .primary {
      padding: var(--space-3);
      border: none;
      border-radius: var(--radius-md);
      background: var(--accent);
      color: var(--accent-fg);
      font-size: var(--text-lg);
      font-weight: 600;
      cursor: pointer;
    }

    .primary:hover:not(:disabled) {
      filter: brightness(1.08);
    }

    .primary:disabled {
      opacity: 0.6;
      cursor: default;
    }

    .hint {
      margin: 0;
      text-align: center;
      font-size: var(--text-sm);
      color: var(--fg-2);
    }

    .error {
      margin: 0;
      padding: var(--space-2) var(--space-3);
      border-radius: var(--radius-sm);
      background: color-mix(in srgb, var(--danger) 15%, transparent);
      color: var(--danger);
      font-size: var(--text-sm);
    }

    .recent {
      margin-top: var(--space-4);
      border-top: 1px solid var(--border);
      padding-top: var(--space-3);
    }

    .recent h2 {
      margin: 0 0 var(--space-2);
      font-size: var(--text-xs);
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--fg-2);
    }

    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      max-height: 280px;
      overflow-y: auto;
    }

    li {
      display: flex;
      align-items: center;
    }

    li:hover {
      background: var(--bg-2);
      border-radius: var(--radius-sm);
    }

    .entry {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 1px;
      padding: var(--space-2) var(--space-3);
      background: none;
      border: none;
      cursor: pointer;
      text-align: left;
    }

    .name {
      color: var(--fg-0);
      font-size: var(--text-md);
    }

    .path {
      color: var(--fg-2);
      font-size: var(--text-xs);
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .forget {
      flex: 0 0 auto;
      background: none;
      border: none;
      color: var(--fg-2);
      cursor: pointer;
      font-size: 16px;
      padding: var(--space-1) var(--space-2);
      opacity: 0;
    }

    li:hover .forget {
      opacity: 1;
    }

    .forget:hover {
      color: var(--fg-0);
    }
  `,
})
export class Welcome {
  protected readonly repos = inject(RepoStore);
  private readonly toasts = inject(ToastService);
  protected readonly dragging = signal(false);

  protected async browse(): Promise<void> {
    if (!isTauri()) {
      // In a browser there is no folder picker, so open the demo repository.
      await this.openPath('C:/demo/sample-project');
      return;
    }
    try {
      const picked = await open({ directory: true, multiple: false, title: 'Open repository' });
      if (typeof picked === 'string') await this.openPath(picked);
    } catch (error) {
      this.toasts.error(error, 'The folder picker could not be opened.');
    }
  }

  protected async openPath(path: string): Promise<void> {
    const info = await this.repos.open(path);
    if (!info) {
      const error = this.repos.error();
      if (error) this.toasts.error(error);
    }
  }

  protected onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(true);
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    // Tauri delivers dropped folders through its own webview event rather
    // than the DOM one, which the shell wires up; this only covers browsers.
    const file = event.dataTransfer?.files?.[0];
    if (file) void this.openPath(file.name);
  }
}
