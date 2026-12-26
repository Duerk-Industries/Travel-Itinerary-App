import type { ReactNode } from 'react';
import type { DropDrag, DropPoint } from '../hooks/useDropDrag';

export type DropTargetProps = {
  drag: DropDrag;
  /** What is handed to the drop, such as a day. */
  dropKey: string;
  testID?: string;
  children: (over: boolean) => ReactNode;
};

export type DragHandleProps = {
  label: string;
  testID?: string;
  onStart: () => void;
  onMove?: (point: DropPoint) => void;
  onEnd: (point?: DropPoint) => void;
};
