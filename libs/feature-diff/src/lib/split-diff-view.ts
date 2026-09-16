import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { MergeView } from '@codemirror/merge';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { editorTheme, highlighting } from './codemirror/theme';

/** The two versions of a file, already fetched. */
export interface DiffSides {
  readonly old: string;
  readonly new: string;
}

/**
 * The side-by-side view.
 *
 * Built on whole file contents rather than on the parsed diff: a unified diff
 * only carries a few lines of context, so it cannot show what surrounds a
 * change, which is the entire reason to look at two columns.
 *
 * Both editors are read only. Staging happens in the unified view, where a
 * line maps to a diff line id; here a line is just a line.
 */
@Component({
  selector: 'gi-split-diff-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failure(); as message) {
      <p class="failure" role="alert">The comparison could not be rendered: {{ message }}</p>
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
      overflow: hidden;
    }

    .failure {
      margin: 0;
      padding: var(--space-2) var(--space-3);
      background: color-mix(in srgb, var(--danger) 12%, transparent);
      color: var(--danger);
      font-size: var(--text-sm);
    }

    /* MergeView builds its own wrappers, which never carry this component's
       emulated-encapsulation attribute. Scoped to the host so the piercing
       stops at this component rather than leaking to every editor. */
    :host ::ng-deep .cm-mergeView {
      height: 100%;
    }

    :host ::ng-deep .cm-mergeViewEditors {
      height: 100%;
      align-items: stretch;
    }

    :host ::ng-deep .cm-mergeViewEditor {
      min-width: 0;
      overflow: auto;
    }
  `,
})
export class SplitDiffView {
  readonly sides = input.required<DiffSides>();
  /** Used only to pick the syntax mode. */
  readonly path = input('');

  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  protected readonly failure = signal<string | null>(null);
  private view: MergeView | null = null;
  // One compartment per editor: reconfiguring is per-state, not per-view pair.
  private readonly oldLanguage = new Compartment();
  private readonly newLanguage = new Compartment();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.view?.destroy());
    afterNextRender(() => this.rebuild());

    effect(() => {
      this.sides();
      this.path();
      if (this.view) this.rebuild();
    });
  }

  private rebuild(): void {
    const sides = this.sides();
    this.view?.destroy();
    this.view = null;
    this.failure.set(null);

    const common = [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      lineNumbers(),
      editorTheme,
      highlighting,
    ];

    try {
      this.view = new MergeView({
        parent: this.host().nativeElement,
        a: { doc: sides.old, extensions: [...common, this.oldLanguage.of([])] },
        b: { doc: sides.new, extensions: [...common, this.newLanguage.of([])] },
        // Read-only on both sides, so there is nothing to revert into.
        gutter: true,
        highlightChanges: true,
        // A long unchanged stretch is scrolling, not information.
        collapseUnchanged: { margin: 3, minSize: 6 },
      });
    } catch (error) {
      this.failure.set(error instanceof Error ? error.message : String(error));
      return;
    }

    void this.loadLanguage(this.path());
  }

  /** Colour both columns, once, a moment after they are on screen. */
  private async loadLanguage(path: string): Promise<void> {
    const description = LanguageDescription.matchFilename(languages, path);
    if (!description) return;
    try {
      const support = await description.load();
      const view = this.view;
      // The user may have moved on while the mode was loading.
      if (!view) return;
      view.a.dispatch({ effects: this.oldLanguage.reconfigure(support) });
      view.b.dispatch({ effects: this.newLanguage.reconfigure(support) });
    } catch {
      // A missing syntax mode costs colour, never correctness.
    }
  }
}
