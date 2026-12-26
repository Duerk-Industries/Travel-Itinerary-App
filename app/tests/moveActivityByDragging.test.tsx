/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />
import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { ActivityTab, moveActivityToDay, type Tour } from '../tabs/activities';
import DayActivitiesOrdering from '../components/DayActivitiesOrdering';
import { nearbyDropDays } from '../components/DayDropBar';
import ItineraryDayBar from '../components/ItineraryDayBar';
import DropTargetWeb from '../components/DropTarget.web';
import { useDropDrag, type DropTargetEntry } from '../hooks/useDropDrag';
import { getAppTheme } from '../theme/theme';

const theme = getAppTheme('light', 'light');
const styles = new Proxy({}, { get: () => ({}) }) as Record<string, any>;
const row = (id: string, date: string, startTime = '10:00'): Tour => ({
  id, date, startTime, name: `Activity ${id}`, status: 'Proposed', activityType: 'Tour', startLocation: '', duration: '', cost: '0',
  freeCancelBy: '', bookedOn: '', reference: '', notes: '', paidBy: [], travelerIds: [],
}) as Tour;
const reply = (status = 200, body: unknown = {}) => ({ ok: status < 300, status, json: async () => body }) as Response;

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

describe('useDropDrag', () => {
  it('highlights the target under the finger and drops on it once', () => {
    const onDrop = jest.fn();
    const { result } = renderHook(() => useDropDrag(onDrop));
    const target = (key: string, top: number): DropTargetEntry & { setOver: jest.Mock } => ({ key, setOver: jest.fn(), rect: { left: 0, right: 100, top, bottom: top + 40 } });
    const first = target('a', 0), second = target('b', 50);
    result.current.drag.register(first);
    result.current.drag.register(second);
    act(() => result.current.drag.start('x'));
    expect(result.current.draggingId).toBe('x');
    act(() => result.current.drag.move({ x: 10, y: 60 }));
    expect(second.setOver).toHaveBeenLastCalledWith(true);
    act(() => { expect(result.current.drag.end({ x: 10, y: 10 })).toBe(true); });
    expect(second.setOver).toHaveBeenLastCalledWith(false);
    expect(onDrop.mock.calls).toEqual([['x', 'a']]);
    act(() => { expect(result.current.drag.end({ x: 10, y: 10 })).toBe(false); });
    act(() => result.current.drag.start('x'));
    act(() => { expect(result.current.drag.end({ x: 10, y: 500 })).toBe(false); });
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(result.current.draggingId).toBeNull();
  });

  it('ignores files or text dragged in from outside the app', () => {
    const drag = { isActive: () => false, hover: jest.fn(), drop: jest.fn(), register: jest.fn(), start: jest.fn(), move: jest.fn(), end: jest.fn() };
    const view = render(<DropTargetWeb drag={drag} dropKey="a" testID="target">{() => null}</DropTargetWeb>);
    const preventDefault = jest.fn();
    view.UNSAFE_getByProps({ 'data-testid': 'target' }).props.onDrop({ preventDefault, stopPropagation: jest.fn() });
    expect(drag.drop).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe('dragging in the Activities table', () => {
  const Table = ({ rows, readOnly = false, onDataChanged }: { rows: Tour[]; readOnly?: boolean; onDataChanged: () => void }) => {
    const [tours, setTours] = useState(rows);
    return <ActivityTab {...({ backendUrl: 'https://api.test', userToken: 't', activeTripId: 'trip', tours, setTours, defaultPayerId: null,
      payerName: () => '', formatMemberName: () => '', groupMembers: [], jsonHeaders: {}, payerTotals: {}, toursTotal: 0, styles, theme,
      fetchTours: jest.fn(), onDataChanged, readOnly } as any)} />;
  };
  const setup = (status = 200, readOnly = false) => {
    const patches: Array<{ url: string; body: any }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') { patches.push({ url, body: JSON.parse(String(init.body)) }); return reply(status, { error: 'Not today' }); }
      return reply(200, []);
    }) as any;
    const onDataChanged = jest.fn();
    const rows = [row('a', '2027-05-01'), row('b', '2027-05-02'), row('optional', '')];
    const view = render(<Table rows={rows} readOnly={readOnly} onDataChanged={onDataChanged} />);
    // Phones measure each row; here they are stacked 50 apart in the order shown.
    const drop = async (id: string, onto: string) => {
      const { default: DropTarget } = require('../components/DropTarget');
      const target = view.UNSAFE_getAllByType(DropTarget).find((item: any) => item.props.dropKey === onto)!;
      await act(async () => {
        fireEvent(view.getByTestId(`activity-drag-${id}`), 'panResponderGrant');
        (target.props as any).drag.drop(onto);
      });
    };
    return { view, patches, drop, onDataChanged };
  };

  it('gives the activity the day of the one it was dropped on, and undoes it', async () => {
    const { view, patches, drop, onDataChanged } = setup();
    await drop('b', 'a');
    expect(patches).toEqual([{ url: 'https://api.test/api/activities/b', body: { date: '2027-05-01' } }]);
    await waitFor(() => expect(view.getByTestId('activity-move-notice').props.children).toMatch(/^Moved Activity b to .*May 1/));
    expect(onDataChanged).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.press(view.getByTestId('activity-move-undo')); });
    expect(patches[1].body).toEqual({ date: '2027-05-02' });
    expect(view.queryByTestId('activity-move-undo')).toBeNull();
  });

  it('schedules an optional activity, and never drops onto one that has no day', async () => {
    const { patches, drop } = setup();
    await drop('a', 'optional');
    expect(patches).toHaveLength(0);
    await drop('optional', 'b');
    expect(patches[0].body).toEqual({ date: '2027-05-02' });
  });

  it('puts the activity back and says why when the move is refused', async () => {
    const { view, drop, onDataChanged } = setup(400);
    await drop('b', 'a');
    await waitFor(() => expect(view.getByTestId('activity-move-notice').props.children).toBe('Not today'));
    expect(view.getByTestId('activity-row-b')).toBeTruthy();
    expect(view.getAllByText(/May 2/).length).toBeGreaterThan(0);
    expect(onDataChanged).not.toHaveBeenCalled();
  });

  it('has no handles for followers or when the table is not in date order', () => {
    expect(setup(200, true).view.queryByTestId('activity-drag-a')).toBeNull();
    const { view } = setup();
    fireEvent.press(view.getByTestId('activity-sort-name'));
    expect(view.queryByTestId('activity-drag-a')).toBeNull();
  });

  it('says the move could not be confirmed when offline', async () => {
    global.fetch = jest.fn(async () => { throw new TypeError('offline'); }) as any;
    expect((await moveActivityToDay({ backendUrl: '', jsonHeaders: {}, activityId: 'a', date: '2027-05-01' })).error).toMatch(/could not be confirmed/);
  });
});

