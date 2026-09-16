import type { DiffLine, FileDiff, Hunk } from '@gitide/ipc';

/**
 * A diff flattened into a single document, plus the index that maps each
 * editor line back to the diff line it came from.
 *
 * The editor shows one continuous text so syntax highlighting, search and
 * selection all work normally; everything diff-specific is layered on top as
 * decorations keyed by this index.
 */
export interface DiffDocument {
  /** The text handed to CodeMirror. */
  readonly text: string;
  /** One entry per editor line, 0-based. */
  readonly rows: readonly DiffRow[];
  /** Editor line numbers (1-based) where each hunk begins. */
  readonly hunkStarts: readonly number[];
}

export interface DiffRow {
  readonly line: DiffLine;
  readonly hunk: Hunk;
  /** Index of the hunk within the file. */
  readonly hunkIndex: number;
}

/**
 * Flatten a diff into a document.
 *
 * Prefixes are stripped: showing `+` and `-` as text would break syntax
 * highlighting and put them inside anything the user copies. The markers are
 * drawn in a gutter instead.
 */
export function buildDiffDocument(diff: FileDiff): DiffDocument {
  const rows: DiffRow[] = [];
  const hunkStarts: number[] = [];
  const parts: string[] = [];

  diff.hunks.forEach((hunk, hunkIndex) => {
    hunkStarts.push(rows.length + 1);
    for (const line of hunk.lines) {
      rows.push({ line, hunk, hunkIndex });
      parts.push(line.text);
    }
  });

  return { text: parts.join('\n'), rows, hunkStarts };
}

/** The diff row for a 1-based editor line, if there is one. */
export function rowAt(doc: DiffDocument, lineNumber: number): DiffRow | null {
  return doc.rows[lineNumber - 1] ?? null;
}

/** Every line id belonging to a hunk, for staging it whole. */
export function hunkLineIds(hunk: Hunk): number[] {
  return hunk.lines
    .filter((line) => line.kind !== 'context')
    .map((line) => line.id);
}

/** True when the file can be staged line by line. */
export function supportsLineStaging(diff: FileDiff): boolean {
  // Lossy text would produce a patch that no longer matches git's bytes, and
  // binary or oversized files have no line content to select at all.
  return !diff.isBinary && !diff.tooLarge && !diff.textEncodingLossy;
}
