import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Platform, Text } from 'react-native';
import SharedScrollView from '../components/SharedScrollView';
import SharedFlatList from '../components/SharedFlatList';

const layout = (screen: ReturnType<typeof render>, width: number, height: number) =>
  fireEvent(screen.getByTestId('scroll'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } });
const content = (screen: ReturnType<typeof render>, width: number, height: number) =>
  fireEvent(screen.getByTestId('scroll'), 'contentSizeChange', width, height);

it.each(['page', 'dialog'] as const)('%s indicators follow overflow, content removal, and viewport resizing', scrollPolicy => {
  const screen = render(<SharedScrollView testID="scroll" scrollPolicy={scrollPolicy} showsVerticalScrollIndicator><Text>Content</Text></SharedScrollView>);
  const indicator = () => screen.getByTestId('scroll').props.showsVerticalScrollIndicator;
  expect(indicator()).toBe(false);
  layout(screen, 320, 600);
  content(screen, 320, 300);
  expect(indicator()).toBe(false);
  content(screen, 320, 600);
  expect(indicator()).toBe(false);
  content(screen, 320, 600.5);
  expect(indicator()).toBe(false);
  content(screen, 320, 900);
  expect(indicator()).toBe(true);
  content(screen, 320, 500);
  expect(indicator()).toBe(false);
  layout(screen, 320, 250); // keyboard opens
  expect(indicator()).toBe(true);
  layout(screen, 320, 600); // keyboard closes
  expect(indicator()).toBe(false);
  expect(screen.getByTestId('scroll').props.showsHorizontalScrollIndicator).toBe(false);
});

it('tables show only the overflowing horizontal axis', () => {
  const screen = render(<SharedScrollView testID="scroll" scrollPolicy="table" horizontal />);
  layout(screen, 320, 400);
  content(screen, 300, 900);
  expect(screen.getByTestId('scroll').props.showsHorizontalScrollIndicator).toBe(false);
  content(screen, 900, 900);
  expect(screen.getByTestId('scroll').props.showsHorizontalScrollIndicator).toBe(true);
  expect(screen.getByTestId('scroll').props.showsVerticalScrollIndicator).toBe(false);
  layout(screen, 1000, 400);
  expect(screen.getByTestId('scroll').props.showsHorizontalScrollIndicator).toBe(false);
});

it('keeps photo carousels swipeable and hides their indicators', () => {
  const screen = render(<SharedScrollView testID="scroll" scrollPolicy="carousel" horizontal />);
  layout(screen, 320, 200);
  content(screen, 1200, 200);
  const props = screen.getByTestId('scroll').props;
  expect(props.horizontal).toBe(true);
  expect(props.scrollEnabled).not.toBe(false);
  expect(props.showsHorizontalScrollIndicator).toBe(false);
  expect(props.showsVerticalScrollIndicator).toBe(false);
  expect(props.keyboardDismissMode).toBe('none');
});

it('preserves layout, content-size, and scroll callbacks and explicit interaction overrides', () => {
  const onLayout = jest.fn(), onContentSizeChange = jest.fn(), onScroll = jest.fn();
  const screen = render(<SharedScrollView testID="scroll" onLayout={onLayout} onContentSizeChange={onContentSizeChange}
    onScroll={onScroll} keyboardDismissMode="none" scrollEnabled={false} showsVerticalScrollIndicator={false} />);
  layout(screen, 320, 200);
  content(screen, 320, 1000);
  fireEvent.scroll(screen.getByTestId('scroll'), { nativeEvent: { contentOffset: { x: 0, y: 100 } } });
  expect(onLayout).toHaveBeenCalledTimes(1);
  expect(onContentSizeChange).toHaveBeenCalledWith(320, 1000);
  expect(onScroll).toHaveBeenCalledTimes(1);
  const props = screen.getByTestId('scroll').props;
  expect(props.keyboardDismissMode).toBe('none');
  expect(props.scrollEnabled).toBe(false);
  expect(props.showsVerticalScrollIndicator).toBe(false);
});

it.each(['ios', 'android', 'web'])('uses consistent keyboard and nesting rules on %s', os => {
  const previous = Platform.OS;
  Object.assign(Platform, { OS: os });
  try {
    const screen = render(<SharedScrollView testID="scroll" />);
    const props = screen.getByTestId('scroll').props;
    expect(props.keyboardShouldPersistTaps).toBe('handled');
    expect(props.nestedScrollEnabled).toBe(true);
    // RN Web blurs the focused input on any scroll under 'on-drag', so web leaves the keyboard alone.
    expect(props.keyboardDismissMode).toBe(os === 'ios' ? 'interactive' : os === 'web' ? 'none' : 'on-drag');
    expect(props.alwaysBounceVertical).toBe(false);
  } finally {
    Object.assign(Platform, { OS: previous });
  }
});

it('applies the same overflow behavior to virtualized table rows without changing list props', () => {
  const data = [{ id: 'row-1' }];
  const renderItem = jest.fn(() => <Text>Row</Text>);
  const onContentSizeChange = jest.fn();
  const screen = render(<SharedFlatList testID="scroll" scrollPolicy="table" data={data} renderItem={renderItem}
    stickyHeaderIndices={[0]} onContentSizeChange={onContentSizeChange} />);
  layout(screen, 320, 400);
  content(screen, 320, 800);
  expect(screen.getByTestId('scroll').props.showsVerticalScrollIndicator).toBe(true);
  expect(screen.getByTestId('scroll').props.data).toBe(data);
  expect(screen.getByTestId('scroll').props.renderItem).toBe(renderItem);
  expect(screen.getByTestId('scroll').props.stickyHeaderIndices).toEqual([0]);
  expect(onContentSizeChange).toHaveBeenCalledWith(320, 800);
  content(screen, 320, 200);
  expect(screen.getByTestId('scroll').props.showsVerticalScrollIndicator).toBe(false);
});

it('does not let RN Web hide the active scrollbar through the inactive-axis prop', () => {
  const previous = Platform.OS;
  Object.assign(Platform, { OS: 'web' });
  try {
    const screen = render(<SharedScrollView testID="scroll" />);
    layout(screen, 320, 400);
    content(screen, 320, 800);
    expect(screen.getByTestId('scroll').props.showsVerticalScrollIndicator).toBe(true);
    expect(screen.getByTestId('scroll').props.showsHorizontalScrollIndicator).toBe(true);
    content(screen, 320, 200);
    expect(screen.getByTestId('scroll').props.showsVerticalScrollIndicator).toBe(false);
    expect(screen.getByTestId('scroll').props.showsHorizontalScrollIndicator).toBe(false);
  } finally {
    Object.assign(Platform, { OS: previous });
  }
});
