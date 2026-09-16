import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { FileStatus, StatusEntry } from '@gitide/ipc';

/**
 * One file in the staging panel.
 *
 * The directory is dimmed and the filename highlighted, because in a deep tree
 * the last segment is what the eye is looking for.
 */
@Component({
  selector: 'gi-file-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'option',
    tabindex: '0',
    '[attr.aria-selected]': 'selected()',
    '[class.selected]': 'selected()',
    '[class.busy]': 'busy()',
    '(click)': 'activate.emit(entry())',
    '(keydown.enter)': 'activate.emit(entry())',
  },
  template: `
    <span class="badge" [attr.data-status]="badgeStatus()" [attr.title]="statusLabel()">
      {{ badgeLetter() }}
    </span>
    <span class="path" [attr.title]="fullTitle()">
      @if (directory(); as dir) {
        <span class="dir">{{ dir }}</span>
      }
      <span class="name">{{ filename() }}</span>
      @if (renamedFrom(); as from) {
        <span class="from">← {{ from }}</span>
      }
    </span>

    <span class="actions">
      @if (side() === 'unstaged') {
        <button
          type="button"
          title="Discard changes"
          aria-label="Discard changes"
          (click)="onDiscard($event)"
        >
          ⌫
        </button>
      }
      @if (side() !== 'conflicted') {
        <button
          type="button"
          [attr.title]="side() === 'staged' ? 'Unstage' : 'Stage'"
          [attr.aria-label]="side() === 'staged' ? 'Unstage' : 'Stage'"
          (click)="onPrimary($event)"
        >
          {{ side() === 'staged' ? '−' : '+' }}
        </button>
      }
    </span>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      height: var(--row-height);
      padding-inline: var(--space-3);
      font-size: var(--text-md);
      color: var(--fg-1);
      cursor: default;
      user-select: none;
      outline: none;
    }

    :host(:hover) {
      background: var(--bg-hover);
    }

    :host(.selected) {
      background: var(--accent-dim);
      color: var(--fg-0);
    }

    :host(:focus-visible) {
      box-shadow: inset 0 0 0 1px var(--accent);
    }

    .badge {
      flex: 0 0 auto;
      width: 14px;
      text-align: center;
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      font-weight: 600;
      color: var(--st-modified);
    }

    .badge[data-status='added'] {
      color: var(--st-added);
    }
    .badge[data-status='deleted'] {
      color: var(--st-deleted);
    }
    .badge[data-status='renamed'] {
      color: var(--st-renamed);
    }
    .badge[data-status='copied'] {
      color: var(--st-copied);
    }
    .badge[data-status='untracked'] {
      color: var(--st-untracked);
    }
    .badge[data-status='unmerged'] {
      color: var(--st-conflict);
    }
    .badge[data-status='ignored'] {
      color: var(--st-ignored);
    }

    .path {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: baseline;
      gap: 2px;
      white-space: nowrap;
      overflow: hidden;
    }

    /* The directory gives way first, so the filename, which is what the eye
       is looking for, survives as long as there is room for it. */
    .dir {
      flex: 0 100 auto;
      min-width: 0;
      color: var(--fg-2);
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .name {
      flex: 0 1 auto;
      min-width: 0;
      color: inherit;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .from {
      color: var(--fg-2);
      font-size: var(--text-sm);
      flex: 0 0 auto;
      margin-left: var(--space-2);
    }

    .actions {
      flex: 0 0 auto;
      display: flex;
      gap: 2px;
      opacity: 0;
    }

    :host(:hover) .actions,
    :host(:focus-within) .actions {
      opacity: 1;
    }

    :host(.busy) {
      opacity: 0.55;
      pointer-events: none;
    }

    .actions button {
      width: 20px;
      height: 20px;
      display: grid;
      place-items: center;
      background: var(--bg-3);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      color: var(--fg-1);
      font-size: 13px;
      line-height: 1;
      cursor: pointer;
      padding: 0;
    }

    .actions button:hover {
      background: var(--bg-hover);
      color: var(--fg-0);
    }
  `,
})
export class FileRow {
  readonly entry = input.required<StatusEntry>();
  /** Which list this row is rendered in, which picks the status shown. */
  readonly side = input<'staged' | 'unstaged' | 'conflicted'>('unstaged');
  readonly selected = input(false);
  /** A staging action is in flight for this path. */
  readonly busy = input(false);

  readonly activate = output<StatusEntry>();
  /** Stage, or unstage when shown in the staged list. */
  readonly primaryAction = output<StatusEntry>();
  readonly discardAction = output<StatusEntry>();

  /** The row itself opens the diff, so an action button must not do both. */
  protected onPrimary(event: Event): void {
    event.stopPropagation();
    this.primaryAction.emit(this.entry());
  }

  protected onDiscard(event: Event): void {
    event.stopPropagation();
    this.discardAction.emit(this.entry());
  }

  protected readonly badgeStatus = computed<FileStatus>(() => {
    const e = this.entry();
    if (e.conflict !== null) return 'unmerged';
    return this.side() === 'staged' ? e.indexStatus : e.worktreeStatus;
  });

  protected readonly badgeLetter = computed(() => LETTERS[this.badgeStatus()]);

  protected readonly statusLabel = computed(() => {
    const e = this.entry();
    if (e.conflict !== null) return CONFLICT_LABELS[e.conflict];
    return LABELS[this.badgeStatus()];
  });

  private readonly segments = computed(() => {
    const path = this.entry().path;
    const cut = path.lastIndexOf('/');
    return cut === -1
      ? { dir: '', name: path }
      : { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) };
  });

  protected readonly directory = computed(() => this.segments().dir || null);
  protected readonly filename = computed(() => this.segments().name);

  protected readonly renamedFrom = computed(() => {
    const e = this.entry();
    if (!e.origPath) return null;
    const score = e.renameScore === null ? '' : ` ${e.renameScore}%`;
    return `${e.origPath}${score}`;
  });

  protected readonly fullTitle = computed(() => {
    const e = this.entry();
    const base = e.origPath ? `${e.origPath} → ${e.path}` : e.path;
    return `${base} — ${this.statusLabel()}`;
  });
}

const LETTERS: Record<FileStatus, string> = {
  unmodified: '·',
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typeChanged: 'T',
  untracked: '?',
  ignored: '!',
  unmerged: '!',
};

const LABELS: Record<FileStatus, string> = {
  unmodified: 'Unchanged',
  modified: 'Modified',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
  typeChanged: 'Type changed',
  untracked: 'Untracked',
  ignored: 'Ignored',
  unmerged: 'Conflicted',
};

const CONFLICT_LABELS = {
  bothModified: 'Conflict: both modified',
  bothAdded: 'Conflict: both added',
  bothDeleted: 'Conflict: both deleted',
  addedByUs: 'Conflict: added by us',
  addedByThem: 'Conflict: added by them',
  deletedByUs: 'Conflict: deleted by us',
  deletedByThem: 'Conflict: deleted by them',
} as const;
