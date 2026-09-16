import { ScrollingModule, type CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
  viewChild,
} from '@angular/core';
import type { RefDecoration } from '@gitide/ipc';
import { EmptyState } from '@gitide/ui';
import { DropRef } from './dnd/drop-ref';
import { GraphRow } from './graph-row';
import type { LaidOutRow } from './layout/graph-types';
import { ROW_HEIGHT } from './layout/geometry';
import type { DropTarget } from './dnd/drag-refs';
import { LogStore, PREFETCH_ROWS } from './log-store';

/**
 * The commit list.
 *
 * Virtualised, so the number of rows in the DOM is bounded by the viewport
 * rather than by the size of the history. A hundred-thousand-commit repository
 * costs the same as a ten-commit one.
 */
@Component({
  selector: 'gi-commit-graph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScrollingModule, DropRef, GraphRow, EmptyState],
  template: `
    @if (log.error(); as error) {
      <gi-empty-state title="The history could not be read" [hint]="error.message" />
    } @else if (rows().length === 0) {
      <gi-empty-state
        [title]="log.loading() ? 'Reading history…' : 'No commits yet'"
        [hint]="log.loading() ? null : 'This repository has no commits on any branch.'"
      />
    } @else {
      <header class="columns">
        <span class="graph-col" [style.width.px]="graphHeaderWidth()"></span>
        <span>Message</span>
        <span>Author</span>
        <span>When</span>
        <span class="right">Commit</span>
      </header>

      <cdk-virtual-scroll-viewport
        [itemSize]="rowHeight"
        minBufferPx="600"
        maxBufferPx="1200"
        (scrolledIndexChange)="onScrolledIndexChange($event)"
      >
        <div class="rows" role="listbox" aria-label="Commits">
          <gi-graph-row
            *cdkVirtualFor="let row of rows(); trackBy: trackRow"
            [row]="row"
            [lanes]="log.laneCount()"
            [selected]="isSelected(row)"
            [giDropRef]="dropTarget(row)"
            (activate)="select($event)"
            (menu)="openMenu($event)"
            (refMenu)="refMenu.emit($event)"
          />
        </div>
      </cdk-virtual-scroll-viewport>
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

    .columns {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) 140px 110px 64px;
      align-items: center;
      gap: var(--space-2);
      height: 24px;
      flex: 0 0 auto;
      padding-right: var(--space-3);
      background: var(--bg-2);
      border-bottom: 1px solid var(--border);
      font-size: var(--text-xs);
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--fg-2);
      user-select: none;
    }

    .columns .right {
      text-align: right;
    }

    cdk-virtual-scroll-viewport {
      flex: 1 1 auto;
      min-height: 0;
    }

    .rows {
      display: flex;
      flex-direction: column;
    }
  `,
})
export class CommitGraph {
  /** A row was right-clicked; the shell builds the menu. */
  readonly rowMenu = output<{ row: LaidOutRow; event: MouseEvent }>();
  /** A branch or tag badge was right-clicked. */
  readonly refMenu = output<{ decoration: RefDecoration; event: MouseEvent }>();

  protected readonly log = inject(LogStore);
  protected readonly rowHeight = ROW_HEIGHT;

  private readonly viewport = viewChild<CdkVirtualScrollViewport>('cdkVirtualScrollViewport');

  protected readonly rows = computed(() => this.log.graphRows());
  protected readonly graphHeaderWidth = computed(() => this.log.laneCount() * 14 + 22);

  protected trackRow(_index: number, row: LaidOutRow): string {
    return row.input.id;
  }

  /** Where a branch dropped on this row would land. */
  protected dropTarget(row: LaidOutRow): DropTarget | null {
    // The uncommitted-changes row and stash rows are not somewhere a
    // branch can be put.
    if (row.input.kind !== 'commit') return null;
    return {
      kind: 'commit',
      oid: row.input.id,
      label: row.input.id.slice(0, 7),
    };
  }

  protected isSelected(row: LaidOutRow): boolean {
    return this.log.selectedRowId() === row.input.id;
  }

  protected openMenu(event: { row: LaidOutRow; event: MouseEvent }): void {
    this.select(event.row);
    this.rowMenu.emit(event);
  }

  protected select(row: LaidOutRow): void {
    // Every row is selectable. The store works out what the selection means:
    // only a commit row has a detail pane, and the uncommitted-changes row
    // hands the panel back to staging.
    this.log.select(row.input.id);
  }

  /** Fetch the next page before the user reaches the bottom. */
  protected onScrolledIndexChange(index: number): void {
    const remaining = this.rows().length - index;
    if (remaining <= PREFETCH_ROWS && this.log.hasMore()) {
      void this.log.loadMore();
    }
  }

  /** Bring a commit into view, for search and for "reveal this commit". */
  scrollTo(oid: string): void {
    const index = this.rows().findIndex((row) => row.input.id === oid);
    if (index >= 0) this.viewport()?.scrollToIndex(index, 'smooth');
  }
}
