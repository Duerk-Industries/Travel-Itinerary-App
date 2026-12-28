/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
// Photo Stories (docs/social-feed-and-stories-plan.md, step 7).
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import StoriesRow from '../components/StoriesRow';
import { PHOTO_MS } from '../components/StoryViewer';
import { daysOf, defaultDay, readSeenStories, type StoryCard } from '../tabs/stories';

const json = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({ size: 1234 }) } as any);
const later = new Date(Date.now() + 5 * 3_600_000).toISOString();
const story = (id: string, patch: Partial<StoryCard> = {}): StoryCard => ({
  id, tripTitle: 'Harbour Week', localDate: '2026-12-20', caption: `Caption ${id}`, createdAt: '2026-12-20T10:00:00.000Z', expiresAt: later, myReaction: null, tripId: 'trip-1', publicPath: null, own: null,
  photos: [{ id: `${id}-a`, url: `https://img.test/${id}-a.jpg`, thumbnailUrl: `https://img.test/${id}-t.jpg`, altText: 'A ferry' }], ...patch,
});
const mine = story('me', { own: { audience: 'followers', audienceListIds: [], kept: false, hidden: false, reactions: [{ emoji: 'heart', name: 'Bo S.' }] } });
const people = [{ key: 'olive', name: 'Olive F.', stories: [story('o1'), story('o2')] }, { key: 'mats', name: 'Mats F.', stories: [story('m1', { tripId: null, publicPath: '/mats/coast' })] }];

let calls: Array<[string, any]>;
const serve = (routes: Record<string, (init?: any) => any> = {}) => {
  calls = [];
  (global as any).fetch = jest.fn((url: string, init?: any) => {
    calls.push([url, init]);
    const route = Object.keys(routes).find((path) => url.endsWith(path));
    if (route) return routes[route](init);
    if (url.endsWith('/api/stories')) return json({ mine: [mine], people });
    if (url.includes('audience-lists')) return json({ lists: [] });
    return json({});
  });
};
const show = async (props: Partial<React.ComponentProps<typeof StoriesRow>> = {}) => {
  const view = render(<StoriesRow backendUrl="http://api.test" headers={{ Authorization: 'Bearer t' }} onOpenDay={jest.fn()} {...props} />);
  await act(async () => { await Promise.resolve(); });
  return view;
};
const sent = (path: string, method: string) => calls.find(([url, init]) => url.endsWith(path) && init?.method === method);

