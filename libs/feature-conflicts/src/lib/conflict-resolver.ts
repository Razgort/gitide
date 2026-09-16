import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EmptyState } from '@gitide/ui';
import type { BlockChoice, ConflictSegment } from './conflict-parser';
import { ConflictStore } from './conflict-store';

/**
 * The conflict resolver.
 *
 * Three panes: our side, their side, and the result. The result is a real
 * editor, not a read-only preview of the choices, because a genuine conflict
 * usually needs a line neither side wrote. The per-block buttons are a
 * shortcut that rewrites that text, and they step aside as soon as the text
 * has been edited by hand rather than silently undoing that editing.
 */
@Component({
  selector: 'gi-conflict-resolver',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, EmptyState],
  template: `
    @if (store.files().length === 0) {
      <gi-empty-state
        title="No conflicts left"
        hint="Every file has been resolved. Continue the operation from the banner above."
      />
    } @else {
      <div class="layout">
        <aside class="rail">
          <p class="rail-title">{{ store.remaining() }} file(s) to resolve</p>
          @for (file of store.files(); track file.path) {
            <button
              type="button"
              class="file"
              [class.active]="file.path === store.path()"
              (click)="store.open(file.path)"
            >
              <span class="name" [attr.title]="file.path">{{ shortPath(file.path) }}</span>
              @if (file.conflict; as kind) {
                <span class="kind">{{ kindLabel(kind) }}</span>
              }
            </button>
          }

          <div class="bulk">
            <button type="button" [disabled]="store.busy()" (click)="store.resolveAll('ours')">
              Take {{ store.oursLabel() }} everywhere
            </button>
            <button type="button" [disabled]="store.busy()" (click)="store.resolveAll('theirs')">
              Take {{ store.theirsLabel() }} everywhere
            </button>
          </div>
        </aside>

        <div class="main">
          @if (store.error(); as error) {
            <gi-empty-state title="This file could not be read" [hint]="error.message" />
          } @else if (store.isBinary()) {
            <gi-empty-state
              title="Binary file"
              [hint]="'There is nothing to merge by hand. Keep one side whole.'"
            >
              <div class="binary-actions">
                <button type="button" (click)="store.takeSide('ours')">
                  Keep {{ store.oursLabel() }}
                </button>
                <button type="button" (click)="store.takeSide('theirs')">
                  Keep {{ store.theirsLabel() }}
                </button>
                <button type="button" class="danger" (click)="store.deleteFile()">
                  Delete the file
                </button>
              </div>
            </gi-empty-state>
          } @else {
            <header>
              <span class="path">{{ store.path() }}</span>
              <span class="counter">
                {{ store.unresolvedCount() }} of {{ store.conflictCount() }} block(s) left
              </span>
              <span class="spacer"></span>
              <button type="button" (click)="store.reset()" [disabled]="store.busy()">
                Start over
              </button>
              <button type="button" (click)="store.restoreMarkers()" [disabled]="store.busy()">
                Restore markers
              </button>
              <button
                type="button"
                class="primary"
                [disabled]="!canFinish()"
                [attr.title]="finishHint()"
                (click)="store.markResolved()"
              >
                Mark resolved
              </button>
            </header>

            <div class="panes">
              <section class="side">
                <h3>{{ store.oursLabel() }}</h3>
                <pre>{{ store.versions()?.ours ?? '(the file does not exist on this side)' }}</pre>
              </section>

              <section class="result">
                <h3>
                  Result
                  @if (store.editedByHand()) {
                    <span class="edited">edited by hand</span>
                  }
                </h3>
                <textarea
                  spellcheck="false"
                  [ngModel]="store.result()"
                  (ngModelChange)="store.edit($event)"
                  [attr.aria-label]="'Resolved content of ' + store.path()"
                ></textarea>
              </section>

              <section class="side">
                <h3>{{ store.theirsLabel() }}</h3>
                <pre>{{ store.versions()?.theirs ?? '(the file does not exist on this side)' }}</pre>
              </section>
            </div>

            @if (blocks().length > 0 && !store.editedByHand()) {
              <div class="blocks">
                <div class="blocks-head">
                  <span>Quick choices</span>
                  <button type="button" (click)="store.chooseAll('ours')">All ours</button>
                  <button type="button" (click)="store.chooseAll('theirs')">All theirs</button>
                </div>
                @for (block of blocks(); track block.index) {
                  <div class="block" [class.resolved]="choiceFor(block) !== null">
                    <span class="block-label">Block {{ block.index + 1 }}</span>
                    @for (option of options; track option.choice) {
                      <button
                        type="button"
                        [class.active]="choiceFor(block) === option.choice"
                        [disabled]="option.choice === 'base' && !block.base"
                        (click)="store.choose(block.index, option.choice)"
                      >
                        {{ option.label }}
                      </button>
                    }
                  </div>
                }
              </div>
            }
          }
        </div>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
      min-height: 0;
      background: var(--bg-0);
    }

    .layout {
      display: flex;
      height: 100%;
      min-height: 0;
    }

    .rail {
      flex: 0 0 220px;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow-y: auto;
      background: var(--bg-1);
      border-right: 1px solid var(--border);
    }

    .rail-title {
      margin: 0;
      padding: var(--space-2) var(--space-3);
      font-size: var(--text-xs);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--fg-2);
      border-bottom: 1px solid var(--border);
    }

    .file {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 1px;
      width: 100%;
      padding: var(--space-2) var(--space-3);
      background: none;
      border: none;
      border-bottom: 1px solid var(--border);
      color: var(--fg-1);
      font: inherit;
      text-align: left;
      cursor: default;
    }

    .file:hover {
      background: var(--bg-hover);
    }

    .file.active {
      background: var(--accent-dim);
      color: var(--fg-0);
    }

    .file .name {
      font-size: var(--text-md);
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .file .kind {
      font-size: var(--text-xs);
      color: var(--st-conflict);
    }

    .bulk {
      margin-top: auto;
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      padding: var(--space-2);
      border-top: 1px solid var(--border);
    }

    .main {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }

    header {
      display: flex;
      align-items: center;
      gap: var(--space-3);
      flex: 0 0 auto;
      height: 32px;
      padding-inline: var(--space-3);
      background: var(--bg-2);
      border-bottom: 1px solid var(--border);
      font-size: var(--text-sm);
    }

    .path {
      font-family: var(--font-mono);
      color: var(--fg-0);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .counter {
      color: var(--fg-2);
      flex: 0 0 auto;
    }

    .spacer {
      flex: 1 1 auto;
    }

    .panes {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 1fr 1.2fr 1fr;
      gap: 1px;
      background: var(--border);
    }

    .side,
    .result {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: var(--bg-0);
    }

    h3 {
      margin: 0;
      padding: var(--space-1) var(--space-3);
      font-size: var(--text-xs);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--fg-2);
      background: var(--bg-1);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: var(--space-2);
    }

    .edited {
      text-transform: none;
      letter-spacing: 0;
      color: var(--warn);
    }

    pre,
    textarea {
      flex: 1 1 auto;
      min-height: 0;
      margin: 0;
      padding: var(--space-2);
      overflow: auto;
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      line-height: 1.5;
      white-space: pre;
      tab-size: 2;
    }

    pre {
      color: var(--fg-1);
      background: var(--bg-0);
    }

    textarea {
      resize: none;
      border: none;
      color: var(--fg-0);
      background: var(--bg-0);
      outline: none;
    }

    textarea:focus {
      box-shadow: inset 0 0 0 1px var(--accent);
    }

    .blocks {
      flex: 0 0 auto;
      max-height: 180px;
      overflow-y: auto;
      border-top: 1px solid var(--border);
      background: var(--bg-1);
    }

    .blocks-head {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding: var(--space-2) var(--space-3);
      font-size: var(--text-xs);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--fg-2);
      position: sticky;
      top: 0;
      background: var(--bg-1);
    }

    .block {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding: 2px var(--space-3) 4px;
    }

    .block.resolved .block-label {
      color: var(--ok);
    }

    .block-label {
      flex: 0 0 70px;
      font-size: var(--text-xs);
      color: var(--fg-2);
    }

    button {
      padding: 2px var(--space-2);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      background: var(--bg-3);
      color: var(--fg-1);
      font: inherit;
      font-size: var(--text-xs);
      cursor: pointer;
    }

    button:hover:not(:disabled) {
      background: var(--bg-hover);
      color: var(--fg-0);
    }

    button:disabled {
      opacity: 0.45;
      cursor: default;
    }

    button.active {
      border-color: var(--accent);
      color: var(--accent);
    }

    header button {
      font-size: var(--text-sm);
      padding: 3px var(--space-3);
    }

    .primary {
      border-color: transparent;
      background: var(--accent);
      color: var(--accent-fg);
      font-weight: 600;
    }

    .danger {
      border-color: color-mix(in srgb, var(--danger) 60%, transparent);
      color: var(--danger);
    }

    .binary-actions {
      display: flex;
      gap: var(--space-2);
      margin-top: var(--space-3);
    }
  `,
})
export class ConflictResolver implements OnInit {
  protected readonly store = inject(ConflictStore);

