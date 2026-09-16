import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { FileDiff } from '@gitide/ipc';
import { buildDiffDocument, type DiffDocument } from './codemirror/diff-document';
import { diffDecorations, type HunkActionEvent } from './codemirror/diff-decorations';
import { pickableIds, setPickedLines } from './codemirror/line-selection';
import { editorTheme, highlighting } from './codemirror/theme';

/**
 * The unified diff, rendered by CodeMirror.
 *
 * CodeMirror rather than a hand-rolled list because a diff needs virtualised
 * scrolling, text selection, search and syntax highlighting, all of which it
 * already does well. The diff-specific parts are layered on as decorations.
 */
@Component({
  selector: 'gi-unified-diff-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failure(); as message) {
      <p class="failure" role="alert">The diff could not be rendered: {{ message }}</p>
    }
    <div class="host" #host></div>

    @if (pickedCount() > 0) {
      <div class="picks" role="toolbar" aria-label="Selected lines">
        <span class="count">
          {{ pickedCount() }} {{ pickedCount() === 1 ? 'line' : 'lines' }} selected
        </span>
        @if (side() === 'worktree') {
          <button type="button" (click)="act('stage')">Stage</button>
          @if (allowDiscard()) {
            <button type="button" class="danger" (click)="act('discard')">
              Discard
            </button>
          }
        }
        @if (side() === 'index') {
          <button type="button" (click)="act('unstage')">Unstage</button>
        }
        <button type="button" class="quiet" (click)="clearPicks()">Clear</button>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
      position: relative;
      height: 100%;
      min-height: 0;
      overflow: hidden;
    }

    .host {
      height: 100%;
    }

    .failure {
      margin: 0;
      padding: var(--space-2) var(--space-3);
      background: color-mix(in srgb, var(--danger) 12%, transparent);
      color: var(--danger);
      font-size: var(--text-sm);
    }

    /* Floating rather than in the flow, so picking a line never reflows
       the text under the pointer. */
    .picks {
      position: absolute;
      inset-inline: 0;
      bottom: 0;
      z-index: 2;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding: var(--space-2) var(--space-3);
      background: var(--bg-2);
      border-top: 1px solid var(--border-strong);
      box-shadow: var(--shadow-1);
      font-size: var(--text-sm);
    }

    .picks .count {
      margin-right: auto;
      color: var(--fg-1);
      font-variant-numeric: tabular-nums;
    }

    .picks button {
      padding: 2px 10px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-strong);
      background: var(--bg-3);
      color: var(--fg-0);
      font-size: var(--text-sm);
      cursor: pointer;
    }

    .picks button:hover {
      background: var(--bg-hover);
    }

    .picks button.danger:hover {
      border-color: var(--danger);
      color: var(--danger);
    }

    .picks button.quiet {
      border-color: transparent;
      background: none;
      color: var(--fg-2);
    }
  `,
})
export class UnifiedDiffEditor {
  readonly diff = input.required<FileDiff>();
  readonly side = input<'worktree' | 'index' | 'readonly'>('readonly');
  /** False for a file that can only be staged whole. */
  readonly lineStaging = input(true);
  /** False where there is no version to roll back to, as for a new file. */
  readonly allowDiscard = input(true);

  readonly hunkAction = output<HunkActionEvent>();

  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  protected readonly failure = signal<string | null>(null);
  private view: EditorView | null = null;
  private readonly languageCompartment = new Compartment();

  /** Diff line ids the user has ticked. */
  private readonly picked = signal<ReadonlySet<number>>(new Set<number>());
  protected readonly pickedCount = computed(() => this.picked().size);
  /** The line a shift-click extends from. */
  private anchor: number | null = null;
  private document: DiffDocument | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.view?.destroy());

    // The editor needs a laid-out element, which only exists after render.
    afterNextRender(() => this.rebuild());

    effect(() => {
      // Read them all so the effect reruns when any of them changes.
      this.diff();
      this.side();
      this.lineStaging();
      this.allowDiscard();
      if (this.view) this.rebuild();
    });
  }

  /** Tick a line, or extend from the last one when the shift key is down. */
  private togglePick(id: number, extend: boolean): void {
    const next = new Set(this.picked());
    const ids = this.document ? pickableIds(this.document) : [];
    const from = extend && this.anchor !== null ? ids.indexOf(this.anchor) : -1;
    const to = ids.indexOf(id);

    if (from >= 0 && to >= 0) {
      // Extending always adds. A range that toggled every line in it would
      // punch holes wherever the user had already picked one.
      const [start, end] = from <= to ? [from, to] : [to, from];
      for (let i = start; i <= end; i++) {
        const candidate = ids[i];
        if (candidate !== undefined) next.add(candidate);
      }
    } else if (!next.delete(id)) {
      next.add(id);
    }

    this.anchor = id;
    this.setPicked(next);
  }

  protected clearPicks(): void {
    this.anchor = null;
    this.setPicked(new Set());
  }

  protected act(action: 'stage' | 'unstage' | 'discard'): void {
    const lines = [...this.picked()];
    if (lines.length === 0) return;
    this.clearPicks();
    this.hunkAction.emit({ action, lines, hunk: null });
  }

  private setPicked(next: ReadonlySet<number>): void {
    this.picked.set(next);
    this.view?.dispatch({ effects: setPickedLines.of(next) });
  }

  private rebuild(): void {
    const diff = this.diff();
    const doc = buildDiffDocument(diff);
    this.document = doc;
    // Those ids belonged to the diff that just went away.
    this.picked.set(new Set());
    this.anchor = null;

    // A full rebuild rather than a dispatch: the decorations close over the
    // document index, so they have to be recreated with it anyway.
    this.view?.destroy();
    this.view = null;
    this.failure.set(null);

    try {
      this.view = new EditorView({
        parent: this.host().nativeElement,
        state: EditorState.create({
          doc: doc.text,
          extensions: [
            EditorState.readOnly.of(true),
            EditorView.editable.of(false),
            EditorView.lineWrapping,
            editorTheme,
            highlighting,
            this.languageCompartment.of([]),
            ...diffDecorations({
              doc,
              side: this.side(),
              lineStaging: this.lineStaging(),
              allowDiscard: this.allowDiscard(),
              onHunkAction: (event) => this.hunkAction.emit(event),
              onTogglePick: (id, extend) => this.togglePick(id, extend),
            }),
          ],
        }),
      });
    } catch (error) {
      // An editor that fails to construct leaves an empty pane, which is
      // indistinguishable from a file with no changes. Say so instead.
      this.failure.set(error instanceof Error ? error.message : String(error));
      return;
    }

    void this.loadLanguage(diff.path);
  }

  /**
   * Load the syntax mode for this file, if there is one.
   *
   * Loaded lazily and applied through a compartment so the editor renders
   * immediately and gains colour a moment later, rather than waiting.
   */
  private async loadLanguage(path: string): Promise<void> {
    const description = LanguageDescription.matchFilename(languages, path);
    if (!description) return;
    try {
      const support = await description.load();
      // The user may have moved on while the mode was loading.
      if (!this.view) return;
      this.view.dispatch({
        effects: this.languageCompartment.reconfigure(support),
      });
    } catch {
      // A missing syntax mode costs colour, never correctness.
    }
  }
}

/** Re-exported so callers do not have to reach into the CodeMirror folder. */
export type { HunkActionEvent };
