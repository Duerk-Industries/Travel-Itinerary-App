/**
 * @jest-environment jsdom
 */
import React from 'react';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));
jest.mock('../utils/backendUrl', () => ({ resolveBackendUrl: () => 'https://api.test' }));
jest.mock('../utils/session', () => ({ loadSession: () => null }));

import * as ReactNative from 'react-native';
import TripBlogTab from '../tabs/tripBlog';

// The day editor behind trip_blog_day_editor (phases 2 to 4 of the blog simplification plan).
const DAY1 = '2026-09-01', DAY2 = '2026-09-02', DAY3 = '2026-09-03';
const styles: any = { button: {}, buttonText: {}, card: {}, sectionTitle: {}, linkText: {}, helperText: {} };
const reactions = (commentCount = 0) => ({ reactionCounts: {}, reactionTotal: 0, commentCount, userReaction: null });
const text = (id: string, body: string, extra: object = {}): any => ({
  id, kindKey: 'core.text', body: `<p>${body}</p>`, audience: 'public', audienceListIds: [], authorUserId: 'me', version: 1, sortKey: id, tags: [], engagement: reactions(), ...extra });
const photo = (id: string, extra: object = {}): any => ({
  id: `item-${id}`, assetId: id, mediaKind: 'photo', kindKey: 'media.photo', state: 'ready', primaryUrl: `https://cdn.test/${id}.jpg`, thumbnailUrl: `https://cdn.test/${id}-t.jpg`,
  caption: null, altText: null, audience: 'public', audienceListIds: [], authorUserId: 'me', uploaderUserId: 'me', engagement: reactions(), ...extra });
const blogDay = (localDate: string, items: any[], extra: object = {}) => ({
  id: `id-${localDate}`, tripId: 'trip-1', localDate, headline: null, summary: null, coverItemId: null, updateVersion: 1, items, activities: [], contributors: [], engagement: reactions(2), ...extra });

const activities = [{ id: 'a-done', name: 'Colosseum', status: 'Completed' }, { id: 'a-plan', name: 'Opera', status: 'Booked' }];
const fullDays = () => [
  blogDay(DAY1, [
    text('mine', 'My morning'), text('theirs', 'Their evening', { authorUserId: 'friend' }), text('limited', 'Just us', { audience: 'travelers' }),
    text('review', 'x', { sourceType: 'place_rating', plannedActivityRef: 'a-done', body: '<p><strong>★★★★☆ Colosseum</strong></p><p>Go &quot;early&quot;</p>' }),
    photo('p1'), photo('p2'), photo('p3'), photo('p4'), photo('p5'),
  ], { headline: 'Rome', activities, contributors: [{ userId: 'friend', displayName: 'Fern' }] }),
  blogDay(DAY2, []),
  blogDay(DAY3, [text('other', 'Third day', { authorUserId: 'friend' })]),
];

let days: any[];
let requests: Array<{ method: string; url: string; body: any; key?: string }>;
let ratingStatus: number;
let features: Record<string, boolean>;
const json = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as Response;

const open = async (props: object = {}, first = `blog-day-${DAY1}`) => {
  const screen = render(<TripBlogTab backendUrl="https://wanderbunnies.test" headers={{ Authorization: 'Bearer t' }} activeTripId="trip-1"
    {...({ currentUserId: 'me', tours: [{ id: 'a-done', name: 'Colosseum', userStars: 4 }] } as any)} styles={styles} theme={{ colors: {} } as any} readOnly={false} {...props} />);
  await screen.findByTestId(first);
  return screen;
};
const press = (node: any) => act(async () => { fireEvent.press(node); });
const choose = async (screen: any, menu: string, action: string) => {
  fireEvent.press(await screen.findByTestId(menu));
  await press(await screen.findByTestId(action));
};
const edit = async (screen: any, date = DAY1) => {
  await press(await screen.findByTestId(`blog-edit-day-${date}`));
  await screen.findByTestId(`blog-day-headline-input-${date}`);
};
const add = async (screen: any, label: string, date = DAY1) => {
  fireEvent.press(screen.getByTestId(`blog-add-day-${date}`));
  await act(async () => { fireEvent.press(within(await screen.findByTestId('blog-day-add-menu')).getByText(label)); });
};

