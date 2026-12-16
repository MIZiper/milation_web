export interface PointerReorderOptions {
  event: PointerEvent;
  container: HTMLElement;
  itemSelector: string;
  axis: 'vertical' | 'horizontal';
  draggedId: string;
  onStart?: () => void;
  onMove: (indexAmongOthers: number) => void;
  onEnd?: () => void;
}

/**
 * Starts a pointer-based drag reorder. Items are expected to carry
 * `data-order-id` and to be laid out in the same order as the underlying list.
 */
export function startPointerReorder(options: PointerReorderOptions): void {
  const { event, container, itemSelector, axis, draggedId, onMove, onEnd } = options;

  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  options.onStart?.();

  const handlers = {
    move(ev: PointerEvent) {
      if (ev.pointerId !== event.pointerId) return;
      const items = Array.from(container.querySelectorAll<HTMLElement>(itemSelector))
        .filter(el => el.dataset.orderId !== draggedId);
      const coord = axis === 'horizontal' ? ev.clientX : ev.clientY;
      let index = 0;
      for (const el of items) {
        const rect = el.getBoundingClientRect();
        const midpoint = axis === 'horizontal'
          ? rect.left + rect.width / 2
          : rect.top + rect.height / 2;
        if (coord > midpoint) index++;
        else break;
      }
      onMove(index);
    },
    end(ev: PointerEvent) {
      if (ev.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', handlers.move);
      window.removeEventListener('pointerup', handlers.end);
      window.removeEventListener('pointercancel', handlers.end);
      onEnd?.();
    },
  };

  window.addEventListener('pointermove', handlers.move);
  window.addEventListener('pointerup', handlers.end);
  window.addEventListener('pointercancel', handlers.end);
}
