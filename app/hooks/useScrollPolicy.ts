import { useCallback, useState } from 'react';
import { Platform, type ScrollViewProps } from 'react-native';

export type ScrollPolicy = 'page' | 'dialog' | 'table' | 'carousel';
export type ScrollPolicyProps = { scrollPolicy?: ScrollPolicy };

/** Common interaction rules. Layout, scroll position, and specialized gestures stay with the caller. */
export const getScrollPolicy = (policy: ScrollPolicy): ScrollViewProps => ({
  keyboardShouldPersistTaps: 'handled',
  // React Native Web blurs the focused input on *every* scroll event under 'on-drag' (wheel and
  // programmatic scrolls included), not just drags, so web leaves the keyboard alone.
  keyboardDismissMode: policy === 'carousel' || Platform.OS === 'web' ? 'none' : Platform.OS === 'ios' ? 'interactive' : 'on-drag',
  nestedScrollEnabled: true,
  contentInsetAdjustmentBehavior: policy === 'page' ? 'automatic' : 'never',
  directionalLockEnabled: policy === 'table' || policy === 'carousel',
  alwaysBounceHorizontal: false,
  alwaysBounceVertical: false,
});

type Size = { width: number; height: number };
const emptySize: Size = { width: 0, height: 0 };
// Ignore subpixel rounding differences; fitting content must not flash a scrollbar.
const overflows = (content: number, viewport: number) => viewport > 0 && content > viewport + 1;

/** Measure both axes, including after keyboard/viewport changes or content removal. */
export function useScrollPolicy({ scrollPolicy, ...props }: ScrollViewProps & ScrollPolicyProps): ScrollViewProps {
  const policy = scrollPolicy ?? (props.horizontal ? 'table' : 'page');
  const [viewport, setViewport] = useState(emptySize);
  const [content, setContent] = useState(emptySize);
  const { onLayout, onContentSizeChange } = props;
  const handleLayout: NonNullable<ScrollViewProps['onLayout']> = useCallback(event => {
    const { width, height } = event.nativeEvent.layout;
    setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height });
    onLayout?.(event);
  }, [onLayout]);
  const handleContentSizeChange = useCallback((width: number, height: number) => {
    setContent(previous => previous.width === width && previous.height === height ? previous : { width, height });
    onContentSizeChange?.(width, height);
  }, [onContentSizeChange]);

  const verticalIndicator = policy !== 'carousel' && !props.horizontal && props.showsVerticalScrollIndicator !== false
    && overflows(content.height, viewport.height);
  const horizontalIndicator = policy !== 'carousel' && !!props.horizontal && props.showsHorizontalScrollIndicator !== false
    && overflows(content.width, viewport.width);
  // RN Web hides *both* scrollbars when either indicator prop is false. Its
  // ScrollView CSS already clips the inactive axis, so enable both props when
  // the active axis overflows; native keeps independent axis indicators.
  const webIndicator = props.horizontal ? horizontalIndicator : verticalIndicator;

  return {
    ...getScrollPolicy(policy),
    ...props,
    // A caller may hide an indicator, but cannot force one onto fitting content.
    showsVerticalScrollIndicator: Platform.OS === 'web' ? webIndicator : verticalIndicator,
    showsHorizontalScrollIndicator: Platform.OS === 'web' ? webIndicator : horizontalIndicator,
    onLayout: handleLayout,
    onContentSizeChange: handleContentSizeChange,
  };
}
