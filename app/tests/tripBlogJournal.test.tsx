/** @jest-environment jsdom */
import React from 'react';
import { chooseBlogAction, openBlogActions } from './blogActions';
import { Alert, Platform } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';

let mockConnection = 'online';
jest.mock('../hooks/useConnectionState', () => ({ useConnectionState: () => ({ status: mockConnection }) }));
jest.mock('../components/BlogRichTextEditor', () => {
  const { TextInput: Input } = require('react-native');
  const { createElement } = require('react');
  return { __esModule: true, default: ({ testID, value, onChangeHTML }: any) => createElement(Input, { testID, defaultValue: value, onChangeText: onChangeHTML }) };
});
let mockComposer: any = null;
jest.mock('../components/PhotoFirstComposer', () => ({ __esModule: true, default: (props: any) => { mockComposer = props; return null; } }));
const mockPhotos = { load: jest.fn(async () => null as unknown), discard: jest.fn(async () => undefined), persist: jest.fn(async () => undefined) };
jest.mock('../utils/blogJournalDraft', () => ({
  ...jest.requireActual('../utils/blogJournalDraft'),
  loadPendingBlogPhotos: () => mockPhotos.load(),
  discardPendingBlogPhotos: () => mockPhotos.discard(),
  persistPendingBlogPhotos: () => mockPhotos.persist(),
}));

import TripBlogTab from '../tabs/tripBlog';
import { emptyJournalDetails } from '../components/BlogJournalDetails';
import { loadJournalDraft, removeJournalDraft, saveJournalDraft } from '../utils/blogJournalDraft';
import { enqueueOfflineBlogEntry, listOfflineBlogEntries } from '../utils/blogOfflineQueue';
import { removeAsync } from '../utils/persistentStorage';

const styles: any = { card: {}, sectionTitle: {}, button: {}, buttonText: {}, linkText: {}, input: {}, dropdown: {}, dropdownList: {}, cellText: {} };
const headers = { Authorization: 'Bearer t' };
const travelers = { audience: 'travelers' as const, audienceListIds: [] };
const me = 'user-1', tripId = 'trip-1';
const dates = ['2026-09-01', '2026-09-02'];
const json = (body: unknown, status = 200) => Promise.resolve({ ok: status < 300, status, json: async () => body } as Response);

