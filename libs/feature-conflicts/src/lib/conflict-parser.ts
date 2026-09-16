/**
 * Parsing a file that still carries conflict markers.
 *
 * Git writes them as:
 *
 * ```text
 * <<<<<<< ours
 * our side
 * ||||||| base          (only with merge.conflictStyle = diff3)
 * the common ancestor
 * =======
 * their side
 * >>>>>>> theirs
 * ```
 *
 * Parsing the working copy rather than diffing the three stages ourselves is
 * deliberate: it is git's own merge result, so what the user sees is exactly
 * what is on disk, markers and all.
 */

export interface TextSegment {
  readonly kind: 'text';
  readonly lines: readonly string[];
}

export interface ConflictSegment {
  readonly kind: 'conflict';
  /** Position among the conflicts, for stable identity in the template. */
  readonly index: number;
  readonly ours: readonly string[];
  readonly base: readonly string[] | null;
  readonly theirs: readonly string[];
  /** Labels git wrote after the markers. */
  readonly oursLabel: string;
  readonly theirsLabel: string;
}

export type Segment = TextSegment | ConflictSegment;

/** How the user settled one conflict block. */
export type BlockChoice = 'ours' | 'theirs' | 'oursThenTheirs' | 'theirsThenOurs' | 'base';

const OURS = '<<<<<<<';
const BASE = '|||||||';
const SPLIT = '=======';
const THEIRS = '>>>>>>>';

export function parseConflicts(content: string): Segment[] {
  const lines = content.split('\n');
  const segments: Segment[] = [];
  let text: string[] = [];
  let conflictIndex = 0;

  const flushText = () => {
    if (text.length > 0) {
      segments.push({ kind: 'text', lines: text });
      text = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!line.startsWith(OURS)) {
      text.push(line);
      continue;
    }

    // A marker with no closing one is not a conflict, just a line that looks
    // like one; treating it as text keeps the file intact.
    const block = readBlock(lines, i);
    if (!block) {
      text.push(line);
      continue;
    }

    flushText();
    segments.push({ ...block.segment, index: conflictIndex++ });
    i = block.end;
  }

  flushText();
  return segments;
}

function readBlock(
  lines: readonly string[],
  start: number,
): { segment: Omit<ConflictSegment, 'index'>; end: number } | null {
  const oursLabel = (lines[start] ?? '').slice(OURS.length).trim();
  const ours: string[] = [];
  const base: string[] = [];
  const theirs: string[] = [];
  let hasBase = false;
  let section: 'ours' | 'base' | 'theirs' = 'ours';

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';

    if (line.startsWith(BASE)) {
      hasBase = true;
      section = 'base';
      continue;
    }
    if (line.startsWith(SPLIT)) {
      section = 'theirs';
      continue;
    }
    if (line.startsWith(THEIRS)) {
      return {
        segment: {
          kind: 'conflict',
          ours,
          base: hasBase ? base : null,
          theirs,
          oursLabel: oursLabel || 'ours',
          theirsLabel: line.slice(THEIRS.length).trim() || 'theirs',
        },
        end: i,
      };
    }
    // A nested start marker means the outer block never closed.
    if (line.startsWith(OURS)) return null;

    if (section === 'ours') ours.push(line);
    else if (section === 'base') base.push(line);
    else theirs.push(line);
  }
  return null;
}

/** The lines a choice produces for one conflict. */
export function linesFor(segment: ConflictSegment, choice: BlockChoice): readonly string[] {
  switch (choice) {
    case 'ours':
      return segment.ours;
    case 'theirs':
      return segment.theirs;
    case 'oursThenTheirs':
      return [...segment.ours, ...segment.theirs];
    case 'theirsThenOurs':
      return [...segment.theirs, ...segment.ours];
    case 'base':
      return segment.base ?? [];
  }
}

/**
 * Rebuild the file from the segments and the choices made so far.
 *
 * A conflict with no choice keeps its markers, so the result is always a valid
 * file to write: either finished, or still obviously unresolved.
 */
export function render(
  segments: readonly Segment[],
  choices: ReadonlyMap<number, BlockChoice>,
): string {
  const out: string[] = [];
  for (const segment of segments) {
    if (segment.kind === 'text') {
      out.push(...segment.lines);
      continue;
    }
    const choice = choices.get(segment.index);
    if (choice) {
      out.push(...linesFor(segment, choice));
      continue;
    }
    out.push(`${OURS} ${segment.oursLabel}`);
    out.push(...segment.ours);
    if (segment.base) {
      out.push(`${BASE} base`);
      out.push(...segment.base);
    }
    out.push(SPLIT);
    out.push(...segment.theirs);
    out.push(`${THEIRS} ${segment.theirsLabel}`);
  }
  return out.join('\n');
}

/** How many conflicts the file still contains. */
export function countConflicts(segments: readonly Segment[]): number {
  return segments.filter((s) => s.kind === 'conflict').length;
}

/** True when the text no longer contains any marker. */
export function isFullyResolved(content: string): boolean {
  return !content
    .split('\n')
    .some(
      (line) => line.startsWith(OURS) || line.startsWith(SPLIT) || line.startsWith(THEIRS),
    );
}
