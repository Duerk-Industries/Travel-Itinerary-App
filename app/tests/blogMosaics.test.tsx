/**
 * @jest-environment jsdom
 */
import React from 'react';
import { chooseBlogAction } from './blogActions';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));
jest.mock('../utils/backendUrl', () => ({ resolveBackendUrl: () => 'https://api.test' }));
jest.mock('../utils/session', () => ({ loadSession: () => null }));

import TripBlogTab from '../tabs/tripBlog';
import BlogMosaicDetails from '../components/BlogMosaicDetails';
import PublicTripBlogPage from '../components/PublicTripBlogPage';

// Several photo mosaics on one day, each with a caption and reactions of its own
// (docs/implementation_plans/trip-blog-benchmark-implementation.md).
const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const day = '2026-09-01';
const reactions = (total = 0) => ({ reactionCounts: total ? { heart: total } : {}, reactionTotal: total, commentCount: 0, userReaction: null });
const photo = (id: string, extra: object = {}): any => ({
  id, assetId: id, blogItemId: `item-${id}`, mediaKind: 'photo', kindKey: 'media.photo', state: 'ready', primaryUrl: `https://cdn.test/${id}.jpg`, thumbnailUrl: `https://cdn.test/${id}-t.jpg`,
  dayDate: day, caption: null, altText: null, audience: 'travelers', authorUserId: 'me', uploaderUserId: 'me', engagement: reactions(), ...extra,
});
const mosaic = (id: string, caption: string | null, assets: object[], extra: object = {}) => ({
  id, kindKey: 'core.gallery', audience: 'travelers', authorUserId: 'me', version: 3, caption, dayDate: day, sortKey: id, engagement: reactions(), assets, ...extra,
});
const items = [
  mosaic('m1', 'The beach', [photo('b1', { caption: 'First swim' }), photo('b2')], { engagement: reactions(2) }),
  mosaic('m2', 'The market', [photo('k1')], { authorUserId: 'friend', assets: [photo('k1', { authorUserId: 'friend', uploaderUserId: 'friend' })] }),
  mosaic('m3', 'Open to all', [photo('o1')], { audience: 'public' }),
  photo('loose'),
];
const blog = {
  id: 'blog-1', tripId: 'trip-1', title: 'Coast', contentRevision: 1, visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [{ id: 'day-1', tripId: 'trip-1', localDate: day, headline: null, summary: null, coverItemId: 'b1', items, activities: [], engagement: reactions() }],
};
const features = { trip_blog_reactions: true, trip_blog_galleries: true, trip_blog_photo_composer: true, trip_blog_alt_text: true };

let requests: Array<{ method: string; url: string; body: any }>;
let captionStatus = 200;
const json = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as Response;

const renderTab = async () => {
  const screen = render(<TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId="trip-1" {...({ currentUserId: 'me' } as any)} styles={{ button: {}, buttonText: {}, card: {}, sectionTitle: {} }} theme={{ colors: {} } as any} readOnly={false} />);
  await screen.findByTestId('blog-mosaic-m1');
  return screen;
};