describe('writing in the trip blog', () => {
  const originalOs = Platform.OS;
  let posts: any[], patches: any[], reply: (body: any) => Promise<Response>, alert: jest.SpyInstance;
  beforeEach(async () => {
    mockConnection = 'online'; mockComposer = null; posts = []; patches = [];
    Object.values(mockPhotos).forEach(mock => mock.mockClear());
    reply = body => json({ ...body, id: 'item-new', version: 1 }, 201);
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await removeJournalDraft(me, tripId);
    await removeAsync(`wanderbunnies.blog-offline.v1:${me}:${tripId}`);
    global.fetch = jest.fn(async (input: any, init?: RequestInit) => {
      const url = String(input), method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (url.startsWith('file:')) return { ok: true, blob: async () => new Blob(['x']) } as Response;
      if (url.includes('/blog/capabilities')) return json({ features: { trip_blog_offline_queue: true, trip_blog_photo_composer: true, trip_blog_recap: true }, limits: {} });
      if (method === 'POST' && url.endsWith('/blog/items')) { posts.push(body); return reply(body); }
      if (method === 'PATCH' && url.includes('/blog/items/')) { patches.push(body); return json({}); }
      if (url.includes('/blog?date=')) return json({ days: [] });
      if (url.includes('/blog?')) return json({ id: 'b', tripId, title: 'Rio', contentRevision: 1, visibilityState: 'private',
        days: dates.map((localDate, i) => ({ id: 'd' + i, tripId, localDate, items: [], activities: [] })) });
      return json({}, 404);
    }) as any;
  });
  afterEach(() => { alert.mockRestore(); Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true }); });

  const open = async (props: any = {}) => {
    const view = render(<TripBlogTab backendUrl="https://api.test" headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} {...{ currentUserId: me, ...props } as any} />);
    await chooseBlogAction(view);
    await view.findByTestId(`blog-day-empty-${dates[0]}`);
    return view;
  };
  const addNote = async (view: any, index: number) => {
    await act(async () => { fireEvent.press(view.getAllByText(/Add note/)[index]); });
    return view.findByTestId(`blog-new-note-editor-${dates[index]}`);
  };

  it('does not treat an untouched editor as a draft, but does come back to a written one', async () => {
    const view = await open();
    await addNote(view, 0);
    await act(async () => { fireEvent.press(view.getByText('Keep draft')); });
    fireEvent.changeText(await addNote(view, 1), '<p>Second day</p>');
    await waitFor(async () => expect(await loadJournalDraft(me, tripId)).toMatchObject({ dayDate: dates[1], body: '<p>Second day</p>' }));
    await act(async () => { fireEvent.press(view.getByText('Keep draft')); });
    await act(async () => { fireEvent.press(view.getAllByText(/Add note/)[0]); });
    expect((await view.findByTestId(`blog-new-note-editor-${dates[1]}`)).props.defaultValue).toBe('<p>Second day</p>');
  });

  it('keeps a draft whose day has left the trip, on the day that was asked for', async () => {
    await saveJournalDraft(me, tripId, { dayDate: '2026-08-20', body: '<p>Kept words</p>', tags: '', audience: travelers, journalDetails: emptyJournalDetails(), idempotencyKey: 'k' });
    const view = await open();
    expect((await addNote(view, 1)).props.defaultValue).toBe('<p>Kept words</p>');
  });

  it('posts to travelers only, and sends later edits when the first answer was lost', async () => {
    reply = body => json({ ...body, body: '<p>First try</p>', id: 'item-9', version: 3 }, 201);
    const view = await open();
    fireEvent.changeText(await addNote(view, 0), '<p>Better words</p>');
    await act(async () => { fireEvent.press(view.getByText('Add to blog')); });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(posts[0]).toMatchObject({ audience: 'travelers' });
    expect(patches[0]).toMatchObject({ version: 3, body: '<p>Better words</p>', audience: 'travelers' });
    await waitFor(async () => expect(await loadJournalDraft(me, tripId)).toBeNull());
  });

  it('posts a queued story without its facts when an itinerary item has gone', async () => {
    const entry = { accountId: me, tripId, dayDate: dates[0], body: '<p>Offline story</p>', audience: travelers };
    await enqueueOfflineBlogEntry({ ...entry, journalDetails: { recap: true, facts: [{ sourceId: 'gone', kind: 'activity', label: 'Old tour' }] } }, 25, 7, 'q');
    reply = body => body.journalDetails.facts.length ? json({ error: 'An itinerary source was not found or was cancelled' }, 404) : json({ id: 'x' }, 201);
    await open();
    await waitFor(async () => expect(await listOfflineBlogEntries(me, tripId)).toEqual([]));
    expect(posts.map(post => post.journalDetails.facts.length)).toEqual([1, 0]);
    expect(posts[1]).toMatchObject({ body: '<p>Offline story</p>', audience: 'travelers', journalDetails: { recap: true, facts: [] } });
  });

  it('offers no cancelled itinerary items as facts', async () => {
    const view = await open({ tours: [{ id: 'a', name: 'Harbor walk', status: 'Completed' }, { id: 'b', name: 'Cancelled tour', status: 'Cancelled' }] });
    await addNote(view, 0);
    fireEvent.press(view.getByText('Add planning facts or recap'));
    fireEvent.press(view.getByText('Add a fact from itinerary'));
    expect(view.getByText('Add Harbor walk')).toBeTruthy();
    expect(view.queryByText('Add Cancelled tour')).toBeNull();
  });

  it('adds photos to the open trip even while another trip is under way, and clears the saved copy once they are in', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    const now = Date.now(), iso = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
    (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({ canceled: false, assets: [{ uri: 'file://a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', fileSize: 5 }] });
    const view = await open({ trips: [{ id: tripId, name: 'Rio', startDate: dates[0], endDate: dates[1] }, { id: 'trip-now', name: 'Now', startDate: iso(-1), endDate: iso(1) }] });
    await addNote(view, 0);
    await act(async () => { fireEvent.press(view.getByText('Add photos to this day')); });
    await waitFor(() => expect(mockComposer.visible).toBe(true));
    expect(mockComposer.context.tripId).toBe(tripId);
    // The upload finishes in the render that started it, before the saved copy was known.
    const committed = mockComposer.onCommitted;
    await act(async () => { await mockComposer.onPersist([], travelers); });
    await openBlogActions(view);
    await view.findByText('Resume photo upload');
    await act(async () => { await committed({ succeeded: 1, failed: 0, quotaBlocked: false, tripId, photoAssetIds: [] }); });
    expect(mockPhotos.discard).toHaveBeenCalled();
    expect(view.queryByText('Resume photo upload')).toBeNull();
  });
});
