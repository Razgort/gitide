import { StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  GutterMarker,
  gutter,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';
import type { Hunk } from '@gitide/ipc';
import { rowAt, type DiffDocument } from './diff-document';

/** Actions a hunk header can request. */
export type HunkAction = 'stage' | 'unstage' | 'discard';

export interface HunkActionEvent {
  readonly action: HunkAction;
  readonly hunk: Hunk;
}

export interface DecorationOptions {
  readonly doc: DiffDocument;
  /** Which side the diff is showing, which decides the buttons offered. */
  readonly side: 'worktree' | 'index' | 'readonly';
  readonly onHunkAction: (event: HunkActionEvent) => void;
}

const addedLine = Decoration.line({ class: 'cm-diff-added' });
const removedLine = Decoration.line({ class: 'cm-diff-removed' });
const contextLine = Decoration.line({ class: 'cm-diff-context' });

/**
 * The header shown above each hunk.
 *
 * Built as DOM rather than HTML so the buttons carry real listeners; the
 * widget is what makes "stage this hunk" reachable without leaving the diff.
 */
class HunkHeaderWidget extends WidgetType {
  constructor(
    private readonly hunk: Hunk,
    private readonly side: DecorationOptions['side'],
    private readonly onAction: (event: HunkActionEvent) => void,
  ) {
    super();
  }

  override eq(other: HunkHeaderWidget): boolean {
    return other.hunk.id === this.hunk.id && other.side === this.side;
  }

  override toDOM(): HTMLElement {
    const root = document.createElement('div');
    root.className = 'cm-hunk-header';

    const range = document.createElement('span');
    range.className = 'cm-hunk-range';
    range.textContent = `@@ -${this.hunk.oldStart},${this.hunk.oldCount} +${this.hunk.newStart},${this.hunk.newCount} @@`;
    root.append(range);

    const section = document.createElement('span');
    section.className = 'cm-hunk-section';
    section.textContent = this.hunk.section;
    root.append(section);

    if (this.side === 'worktree') {
      root.append(this.button('Stage hunk', 'stage'), this.button('Discard', 'discard'));
    } else if (this.side === 'index') {
      root.append(this.button('Unstage hunk', 'unstage'));
    }
    return root;
  }

  private button(label: string, action: HunkAction): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('mousedown', (event) => {
      // Without this the editor takes focus and the click never lands.
      event.preventDefault();
      event.stopPropagation();
      this.onAction({ action, hunk: this.hunk });
    });
    return button;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * Every decoration for the document: the line tints and the hunk headers.
 *
 * Built from the state rather than from the view. A hunk header is a block
 * widget, and block decorations change the vertical layout, which CodeMirror
 * refuses to accept from a view-reading function: doing so throws while the
 * editor is being constructed and leaves an empty pane behind.
 */
function buildDecorations(state: EditorState, options: DecorationOptions): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const hunkStarts = new Set(options.doc.hunkStarts);

  for (let n = 1; n <= state.doc.lines; n++) {
    const row = rowAt(options.doc, n);
    if (!row) continue;
    const from = state.doc.line(n).from;

    if (hunkStarts.has(n)) {
      ranges.push(
        Decoration.widget({
          widget: new HunkHeaderWidget(row.hunk, options.side, options.onHunkAction),
          side: -1,
          block: true,
        }).range(from),
      );
    }

    const tint =
      row.line.kind === 'added'
        ? addedLine
        : row.line.kind === 'removed'
          ? removedLine
          : contextLine;
    ranges.push(tint.range(from));
  }

  // `true` sorts, which matters where a widget and a line decoration share a
  // position.
  return Decoration.set(ranges, true);
}

function decorationField(options: DecorationOptions): Extension {
  return StateField.define<DecorationSet>({
    create: (state) => buildDecorations(state, options),
    update(value, transaction) {
      // The document is read-only, so this only fires if a future feature
      // starts editing in place.
      return transaction.docChanged ? buildDecorations(transaction.state, options) : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

/** The `+` / `-` column, kept out of the text so copying stays clean. */
class MarkerGutter extends GutterMarker {
  constructor(
    private readonly symbol: string,
    private readonly cls: string,
  ) {
    super();
  }

  override eq(other: MarkerGutter): boolean {
    return other.symbol === this.symbol;
  }

  override toDOM(): Node {
    const span = document.createElement('span');
    span.className = `cm-diff-marker ${this.cls}`;
    span.textContent = this.symbol;
    return span;
  }
}

/** A plain number, for the old and new line columns. */
class NumberGutter extends GutterMarker {
  constructor(private readonly value: number) {
    super();
  }

  override eq(other: NumberGutter): boolean {
    return other.value === this.value;
  }

  override toDOM(): Node {
    return document.createTextNode(String(this.value));
  }
}

const ADDED_MARKER = new MarkerGutter('+', 'cm-diff-marker-added');
const REMOVED_MARKER = new MarkerGutter('-', 'cm-diff-marker-removed');

function markerGutter(doc: DiffDocument): Extension {
  return gutter({
    class: 'cm-diff-marker-gutter',
    lineMarker(view, block) {
      const number = view.state.doc.lineAt(block.from).number;
      const row = rowAt(doc, number);
      if (!row) return null;
      if (row.line.kind === 'added') return ADDED_MARKER;
      if (row.line.kind === 'removed') return REMOVED_MARKER;
      return null;
    },
  });
}

/** The old and new line-number columns. */
function lineNumberGutters(doc: DiffDocument): Extension[] {
  const column = (pick: (row: NonNullable<ReturnType<typeof rowAt>>) => number | null) =>
    gutter({
      class: 'cm-lineNumbers',
      lineMarker(view, block) {
        const number = view.state.doc.lineAt(block.from).number;
        const row = rowAt(doc, number);
        const value = row ? pick(row) : null;
        return value === null ? null : new NumberGutter(value);
      },
    });

  return [column((row) => row.line.oldLine), column((row) => row.line.newLine)];
}

/** Everything that turns a plain editor into a diff view. */
export function diffDecorations(options: DecorationOptions): Extension[] {
  return [
    ...lineNumberGutters(options.doc),
    markerGutter(options.doc),
    decorationField(options),
  ];
}
