import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';
import { SettingsStore } from '@gitide/state';
import { EmptyState } from '@gitide/ui';
import { supportsLineStaging } from './codemirror/diff-document';
import type { HunkActionEvent } from './codemirror/diff-decorations';
import { DiffStore } from './diff-store';
import { SplitDiffView } from './split-diff-view';
import { UnifiedDiffEditor } from './unified-diff-editor';

/** The centre pane when a file is open: header, then the diff itself. */
@Component({
  selector: 'gi-diff-viewer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SplitDiffView, UnifiedDiffEditor, EmptyState],
  template: `
    <header>
      <span class="path" [attr.title]="store.selection()?.title">{{ title() }}</span>
      @if (stats(); as counts) {
        <span class="stats">
          <span class="add">+{{ counts.additions }}</span>
          <span class="del">−{{ counts.deletions }}</span>
        </span>
      }
      <span class="spacer"></span>
      <div class="modes" role="group" aria-label="Diff layout">
        <button
          type="button"
          [class.on]="settings.diffMode() === 'unified'"
          [attr.aria-pressed]="settings.diffMode() === 'unified'"
          title="One column, with staging"
          (click)="settings.diffMode.set('unified')"
        >
          Unified
        </button>
        <button
          type="button"
          [class.on]="settings.diffMode() === 'split'"
          [attr.aria-pressed]="settings.diffMode() === 'split'"
          title="Both versions side by side"
          (click)="settings.diffMode.set('split')"
        >
          Split
        </button>
      </div>
      <button type="button" (click)="close.emit()" title="Close (Esc)">Close</button>
    </header>

    @if (store.error(); as error) {
      <gi-empty-state title="This file could not be read" [hint]="error.message" />
    } @else if (store.loading() && !store.diff()) {
      <gi-empty-state title="Reading the diff…" />
    } @else if (store.diff(); as diff) {
      @if (diff.isBinary) {
        <gi-empty-state
          title="Binary file"
          hint="There is no text to compare. Use an external tool to inspect it."
        />
      } @else if (diff.tooLarge) {
        <gi-empty-state title="This file is large" [hint]="tooLargeHint()">
          <button type="button" class="load" (click)="store.loadAnyway()">Load anyway</button>
        </gi-empty-state>
      } @else if (diff.hunks.length === 0) {
        <gi-empty-state title="No content change" [hint]="emptyHint()" />
      } @else {
        @if (!canStageLines()) {
          <p class="notice">
            This file is not valid UTF-8, so it can only be staged as a whole.
          </p>
        }
        @if (store.actionError(); as failed) {
          <p class="notice failed" role="alert">{{ failed.message }}</p>
        }
        @if (settings.diffMode() === 'split') {
          @if (store.sides(); as sides) {
            <gi-split-diff-view [sides]="sides" [path]="diff.path" />
          } @else {
            <gi-empty-state title="Reading both versions…" />
          }
        } @else {
          <gi-unified-diff-editor
            [diff]="diff"
            [side]="store.side()"
            [lineStaging]="canStageLines()"
            [allowDiscard]="store.canDiscardLines()"
            (hunkAction)="hunkAction.emit($event)"
          />
        }
      }
    } @else {
      <gi-empty-state title="No file selected" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--bg-0);
    }

    header {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      height: 30px;
      flex: 0 0 auto;
      padding-inline: var(--space-3);
      background: var(--bg-2);
      border-bottom: 1px solid var(--border);
      font-size: var(--text-md);
      user-select: none;
    }

    .path {
      color: var(--fg-0);
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      direction: rtl;
      text-align: left;
    }

    .stats {
      display: inline-flex;
      gap: var(--space-2);
      font-size: var(--text-sm);
      font-variant-numeric: tabular-nums;
      flex: 0 0 auto;
    }

    .add {
      color: var(--diff-add-fg);
    }

    .del {
      color: var(--diff-del-fg);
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
      font-size: var(--text-sm);
      cursor: pointer;
    }

    button:hover {
      background: var(--bg-hover);
      color: var(--fg-0);
    }

    .notice {
      margin: 0;
      padding: var(--space-2) var(--space-3);
      background: color-mix(in srgb, var(--warn) 12%, transparent);
      color: var(--warn);
      font-size: var(--text-sm);
      flex: 0 0 auto;
    }

    .notice.failed {
      background: color-mix(in srgb, var(--danger) 12%, transparent);
      color: var(--danger);
    }

    /* Staging is a unified-view action: a line there is a diff line with an
       id, while here it is just a line of a file. */
    .modes {
      display: flex;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      overflow: hidden;
    }

    .modes button {
      padding: 1px 8px;
      border: none;
      background: var(--bg-2);
      color: var(--fg-2);
      font-size: var(--text-xs);
      cursor: pointer;
    }

    .modes button:hover {
      background: var(--bg-hover);
      color: var(--fg-0);
    }

    .modes button.on {
      background: var(--accent-dim);
      color: var(--fg-0);
    }

    gi-split-diff-view,
    gi-unified-diff-editor {
      flex: 1 1 auto;
      min-height: 0;
    }
  `,
})
export class DiffViewer {
  protected readonly store = inject(DiffStore);
  protected readonly settings = inject(SettingsStore);

  readonly close = output<void>();
  readonly hunkAction = output<HunkActionEvent>();

  protected readonly title = computed(() => this.store.selection()?.title ?? '');

  protected readonly stats = computed(() => {
    const diff = this.store.diff();
    if (!diff || diff.isBinary || diff.tooLarge) return null;
    return { additions: diff.additions, deletions: diff.deletions };
  });

  protected readonly canStageLines = computed(() => {
    const diff = this.store.diff();
    return diff ? supportsLineStaging(diff) : true;
  });

  protected readonly tooLargeHint = computed(() => {
    const diff = this.store.diff();
    if (!diff) return null;
    const changed = diff.additions + diff.deletions;
    return changed > 0
      ? `${changed.toLocaleString()} changed lines. Rendering it will be slow.`
      : 'Rendering it will be slow.';
  });

  protected readonly emptyHint = computed(() => {
    const diff = this.store.diff();
    if (!diff) return null;
    if (diff.change === 'renamed') return 'The file was renamed, its content is unchanged.';
    if (diff.oldMode !== diff.newMode) return 'Only the file mode changed.';
    return 'There is nothing to show for this file.';
  });
}