describe('several mosaics on one day', () => {
  beforeEach(() => {
    requests = [];
    captionStatus = 200;
    (global as any).fetch = jest.fn(async (input: string, init?: RequestInit) => {
      const url = String(input), method = init?.method ?? 'GET';
      if (method !== 'GET') requests.push({ method, url: url.split('/blog')[1], body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith('/capabilities')) return json({ features, limits: { maxAssetsPerGallery: 30 } });
      if (method === 'GET' && url.includes('/blog?')) return json(blog);
      if (url.endsWith('/caption')) return captionStatus === 409 ? json({ error: 'changed', latest: { caption: 'Theirs' } }, 409) : json({ version: 4 });
      if (url.endsWith('/blog/items')) return json({ id: 'm-new' }, 201);
      if (url.endsWith('/media/organize')) return json({}, 204);
      if (method === 'PUT' && url.endsWith('/gallery')) return json({}, 204);
      if (method === 'PUT') return json({ ...reactions(1), userReaction: 'heart' });
      return json({}, 404);
    });
  });

  it('shows each mosaic with its own caption, photos and reactions, and other photos in the day\'s mosaic', async () => {
    const screen = await renderTab();
    expect(screen.getByText('The beach')).toBeTruthy();
    expect(screen.getByText('The market')).toBeTruthy();
    // A captioned photo stays in its mosaic; its caption shows once it is opened.
    expect(screen.getByTestId('day-photo-mosaic-m1')).toBeTruthy();
    expect(screen.queryByText('First swim')).toBeNull();
    expect(screen.getByTestId(`day-photo-mosaic-${day}`)).toBeTruthy();
    await screen.findByTestId('blog-mosaic-reactions-m1-chip-heart');
    expect(screen.queryByTestId('blog-mosaic-reactions-m2-chip-heart')).toBeNull();

    fireEvent.press(screen.getByTestId('blog-mosaic-reactions-m2-add'));
    await act(async () => { fireEvent.press(screen.getByTestId('blog-mosaic-reactions-m2-pick-heart')); });
    expect(requests).toContainEqual({ method: 'PUT', url: '/item/m2/reactions', body: { emoji: 'heart' } });

    fireEvent.press(screen.getByTestId('day-media-grid-tile-b1'));
    expect(await screen.findByText('First swim')).toBeTruthy();
    expect(screen.getByText('1 of 5')).toBeTruthy();
    expect(screen.getByTestId('lightbox-reactions-b1-add')).toBeTruthy();
    expect(screen.queryByTestId('blog-mosaic-mover')).toBeNull();
  });

  it('lets any traveler edit a caption, but only the author share, or add to, a mosaic', async () => {
    const screen = await renderTab();
    await chooseBlogAction(screen);
    expect(await screen.findByTestId('blog-mosaic-add-m1')).toBeTruthy();
    expect(screen.getByTestId('blog-mosaic-audience-m1')).toBeTruthy();
    expect(screen.queryByTestId('blog-mosaic-add-m2')).toBeNull();
    expect(screen.queryByTestId('blog-mosaic-audience-m2')).toBeNull();

    fireEvent.press(screen.getByTestId('blog-mosaic-caption-m2-edit'));
    fireEvent.changeText(screen.getByTestId('blog-mosaic-caption-m2-input'), ' Fish market ');
    await act(async () => { fireEvent.press(screen.getByTestId('blog-mosaic-caption-m2-save')); });
    expect(requests).toContainEqual({ method: 'PUT', url: '/items/m2/caption', body: { version: 3, caption: 'Fish market' } });
    await waitFor(() => expect(screen.queryByTestId('blog-mosaic-caption-m2-input')).not.toBeOnTheScreen());
  });

  it('keeps your text when somebody else changed the caption first', async () => {
    captionStatus = 409;
    const screen = await renderTab();
    await chooseBlogAction(screen);
    fireEvent.press(await screen.findByTestId('blog-mosaic-caption-m1-edit'));
    fireEvent.changeText(screen.getByTestId('blog-mosaic-caption-m1-input'), 'Mine');
    await act(async () => { fireEvent.press(screen.getByTestId('blog-mosaic-caption-m1-save')); });
    expect(await screen.findByText(/Someone else changed this caption to “Theirs”/)).toBeTruthy();
    expect(screen.getByTestId('blog-mosaic-caption-m1-input').props.value).toBe('Mine');
  });

  it('moves your own photo only to mosaics the same people can see, or to a new one', async () => {
    const screen = await renderTab();
    await chooseBlogAction(screen);
    await screen.findByTestId('blog-mosaic-add-m1');
    fireEvent.press(screen.getByTestId('day-media-grid-tile-loose'));
    await screen.findByTestId('blog-mosaic-mover');
    expect(screen.getByTestId('blog-mosaic-move-m1')).toBeTruthy();
    expect(screen.queryByTestId('blog-mosaic-move-m2')).toBeNull(); // someone else's
    expect(screen.queryByTestId('blog-mosaic-move-m3')).toBeNull(); // shared more widely
    await act(async () => { fireEvent.press(screen.getByTestId('blog-mosaic-move-m1')); });
    expect(requests).toContainEqual({ method: 'POST', url: '/media/organize', body: {
      action: 'move', sourceDate: day, date: day, destination: 'mosaic', mosaicId: 'm1', photos: [{ id: 'loose', itemId: 'item-loose' }],
    } });

    await act(async () => { fireEvent.press(screen.getByTestId('blog-mosaic-move-new')); });
    expect(requests).toContainEqual({ method: 'POST', url: '/media/organize', body: {
      action: 'move', sourceDate: day, date: day, destination: 'new_mosaic', photos: [{ id: 'loose', itemId: 'item-loose' }],
    } });
  });

  it('groups, moves, and confirms deletion of selected photos from the same day', async () => {
    const screen = await renderTab();
    await chooseBlogAction(screen);
    const choose = async () => {
      fireEvent.press(await screen.findByTestId(`blog-select-photos-${day}`));
      fireEvent.press(screen.getByTestId('blog-photo-select-b1'));
      fireEvent.press(screen.getByTestId('blog-photo-select-b2'));
      expect(screen.queryByTestId('blog-photo-select-k1')).toBeNull();
    };
    const photos = [{ id: 'b1', itemId: 'm1' }, { id: 'b2', itemId: 'm1' }];
    await choose();
    await act(async () => { fireEvent.press(screen.getByTestId('blog-photos-group')); });
    expect(requests).toContainEqual({ method: 'POST', url: '/media/organize', body: {
      action: 'move', sourceDate: day, date: day, destination: 'new_mosaic', photos,
    } });
    await choose();
    fireEvent.press(screen.getByTestId('blog-photos-move'));
    await act(async () => { fireEvent.press(screen.getByTestId('blog-photos-confirm-move')); });
    expect(requests).toContainEqual({ method: 'POST', url: '/media/organize', body: {
      action: 'move', sourceDate: day, date: day, destination: 'day', photos,
    } });
    await choose();
    fireEvent.press(screen.getByTestId('blog-photos-delete'));
    expect(requests.filter((entry) => entry.body?.action === 'delete')).toHaveLength(0);
    await act(async () => { fireEvent.press(screen.getByTestId('blog-photos-confirm-delete')); });
    expect(requests).toContainEqual({ method: 'POST', url: '/media/organize', body: { action: 'delete', sourceDate: day, photos } });
  });

  it('says that deleting a mosaic deletes its photos', async () => {
    const screen = await renderTab();
    await chooseBlogAction(screen);
    fireEvent.press(await screen.findByTestId('blog-mosaic-delete-m1'));
    expect(await screen.findByText('Delete this mosaic?')).toBeTruthy();
    expect(screen.getByText(/The mosaic and every photo in it/)).toBeTruthy();
  });

  it('shows and reacts to each mosaic on the public blog', async () => {
    const publicDay = { localDate: day, headline: null, summary: null, items: items.map((item) => ({ ...item, audience: 'public' })) };
    (global as any).fetch = jest.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') { requests.push({ method: 'POST', url, body: null }); return json({ ...reactions(1), userReaction: 'heart' }); }
      if (url.endsWith('/engagement')) return json({ reactionsEnabled: true, days: [{ localDate: day, ...reactions() }], posts: ['m1', 'm2', 'm3'].map((targetId) => ({ targetKind: 'item', targetId, ...reactions() })) });
      if (url.includes('/public/blog/') && !url.endsWith('/maps') && !url.endsWith('/viewer')) return json({ title: 'Coast', days: [publicDay] });
      return json({}, 404);
    });
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="coast" />);
    expect(await screen.findByTestId('day-photo-mosaic-m1')).toBeTruthy();
    expect(screen.getByTestId('day-photo-mosaic-m2')).toBeTruthy();
    expect(screen.getByTestId(`day-photo-mosaic-${day}`)).toBeTruthy();
    const heart = await screen.findByLabelText('React with heart on the mosaic “The beach”');
    await act(async () => { fireEvent.press(heart); });
    expect(requests.map((request) => request.url).join()).toContain('/engagement/item/m1/reaction');
  });
});

it('hides mosaic editing from readers', () => {
  const screen = render(<BlogMosaicDetails mosaic={{ id: 'm1', caption: 'The beach' }} canEdit={false} onSaveCaption={jest.fn()} />);
  expect(screen.getByText('The beach')).toBeTruthy();
  expect(screen.queryByTestId('blog-mosaic-caption-m1-edit')).toBeNull();
});
