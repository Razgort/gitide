import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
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
import { buildDiffDocument } from './codemirror/diff-document';
import { diffDecorations, type HunkActionEvent } from './codemirror/diff-decorations';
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
  `,
  styles: `
    :host {
      display: block;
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
  `,
})
export class UnifiedDiffEditor {
  readonly diff = input.required<FileDiff>();
  readonly side = input<'worktree' | 'index' | 'readonly'>('readonly');

  readonly hunkAction = output<HunkActionEvent>();

  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  protected readonly failure = signal<string | null>(null);
  private view: EditorView | null = null;
  private readonly languageCompartment = new Compartment();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.view?.destroy());

    // The editor needs a laid-out element, which only exists after render.
    afterNextRender(() => this.rebuild());

    effect(() => {
      // Read both so the effect reruns when either changes.
      this.diff();
      this.side();
      if (this.view) this.rebuild();
    });
  }

  private rebuild(): void {
    const diff = this.diff();
    const doc = buildDiffDocument(diff);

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
              onHunkAction: (event) => this.hunkAction.emit(event),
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
