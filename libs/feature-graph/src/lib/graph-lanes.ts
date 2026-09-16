import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import {
  graphColumnWidth,
  laneColour,
  laneX,
  NODE_RADIUS,
  ROW_HEIGHT,
  rowPaths,
} from './layout/geometry';
import type { LaidOutRow } from './layout/graph-types';

/**
 * The lane lines and node for one row, as a self-contained SVG.
 *
 * Every shape is bounded by the row, so rows can be created and destroyed by
 * the virtual scroller without anything needing to be redrawn or realigned.
 */
@Component({
  selector: 'gi-graph-lanes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      [attr.width]="width()"
      [attr.height]="rowHeight"
      [attr.viewBox]="'0 0 ' + width() + ' ' + rowHeight"
      aria-hidden="true"
    >
      @for (path of paths(); track $index) {
        <path
          [attr.d]="path.d"
          [attr.stroke]="colourOf(path.colour)"
          [attr.stroke-dasharray]="path.dashed ? '3 3' : null"
          fill="none"
          stroke-width="1.6"
          stroke-linecap="round"
        />
      }
      @if (isHead()) {
        <circle
          [attr.cx]="nodeX()"
          [attr.cy]="rowHeight / 2"
          [attr.r]="nodeRadius() + 3"
          fill="none"
          stroke="var(--accent)"
          stroke-width="1.5"
        />
      }
      <circle
        [attr.cx]="nodeX()"
        [attr.cy]="rowHeight / 2"
        [attr.r]="nodeRadius()"
        [attr.fill]="isHollow() ? 'var(--bg-0)' : colourOf(row().colour)"
        [attr.stroke]="colourOf(row().colour)"
        stroke-width="1.8"
      />
    </svg>
  `,
  styles: `
    :host {
      display: block;
      flex: 0 0 auto;
      height: var(--row-height);
      overflow: hidden;
    }

    svg {
      display: block;
    }
  `,
})
export class GraphLanes {
  readonly row = input.required<LaidOutRow>();
  /** Lane count for the whole graph, so every row has the same width. */
  readonly lanes = input.required<number>();

  protected readonly rowHeight = ROW_HEIGHT;

  protected readonly width = computed(() => graphColumnWidth(this.lanes()));
  protected readonly paths = computed(() => rowPaths(this.row()));
  protected readonly nodeX = computed(() => laneX(this.row().lane));

  /** A merge gets a slightly larger node; uncommitted changes a hollow one. */
  protected readonly nodeRadius = computed(() => {
    const row = this.row();
    if (row.input.kind !== 'commit') return NODE_RADIUS - 1;
    return row.input.parents.length > 1 ? NODE_RADIUS + 1 : NODE_RADIUS;
  });

  protected readonly isHollow = computed(() => this.row().input.kind !== 'commit');

  /** A ring around the node HEAD points at, so it is visible in the lanes
   *  themselves and not only in the labels. */
  protected readonly isHead = computed(() =>
    (this.row().input.refs ?? []).some((ref) => ref.isHead),
  );

  protected colourOf(index: number): string {
    return laneColour(index);
  }
}
