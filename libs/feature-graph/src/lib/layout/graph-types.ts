import type { Commit, RefDecoration } from '@gitide/ipc';

/** How many lane colours the palette defines. */
export const LANE_COLOURS = 10;

/**
 * Beyond this, extra lanes still exist but share the rightmost column. A graph
 * wider than this is unreadable anyway, and the cap keeps row rendering O(1).
 */
export const MAX_LANES = 32;

/** What a row represents, which decides how its node is drawn. */
export type RowKind = 'commit' | 'wip' | 'stash';

/** Input to the layout: the ordered rows, before lanes are assigned. */
export interface GraphInput {
  readonly id: string;
  readonly kind: RowKind;
  readonly parents: readonly string[];
  /** Present for a real commit; absent for the uncommitted-changes row. */
  readonly commit?: Commit;
  /** Stash label, for a stash row. */
  readonly label?: string;
  readonly refs?: readonly RefDecoration[];
}

/** A lane passing through a row without starting or ending in it. */
export interface PassThrough {
  readonly lane: number;
  readonly colour: number;
}

/** A lane that merges into this row's node and ends here. */
export interface IncomingEdge {
  readonly fromLane: number;
  readonly colour: number;
}

/** A lane leaving this row's node towards one of its parents. */
export interface OutgoingEdge {
  readonly toLane: number;
  readonly colour: number;
}

/** One laid-out row, ready to render. */
export interface LaidOutRow {
  readonly input: GraphInput;
  readonly lane: number;
  readonly colour: number;
  readonly passThrough: readonly PassThrough[];
  readonly incoming: readonly IncomingEdge[];
  readonly outgoing: readonly OutgoingEdge[];
  /** False for a root commit, whose lane ends at the node. */
  readonly continues: boolean;
  /**
   * True when a lane above already pointed at this commit. False for a branch
   * tip, whose lane starts at the node with nothing drawn above it.
   */
  readonly arrivesFromAbove: boolean;
  /** Widest lane index touched by this row, for sizing the graph column. */
  readonly width: number;
}

/**
 * The lanes still waiting for a commit when a page ends.
 *
 * Carrying this into the next page is what keeps already-drawn rows still
 * while more history loads.
 */
export interface LayoutState {
  readonly lanes: readonly (LaneSlot | null)[];
  readonly nextColour: number;
}

export interface LaneSlot {
  /** The commit id this lane is waiting to reach. */
  readonly expecting: string;
  readonly colour: number;
}

export function emptyLayoutState(): LayoutState {
  return { lanes: [], nextColour: 0 };
}
