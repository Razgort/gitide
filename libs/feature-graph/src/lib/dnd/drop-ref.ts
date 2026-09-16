import { computed, DestroyRef, Directive, ElementRef, inject, input } from '@angular/core';
import { DragRefs, type DropTarget } from './drag-refs';

/**
 * Marks an element as somewhere a dragged branch can land.
 *
 * The highlight only appears while a drag is in flight, so the class costs
 * nothing the rest of the time.
 */
@Directive({
  selector: '[giDropRef]',
  host: { '[class.gi-drop-over]': 'over()' },
})
export class DropRef {
  readonly giDropRef = input.required<DropTarget | null>();

  private readonly drags = inject(DragRefs);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly over = computed(
    () => this.drags.source() !== null && this.drags.isOver(this.host.nativeElement),
  );

  constructor() {
    const unregister = this.drags.register(this.host.nativeElement, () => this.giDropRef());
    inject(DestroyRef).onDestroy(unregister);
  }
}
