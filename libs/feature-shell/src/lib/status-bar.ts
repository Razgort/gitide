import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { StatusStore } from '@gitide/feature-staging';
import { RefreshCoordinator, RepoStore } from '@gitide/state';

/** A one-line summary of the repository, plus refresh and operation state. */
@Component({
  selector: 'gi-status-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="item">{{ summary() }}</span>

    @if (status.operation(); as operation) {
      <span class="item operation">{{ operationLabel() }}</span>
    }

    <span class="spacer"></span>

    @if (status.stashCount() > 0) {
      <span class="item">{{ status.stashCount() }} stash(es)</span>
    }
    @if (coordinator.refreshing() || status.loading()) {
      <span class="item refreshing">Refreshing…</span>
    }
    @if (git(); as info) {
      <span class="item git" [attr.title]="info.path">git {{ info.version }}</span>
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: var(--space-4);
      height: var(--statusbar-height);
      flex: 0 0 auto;
      padding-inline: var(--space-3);
      background: var(--bg-2);
      border-top: 1px solid var(--border);
      font-size: var(--text-xs);
      color: var(--fg-2);
      user-select: none;
    }

    .spacer {
      flex: 1 1 auto;
    }

    .operation {
      color: var(--warn);
      font-weight: 600;
    }

    .refreshing {
      color: var(--accent);
    }

    .git {
      font-family: var(--font-mono);
    }
  `,
})
export class StatusBar {
  protected readonly status = inject(StatusStore);
  protected readonly coordinator = inject(RefreshCoordinator);
  private readonly repos = inject(RepoStore);

  protected readonly git = this.repos.git;

  protected readonly summary = computed(() => {
    if (this.status.isClean()) return 'Working tree clean';
    const parts: string[] = [];
    const conflicted = this.status.conflicted().length;
    const staged = this.status.staged().length;
    const unstaged = this.status.unstaged().length;
    if (conflicted > 0) parts.push(`${conflicted} conflicted`);
    if (staged > 0) parts.push(`${staged} staged`);
    if (unstaged > 0) parts.push(`${unstaged} unstaged`);
    return parts.join(' · ');
  });

  protected readonly operationLabel = computed(() => {
    const operation = this.status.operation();
    if (!operation) return '';
    switch (operation.kind) {
      case 'rebase':
        return operation.total > 0
          ? `Rebase in progress — step ${operation.current} of ${operation.total}`
          : 'Rebase in progress';
      case 'merge':
        return 'Merge in progress';
      case 'cherryPick':
        return 'Cherry-pick in progress';
      case 'revert':
        return 'Revert in progress';
      case 'bisect':
        return 'Bisect in progress';
    }
  });
}
