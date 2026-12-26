import type { ReactNode } from 'react';
import type { DropPoint } from '../hooks/useDropDrag';
export type DayOrderRowProps = {
  id: string; name: string; disabled: boolean; children: ReactNode;
  /** The handle's label; it says what can be done with this row. */
  label: string;
  /** `y` is where on the screen the drag began. */
  onStart: (id: string, y?: number) => void;
  onMove?: (point: DropPoint) => void;
  onDrop: (id: string) => void;
  onEnd: (offset?: number, point?: DropPoint) => void;
  onLayout: (id: string, y: number, height: number) => void;
};
