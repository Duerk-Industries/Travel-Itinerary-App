import React from 'react';
import { themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';
import type { DragHandleProps } from './dropTargetTypes';

/** Only the handle starts a drag, so clicking the row still opens it. */
export default function DragHandle({ label, testID, onStart, onEnd }: DragHandleProps) {
  const theme = useAppTheme();
  return <div draggable data-testid={testID} aria-label={label} title={label}
    style={themeStyle('components_DayOrderRow_web_1', {}, theme)}
    onClick={(event) => event.stopPropagation()}
    onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', label); onStart(); }}
    onDragEnd={() => onEnd()}>
    <span aria-hidden="true">⠿</span>
  </div>;
}
