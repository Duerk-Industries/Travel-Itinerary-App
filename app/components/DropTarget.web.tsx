import React, { useRef, useState } from 'react';
import type { DropTargetEntry } from '../hooks/useDropDrag';
import type { DropTargetProps } from './dropTargetTypes';

/** Web: a place an item can be dropped, reported by the browser. Files dragged over it are ignored. */
export default function DropTarget({ drag, dropKey, testID, children }: DropTargetProps) {
  const [over, setOver] = useState(false);
  const entry = useRef<DropTargetEntry>({ key: dropKey, setOver });
  entry.current.key = dropKey;
  return <div data-testid={testID}
    onDragOver={(event) => { if (!drag.isActive()) return; event.preventDefault(); drag.hover(entry.current); }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) drag.hover(null); }}
    onDrop={(event) => { if (!drag.isActive()) return; event.preventDefault(); event.stopPropagation(); drag.drop(dropKey); }}>
    {children(over)}
  </div>;
}
