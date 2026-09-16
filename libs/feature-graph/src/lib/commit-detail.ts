import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';
import type { ChangeStatus, ChangedFile, Signature } from '@gitide/ipc';
import { EmptyState } from '@gitide/ui';
import { CommitDetailStore } from './commit-detail-store';
import { absoluteDate, relativeDate } from './relative-date';

/** A file of a commit the user asked to see. */
export interface CommitFileSelection {
  readonly oid: string;
  /** The parent the diff is taken against, which a merge lets you choose. */
  readonly parent: string | null;
  readonly path: string;
  readonly origPath: string | null;
}

/**
 * What a commit contains: its message, who wrote it and when, and the files
 * it touched.
 *
 * Takes the place of the staging panel while a commit is selected in the
 * graph, because the two answer the same question about different points in
 * time and competing for the same strip of screen would help nobody.
 */
@Component({
  selector: 'gi-commit-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState],
  template: `
    @if (store.error(); as error) {
      <gi-empty-state title="This commit could not be read" [hint]="error.message" />
    } @else if (store.commit(); as commit) {
      <div class="panel">
        <header class="message">
          <h1>{{ commit.subject }}</h1>
          @if (commit.body) {
            <pre class="body">{{ commit.body }}</pre>
          }
        </header>

        <dl class="meta">
          <dt>Author</dt>
          <dd [attr.title]="commit.author.email">
            {{ commit.author.name }}
            <span class="when" [attr.title]="absolute(commit.author.time)">
              {{ relative(commit.author.time) }}
            </span>
          </dd>

          @if (committerDiffers()) {
            <dt>Committer</dt>
            <dd [attr.title]="commit.committer.email">
              {{ commit.committer.name }}
              <span class="when" [attr.title]="absolute(commit.committer.time)">
                {{ relative(commit.committer.time) }}
              </span>
            </dd>
          }

          <dt>Commit</dt>
          <dd>
            <button
              type="button"
              class="oid"
              title="Copy the full commit id"
              (click)="copy(commit.oid)"
            >
              {{ commit.oid }}
            </button>
          </dd>

          @if (commit.parents.length > 0) {
            <dt>{{ commit.parents.length > 1 ? 'Parents' : 'Parent' }}</dt>
            <dd class="parents">
              @for (parent of commit.parents; track parent) {
                <button
                  type="button"
                  class="oid link"
                  [attr.title]="'Select ' + parent"
                  (click)="goTo.emit(parent)"
                >
                  {{ short(parent) }}
                </button>
              }
            </dd>
          }
        </dl>

        @if (store.isMerge()) {
          <div class="compare">
            <span class="label">Compared to</span>
            @for (parent of store.parents(); track parent; let i = $index) {
              <button
                type="button"
                class="pill"
                [class.on]="store.parentIndex() === i"
                [attr.title]="parent"
                (click)="store.parentIndex.set(i)"
              >
                {{ i === 0 ? 'first parent' : 'parent ' + (i + 1) }}
              </button>
            }
          </div>
        }

        <section class="files">
          <header class="section">
            <h2>Files</h2>
            <span class="count">{{ files().length }}</span>
          </header>

          <div class="list" role="listbox" aria-label="Files in this commit">
            @for (file of files(); track file.path) {
              <div
                class="row"
                role="option"
                tabindex="0"
                [attr.aria-selected]="false"
                [attr.title]="fileTitle(file)"
                (click)="open(file)"
                (keydown.enter)="open(file)"
              >
                <span class="badge" [attr.data-change]="file.change">{{ letter(file) }}</span>
                <span class="path">
                  @if (directory(file); as dir) {
                    <span class="dir">{{ dir }}</span>
                  }
                  <span class="name">{{ filename(file) }}</span>
                </span>
                @if (file.origPath) {
                  <span class="from">&larr; {{ file.origPath }}</span>
                }
              </div>
            } @empty {
              <p class="none">
                {{ store.loading() ? 'Reading the commit…' : 'This commit changed no files.' }}
              </p>
            }
          </div>
        </section>
      </div>
    } @else {
      <gi-empty-state title="No commit selected" hint="Pick a commit in the graph." />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--bg-1);
    }

    .panel {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
    }

    /* The message and the file list scroll apart. A commit body can run to a
       whole pull-request description, and in one shared scroller it pushes
       the files, which are what most visits are after, off the panel. */
    .message {
      flex: 0 1 auto;
      min-height: 0;
      max-height: 45%;
      overflow-y: auto;
      padding: var(--space-3);
      border-bottom: 1px solid var(--border);
    }

    h1 {
      margin: 0;
      font-size: var(--text-lg);
      font-weight: 600;
      line-height: 1.35;
      color: var(--fg-0);
      overflow-wrap: anywhere;
    }

    .body {
      margin: var(--space-3) 0 0;
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      line-height: 1.5;
      color: var(--fg-1);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .meta {
      flex: 0 0 auto;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 2px var(--space-3);
      margin: 0;
      padding: var(--space-3);
      font-size: var(--text-sm);
      border-bottom: 1px solid var(--border);
    }

    dt {
      color: var(--fg-2);
      white-space: nowrap;
    }

    dd {
      margin: 0;
      min-width: 0;
      color: var(--fg-1);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .when {
      color: var(--fg-2);
    }

    .oid {
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      background: none;
      border: none;
      padding: 0;
      color: var(--fg-1);
      cursor: pointer;
      overflow-wrap: anywhere;
    }

    .oid:hover {
      color: var(--fg-0);
      text-decoration: underline;
    }

    .link {
      color: var(--accent);
    }

    .parents {
      display: flex;
      gap: var(--space-2);
      flex-wrap: wrap;
      white-space: normal;
    }

    .compare {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding: var(--space-2) var(--space-3);
      border-bottom: 1px solid var(--border);
      font-size: var(--text-sm);
    }

    .compare .label {
      color: var(--fg-2);
    }

    .pill {
      padding: 1px 8px;
      border-radius: 9px;
      border: 1px solid var(--border-strong);
      background: var(--bg-3);
      color: var(--fg-1);
      font-size: var(--text-xs);
      cursor: pointer;
    }

    .pill.on {
      background: var(--accent-dim);
      border-color: var(--accent);
      color: var(--fg-0);
    }

    /* Never smaller than a few rows, so a long message cannot squeeze the
       list down to nothing. */
    .files {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 160px;
    }

    .section {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      height: 26px;
      padding-inline: var(--space-3);
      background: var(--bg-2);
      border-block: 1px solid var(--border);
    }

    .list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
    }

    h2 {
      margin: 0;
      font-size: var(--text-xs);
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--fg-1);
    }

    .count {
      margin-left: auto;
      font-size: var(--text-xs);
      color: var(--fg-2);
      font-variant-numeric: tabular-nums;
    }

    .row {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      height: var(--row-height);
      padding-inline: var(--space-3);
      font-size: var(--text-md);
      color: var(--fg-1);
      cursor: default;
      user-select: none;
      outline: none;
    }

    .row:hover {
      background: var(--bg-hover);
    }

    .row:focus-visible {
      box-shadow: inset 0 0 0 1px var(--accent);
    }

    .badge {
      flex: 0 0 auto;
      width: 14px;
      text-align: center;
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      font-weight: 600;
      color: var(--st-modified);
    }

    .badge[data-change='added'] {
      color: var(--st-added);
    }
    .badge[data-change='deleted'] {
      color: var(--st-deleted);
    }
    .badge[data-change='renamed'] {
      color: var(--st-renamed);
    }
    .badge[data-change='copied'] {
      color: var(--st-copied);
    }
    .badge[data-change='unmerged'] {
      color: var(--st-conflict);
    }

    .path {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: baseline;
      gap: 2px;
      white-space: nowrap;
      overflow: hidden;
    }

    /* The directory gives way first, so the filename survives as long as
       there is room for it. */
    .dir {
      flex: 0 100 auto;
      min-width: 0;
      color: var(--fg-2);
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .name {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .from {
      flex: 0 0 auto;
      color: var(--fg-2);
      font-size: var(--text-sm);
      max-width: 40%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .none {
      margin: 0;
      padding: var(--space-2) var(--space-3);
      font-size: var(--text-sm);
      color: var(--fg-2);
    }
  `,
})
export class CommitDetail {
  protected readonly store = inject(CommitDetailStore);

