import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { DropTargetEntry } from '../hooks/useDropDrag';
import type { DropTargetProps } from './dropTargetTypes';

/** Phones and tablets: a place an item can be dropped, found by its position on the screen. */
export default function DropTarget({ drag, dropKey, testID, children }: DropTargetProps) {
  const [over, setOver] = useState(false);
  const view = useRef<View>(null);
  const entry = useRef<DropTargetEntry>({ key: dropKey, setOver });
  entry.current.key = dropKey;
  const measure = () => view.current?.measure?.((_x, _y, width, height, pageX, pageY) => {
    entry.current.rect = { left: pageX, top: pageY, right: pageX + width, bottom: pageY + height };
  });
  useEffect(() => drag.register(entry.current), [drag]);
  // Scrolling moves targets without laying them out again, so positions are read afresh for each drag.
  useEffect(() => { if (drag.isActive()) measure(); });
  return <View ref={view} collapsable={false} testID={testID} onLayout={measure}>{children(over)}</View>;
}
