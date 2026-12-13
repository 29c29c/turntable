import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type { Column } from '../../server/planning';

type Drop = { id: string; side: 'before' | 'after' };
export function reorder(columns: Column[], ids: string[], target: Drop) {
  const rest = columns.filter((c) => !ids.includes(c.id));
  const index = rest.findIndex((c) => c.id === target.id);
  if (index < 0) return columns;
  rest.splice(
    index + Number(target.side === 'after'),
    0,
    ...columns.filter((c) => ids.includes(c.id)),
  );
  return rest.every((c, i) => c === columns[i]) ? columns : rest;
}

// Reorder by stable IDs. A subject moves as a unit and snaps to the outer
// edges of the target subject. Read-only mappings are derived from the resulting order.
export function useHeaderDrag(
  grid: RefObject<HTMLDivElement | null>,
  columns: Column[],
  save: (columns: Column[], focus?: string) => void,
) {
  const [moving, setMoving] = useState<string[]>([]);
  const [drop, setDrop] = useState<Drop>();
  const cleanup = useRef<() => void>(() => {});
  const suppress = useRef(false);
  useEffect(() => () => cleanup.current(), [columns]);
  function start(ev: ReactPointerEvent, source: Column, group = false) {
    suppress.current = false;
    if (ev.button !== 0 || !ev.isPrimary || source.type === 'review') return;
    cleanup.current();
    const node = ev.currentTarget,
      port = grid.current;
    if (!port) return;
    const ids = group
      ? columns.filter((c) => c.subject === source.subject && !c.archivedOn).map((c) => c.id)
      : [source.id];
    let dragging = false,
      target: Drop | undefined;
    const x = ev.clientX,
      y = ev.clientY,
      pointer = ev.pointerId;
    const timer = window.setTimeout(() => {
      if (!node.isConnected) return;
      dragging = true;
      node.setPointerCapture(pointer);
      suppress.current = true;
      setMoving(ids);
    }, 280);
    function move(e: PointerEvent) {
      if (pointer !== e.pointerId || !port) return;
      if (!dragging) {
        if (Math.hypot(e.clientX - x, e.clientY - y) > 7) cancel();
        return;
      }
      e.preventDefault();
      const edge = port.getBoundingClientRect();
      const left = port.querySelector('.sheet-head > .frozen')!.getBoundingClientRect().right;
      if (e.clientX > edge.right - 22) port.scrollLeft += 24;
      if (e.clientX < left + 22) port.scrollLeft -= 24;
      const headers = Array.from(port.querySelectorAll<HTMLElement>('.col-title[data-header-id]'));
      const pos = Math.max(left + 1, e.clientX);
      const hit = headers.find((h) => h.getBoundingClientRect().right >= pos) ?? headers.at(-1);
      const column = columns.find((c) => c.id === hit?.dataset.headerId);
      target = undefined;
      if (column && hit && !ids.includes(column.id)) {
        const matching =
          group && column.subject
            ? headers.filter((h) => h.dataset.subject === column.subject)
            : [hit];
        const before =
          pos <
          (matching[0].getBoundingClientRect().left +
            matching.at(-1)!.getBoundingClientRect().right) /
            2;
        target = {
          id: (before ? matching[0] : matching.at(-1)!).dataset.headerId!,
          side: before ? 'before' : 'after',
        };
      }
      setDrop(target);
    }
    function cancel() {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      if (dragging) {
        setMoving([]);
        setDrop(undefined);
      }
      cleanup.current = () => {};
    }
    function finish(e: PointerEvent) {
      if (e.pointerId !== pointer) return;
      cancel();
      if (!dragging || !target) return;
      const next = reorder(columns, ids, target);
      if (next !== columns) save(next, source.id);
    }
    cleanup.current = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
  }
  return { moving, drop, start, suppress };
}
