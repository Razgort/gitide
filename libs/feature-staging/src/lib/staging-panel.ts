import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { StatusEntry } from '@gitide/ipc';
import { EmptyState } from '@gitide/ui';
import { FileRow } from './file-row';
import { StatusStore } from './status-store';

type Section = 'conflicted' | 'unstaged' | 'staged';

/**
 * The working-tree panel: conflicts, unstaged and staged changes.
 *
 * Read-only for now. Staging actions arrive with the commands that back them,
 * so the panel never offers a button that cannot work yet.
 */
@Component({
  selector: 'gi-staging-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FileRow, EmptyState],
  template: `
    @if (status.isClean()) {
      <gi-empty-state
        title="Working tree clean"
        hint="Nothing has changed since the last commit."
      />
    } @else {
      @if (status.conflicted().length > 0) {
        <section>
          <header (click)="toggle('conflicted')">
            <span class="chevron" [class.open]="isOpen('conflicted')">▸</span>
            <h2>Conflicted</h2>
            <span class="count">{{ status.conflicted().length }}</span>
          </header>
          @if (isOpen('conflicted')) {
            <div class="list" role="listbox" aria-label="Conflicted files">
              @for (entry of status.conflicted(); track entry.path) {
                <gi-file-row
                  [entry]="entry"
                  side="conflicted"
                  [selected]="isSelected(entry)"
                  (activate)="select($event)"
                />
              }
            </div>
          }
        </section>
      }

      <section>
        <header (click)="toggle('unstaged')">
          <span class="chevron" [class.open]="isOpen('unstaged')">▸</span>
          <h2>Unstaged</h2>
          <span class="count">{{ status.unstaged().length }}</span>
        </header>
        @if (isOpen('unstaged')) {
          <div class="list" role="listbox" aria-label="Unstaged files">
            @for (entry of status.unstaged(); track entry.path) {
              <gi-file-row
                [entry]="entry"
                side="unstaged"
                [selected]="isSelected(entry)"
                (activate)="select($event)"
              />
            } @empty {
              <p class="none">No unstaged changes.</p>
            }
          </div>
        }
      </section>

      <section>
        <header (click)="toggle('staged')">
          <span class="chevron" [class.open]="isOpen('staged')">▸</span>
          <h2>Staged</h2>
          <span class="count">{{ status.staged().length }}</span>
        </header>
        @if (isOpen('staged')) {
          <div class="list" role="listbox" aria-label="Staged files">
            @for (entry of status.staged(); track entry.path) {
              <gi-file-row
                [entry]="entry"
                side="staged"
                [selected]="isSelected(entry)"
                (activate)="select($event)"
              />
            } @empty {
              <p class="none">Nothing staged yet.</p>
            }
          </div>
        }
      </section>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      overflow-y: auto;
      background: var(--bg-1);
    }

    section {
      display: flex;
      flex-direction: column;
      flex: 0 0 auto;
    }

    header {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      height: 26px;
      padding-inline: var(--space-2);
      background: var(--bg-2);
      border-block: 1px solid var(--border);
      cursor: default;
      user-select: none;
      position: sticky;
      top: 0;
      z-index: 1;
    }

    header:hover {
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

  private readonly collapsed = signal<ReadonlySet<Section>>(new Set());
  private readonly selectedPath = signal<string | null>(null);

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

  protected isSelected(entry: StatusEntry): boolean {
    return this.selectedPath() === entry.path;
  }

  protected select(entry: StatusEntry): void {
    this.selectedPath.set(entry.path);
  }
}
