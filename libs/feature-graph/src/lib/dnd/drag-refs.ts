import { Service, signal } from '@angular/core';
import type { RefKind } from '@gitide/ipc';

/** A branch, remote branch or tag being dragged, named rather than resolved. */
export interface RefHandle {
  readonly kind: RefKind;
  readonly name: string;
}

/** Where a drag can land. */
export type DropTarget =
  | { readonly kind: 'ref'; readonly ref: RefHandle }
  | { readonly kind: 'commit'; readonly oid: string; readonly label: string };

/** A completed drag, for whoever decides what it means. */
export interface RefDrop {
  readonly source: RefHandle;
  readonly target: DropTarget;
  /** Where the pointer was released, so a menu can open there. */
  readonly event: MouseEvent;
}

/**
 * Dragging a branch onto something else.
 *
 * Built on pointer events rather than HTML5 drag and drop, which Tauri
 * intercepts at the webview level to accept dropped folders: a native drag
 * inside the window would be swallowed by that. Pointer events also give a
 * ghost we can style and a cancel key, neither of which native drag offers.
 */
@Service()
export class DragRefs {
  private readonly _source = signal<RefHandle | null>(null);
  /** The element currently under the pointer, if it accepts the drag. */
  private readonly _over = signal<Element | null>(null);

  readonly source = this._source.asReadonly();
  readonly over = this._over.asReadonly();

  private readonly targets = new Map<Element, () => DropTarget | null>();
  private handler: ((drop: RefDrop) => void) | null = null;
  private ghost: HTMLElement | null = null;

  /** The shell registers what a drop should do. */
  setHandler(handler: (drop: RefDrop) => void): void {
    this.handler = handler;
  }

  /**
   * Accept drops on an element.
   *
   * The target is read through a function, not stored, so a row that is
   * recycled by the virtual scroller keeps answering for whatever it shows
   * now rather than for what it showed when it was registered.
   */
  register(element: Element, target: () => DropTarget | null): () => void {
    this.targets.set(element, target);
    return () => this.targets.delete(element);
  }

  begin(source: RefHandle, x: number, y: number): void {
    this._source.set(source);
    this.showGhost(source.name, x, y);
  }

  moveTo(x: number, y: number): void {
    if (!this._source()) return;
    this.placeGhost(x, y);
    this._over.set(this.targetElementAt(x, y));
  }

  /** Finish the drag, handing the drop on if it landed on something. */
  end(event: MouseEvent): void {
    const source = this._source();
    const element = this.targetElementAt(event.clientX, event.clientY);
    this.cancel();
    if (!source || !element) return;

    const target = this.targets.get(element)?.();
    if (!target) return;
    // Dropping a branch on itself is the one gesture that means nothing.
    if (target.kind === 'ref' && target.ref.name === source.name && target.ref.kind === source.kind) {
      return;
    }
    this.handler?.({ source, target, event });
  }

  cancel(): void {
    this._source.set(null);
    this._over.set(null);
    this.ghost?.remove();
    this.ghost = null;
  }

  /** True when this element is the one the pointer is over. */
  isOver(element: Element): boolean {
    return this._over() === element;
  }

  private targetElementAt(x: number, y: number): Element | null {
    // The ghost does not take pointer events, so this sees through it.
    let node = document.elementFromPoint(x, y);
    while (node) {
      // Registered but currently landing nowhere, such as the uncommitted
      // changes row: fall through to whatever is behind it.
      if (this.targets.get(node)?.() != null) return node;
      node = node.parentElement;
    }
    return null;
  }

  private showGhost(label: string, x: number, y: number): void {
    const ghost = document.createElement('div');
    ghost.className = 'gi-drag-ghost';
    ghost.textContent = label;
    document.body.append(ghost);
    this.ghost = ghost;
    this.placeGhost(x, y);
  }

  private placeGhost(x: number, y: number): void {
    if (!this.ghost) return;
    this.ghost.style.left = `${x + 12}px`;
    this.ghost.style.top = `${y + 12}px`;
  }
}
