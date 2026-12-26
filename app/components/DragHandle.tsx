import React, { useMemo, useRef } from 'react';
import { PanResponder, View } from 'react-native';
import { themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';
import { ThemedText as Text } from './ThemedText';
import type { DragHandleProps } from './dropTargetTypes';

/** Only the handle starts a drag, so the row's own taps and scrolling keep working. */
export default function DragHandle(props: DragHandleProps) {
  const theme = useAppTheme();
  const latest = useRef(props);
  latest.current = props;
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: () => latest.current.onStart(),
    onPanResponderMove: (_event, gesture) => latest.current.onMove?.({ x: gesture.moveX, y: gesture.moveY }),
    onPanResponderRelease: (_event, gesture) => latest.current.onEnd({ x: gesture.moveX, y: gesture.moveY }),
    onPanResponderTerminate: () => latest.current.onEnd(),
    onPanResponderTerminationRequest: () => false,
  }), []);
  return <View {...responder.panHandlers} testID={props.testID} accessible accessibilityLabel={props.label}
    style={themeStyle('components_DayOrderRow_2', {}, theme)}><Text>⠿</Text></View>;
}
