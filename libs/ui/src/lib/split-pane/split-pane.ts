import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';

/**
 * A two-pane split with a draggable gutter.
 *
 * Deliberately not a general n-way splitter: every split in this app has a
 * fixed-size side and a flexible one, which is a much simpler problem. The
 * fixed side's width is an input so the caller owns persistence.
 */
@Component({
  selector: 'gi-split-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-side]': 'side()' },
  template: `
    <div class="pane pane--fixed" [style.width.px]="clampedSize()">
      <ng-content select="[giSplitFixed]" />
    </div>
    <div
      class="gutter"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      [attr.aria-label]="label()"
      [attr.aria-valuenow]="clampedSize()"
      [attr.aria-valuemin]="min()"
      [attr.aria-valuemax]="max()"
      [class.gutter--dragging]="dragging()"
      (pointerdown)="onPointerDown($event)"
      (pointermove)="onPointerMove($event)"
      (pointerup)="onPointerUp($event)"
      (pointercancel)="onPointerUp($event)"
      (keydown)="onKeydown($event)"
      (dblclick)="reset()"
    ></div>
    <div class="pane pane--flex">
      <ng-content />
    </div>
  `,
  styles: `
    :host {
      display: flex;
      min-width: 0;
      min-height: 0;
      height: 100%;
      overflow: hidden;
    }

    .pane {
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .pane--fixed {
      flex: 0 0 auto;
    }

    .pane--flex {
      flex: 1 1 auto;
    }

    .gutter {
      flex: 0 0 auto;
      width: 5px;
      margin-inline: -2px;
      cursor: col-resize;
      background: transparent;
      position: relative;
      z-index: 1;
      touch-action: none;
    }

    .gutter::after {
      content: '';
      position: absolute;
      inset-block: 0;
      left: 2px;
      width: 1px;
      background: var(--border);
    }

    .gutter:hover::after,
    .gutter--dragging::after,
    .gutter:focus-visible::after {
      background: var(--accent);
      width: 2px;
    }

    .gutter:focus-visible {
      outline: none;
    }

    :host([data-side='end']) {
      flex-direction: row-reverse;
    }
  `,
})
export class SplitPane {
  /** Width of the fixed pane, in pixels. */
  readonly size = input.required<number>();
  readonly min = input(180);
  readonly max = input(640);
  readonly label = input('Resize panel');
  /** `start` puts the fixed pane on the left, `end` on the right. */
  readonly side = input<'start' | 'end'>('start');

  readonly sizeChange = output<number>();

  protected readonly dragging = signal(false);
  private startX = 0;
  private startSize = 0;

  protected readonly clampedSize = computed(() =>
    Math.min(Math.max(this.size(), this.min()), this.max()),
  );

  protected onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    this.dragging.set(true);
    this.startX = event.clientX;
    this.startSize = this.clampedSize();
  }

  protected onPointerMove(event: PointerEvent): void {
    if (!this.dragging()) return;
    const delta = event.clientX - this.startX;
    // Dragging the gutter of a right-hand pane grows it the other way.
    const direction = this.side() === 'end' ? -1 : 1;
    this.emit(this.startSize + delta * direction);
  }

  protected onPointerUp(event: PointerEvent): void {
    if (!this.dragging()) return;
    (event.target as HTMLElement).releasePointerCapture?.(event.pointerId);
    this.dragging.set(false);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const step = event.shiftKey ? 40 : 10;
    const direction = this.side() === 'end' ? -1 : 1;
    if (event.key === 'ArrowLeft') {
      this.emit(this.clampedSize() - step * direction);
    } else if (event.key === 'ArrowRight') {
      this.emit(this.clampedSize() + step * direction);
    } else {
      return;
    }
    event.preventDefault();
  }

  protected reset(): void {
    this.emit((this.min() + this.max()) / 3);
  }

  private emit(next: number): void {
    const clamped = Math.round(Math.min(Math.max(next, this.min()), this.max()));
    if (clamped !== this.clampedSize()) this.sizeChange.emit(clamped);
  }
}
