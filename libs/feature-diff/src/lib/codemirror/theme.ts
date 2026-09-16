import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';

/**
 * The editor theme.
 *
 * Every colour is a CSS variable from the design tokens, so switching the app
 * between light and dark needs no editor reconfiguration: the variables change
 * underneath and the browser repaints.
 */
export const editorTheme: Extension = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--text-md)',
    color: 'var(--fg-0)',
    backgroundColor: 'var(--bg-0)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.5',
    overflow: 'auto',
  },
  '.cm-content': {
    caretColor: 'var(--accent)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-1)',
    color: 'var(--fg-2)',
    border: 'none',
    borderRight: '1px solid var(--border)',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 6px 0 10px',
    minWidth: '2.5ch',
  },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 25%, transparent)',
  },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },

  // Diff line backgrounds, applied as line decorations.
  '.cm-diff-added': { backgroundColor: 'var(--diff-add-bg)' },
  '.cm-diff-removed': { backgroundColor: 'var(--diff-del-bg)' },
  '.cm-diff-context': { backgroundColor: 'transparent' },
  // A picked line keeps its add/remove tint and gains an edge, so the
  // two readings do not fight over the same background.
  '.cm-diff-picked': {
    boxShadow: 'inset 2px 0 0 var(--accent)',
    backgroundColor: 'color-mix(in srgb, var(--accent) 14%, transparent)',
  },

  // The column you click to pick lines.
  '.cm-diff-pick-gutter': { cursor: 'pointer' },
  '.cm-diff-pick-gutter .cm-gutterElement': { padding: '0 4px' },
  '.cm-diff-pick': {
    display: 'inline-block',
    width: '12px',
    textAlign: 'center',
    color: 'var(--fg-2)',
    opacity: '0.4',
  },
  '.cm-diff-pick-gutter:hover .cm-diff-pick': { opacity: '0.8' },
  '.cm-diff-pick-on': { color: 'var(--accent)', opacity: '1' },

  // The hunk header sits between hunks as a block widget.
  '.cm-hunk-header': {
    backgroundColor: 'var(--diff-hunk-bg)',
    color: 'var(--fg-2)',
    borderBlock: '1px solid var(--border)',
    padding: '2px 10px',
    fontSize: 'var(--text-xs)',
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    userSelect: 'none',
  },
  '.cm-hunk-header .cm-hunk-range': {
    fontFamily: 'var(--font-mono)',
    opacity: '0.8',
  },
  '.cm-hunk-header .cm-hunk-section': {
    flex: '1 1 auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '.cm-hunk-header button': {
    font: 'inherit',
    color: 'var(--fg-1)',
    background: 'var(--bg-3)',
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--radius-sm)',
    padding: '1px 8px',
    cursor: 'pointer',
  },
  '.cm-hunk-header button:hover': {
    color: 'var(--fg-0)',
    background: 'var(--bg-hover)',
  },

  // Marker column showing the +/- of each line.
  '.cm-diff-marker': {
    width: '1ch',
    paddingInline: '6px',
    textAlign: 'center',
  },
  '.cm-diff-marker-added': { color: 'var(--diff-add-fg)' },
  '.cm-diff-marker-removed': { color: 'var(--diff-del-fg)' },
});

/**
 * Syntax colours.
 *
 * Deliberately restrained: the diff background already carries meaning, and a
 * loud syntax theme on top of a green or red line is hard to read.
 */
export const highlighting: Extension = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: 'var(--lane-4)' },
    { tag: [tags.controlKeyword, tags.moduleKeyword], color: 'var(--lane-4)' },
    { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: 'var(--fg-0)' },
    { tag: [tags.function(tags.variableName), tags.labelName], color: 'var(--lane-0)' },
    { tag: [tags.propertyName], color: 'var(--lane-5)' },
    { tag: [tags.string, tags.special(tags.string)], color: 'var(--lane-1)' },
    { tag: [tags.number, tags.bool, tags.null], color: 'var(--lane-6)' },
    { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--lane-2)' },
    { tag: [tags.comment, tags.blockComment, tags.lineComment], color: 'var(--fg-2)', fontStyle: 'italic' },
    { tag: [tags.operator, tags.punctuation, tags.bracket], color: 'var(--fg-1)' },
    { tag: tags.invalid, color: 'var(--danger)' },
  ]),
);
