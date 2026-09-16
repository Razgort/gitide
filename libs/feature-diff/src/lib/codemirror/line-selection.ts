import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { gutter, GutterMarker } from '@codemirror/view';
import { rowAt, type DiffDocument } from './diff-document';

const EMPTY: ReadonlySet<number> = new Set<number>();

/** Replace the picked lines wholesale; the component owns the set. */
export const setPickedLines = StateEffect.define<ReadonlySet<number>>();

/**
 * Which lines the user has ticked, by diff line id.
 *
 * Kept in editor state rather than only in the component so the gutter and
 * the line tints can be recomputed by the ordinary update cycle instead of
 * rebuilding the editor on every click.
 */
export const pickedLines = StateField.define<ReadonlySet<number>>({
  create: () => EMPTY,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setPickedLines)) return effect.value;
    }
    return value;
  },
});

/** True when this transaction changed the picked set. */
export function changesPicked(transactions: readonly { effects: readonly StateEffect<unknown>[] }[]) {
  return transactions.some((tr) => tr.effects.some((effect) => effect.is(setPickedLines)));
}

class PickMarker extends GutterMarker {
  constructor(private readonly picked: boolean) {
    super();
  }

  override eq(other: PickMarker): boolean {
    return other.picked === this.picked;
  }

  override toDOM(): Node {
    const span = document.createElement('span');
    span.className = this.picked ? 'cm-diff-pick cm-diff-pick-on' : 'cm-diff-pick';
    span.textContent = this.picked ? '✓' : '·';
    return span;
  }
}

const PICKED = new PickMarker(true);
const UNPICKED = new PickMarker(false);

/**
 * The column you click to pick lines.
 *
 * Only changed lines are pickable: a context line is in both versions, so
 * there is nothing to stage or discard about it.
 */
export function pickGutter(
  doc: DiffDocument,
  onToggle: (id: number, extend: boolean) => void,
): Extension {
  return gutter({
    class: 'cm-diff-pick-gutter',
    lineMarker(view, block) {
      const number = view.state.doc.lineAt(block.from).number;
      const row = rowAt(doc, number);
      if (!row || row.line.kind === 'context') return null;
      return view.state.field(pickedLines, false)?.has(row.line.id) ? PICKED : UNPICKED;
    },
    lineMarkerChange: (update) => changesPicked(update.transactions),
    domEventHandlers: {
      mousedown(view, block, event) {
        const number = view.state.doc.lineAt(block.from).number;
        const row = rowAt(doc, number);
        if (!row || row.line.kind === 'context') return false;
        const mouse = event as MouseEvent;
        // Without this the editor takes focus and moves the caret instead.
        mouse.preventDefault();
        onToggle(row.line.id, mouse.shiftKey);
        return true;
      },
    },
  });
}

/** Every changed line id, in the order they are drawn. */
export function pickableIds(doc: DiffDocument): number[] {
  return doc.rows
    .filter((row) => row.line.kind !== 'context')
    .map((row) => row.line.id);
}