describe('dragging from an itinerary day', () => {
  const setup = (landed: boolean) => {
    const puts: string[] = [];
    global.fetch = jest.fn(async (url: string) => { if (url.endsWith('/day-order')) puts.push(url); return reply(200, { dayOrder: true }); }) as any;
    const dayDrag = { start: jest.fn(), move: jest.fn(), end: jest.fn(() => landed) };
    const view = render(<DayActivitiesOrdering tripId="t" date="2027-05-01" backendUrl="" headers={{}} styles={styles} onChanged={jest.fn()}
      activities={[row('a', '2027-05-01'), row('b', '2027-05-01', '11:00')]} dayDrag={dayDrag} renderRow={() => null} />);
    return { view, puts, dayDrag };
  };
  const drag = async (view: ReturnType<typeof setup>['view']) => {
    await act(async () => undefined);
    ['a', 'b'].forEach((id, i) => fireEvent(view.getByTestId(`day-order-row-${id}`), 'layout', { nativeEvent: { layout: { y: i * 100, height: 100 } } }));
    fireEvent(view.getByTestId('day-order-drag-a'), 'panResponderGrant', { nativeEvent: { pageY: 480 } });
    await act(async () => { fireEvent(view.getByTestId('day-order-drag-a'), 'panResponderRelease', {}, { dy: 100, moveX: 5, moveY: 6 }); });
  };

  it('does not also reorder the day when the activity landed on another one', async () => {
    const { view, puts, dayDrag } = setup(true);
    await drag(view);
    expect(dayDrag.start).toHaveBeenCalledWith('a', 480);
    expect(dayDrag.end).toHaveBeenCalledWith({ x: 5, y: 6 });
    expect(puts).toHaveLength(0);
  });

  it('still reorders the day when it was dropped on another row', async () => {
    const { view, puts } = setup(false);
    await drag(view);
    expect(puts).toHaveLength(1);
  });

  it('offers the 15 days around the open one, without the open one', () => {
    const days = Array.from({ length: 40 }, (_, i) => ({ date: `d${i + 1}`, label: '' }));
    const numbers = (current: string) => nearbyDropDays(days, current).map((day) => day.number);
    expect(numbers('d20')).toHaveLength(14);
    expect([numbers('d20')[0], numbers('d20').at(-1)]).toEqual([13, 27]);
    expect(numbers('d1')[0]).toBe(2);
    expect(numbers('d40').at(-1)).toBe(39);
    expect(nearbyDropDays(days.slice(0, 3), 'd2').map((day) => day.number)).toEqual([1, 3]);
  });
});

describe('ItineraryDayBar', () => {
  it('jumps to the open day in the middle of the bar, then glides to the next one chosen', () => {
    const scrollTo = jest.fn();
    const days = Array.from({ length: 20 }, (_, i) => ({ date: `d${i + 1}`, label: '' }));
    const bar = (activeDate: string | null) => <ItineraryDayBar days={days} activeDate={activeDate} wholeTrip={false} showScrollbar={false}
      onOverview={jest.fn()} onWholeTrip={jest.fn()} onSelectDay={jest.fn()} styles={styles} theme={theme} />;
    const view = render(bar('d12'), { createNodeMock: (element: any) => (element.type === ScrollView ? { scrollTo } : null) } as any);
    const layout = (testID: string, x: number, width: number) => fireEvent(view.getByTestId(testID), 'layout', { nativeEvent: { layout: { x, y: 0, width, height: 40 } } });
    layout('overview-day-bar-scroll', 0, 300);
    days.forEach((_, i) => layout(`overview-day-slot-${i + 1}`, 200 + i * 100, 100));
    expect(scrollTo.mock.calls).toEqual([[{ x: 1200, y: 0, animated: false }]]);
    view.rerender(bar('d1'));
    expect(scrollTo).toHaveBeenLastCalledWith({ x: 100, y: 0, animated: true });
    view.rerender(bar(null));
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });
});
