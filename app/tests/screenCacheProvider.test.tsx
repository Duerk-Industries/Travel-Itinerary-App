import React, { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { addNetworkStateListener } from 'expo-network';
import { ScreenCacheProvider, useScreenCache, FOREGROUND_REFRESH_MS } from '../cache/ScreenCacheProvider';
import { ScreenCache } from '../cache/screenCache';
import { findScreenSession } from '../cache/screenSession';

type AppStateListener = (state: string) => void;
const appState: { currentState: string; listeners: AppStateListener[] } = { currentState: 'active', listeners: [] };
jest.mock('react-native', () => ({ AppState: {
  get currentState() { return appState.currentState; },
  addEventListener: jest.fn((_event: string, listener: AppStateListener) => {
    appState.listeners.push(listener);
    return { remove: () => { appState.listeners = appState.listeners.filter(item => item !== listener); } };
  }),
} }));
jest.mock('../cache/screenCacheStorage', () => {
  const values = new Map<string, string>();
  return { read: jest.fn(async (key: string) => values.get(key) ?? null),
    write: jest.fn(async (key: string, value: string) => { values.set(key, value); }),
    remove: jest.fn(async (key: string) => { values.delete(key); }),
  };
});

// Minimal browser globals so the provider's web listeners can be exercised in the node environment.
const win = new EventTarget();
const doc = Object.assign(new EventTarget(), { hidden: false });
beforeAll(() => { Object.assign(globalThis, { window: win, document: doc }); });
afterAll(() => { delete (globalThis as { window?: unknown }).window; delete (globalThis as { document?: unknown }).document; });
afterEach(() => { jest.useRealTimers(); doc.hidden = false; appState.currentState = 'active'; });

let latest: ReturnType<typeof useScreenCache> = null;
let mounts = 0;
const Probe = () => {
  latest = useScreenCache();
  useEffect(() => { mounts += 1; }, []);
  return null;
};
const app = (token: string | null, userId = 'alex') =>
  <ScreenCacheProvider userId={userId} environment="test" token={token}><Probe /></ScreenCacheProvider>;

test('a re-issued token keeps the same cache and does not remount the screens under it', async () => {
  mounts = 0;
  const view = render(app('token-1'));
  await waitFor(() => expect(latest?.ready).toBe(true));
  const cache = latest!.cache;
  view.rerender(app('token-2'));
  expect(latest!.cache).toBe(cache);
  expect(mounts).toBe(1);
  expect(findScreenSession('test/api/trips', 'token-2')).toBe(cache);
  expect(findScreenSession('test/api/trips', 'token-1')).toBe(cache); // callbacks created before the change
  view.rerender(app(null));
  expect(latest).toBeNull();
  expect(findScreenSession('test/api/trips', 'token-2')).toBeUndefined();
  view.unmount();
});

test('a different account gets a new cache', async () => {
  const view = render(app('token-1'));
  await waitFor(() => expect(latest?.ready).toBe(true));
  const first = latest!.cache;
  view.rerender(app('token-9', 'blair'));
  await waitFor(() => expect(latest?.cache).not.toBe(first));
  expect(first.isActive).toBe(false);
  view.unmount();
});

test('revalidates restored entries once the saved snapshot loads', async () => {
  const saved = new ScreenCache({ userId: 'casey', environment: 'test' });
  saved.client.setQueryDefaults(['packing', 'trip-1'], { meta: { persist: true } });
  saved.client.setQueryData(['packing', 'trip-1'], ['passport']);
  saved.persist(); await saved.restore().catch(() => undefined); await new Promise(resolve => setTimeout(resolve, 0));
  const view = render(app('token-c', 'casey'));
  await waitFor(() => expect(latest?.ready).toBe(true));
  const state = latest!.cache.client.getQueryState(['packing', 'trip-1']);
  expect(state?.data).toEqual(['passport']);
  expect(state?.isInvalidated).toBe(true);
  view.unmount();
});

describe('refresh triggers', () => {
  const mount = async () => {
    const view = render(app('token-r', 'riley'));
    await waitFor(() => expect(latest?.ready).toBe(true));
    const refetch = jest.spyOn(latest!.cache.client, 'refetchQueries');
    const flush = jest.spyOn(latest!.cache, 'flushPersist');
    return { view, refetch, flush };
  };

  test('browser focus and the online event refresh current views', async () => {
    const { view, refetch } = await mount();
    act(() => { win.dispatchEvent(new Event('focus')); });
    act(() => { win.dispatchEvent(new Event('online')); });
    expect(refetch).toHaveBeenCalledTimes(2);
    view.unmount();
    act(() => { win.dispatchEvent(new Event('focus')); });
    expect(refetch).toHaveBeenCalledTimes(2); // listeners removed on unmount
  });

  test('returning to the foreground refreshes; going to the background saves pending reads', async () => {
    const { view, refetch, flush } = await mount();
    act(() => { appState.listeners.forEach(listener => listener('background')); });
    expect(flush).toHaveBeenCalled();
    expect(refetch).not.toHaveBeenCalled();
    act(() => { appState.listeners.forEach(listener => listener('active')); });
    expect(refetch).toHaveBeenCalledTimes(1);
    act(() => { doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); });
    expect(flush).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  test('reconnecting refreshes only after a disconnect', async () => {
    const { view, refetch } = await mount();
    const listener = jest.mocked(addNetworkStateListener).mock.calls.slice(-1)[0][0] as (state: { isConnected: boolean; isInternetReachable: boolean }) => void;
    act(() => { listener({ isConnected: true, isInternetReachable: true }); });
    expect(refetch).not.toHaveBeenCalled();
    act(() => { listener({ isConnected: false, isInternetReachable: false }); });
    act(() => { listener({ isConnected: true, isInternetReachable: true }); });
    expect(refetch).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  test('the foreground timer refreshes every minute but skips while hidden or backgrounded', async () => {
    jest.useFakeTimers();
    const { view, refetch } = await mount();
    act(() => { jest.advanceTimersByTime(FOREGROUND_REFRESH_MS); });
    expect(refetch).toHaveBeenCalledTimes(1);
    doc.hidden = true;
    act(() => { jest.advanceTimersByTime(FOREGROUND_REFRESH_MS); });
    doc.hidden = false; appState.currentState = 'background';
    act(() => { jest.advanceTimersByTime(FOREGROUND_REFRESH_MS); });
    expect(refetch).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  test('refresh reports that it did nothing while an open form pauses reads', async () => {
    const { view, refetch } = await mount();
    const resume = latest!.cache.pauseReads();
    expect(latest!.refresh()).toBe(false);
    expect(refetch).not.toHaveBeenCalled();
    resume();
    expect(latest!.refresh()).toBe(true);
    expect(refetch).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
