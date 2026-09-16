import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { RefDecoration } from '@gitide/ipc';

/** A branch, remote branch or tag label attached to a commit row. */
@Component({
  selector: 'gi-ref-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-kind]': 'decoration().kind',
    '[class.head]': 'decoration().isHead',
    '[attr.title]': 'title()',
  },
  template: `
    <span class="glyph" aria-hidden="true">{{ glyph() }}</span>
    <span class="name">{{ decoration().name }}</span>
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      flex: 0 0 auto;
      max-width: 220px;
      padding: 0 6px;
      height: 17px;
      border-radius: 9px;
      border: 1px solid var(--border-strong);
      background: var(--bg-3);
      color: var(--fg-1);
      font-size: var(--text-xs);
      line-height: 1;
      white-space: nowrap;
    }

    :host([data-kind='localBranch']) {
      border-color: color-mix(in srgb, var(--lane-0) 55%, transparent);
      color: var(--lane-0);
    }

    :host([data-kind='remoteBranch']) {
      border-color: color-mix(in srgb, var(--fg-2) 55%, transparent);
      color: var(--fg-2);
    }

    :host([data-kind='tag']) {
      border-color: color-mix(in srgb, var(--st-modified) 55%, transparent);
      color: var(--st-modified);
    }

    :host([data-kind='head']) {
      border-color: var(--warn);
      color: var(--warn);
    }

    :host(.head) {
      background: color-mix(in srgb, currentcolor 18%, var(--bg-3));
      font-weight: 600;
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
    return d.isHead ? `${kind} ${d.name} (checked out)` : `${kind} ${d.name}`;
  });
}
