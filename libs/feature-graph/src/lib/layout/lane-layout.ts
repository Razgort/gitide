import {
  emptyLayoutState,
  LANE_COLOURS,
  MAX_LANES,
  type GraphInput,
  type LaidOutRow,
  type IncomingEdge,
  type LaneSlot,
  type LayoutState,
  type OutgoingEdge,
  type PassThrough,
} from './graph-types';

export interface LayoutResult {
  readonly rows: readonly LaidOutRow[];
  /** Carry this into the next page so earlier rows never move. */
  readonly state: LayoutState;
}

/**
 * Assign each commit a lane and work out the lines around it.
 *
 * The algorithm is a fold over the topologically ordered log. A lane is a
 * column holding one "expectation": the id of the commit it is waiting to
 * reach. For each row:
 *
 *  - the lanes expecting this commit converge on it; the leftmost becomes the
 *    node's lane and the others end here as incoming edges,
 *  - the first parent inherits the node's lane *and its colour*, which is what
 *    keeps a branch one colour down the whole graph,
 *  - the remaining parents take existing lanes already expecting them, or open
 *    new ones, and become outgoing edges,
 *  - every other occupied lane simply passes through.
 *
 * Because it is a fold, laying out a second page starting from the returned
 * state produces exactly the rows it would have produced in one pass. That is
 * what lets the graph load lazily without rows shifting under the user.
 */
export function layoutGraph(
  inputs: readonly GraphInput[],
  previous: LayoutState = emptyLayoutState(),
): LayoutResult {
  const lanes: (LaneSlot | null)[] = [...previous.lanes];
  let nextColour = previous.nextColour;

  const rows: LaidOutRow[] = inputs.map((input) => {
    const waiting = indicesExpecting(lanes, input.id);

    let lane: number;
    let colour: number;
    const incoming: IncomingEdge[] = [];

    if (waiting.length === 0) {
      // Nothing points here: a branch tip, or a parent we have not loaded.
      lane = firstFreeLane(lanes);
      colour = nextColour % LANE_COLOURS;
      nextColour += 1;
    } else {
      lane = waiting[0] as number;
      colour = (lanes[lane] as LaneSlot).colour;
      // Every other lane expecting this commit merges in and ends here.
      for (const index of waiting.slice(1)) {
        incoming.push({ fromLane: index, colour: (lanes[index] as LaneSlot).colour });
        lanes[index] = null;
      }
    }

    // Snapshot the lanes that neither start nor end here, before the node's
    // own lane is rewritten for its parent.
    const passThrough: PassThrough[] = [];
    for (let index = 0; index < lanes.length; index++) {
      const slot = lanes[index];
      if (!slot || index === lane) continue;
      passThrough.push({ lane: index, colour: slot.colour });
    }

    const [firstParent, ...otherParents] = input.parents;
    const outgoing: OutgoingEdge[] = [];

    if (firstParent === undefined) {
      // A root commit: the lane ends at the node.
      lanes[lane] = null;
    } else {
      lanes[lane] = { expecting: firstParent, colour };
    }

    for (const parent of otherParents) {
      const existing = lanes.findIndex((slot) => slot?.expecting === parent);
      if (existing !== -1) {
        // The other side of the merge is already drawn in its own lane.
        outgoing.push({ toLane: existing, colour: (lanes[existing] as LaneSlot).colour });
        continue;
      }
      const target = firstFreeLane(lanes);
      const parentColour = nextColour % LANE_COLOURS;
      nextColour += 1;
      lanes[target] = { expecting: parent, colour: parentColour };
      outgoing.push({ toLane: target, colour: parentColour });
    }

    trimTrailingEmptyLanes(lanes);

    const touched = [
      lane,
      ...passThrough.map((p) => p.lane),
      ...incoming.map((e) => e.fromLane),
      ...outgoing.map((e) => e.toLane),
    ];

    return {
      input,
      lane,
      colour,
      passThrough,
      incoming,
      outgoing,
      continues: firstParent !== undefined,
      arrivesFromAbove: waiting.length > 0,
      width: Math.max(...touched) + 1,
    };
  });

  return { rows, state: { lanes: [...lanes], nextColour } };
}

function indicesExpecting(lanes: readonly (LaneSlot | null)[], id: string): number[] {
  const found: number[] = [];
  for (let index = 0; index < lanes.length; index++) {
    if (lanes[index]?.expecting === id) found.push(index);
  }
  return found;
}

/**
 * The leftmost free column, so the graph stays narrow as branches close.
 * Past [`MAX_LANES`] everything shares the last column rather than growing
 * without bound.
 */
function firstFreeLane(lanes: (LaneSlot | null)[]): number {
  for (let index = 0; index < lanes.length; index++) {
    if (lanes[index] === null) return index;
  }
  if (lanes.length >= MAX_LANES) return MAX_LANES - 1;
  lanes.push(null);
  return lanes.length - 1;
}

function trimTrailingEmptyLanes(lanes: (LaneSlot | null)[]): void {
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();
}

/** Widest lane index used across rows, for sizing the graph column. */
export function graphWidth(rows: readonly LaidOutRow[]): number {
  let width = 1;
  for (const row of rows) if (row.width > width) width = row.width;
  return Math.min(width, MAX_LANES);
}
