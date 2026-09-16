import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { RefDecoration } from '@gitide/ipc';

/**
 * A branch, remote branch or tag label attached to a commit row.
 *
 * The checked-out branch is marked with an explicit HEAD pill rather than just
 * bolder text: in a graph full of labels, "where am I" has to be answerable at
 * a glance, not by comparing font weights.
 */
@Component({
  selector: 'gi-ref-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-kind]': 'decoration().kind',
    '[class.head]': 'decoration().isHead',
    '[attr.title]': 'title()',
    '(contextmenu)': 'onMenu($event)',
  },
  template: `
    @if (decoration().isHead) {
      <span class="head-pill" aria-label="Checked out">HEAD</span>
    }
    <span class="glyph" aria-hidden="true">{{ glyph() }}</span>
    <span class="name">{{ decoration().name }}</span>
  `,
  styles: `
    :host {
      /* A named variable rather than the currentcolor keyword, which resolves
         against the element using it: the pill sets its own text colour, so
         it would end up with that dark text as its background. */
      --badge-colour: var(--fg-1);

      display: inline-flex;
      align-items: center;
      gap: 3px;
      flex: 0 0 auto;
      max-width: 240px;
      padding: 0 6px;
      height: 17px;
      border-radius: 9px;
      border: 1px solid var(--border-strong);
      background: var(--bg-3);
      color: var(--badge-colour);
      font-size: var(--text-xs);
      line-height: 1;
      white-space: nowrap;
      cursor: default;
    }

    :host([data-kind='localBranch']) {
      --badge-colour: var(--lane-0);
      border-color: color-mix(in srgb, var(--lane-0) 55%, transparent);
    }

    :host([data-kind='remoteBranch']) {
      --badge-colour: var(--fg-2);
      border-color: color-mix(in srgb, var(--fg-2) 55%, transparent);
    }

    :host([data-kind='tag']) {
      --badge-colour: var(--st-modified);
      border-color: color-mix(in srgb, var(--st-modified) 55%, transparent);
    }

    :host([data-kind='head']) {
      --badge-colour: var(--warn);
      border-color: var(--warn);
    }

    /* The branch you are on: filled, outlined and carrying the HEAD pill. */
    :host(.head) {
      background: color-mix(in srgb, var(--badge-colour) 20%, var(--bg-3));
      border-color: var(--badge-colour);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--badge-colour) 35%, transparent);
      font-weight: 600;
      padding-left: 3px;
    }

    .head-pill {
      display: inline-block;
      padding: 0 4px;
      border-radius: 7px;
      background: var(--badge-colour);
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.04em;
      line-height: 13px;
      /* Reads as a cut-out: the label takes the window background. */
      color: var(--bg-0);
    }

    .glyph {
      opacity: 0.85;
    }

    .name {
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `,
})
export class RefBadge {
  readonly decoration = input.required<RefDecoration>();

  /** Right-clicked; the graph turns this into a branch menu. */
  readonly menu = output<{ decoration: RefDecoration; event: MouseEvent }>();

  protected readonly glyph = computed(() => {
    switch (this.decoration().kind) {
      case 'tag':
        return '⌂';
      case 'remoteBranch':
        return '☁';
      case 'stash':
        return '≡';
      case 'head':
        return '◉';
      default:
        return '⑂';
    }
  });

  protected readonly title = computed(() => {
    const d = this.decoration();
    const kind =
      d.kind === 'localBranch'
        ? 'Branch'
        : d.kind === 'remoteBranch'
          ? 'Remote branch'
          : d.kind === 'tag'
            ? 'Tag'
            : d.kind === 'stash'
              ? 'Stash'
              : 'Detached HEAD';
    const lines = [d.isHead ? `${kind} ${d.name} — you are here` : `${kind} ${d.name}`];
    if (d.kind !== 'tag') lines.push('Right-click to merge, rebase or check out');
    return lines.join('\n');
  });

  protected onMenu(event: MouseEvent): void {
    // The row underneath has its own menu; the badge is more specific, so it
    // wins rather than opening both.
    event.stopPropagation();
    this.menu.emit({ decoration: this.decoration(), event });
  }
}