  readonly closed = output<void>();

  protected readonly options: readonly { choice: BlockChoice; label: string }[] = [
    { choice: 'ours', label: 'Ours' },
    { choice: 'theirs', label: 'Theirs' },
    { choice: 'oursThenTheirs', label: 'Both' },
    { choice: 'theirsThenOurs', label: 'Both, reversed' },
    { choice: 'base', label: 'Base' },
  ];

  private readonly opened = signal(false);

  protected readonly blocks = computed(
    () => this.store.segments().filter((s): s is ConflictSegment => s.kind === 'conflict'),
  );

  /** Refusing while markers remain is what stops a half-merged file from
   *  being committed as if it were resolved. */
  protected readonly canFinish = computed(() => !this.store.busy() && !this.store.hasMarkers());

  protected readonly finishHint = computed(() =>
    this.store.hasMarkers() ? 'The text still contains conflict markers.' : null,
  );

  async ngOnInit(): Promise<void> {
    if (this.opened()) return;
    this.opened.set(true);
    await this.store.open();
  }

  protected shortPath(path: string): string {
    const cut = path.lastIndexOf('/');
    return cut === -1 ? path : path.slice(cut + 1);
  }

  protected choiceFor(block: ConflictSegment): BlockChoice | null {
    return this.store.choices().get(block.index) ?? null;
  }

  protected kindLabel(kind: string): string {
    return KIND_LABELS[kind] ?? 'conflicted';
  }
}

const KIND_LABELS: Record<string, string> = {
  bothModified: 'both modified',
  bothAdded: 'both added',
  bothDeleted: 'both deleted',
  addedByUs: 'added by us',
  addedByThem: 'added by them',
  deletedByUs: 'deleted by us',
  deletedByThem: 'deleted by them',
};
