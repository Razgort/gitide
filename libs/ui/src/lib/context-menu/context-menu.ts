import { ChangeDetectionStrategy, Component, Service, computed, inject, signal } from '@angular/core';

/** One entry of a context menu. */
export interface MenuItem {
  readonly label: string;
  readonly run?: () => void | Promise<void>;
  readonly disabled?: boolean;
  /** Renders in the danger colour, for actions that lose work. */
  readonly destructive?: boolean;
  /** A horizontal rule instead of an entry. */
  readonly separator?: boolean;
  /** `undefined` is allowed explicitly, so a caller can compute it inline
   *  under `exactOptionalPropertyTypes`. */
  readonly hint?: string | undefined;
}

interface OpenMenu {
  readonly x: number;
  readonly y: number;
  readonly items: readonly MenuItem[];
}

/** Estimated size, used only to keep the menu inside the window. */
const ITEM_HEIGHT = 26;
const SEPARATOR_HEIGHT = 7;
/* Branch names are long and the menu labels embed them, so this is wide
   enough that the useful half survives the ellipsis. */
const MENU_WIDTH = 340;
const MARGIN = 8;

@Service()
export class ContextMenuService {
  private readonly _open = signal<OpenMenu | null>(null);
  readonly open = this._open.asReadonly();

  /** Show a menu at the pointer, dropping entries that are not applicable. */
  show(event: MouseEvent, items: readonly (MenuItem | null | false)[]): void {
    const visible = items.filter((item): item is MenuItem => Boolean(item));
    if (visible.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this._open.set({ x: event.clientX, y: event.clientY, items: visible });
  }

  close(): void {
    this._open.set(null);
  }
}

/** Renders the open context menu. Mounted once, at the app shell. */
@Component({
  selector: 'gi-context-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'service.close()',
    '(window:resize)': 'service.close()',
  },
  template: `
    @if (menu(); as menu) {
      <div class="backdrop" (click)="service.close()" (contextmenu)="onBackdropMenu($event)"></div>
      <div
        class="menu"
        role="menu"
        [style.left.px]="position().x"
        [style.top.px]="position().y"
        [style.width.px]="width"
      >
        @for (item of menu.items; track $index) {
          @if (item.separator) {
            <hr />
          } @else {
            <button
              type="button"
              role="menuitem"
              [disabled]="item.disabled"
              [class.destructive]="item.destructive"
              [attr.title]="item.hint ?? item.label"
              (click)="pick(item)"
            >
              {{ item.label }}
            </button>
          }
        }
      </div>
    }
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 70;
    }

    .menu {
      position: fixed;
      z-index: 71;
      padding: var(--space-1) 0;
      background: var(--bg-3);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-2);
      max-height: 80vh;
      overflow-y: auto;
    }

    button {
      display: block;
      width: 100%;
      text-align: left;
      padding: 4px var(--space-3);
      background: none;
      border: none;
      color: var(--fg-1);
      font: inherit;
      font-size: var(--text-md);
      cursor: default;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    button:hover:not(:disabled) {
      background: var(--accent);
      color: var(--accent-fg);
    }

    button:disabled {
      color: var(--fg-2);
      opacity: 0.6;
    }

    button.destructive {
      color: var(--danger);
    }

    button.destructive:hover:not(:disabled) {
      background: var(--danger);
      color: #fff;
    }

    hr {
      margin: var(--space-1) 0;
      border: none;
      border-top: 1px solid var(--border);
    }
  `,
})
export class ContextMenu {
  protected readonly service = inject(ContextMenuService);
  protected readonly menu = this.service.open;
  protected readonly width = MENU_WIDTH;

  /** Nudge the menu so it never opens off the edge of the window. */
  protected readonly position = computed(() => {
    const menu = this.menu();
    if (!menu) return { x: 0, y: 0 };

    const height = menu.items.reduce(
      (total, item) => total + (item.separator ? SEPARATOR_HEIGHT : ITEM_HEIGHT),
      2 * MARGIN,
    );
    const maxX = window.innerWidth - MENU_WIDTH - MARGIN;
    const maxY = window.innerHeight - Math.min(height, window.innerHeight * 0.8) - MARGIN;

    return {
      x: Math.max(MARGIN, Math.min(menu.x, maxX)),
      y: Math.max(MARGIN, Math.min(menu.y, maxY)),
    };
  });

  protected pick(item: MenuItem): void {
    this.service.close();
    void item.run?.();
  }

  /** A right-click outside the menu closes it rather than opening the
   *  browser's own menu on the backdrop. */
  protected onBackdropMenu(event: MouseEvent): void {
    event.preventDefault();
    this.service.close();
  }
}
