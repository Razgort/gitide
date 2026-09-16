import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { RefDecoration } from '@gitide/ipc';
import { GraphLanes } from './graph-lanes';
import type { LaidOutRow } from './layout/graph-types';
import { RefBadge } from './ref-badge';

/** How many badges fit before the rest collapse into a counter. */
const MAX_BADGES = 3;

/** One line of the commit list: lanes, labels, subject, author, date, id. */
@Component({
  selector: 'gi-graph-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GraphLanes, RefBadge],
  host: {
    role: 'option',
    '[attr.aria-selected]': 'selected()',
    '[class.selected]': 'selected()',
    '[attr.data-kind]': 'row().input.kind',
    '[class.is-head]': 'isHead()',
    '(click)': 'activate.emit(row())',
    '(contextmenu)': 'menu.emit({ row: row(), event: $event })',
  },
  template: `
    <gi-graph-lanes [row]="row()" [lanes]="lanes()" />

    <span class="subject" [attr.title]="tooltip()">
      @for (badge of visibleBadges(); track badge.kind + badge.name) {
        <gi-ref-badge [decoration]="badge" (menu)="refMenu.emit($event)" />
      }
      @if (hiddenBadgeCount() > 0) {
        <span class="more" [attr.title]="hiddenNames()">+{{ hiddenBadgeCount() }}</span>
      }
      <span class="text">{{ text() }}</span>
    </span>

    <span class="author">{{ author() }}</span>
    <span class="date">{{ date() }}</span>
    <span class="oid">{{ shortOid() }}</span>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) 140px 110px 64px;
      align-items: center;
      gap: var(--space-2);
      height: var(--row-height);
      padding-right: var(--space-3);
      font-size: var(--text-md);
      color: var(--fg-1);
      cursor: default;
      user-select: none;
      white-space: nowrap;
      position: relative;
    }

    :host(:hover) {
      background: var(--bg-hover);
    }

    :host(.selected) {
      background: var(--accent-dim);
      color: var(--fg-0);
    }

    /* A rail down the left edge, so the commit you are on stays findable
       while scrolling past hundreds of rows. */
    :host(.is-head)::before {
      content: '';
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 2px;
      background: var(--accent);
    }

    :host(.is-head) {
      background: color-mix(in srgb, var(--accent) 7%, transparent);
    }

    :host(.is-head.selected) {
      background: var(--accent-dim);
    }

    :host([data-kind='wip']) .text,
    :host([data-kind='stash']) .text {
      font-style: italic;
      color: var(--fg-2);
    }

    .subject {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-width: 0;
      overflow: hidden;
    }

    .text {
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }

    .more {
      flex: 0 0 auto;
      font-size: var(--text-xs);
      color: var(--fg-2);
      padding: 0 4px;
      border: 1px solid var(--border);
      border-radius: 9px;
    }

    .author,
    .date {
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--fg-2);
      font-size: var(--text-sm);
    }

    .oid {
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      color: var(--fg-2);
      text-align: right;
    }
  `,
})
export class GraphRow {
  readonly row = input.required<LaidOutRow>();
  readonly lanes = input.required<number>();
  readonly selected = input(false);

  readonly activate = output<LaidOutRow>();
  readonly menu = output<{ row: LaidOutRow; event: MouseEvent }>();
  readonly refMenu = output<{ decoration: RefDecoration; event: MouseEvent }>();

  /** True for the row HEAD points at, wherever the user has scrolled to. */
  protected readonly isHead = computed(() =>
    (this.row().input.refs ?? []).some((ref) => ref.isHead),
  );

  private readonly badges = computed<readonly RefDecoration[]>(() => {
    const input = this.row().input;
    // HEAD first, then branches, then everything else: the labels that say
    // "you are here" should not be the ones pushed into the overflow counter.
    return [...(input.refs ?? [])].sort((a, b) => rank(a) - rank(b));
  });

  protected readonly visibleBadges = computed(() => this.badges().slice(0, MAX_BADGES));
  protected readonly hiddenBadgeCount = computed(() =>
    Math.max(0, this.badges().length - MAX_BADGES),
  );
  protected readonly hiddenNames = computed(() =>
    this.badges()
      .slice(MAX_BADGES)
      .map((b) => b.name)
      .join('\n'),
  );

  protected readonly text = computed(() => {
    const input = this.row().input;
    return input.commit?.subject ?? input.label ?? '';
  });

  protected readonly author = computed(() => this.row().input.commit?.author.name ?? '');

  protected readonly date = computed(() => {
    const time = this.row().input.commit?.author.time;
    return time === undefined ? '' : relativeDate(time);
  });

  protected readonly shortOid = computed(() => {
    const input = this.row().input;
    return input.kind === 'commit' ? input.id.slice(0, 7) : '';
  });

  protected readonly tooltip = computed(() => {
    const commit = this.row().input.commit;
    if (!commit) return this.text();
    const when = new Date(commit.author.time * 1000).toLocaleString();
    const body = commit.body ? `\n\n${commit.body}` : '';
    return `${commit.subject}${body}\n\n${commit.author.name} <${commit.author.email}>\n${when}`;
  });
}

function rank(decoration: RefDecoration): number {
  if (decoration.isHead) return 0;
  switch (decoration.kind) {
    case 'localBranch':
      return 1;
    case 'tag':
      return 2;
    case 'remoteBranch':
      return 3;
    default:
      return 4;
  }
}

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];

/** "3 days ago" reads faster than a timestamp when scanning a list. */
function relativeDate(unixSeconds: number): string {
  const delta = unixSeconds - Date.now() / 1000;
  const magnitude = Math.abs(delta);
  for (const [unit, seconds] of UNITS) {
    if (magnitude >= seconds) {
      return RELATIVE.format(Math.round(delta / seconds), unit);
    }
  }
  return RELATIVE.format(Math.round(delta), 'second');
}
