import { useMemo, useRef, useState } from 'react';

export type DropPoint = { x: number; y: number };
type Rect = { left: number; top: number; right: number; bottom: number };
export type DropTargetEntry = { key: string; setOver: (over: boolean) => void; rect?: Rect | null };

/**
 * Drag one item onto a keyed target. On web the browser's own drag events report the target; on phones
 * and tablets the finger's position is compared with each target's measured rectangle.
 */
export type DropDrag = {
  isActive: () => boolean;
  start: (id: string) => void;
  /** Native only: highlights the target under the finger. */
  move: (point: DropPoint) => void;
  /** Ends the drag. True when the item landed on a target under `point`. */
  end: (point?: DropPoint) => boolean;
  /** Web only: the target the browser says is under the pointer. */
  hover: (target: DropTargetEntry | null) => void;
  drop: (key: string) => void;
  register: (target: DropTargetEntry) => () => void;
};

export function useDropDrag(onDrop: (id: string, key: string) => void): { drag: DropDrag; draggingId: string | null } {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const latest = useRef(onDrop);
  latest.current = onDrop;
  const drag = useMemo<DropDrag>(() => {
    const targets = new Set<DropTargetEntry>();
    let active: string | null = null;
    let over: DropTargetEntry | null = null;
    const hover = (target: DropTargetEntry | null) => {
      if (target === over) return;
      over?.setOver(false);
      over = target;
      over?.setOver(true);
    };
    const under = ({ x, y }: DropPoint) => [...targets].find(({ rect }) =>
      rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) ?? null;
    const finish = (key: string | null): boolean => {
      const id = active;
      active = null;
      hover(null);
      setDraggingId(null);
      if (id === null || key === null) return false;
      latest.current(id, key);
      return true;
    };
    return {
      isActive: () => active !== null,
      start: (id) => { active = id; setDraggingId(id); },
      move: (point) => { if (active !== null) hover(under(point)); },
      end: (point) => finish(point && active !== null ? under(point)?.key ?? null : null),
      hover: (target) => { if (active !== null || target === null) hover(target); },
      drop: (key) => { finish(key); },
      register: (target) => {
        targets.add(target);
        return () => { targets.delete(target); if (over === target) over = null; };
      },
    };
  }, []);
  return { drag, draggingId };
}