describe('Stories', () => {
  beforeEach(() => { window.localStorage.clear(); serve(); });
  afterEach(() => jest.useRealTimers());

  it('shows nothing while Stories are switched off', async () => {
    serve({ '/api/stories': () => json({ error: 'Not found' }, 404) });
    const view = await show();
    expect(view.toJSON()).toBeNull();
  });

  it('removes expired circles and closes an open Story without a refresh', async () => {
    jest.useFakeTimers();
    const expiresAt = new Date(Date.now() + 1000).toISOString();
    serve({ '/api/stories': () => json({ mine: [], people: [{ ...people[0], stories: [story('o1', { expiresAt })] }, people[1]] }) });
    const view = await show();
    fireEvent.press(view.getByTestId('stories-person-olive'));
    expect(view.getByText('Caption o1')).toBeTruthy();
    act(() => { jest.advanceTimersByTime(1000); });
    expect(view.queryByText('Caption o1')).toBeNull();
    expect(view.queryByTestId('stories-person-olive')).toBeNull();
    expect(view.getByTestId('stories-person-mats')).toBeTruthy();
  });

  it('keeps the current photo when an earlier Story expires', async () => {
    jest.useFakeTimers();
    const expiresAt = new Date(Date.now() + 1000).toISOString();
    serve({ '/api/stories': () => json({ mine: [], people: [{ ...people[0], stories: [story('o1', { expiresAt }), story('o2')] }] }) });
    const view = await show();
    fireEvent.press(view.getByTestId('stories-person-olive'));
    fireEvent.press(view.getByTestId('story-next'));
    act(() => { jest.advanceTimersByTime(1000); });
    expect(view.getByText('Caption o2')).toBeTruthy();
  });

  it('moves on after five seconds, waits while held or paused, and remembers what was seen on this device', async () => {
    const view = await show();
    await waitFor(() => expect(view.getByTestId('stories-person-olive')).toBeTruthy());
    expect(view.getByLabelText("Olive F.'s Story, new")).toBeTruthy();
    jest.useFakeTimers();
    fireEvent.press(view.getByTestId('stories-person-olive'));
    const pass = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });
    const photoShown = () => fireEvent(view.getByTestId('story-photo'), 'load');
    // Not counted until the photo has loaded.
    pass(PHOTO_MS * 2);
    expect(view.getByText('Caption o1')).toBeTruthy();
    photoShown();
    fireEvent(view.getByTestId('story-next'), 'pressIn');
    pass(PHOTO_MS * 2);
    expect(view.getByText('Caption o1')).toBeTruthy();
    fireEvent(view.getByTestId('story-next'), 'pressOut');
    fireEvent.press(view.getByTestId('story-pause'));
    pass(PHOTO_MS * 2);
    expect(view.getByText('Caption o1')).toBeTruthy();
    fireEvent.press(view.getByTestId('story-pause'));
    pass(PHOTO_MS);
    expect(view.getByText('Caption o2')).toBeTruthy();
    fireEvent.press(view.getByTestId('story-previous'));
    expect(view.getByText('Caption o1')).toBeTruthy();
    fireEvent.press(view.getByTestId('story-next'));
    fireEvent.press(view.getByTestId('story-next'));
    expect(view.getByText('Caption m1')).toBeTruthy();
    fireEvent.press(view.getByTestId('story-next'));
    expect(view.queryByTestId('story-viewer')).toBeNull();
    expect(view.getByLabelText("Olive F.'s Story, seen")).toBeTruthy();
    jest.useRealTimers();
    expect(Object.keys(await readSeenStories()).sort()).toEqual(['m1', 'o1', 'o2']);
    expect(await readSeenStories(new Date(Date.now() + 6 * 3_600_000))).toEqual({});
    // Viewing is never sent to the server.
    expect(calls.filter(([, init]) => init?.method && init.method !== 'GET')).toEqual([]);
  });

  it('reacts, reports and blocks without an account id, and opens the right page', async () => {
    const onOpenDay = jest.fn();
    const onAuthorBlocked = jest.fn();
    const view = await show({ onOpenDay, onAuthorBlocked });
    fireEvent.press(await view.findByTestId('stories-person-mats'));
    await act(async () => { fireEvent.press(view.getByTestId('story-react-fire')); });
    expect(JSON.parse(sent('/api/stories/m1/reaction', 'PUT')![1].body)).toEqual({ emoji: 'fire' });
    calls = [];
    await act(async () => { fireEvent.press(view.getByTestId('story-react-fire')); });
    expect(JSON.parse(sent('/api/stories/m1/reaction', 'PUT')![1].body)).toEqual({ emoji: null });
    fireEvent.press(view.getByTestId('story-more'));
    fireEvent.press(view.getByTestId('story-report-open'));
    await act(async () => { fireEvent.press(view.getByTestId('story-report-spam')); });
    expect(JSON.parse(sent('/api/safety/reports', 'POST')![1].body)).toMatchObject({ targetKind: 'story', targetId: 'm1', reason: 'spam' });
    fireEvent.press(view.getByTestId('story-block'));
    expect(sent('/api/stories/m1/block', 'POST')).toBeUndefined();
    await act(async () => { fireEvent.press(view.getByTestId('story-block-confirm')); });
    expect(sent('/api/stories/m1/block', 'POST')).toBeTruthy();
    expect(onAuthorBlocked).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('story-viewer')).toBeNull();
    fireEvent.press(await view.findByTestId('stories-person-mats'));
    fireEvent.press(view.getByTestId('story-more'));
    fireEvent.press(view.getByText('Open the public blog'));
    expect(onOpenDay).toHaveBeenCalledWith(expect.objectContaining({ publicPath: '/mats/coast', tripId: null }));
  });

  it('lets me keep or delete my own Story, and shows who reacted', async () => {
    const view = await show();
    fireEvent.press(await view.findByTestId('stories-mine'));
    expect(view.getByText(/Bo S\./)).toBeTruthy();
    expect(view.getByText('Shown to: All Trip Followers')).toBeTruthy();
    expect(view.queryByTestId('story-more')).toBeNull();
    await act(async () => { fireEvent.press(view.getByTestId('story-keep')); });
    expect(sent('/api/stories/me/keep', 'POST')).toBeTruthy();
    expect(view.getByTestId('story-kept')).toBeTruthy();
    fireEvent.press(view.getByTestId('story-delete'));
    expect(sent('/api/stories/me', 'DELETE')).toBeUndefined();
    await act(async () => { fireEvent.press(view.getByTestId('story-delete-confirm')); });
    expect(sent('/api/stories/me', 'DELETE')).toBeTruthy();
    await waitFor(() => expect(view.queryByTestId('story-viewer')).toBeNull());
    expect(view.queryByTestId('stories-mine')).toBeNull();
  });

  it('offers Google Photos only where it is set up', async () => {
    const trips = () => json([{ id: 'past', name: 'Old trip', startDate: '2020-01-01', endDate: '2020-01-03' }]);
    for (const available of [false, true]) {
      serve({ '/api/trips': trips, '/api/photos/google': () => json({ available }) });
      const view = await show();
      fireEvent.press(await view.findByTestId('stories-add'));
      await view.findByTestId('story-composer-trip-past');
      expect(Boolean(view.queryByTestId('story-composer-google-photos'))).toBe(available);
      if (available) {
        fireEvent.press(view.getByTestId('story-composer-google-photos'));
        expect(await view.findByTestId('google-photos-dialog')).toBeTruthy();
      }
      view.unmount();
    }
  });

  it('uploads the photos before showing the Story, and is not public unless chosen', async () => {
    (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg' }] });
    let stored = false;
    serve({
      '/api/trips': () => json([{ id: 'past', name: 'Old trip', startDate: '2020-01-01', endDate: '2020-01-03' }, { id: 'none', name: 'No dates' }]),
      '/api/stories': (init) => (init?.method === 'POST' ? json({ id: 'new', uploads: [{ photoId: 'p', uploadUrl: 'https://store.test/put' }] }, 201) : json({ mine: [], people: [] })),
      'store.test/put': () => json({}, stored ? 200 : 500),
    });
    const view = await show();
    fireEvent.press(await view.findByTestId('stories-add'));
    await waitFor(() => expect(view.getByTestId('story-composer-trip-past')).toBeTruthy());
    expect(view.queryByTestId('story-composer-trip-none')).toBeNull();
    await act(async () => { fireEvent.press(view.getByTestId('story-composer-add-photos')); });
    await waitFor(() => expect(view.getByTestId('story-composer-alt-0')).toBeTruthy());
    fireEvent.changeText(view.getByTestId('story-composer-alt-0'), 'A beach');
    fireEvent.changeText(view.getByTestId('story-composer-caption'), ' Sunny ');
    await act(async () => { fireEvent.press(view.getByTestId('story-composer-post')); });
    await waitFor(() => expect(view.getByTestId('story-composer-error')).toBeTruthy());
    expect(sent('/api/stories/new/publish', 'POST')).toBeUndefined();
    expect(JSON.parse(sent('/api/stories', 'POST')![1].body)).toEqual({ tripId: 'past', localDate: '2020-01-03', caption: 'Sunny', audience: 'followers', audienceListIds: [], photos: [{ mimeType: 'image/jpeg', byteSize: 1234, altText: 'A beach' }] });
    stored = true;
    await act(async () => { fireEvent.press(view.getByTestId('story-composer-post')); });
    await waitFor(() => expect(view.queryByTestId('story-composer')).toBeNull());
    expect(sent('/api/stories/new/publish', 'POST')).toBeTruthy();
  });

  it.each([
    ['the selected trip, listed first', 'e', 'e'],
    ['the trip under way when the selected one is only followed', 'followed', 'now'],
    ['the trip under way when no trip is selected', null, 'now'],
  ])('starts a new Story on %s', async (_name, activeTripId, expected) => {
    const past = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ id, name: `Trip ${id}`, startDate: `201${9 - i}-01-01`, endDate: `201${9 - i}-01-03` }));
    serve({
      '/api/trips': () => json([...past, { id: 'now', name: 'Now', startDate: '2020-01-01', endDate: '2099-01-01' }]),
      '/api/stories': () => json({ mine: [], people: [] }),
    });
    const view = await show({ activeTripId });
    fireEvent.press(await view.findByTestId('stories-add'));
    const chip = await view.findByTestId(`story-composer-trip-${expected}`);
    expect(chip.props.accessibilityState).toMatchObject({ checked: true });
    expect(view.getAllByTestId(/^story-composer-trip-/)[0].props.testID).toBe(`story-composer-trip-${expected}`);
  });

  it('picks a sensible day', () => {
    const trip = { id: 't', name: 'T', startDate: '2026-02-27', endDate: '2026-03-01' };
    expect(daysOf(trip)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
    expect([defaultDay(trip, '2026-01-01'), defaultDay(trip, '2026-02-28'), defaultDay(trip, '2026-05-01')]).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
  });
});
