import type { LaidOutRow } from './graph-types';

/** Row height in pixels; must match the virtual scroller's item size. */
export const ROW_HEIGHT = 28;
/** Horizontal distance between lanes. */
export const LANE_WIDTH = 14;
/** Distance from the left edge to the centre of lane 0. */
export const LANE_OFFSET = 11;
export const NODE_RADIUS = 4;

/** Centre of a lane, in pixels. */
export function laneX(lane: number): number {
  return LANE_OFFSET + lane * LANE_WIDTH;
}

/** One SVG path with the colour to stroke it in. */
export interface LanePath {
  readonly d: string;
  readonly colour: number;
  /** Stashes and uncommitted changes hang off the history rather than being
   *  part of it, so their connector is dashed. */
  readonly dashed: boolean;
}

/**
 * Build every path for one row.
 *
 * All four shapes stay inside the row's own box, so nothing has to line up
 * across rows. That is what makes per-row SVG work inside a virtual scroller:
 * a row can be created or destroyed without redrawing its neighbours.
 */
export function rowPaths(row: LaidOutRow): LanePath[] {
  const paths: LanePath[] = [];
  const mid = ROW_HEIGHT / 2;
  const x = laneX(row.lane);
  const dashed = row.input.kind !== 'commit';

  // Lanes that only cross this row.
  for (const pass of row.passThrough) {
    const px = laneX(pass.lane);
    paths.push({ d: `M ${px} 0 V ${ROW_HEIGHT}`, colour: pass.colour, dashed: false });
  }

  // The node's own lane arriving from above. A branch tip has nothing above
  // it, so drawing this segment there would leave a stub hanging in the air.
  if (row.arrivesFromAbove) {
    paths.push({ d: `M ${x} 0 V ${mid}`, colour: row.colour, dashed });
  }

  // Lanes merging into the node, curving in from their own column.
  for (const edge of row.incoming) {
    const fx = laneX(edge.fromLane);
    paths.push({
      d: `M ${fx} 0 C ${fx} ${mid * 0.6}, ${x} ${mid * 0.4}, ${x} ${mid}`,
      colour: edge.colour,
      dashed: false,
    });
  }

  // The first parent continues straight down in the same colour.
  if (row.continues) {
    paths.push({ d: `M ${x} ${mid} V ${ROW_HEIGHT}`, colour: row.colour, dashed });
  }

  // Extra parents branch out towards their own lanes.
  for (const edge of row.outgoing) {
    const tx = laneX(edge.toLane);
    paths.push({
      d: `M ${x} ${mid} C ${x} ${mid * 1.4}, ${tx} ${mid * 1.6}, ${tx} ${ROW_HEIGHT}`,
      colour: edge.colour,
      dashed: false,
    });
  }

  return paths;
}

/** Width of the graph column for a given number of lanes. */
export function graphColumnWidth(lanes: number): number {
  return laneX(Math.max(lanes, 1) - 1) + LANE_OFFSET + NODE_RADIUS;
}

/** CSS variable holding a lane's colour. */
export function laneColour(index: number): string {
  return `var(--lane-${index})`;
}
