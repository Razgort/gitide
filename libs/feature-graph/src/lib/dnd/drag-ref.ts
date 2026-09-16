import { DestroyRef, Directive, ElementRef, inject, input, signal } from '@angular/core';
import { DragRefs, type RefHandle } from './drag-refs';

/** How far the pointer has to travel before a press becomes a drag. */
const THRESHOLD = 4;

/**
 * Makes a branch label draggable.
 *
 * The threshold is what keeps clicking and right-clicking a label working:
 * without it every press would start a drag and the label would stop being a
 * button.
 */
@Directive({
  selector: '[giDragRef]',
  host: {
    '[class.gi-dragging]': 'dragging()',
    '(pointerdown)': 'onDown($event)',
    '(pointermove)': 'onMove($event)',
    '(pointerup)': 'onUp($event)',
    '(pointercancel)': 'onCancel()',
  },
})
export class DragRef {
  readonly giDragRef = input.required<RefHandle>();

  private readonly drags = inject(DragRefs);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private origin: { x: number; y: number } | null = null;
  private captured: number | null = null;
  protected readonly dragging = signal(false);

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.onCancel();
  };

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopListening());
  }

  protected onDown(event: PointerEvent): void {
    // Left button only; the right one belongs to the context menu.
    if (event.button !== 0) return;
    this.origin = { x: event.clientX, y: event.clientY };
  }

  protected onMove(event: PointerEvent): void {
    const origin = this.origin;
    if (!origin) return;

    if (!this.dragging()) {
      const far =
        Math.abs(event.clientX - origin.x) > THRESHOLD ||
        Math.abs(event.clientY - origin.y) > THRESHOLD;
      if (!far) return;
      this.begin(event);
    }

    // Stops the text selection a pointer drag would otherwise paint.
    event.preventDefault();
    this.drags.moveTo(event.clientX, event.clientY);
  }

  protected onUp(event: PointerEvent): void {
    const wasDragging = this.dragging();
    this.stopListening();
    this.origin = null;
    this.dragging.set(false);
    if (!wasDragging) return;

    // A drag that ends over a row is not also a click on it. The browser
    // synthesises the click after this, from the same press, so it has to be
    // swallowed rather than merely stopped here.
    event.preventDefault();
    event.stopPropagation();
    swallowNextClick();
    this.drags.end(event);
  }

  protected onCancel(): void {
    if (!this.dragging() && this.origin === null) return;
    this.stopListening();
    this.origin = null;
    this.dragging.set(false);
    this.drags.cancel();
  }

  private begin(event: PointerEvent): void {
    this.dragging.set(true);
    // Captured only now, not on the press. Capturing on pointerdown also
    // retargets the compatibility mouse events, which would send the click
    // meant for a checkbox inside the row to the row instead.
    this.host.nativeElement.setPointerCapture(event.pointerId);
    this.captured = event.pointerId;
    // One listener while a drag is in flight, rather than one per label for
    // the whole life of the window.
    document.addEventListener('keydown', this.onKey);
    this.drags.begin(this.giDragRef(), event.clientX, event.clientY);
  }

  private stopListening(): void {
    document.removeEventListener('keydown', this.onKey);
    const pointerId = this.captured;
    this.captured = null;
    if (pointerId === null) return;
    const element = this.host.nativeElement;
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
  }
}

/** Eat the click the browser is about to synthesise from this press. */
function swallowNextClick(): void {
  const block = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener('click', block, { capture: true, once: true });
  // If no click follows, for instance because the pointer ended over nothing,
  // the listener must not lie in wait for the next real one.
  setTimeout(() => document.removeEventListener('click', block, { capture: true }), 0);
}
