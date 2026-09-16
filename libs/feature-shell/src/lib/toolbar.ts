import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RepoStore, SettingsStore } from '@gitide/state';
import { StatusStore } from '@gitide/feature-staging';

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
      @if (status.upstream(); as upstream) {
        <span class="tracking" [attr.title]="'Tracking ' + upstream">
          @if (status.ahead() > 0) {
            <span class="ahead">↑{{ status.ahead() }}</span>
          }
          @if (status.behind() > 0) {
            <span class="behind">↓{{ status.behind() }}</span>
          }
        </span>
      }
    </div>

    <div class="spacer"></div>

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
    }

    button:hover {
      background: var(--bg-hover);
      color: var(--fg-0);
    }
  `,
})
export class Toolbar {
  protected readonly repos = inject(RepoStore);
  protected readonly status = inject(StatusStore);
  protected readonly settings = inject(SettingsStore);
}