  /** A file was picked; the shell opens its diff in the centre pane. */
  readonly fileSelected = output<CommitFileSelection>();
  /** A parent was clicked; the shell selects it in the graph. */
  readonly goTo = output<string>();

  protected readonly files = computed<readonly ChangedFile[]>(
    () => this.store.detail()?.files ?? [],
  );

  protected readonly committerDiffers = computed(() => {
    const commit = this.store.commit();
    if (!commit) return false;
    return !sameSignature(commit.author, commit.committer);
  });

  protected readonly relative = relativeDate;
  protected readonly absolute = absoluteDate;

  protected short(oid: string): string {
    return oid.slice(0, 7);
  }

  protected open(file: ChangedFile): void {
    const commit = this.store.commit();
    if (!commit) return;
    this.fileSelected.emit({
      oid: commit.oid,
      parent: this.store.detail()?.comparedTo ?? null,
      path: file.path,
      origPath: file.origPath,
    });
  }

  protected copy(text: string): void {
    void navigator.clipboard?.writeText(text);
  }

  protected letter(file: ChangedFile): string {
    return LETTERS[file.change];
  }

  protected directory(file: ChangedFile): string | null {
    const cut = file.path.lastIndexOf('/');
    return cut === -1 ? null : file.path.slice(0, cut + 1);
  }

  protected filename(file: ChangedFile): string {
    return file.path.slice(file.path.lastIndexOf('/') + 1);
  }

  protected fileTitle(file: ChangedFile): string {
    const base = file.origPath ? `${file.origPath} → ${file.path}` : file.path;
    const score = file.renameScore === null ? '' : ` ${file.renameScore}%`;
    return `${base} — ${LABELS[file.change]}${score}`;
  }
}

function sameSignature(a: Signature, b: Signature): boolean {
  return a.name === b.name && a.email === b.email && a.time === b.time;
}

const LETTERS: Record<ChangeStatus, string> = {
  added: 'A',
  copied: 'C',
  deleted: 'D',
  modified: 'M',
  renamed: 'R',
  typeChanged: 'T',
  unmerged: '!',
  unknown: '·',
};

const LABELS: Record<ChangeStatus, string> = {
  added: 'Added',
  copied: 'Copied',
  deleted: 'Deleted',
  modified: 'Modified',
  renamed: 'Renamed',
  typeChanged: 'Type changed',
  unmerged: 'Conflicted',
  unknown: 'Changed',
};
