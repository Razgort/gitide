import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import type { StatusEntry } from '@gitide/ipc';
import { ConfirmService, EmptyState } from '@gitide/ui';
import { CommitForm } from './commit-form';
import { FileRow } from './file-row';
import { StatusStore } from './status-store';

type Section = 'conflicted' | 'unstaged' | 'staged';

/** A file the user picked, and which side of it to show. */
export interface FileSelection {
  readonly entry: StatusEntry;
  readonly staged: boolean;
}

/** The working-tree panel: conflicts, unstaged and staged changes. */
@Component({
  selector: 'gi-staging-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FileRow, CommitForm, EmptyState],
  template: `
    <div class="lists">
      @if (status.isClean()) {
        <gi-empty-state
          title="Working tree clean"
          hint="Nothing has changed since the last commit."
        />
      } @else {
        @if (status.conflicted().length > 0) {
          <section>
            <header>
              <button type="button" class="toggle" (click)="toggle('conflicted')">
                <span class="chevron" [class.open]="isOpen('conflicted')">▸</span>
                <h2>Conflicted</h2>
                <span class="count">{{ status.conflicted().length }}</span>
              </button>
            </header>
            @if (isOpen('conflicted')) {
              <div class="list" role="listbox" aria-label="Conflicted files">
                @for (entry of status.conflicted(); track entry.path) {
                  <gi-file-row
                    [entry]="entry"
                    side="conflicted"
                    [selected]="isSelected(entry, false)"
                    [busy]="isBusy(entry)"
                    (activate)="select(entry, false)"
                  />
                }
              </div>
            }
          </section>
        }

        <section>
          <header>
            <button type="button" class="toggle" (click)="toggle('unstaged')">
              <span class="chevron" [class.open]="isOpen('unstaged')">▸</span>
              <h2>Unstaged</h2>
              <span class="count">{{ status.unstaged().length }}</span>
            </button>
            @if (status.unstaged().length > 0) {
              <button type="button" class="action" (click)="discardAll()">Discard all</button>
              <button type="button" class="action" (click)="status.stageAll()">Stage all</button>
            }
          </header>
          @if (isOpen('unstaged')) {
            <div class="list" role="listbox" aria-label="Unstaged files">
              @for (entry of status.unstaged(); track entry.path) {
                <gi-file-row
                  [entry]="entry"
                  side="unstaged"
                  [selected]="isSelected(entry, false)"
                  [busy]="isBusy(entry)"
                  (activate)="select(entry, false)"
                  (primaryAction)="status.stage([entry.path])"
                  (discardAction)="discardOne(entry)"
                />
              } @empty {
                <p class="none">No unstaged changes.</p>
              }
            </div>
          }
        </section>

        <section>
          <header>
            <button type="button" class="toggle" (click)="toggle('staged')">
              <span class="chevron" [class.open]="isOpen('staged')">▸</span>
              <h2>Staged</h2>
              <span class="count">{{ status.staged().length }}</span>
            </button>
            @if (status.staged().length > 0) {
              <button type="button" class="action" (click)="status.unstageAll()">
                Unstage all
              </button>
            }
          </header>
          @if (isOpen('staged')) {
            <div class="list" role="listbox" aria-label="Staged files">
              @for (entry of status.staged(); track entry.path) {
                <gi-file-row
                  [entry]="entry"
                  side="staged"
                  [selected]="isSelected(entry, true)"
                  [busy]="isBusy(entry)"
                  (activate)="select(entry, true)"
                  (primaryAction)="status.unstage([entry.path])"
                />
              } @empty {
                <p class="none">Nothing staged yet.</p>
              }
            </div>
          }
        </section>
      }
    </div>

    <gi-commit-form />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--bg-1);
    }

    .lists {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
    }

    section {
      display: flex;
      flex-direction: column;
    }

    header {
      display: flex;
      align-items: center;
      gap: var(--space-1);
      height: 26px;
      padding-right: var(--space-2);
      background: var(--bg-2);
      border-block: 1px solid var(--border);
      position: sticky;
      top: 0;
      z-index: 1;
    }

    .toggle {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      height: 100%;
      padding-inline: var(--space-2);
      background: none;
      border: none;
      color: inherit;
      cursor: default;
      user-select: none;
    }

    .toggle:hover {
      background: var(--bg-3);
    }

    .chevron {
      color: var(--fg-2);
      font-size: 10px;
      transition: transform 120ms ease;
    }

    .chevron.open {
      transform: rotate(90deg);
    }

    h2 {
      margin: 0;
      font-size: var(--text-xs);
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--fg-1);
    }

    .count {
      margin-left: auto;
      font-size: var(--text-xs);
      color: var(--fg-2);
      font-variant-numeric: tabular-nums;
    }

    .action {
      flex: 0 0 auto;
      background: none;
      border: none;
      color: var(--fg-2);
      font-size: var(--text-xs);
      cursor: pointer;
      padding: 2px 6px;
      border-radius: var(--radius-sm);
    }

    .action:hover {
      color: var(--fg-0);
      background: var(--bg-hover);
    }

    .none {
      margin: 0;
      padding: var(--space-2) var(--space-3);
      font-size: var(--text-sm);
      color: var(--fg-2);
    }
  `,
})
export class StagingPanel {
  protected readonly status = inject(StatusStore);
  private readonly confirm = inject(ConfirmService);

  /** A file was picked; the shell opens its diff in the centre pane. */
  readonly fileSelected = output<FileSelection>();

  private readonly collapsed = signal<ReadonlySet<Section>>(new Set());
  private readonly selected = signal<FileSelection | null>(null);

  protected isOpen(section: Section): boolean {
    return !this.collapsed().has(section);
  }

  protected toggle(section: Section): void {
    this.collapsed.update((current) => {
      const next = new Set(current);
      if (!next.delete(section)) next.add(section);
      return next;
    });
  }

  protected isSelected(entry: StatusEntry, staged: boolean): boolean {
    const current = this.selected();
    return current?.entry.path === entry.path && current.staged === staged;
  }

  protected isBusy(entry: StatusEntry): boolean {
    return this.status.pending().has(entry.path);
  }

  protected select(entry: StatusEntry, staged: boolean): void {
    const selection = { entry, staged };
    this.selected.set(selection);
    this.fileSelected.emit(selection);
  }

  protected async discardOne(entry: StatusEntry): Promise<void> {
    const untracked = entry.worktreeStatus === 'untracked';
    const confirmed = await this.confirm.ask({
      title: untracked ? 'Delete this file?' : 'Discard these changes?',
      message: untracked
        ? `${entry.path} is not tracked by Git. Discarding deletes it from disk, and it cannot be recovered.`
        : `The changes to ${entry.path} will be lost. This cannot be undone.`,
      confirmLabel: untracked ? 'Delete file' : 'Discard',
      destructive: true,
    });
    if (confirmed) await this.status.discard([entry]);
  }

  protected async discardAll(): Promise<void> {
    const entries = this.status.unstaged();
    if (entries.length === 0) return;

    const untracked = entries.filter((e) => e.worktreeStatus === 'untracked');
    const confirmed = await this.confirm.ask({
      title: 'Discard all unstaged changes?',
      message:
        untracked.length > 0
          ? `${entries.length} file(s) will be reverted, including ${untracked.length} untracked file(s) that will be deleted from disk. This cannot be undone.`
          : `${entries.length} file(s) will be reverted. This cannot be undone.`,
      detail: entries.map((e) => e.path).join('\n'),
      confirmLabel: 'Discard all',
      destructive: true,
    });
    if (confirmed) await this.status.discard(entries);
  }
}