describe('trip blog day editor', () => {
  beforeEach(() => {
    localStorage.clear();
    days = fullDays();
    requests = [];
    ratingStatus = 201;
    features = { trip_blog_day_editor: true, trip_blog_reactions: true, trip_blog_galleries: true, trip_blog_photo_composer: true, trip_blog_day_starter: true };
    (global as any).fetch = jest.fn(async (input: string, init?: RequestInit) => {
      const url = String(input), method = init?.method ?? 'GET';
      if (method !== 'GET') requests.push({ method, url: url.split('/blog')[1], body: init?.body ? JSON.parse(String(init.body)) : null, key: (init?.headers as any)?.['Idempotency-Key'] });
      if (url.endsWith('/capabilities')) return json({ features, limits: { maxAssetsPerGallery: 30 } });
      if (url.includes('/starter')) return json({ dayDate: DAY2, draft: 'The plan included <Rome>.', sources: ['tours'] });
      if (method === 'GET' && /\/blog(\?|$)/.test(url)) return json({ id: 'b', tripId: 'trip-1', title: 'Coast', contentRevision: 1, visibilityState: 'private', visibilityEpoch: 0, publicPath: null, days });
      if (url.endsWith('/ratings')) return ratingStatus < 300 ? json(text('r', ''), ratingStatus) : json({ error: 'Server is busy' }, ratingStatus);
      if (url.endsWith('/reorder')) return json({}, 204);
      if (url.endsWith('/blog/items')) return json(text('new', 'x'), 201);
      return json({}, 404);
    });
  });

  it('opens as a page to read: no inputs, one add button and one Edit button on each day', async () => {
    const screen = await open();
    expect(screen.queryByTestId('blog-edit-toggle')).toBeNull();
    expect(screen.queryByTestId(/headline-input|item-editor/)).toBeNull();
    expect(screen.queryByText(/Move up|Drag to reorder/)).toBeNull();
    for (const date of [DAY1, DAY2, DAY3]) expect(screen.getAllByTestId(`blog-add-day-${date}`)).toHaveLength(1);
    expect(screen.getByTestId(`blog-edit-day-${DAY1}`)).toBeTruthy();
    // An empty day asks one thing.
    expect(within(screen.getByTestId(`blog-day-${DAY2}`)).getByText('Add a photo or story')).toBeTruthy();
    expect(screen.queryByTestId(`blog-edit-day-${DAY2}`)).toBeNull();
  });

  it('edits one day at a time, and comes back to reading with Done', async () => {
    const screen = await open();
    await edit(screen);
    expect(screen.getByTestId('blog-item-editor-mine')).toBeTruthy();
    expect(screen.queryByTestId(`blog-day-headline-input-${DAY3}`)).toBeNull();
    expect(screen.queryByTestId('blog-item-editor-other')).toBeNull();
    await act(async () => { fireEvent.press(screen.getByTestId(`blog-day-editor-done-${DAY1}`)); });
    expect(screen.queryByTestId(/headline-input/)).toBeNull();
  });

  it('shows followers no edit controls', async () => {
    const screen = await open({ readOnly: true, currentUserId: 'fan' });
    expect(screen.queryByTestId(/^blog-(edit-day|add-day|day-heading|item-menu)/)).toBeNull();
    expect(screen.queryByText(/🔒/)).toBeNull();
  });

  it('keeps reactions and comments in the reading view, with comments as a count that opens', async () => {
    const screen = await open();
    const card = within(screen.getByTestId(`blog-day-${DAY1}`));
    expect(card.getAllByLabelText('Add a reaction').length).toBeGreaterThan(0);
    expect(card.queryByTestId(`blog-day-comments-${DAY1}`)).toBeNull();
    await act(async () => { fireEvent.press(card.getByText('2 comments')); });
    expect(screen.getByTestId(`blog-day-comments-${DAY1}`)).toBeTruthy();
    await edit(screen);
    const editor = within(screen.getByTestId(`blog-day-${DAY1}`));
    expect(editor.queryByLabelText('Add a reaction')).toBeNull();
    expect(editor.queryByText('2 comments')).toBeNull();
    expect(editor.queryByTestId(`blog-day-comments-${DAY1}`)).toBeNull();
  });

  it('opens another traveler\'s entry for editing from its menu, with their credit', async () => {
    const screen = await open();
    await edit(screen);
    expect(screen.getByText('Fern')).toBeTruthy();
    expect(screen.queryByTestId('blog-item-editor-theirs')).toBeNull();
    await choose(screen, 'blog-item-menu-theirs', 'blog-edit-entry-theirs');
    expect(await screen.findByTestId('blog-item-editor-theirs')).toBeTruthy();
  });

  it('marks a limited item with words, and puts the setting in its menu', async () => {
    const screen = await open();
    await edit(screen);
    expect(screen.getAllByText(/🔒 Travelers only/)).toHaveLength(1);
    fireEvent.press(screen.getByTestId('blog-item-menu-limited'));
    expect(await screen.findByTestId('blog-limit-limited')).toBeTruthy();
    fireEvent.press(screen.getByTestId('blog-item-menu-limited-dismiss'));
    fireEvent.press(screen.getByTestId('blog-item-menu-theirs'));
    await screen.findByTestId('blog-edit-entry-theirs');
    expect(screen.queryByTestId('blog-limit-theirs')).toBeNull();
  });

  it('keeps planning facts and recap in the menu of your own entry', async () => {
    const screen = await open();
    await edit(screen);
    expect(screen.queryByText('Edit planning facts and recap')).toBeNull();
    await choose(screen, 'blog-item-menu-mine', 'blog-planning-facts-mine');
    expect(screen.getAllByText(/recap/i).length).toBeGreaterThan(0);
  });

  it('moves an entry past the next one of its kind and announces it', async () => {
    const screen = await open();
    await edit(screen);
    await choose(screen, 'blog-item-menu-mine', 'blog-move-down-mine');
    expect(requests.find(entry => entry.url === '/items/reorder')!.body.itemIds.slice(0, 3)).toEqual(['theirs', 'mine', 'limited']);
    // The last text has photos after it, but nothing it could change places with.
    fireEvent.press(await screen.findByTestId('blog-item-menu-review'));
    expect((await screen.findByTestId('blog-move-down-review')).props.accessibilityState.disabled).toBe(true);
    fireEvent.press(screen.getByTestId('blog-item-menu-review-dismiss'));
    await choose(screen, 'blog-item-menu-p2', 'blog-move-up-item-p2');
    expect(requests.filter(entry => entry.url === '/items/reorder').at(-1)!.body.itemIds.slice(4, 6)).toEqual(['item-p2', 'item-p1']);
  });

  it.each([[0, 0, null], [1, 0, null], [3, 2, null], [12, 2, '+9']])('lays out a day with %i photos', async (count, tiles, more) => {
    days = [blogDay(DAY1, [text('mine', 'Words'), ...Array.from({ length: count }, (_, index) => photo(`g${index}`))])];
    const screen = await open();
    expect(Boolean(screen.queryByTestId(`blog-day-hero-${DAY1}`))).toBe(count > 0);
    expect(Boolean(screen.queryByTestId(`blog-day-fallback-${DAY1}`))).toBe(count === 0);
    expect(screen.queryAllByTestId(/^day-media-grid-tile-/)).toHaveLength(tiles);
    if (more) expect(screen.getByTestId('day-media-overflow-count')).toHaveTextContent(more);
    else expect(screen.queryByTestId('day-media-overflow-count')).toBeNull();
  });

  describe('a new story', () => {
    it('offers a draft that is saved only once it is used and added', async () => {
      const screen = await open();
      await add(screen, 'Story', DAY2);
      fireEvent.press(await screen.findByText('Start with a draft'));
      expect(await screen.findByText('The plan included <Rome>.')).toBeTruthy();
      await act(async () => { fireEvent.press(screen.getByText('Dismiss')); });
      expect(screen.queryByText('The plan included <Rome>.')).toBeNull();

      fireEvent.press(screen.getByText('Start with a draft'));
      await press(await screen.findByText('Use this draft'));
      expect(requests).toEqual([]);
      expect(screen.queryByText('Start with a draft')).toBeNull();
      await press(within(screen.getByTestId(`blog-day-${DAY2}`)).getByText('Add to blog'));
      await waitFor(() => expect(requests.find(entry => entry.url === '/items')?.body).toMatchObject({ dayDate: DAY2, body: '<p>The plan included &lt;Rome&gt;.</p>' }));
    });

    it('is still there, with a reminder on the day, after closing the editor without adding it', async () => {
      const screen = await open();
      await add(screen, 'Story', DAY2);
      fireEvent.press(await screen.findByText('Start with a draft'));
      await press(await screen.findByText('Use this draft'));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)); });
      await act(async () => { fireEvent.press(screen.getByTestId(`blog-day-editor-done-${DAY2}`)); });
      expect(await screen.findByTestId(`blog-day-unfinished-${DAY2}`)).toBeTruthy();
      expect(requests).toEqual([]);
      await add(screen, 'Story', DAY2);
      await screen.findByTestId(`blog-new-note-editor-${DAY2}`);
      expect(screen.queryByText('Start with a draft')).toBeNull(); // offered only while the story is empty
      await press(within(screen.getByTestId(`blog-day-${DAY2}`)).getByText('Add to blog'));
      await waitFor(() => expect(requests.find(entry => entry.url === '/items')?.body.body).toContain('The plan included'));
    });

    it('goes to the traveler\'s own story when the day already has one', async () => {
      const screen = await open();
      await add(screen, 'Story');
      expect(await screen.findByTestId('blog-item-editor-mine')).toBeTruthy();
      expect(screen.queryByTestId(`blog-new-note-editor-${DAY1}`)).toBeNull();
    });
  });

  describe('Rate a place', () => {
    const newPlace = { id: 'a-new', name: 'Forum', status: 'Completed' };
    const itineraryRated = { id: 'a-rated', name: 'Pantheon', status: 'Completed' };

    it('offers rating only on days with a completed place the traveler has not rated', async () => {
      days[1].activities = [newPlace];
      const screen = await open({ tours: [] });
      fireEvent.press(screen.getByTestId(`blog-add-day-${DAY1}`));
      expect(within(await screen.findByTestId('blog-day-add-menu')).queryByText('Rate a place')).toBeNull();
      fireEvent.press(within(screen.getByTestId('blog-day-add-menu')).getByText('Cancel'));
      fireEvent.press(screen.getByTestId(`blog-add-day-${DAY2}`));
      expect(within(await screen.findByTestId('blog-day-add-menu')).getByText('Rate a place')).toBeTruthy();
    });

    it('keeps a failed rating available and clears the last unrated place after saving', async () => {
      days[0].activities = [...activities, itineraryRated, newPlace,
        { ...newPlace, id: 'a-repeat', name: ' forum ' }, { ...itineraryRated, id: 'a-rated-repeat' }];
      days[0].items.push(text('friend-review', 'Good visit', { authorUserId: 'friend', sourceType: 'place_rating', plannedActivityRef: newPlace.id }));
      const screen = await open({ tours: [{ ...itineraryRated, userStars: 4 }] });
      await add(screen, 'Rate a place');
      const dialog = within(await screen.findByTestId('blog-rate-place'));
      for (const id of ['a-done', 'a-rated', 'a-rated-repeat', 'a-plan', 'a-repeat']) expect(dialog.queryByTestId(`blog-rate-${id}`)).toBeNull();
      fireEvent.press(dialog.getByTestId('blog-rate-a-new-star-5'));
      expect(dialog.getByTestId('blog-rate-note').props.value).toBe('');
      fireEvent.changeText(dialog.getByTestId('blog-rate-note'), 'Worth it');

      ratingStatus = 503;
      await act(async () => { fireEvent.press(dialog.getByTestId('blog-rate-save')); });
      expect(dialog.getByText('Server is busy')).toBeTruthy();
      expect(dialog.getByTestId('blog-rate-note').props.value).toBe('Worth it');
      ratingStatus = 201;
      await act(async () => { fireEvent.press(dialog.getByTestId('blog-rate-save')); });
      await waitFor(() => expect(screen.queryByTestId('blog-rate-place')).toBeNull());
      const sent = requests.filter(entry => entry.url === `/days/${DAY1}/ratings`);
      expect(sent.map(entry => entry.body)).toEqual(Array(2).fill({ activityId: 'a-new', stars: 5, note: 'Worth it' }));
      expect(sent[0].key).toBeTruthy();
      expect(sent[0].key).toBe(sent[1].key);
      fireEvent.press(screen.getByTestId(`blog-add-day-${DAY1}`));
      expect(within(await screen.findByTestId('blog-day-add-menu')).queryByText('Rate a place')).toBeNull();
    });

    it('is changed through the same dialog, not as free text', async () => {
      days[0].activities = [...activities, newPlace];
      const screen = await open();
      await edit(screen);
      expect(screen.queryByTestId('blog-item-editor-review')).toBeNull();
      await choose(screen, 'blog-item-menu-review', 'blog-change-rating-review');
      const dialog = within(await screen.findByTestId('blog-rate-place'));
      expect(dialog.queryByTestId('blog-rate-a-new')).toBeNull();
      expect(dialog.getByTestId('blog-rate-a-done-star-4').props.accessibilityState.selected).toBe(true);
      fireEvent.press(dialog.getByTestId('blog-rate-a-done-star-5'));
      expect(dialog.getByTestId('blog-rate-note').props.value).toBe('Go "early"');
    });
  });

  describe('on a phone', () => {
    let size: jest.SpyInstance;
    beforeEach(() => { size = jest.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 }); });
    afterEach(() => size.mockRestore());

    it('opens the day in a full-screen sheet, with + Add inside it', async () => {
      const screen = await open();
      await edit(screen);
      const sheet = within(screen.getByTestId('blog-day-editor-sheet'));
      expect(sheet.getByTestId('blog-item-editor-mine')).toBeTruthy();
      await press(sheet.getByTestId(`blog-add-day-${DAY1}`));
      expect(sheet.getByTestId('blog-day-add-menu')).toBeTruthy();
      await press(within(sheet.getByTestId('blog-day-add-menu')).getByText('Cancel'));
      await press(sheet.getByTestId(`blog-day-editor-done-${DAY1}`));
      expect(screen.queryByTestId('blog-day-editor-sheet')).toBeNull();
    });
  });

  it('keeps the previous editor while the flag is off', async () => {
    features.trip_blog_day_editor = false;
    const screen = await open();
    expect(screen.queryByTestId(`blog-edit-day-${DAY1}`)).toBeNull();
    expect(screen.queryByTestId(`blog-add-day-${DAY1}`)).toBeNull();
    fireEvent.press(screen.getByTestId('blog-actions-menu'));
    expect(await screen.findByTestId('blog-edit-toggle')).toBeTruthy();
  });
});
