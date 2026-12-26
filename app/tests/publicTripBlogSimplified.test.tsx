/**
 * @jest-environment node
 */
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));
jest.mock('../utils/backendUrl', () => ({ resolveBackendUrl: () => 'https://api.test' }));
let mockSession: { token: string } | null = null;
jest.mock('../utils/session', () => ({ loadSession: () => mockSession }));

import PublicTripBlogPage from '../components/PublicTripBlogPage';

// The quieter public day sent while trip_blog_day_editor is on.
const DAY = '2026-09-01';
const photo = (id: string, extra: object = {}): any => ({
  id: `item-${id}`, assetId: id, kindKey: 'media.photo', mediaKind: 'photo', primaryUrl: `https://img.test/${id}.jpg`, thumbnailUrl: `https://img.test/${id}-t.jpg`, caption: null, altText: null, ...extra });
const note = { id: 'n1', kindKey: 'core.text', body: '<p>We landed at last.</p>' };
const review = { id: 'r1', kindKey: 'core.text', sourceType: 'place_rating', body: '<p><strong>★★★★☆ Colosseum</strong></p><p>Go early</p>' };

const open = async (day: object) => {
  const document = { title: 'Rome', subtitle: null, introduction: null, days: [{ localDate: DAY, headline: 'Arrival', summary: null, simplified: true, coverAssetId: null, items: [], ...day }] };
  (global as any).fetch = jest.fn(async (input: string) => {
    const url = String(input);
    if (url.endsWith('/viewer')) return { ok: true, status: 200, json: async () => ({ signedIn: true, role: 'traveler', tripId: 't', canComment: true, canModerate: true, days: [{ localDate: DAY, id: 'd' }] }) };
    if (url.endsWith('/engagement')) return { ok: true, status: 200, json: async () => ({ reactionsEnabled: true, days: [{ localDate: DAY, reactionCounts: { heart: 1 }, reactionTotal: 1, commentCount: 3 }], posts: [{ targetKind: 'item', targetId: 'n1', reactionCounts: {}, reactionTotal: 0 }, { targetKind: 'item', targetId: 'r1', reactionCounts: { heart: 2 }, reactionTotal: 2 }] }) };
    if (url.includes('/public/blog/') && !/maps|travelers/.test(url)) return { ok: true, status: 200, json: async () => document };
    return { ok: false, status: 404, json: async () => ({}) };
  });
  const screen = render(<PublicTripBlogPage username="ada" tripSlug="rome" />);
  await screen.findByTestId(`public-blog-day-${DAY}`);
  return screen;
};
const order = (screen: any): string[] => {
  const seen: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node === 'string') { if (/^(Arrival|We landed)/.test(node ?? '')) seen.push(node); return; }
    if (Array.isArray(node)) return node.forEach(walk);
    if (/^(public-blog-day-cover|day-photo-mosaic)/.test(node.props?.testID ?? '')) seen.push(node.props.testID.split('-2026')[0]);
    walk(node.children);
  };
  walk(screen.toJSON());
  return seen;
};

describe('PublicTripBlogPage with the simplified day', () => {
  afterEach(() => { mockSession = null; });

  it('reads cover, headline, story, then the remaining photos, with one reaction bar', async () => {
    const screen = await open({ items: [photo('a'), note, photo('b')] });
    expect(order(screen)).toEqual(['public-blog-day-cover', 'Arrival', 'We landed at last.', 'day-photo-mosaic']);
    expect(screen.queryByTestId('public-blog-photo-a')).toBeNull();
    expect(screen.getByTestId('public-blog-photo-b')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByLabelText(/^React with heart/)).toHaveLength(1));
    expect(screen.getByText(/3 comments/)).toBeTruthy();
  });

  it('uses the chosen cover, also when it is inside a mosaic', async () => {
    const screen = await open({ coverAssetId: 'g2', items: [photo('a'), { id: 'g', kindKey: 'core.gallery', caption: 'Market', assets: [photo('g1'), photo('g2')] }] });
    expect(screen.getByTestId(`public-blog-day-cover-${DAY}`).findAll((node: any) => node.props?.source?.uri === 'https://img.test/g2.jpg').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('public-blog-photo-g2')).toBeNull();
    expect(screen.getByTestId('public-blog-photo-g1')).toBeTruthy();
    expect(screen.getByTestId('public-blog-photo-a')).toBeTruthy();
  });

  it.each([[0, 0], [1, 0], [3, 2], [12, 2]])('lays out %i photos', async (count, tiles) => {
    const screen = await open({ items: [note, ...Array.from({ length: count }, (_, index) => photo(`p${index}`))] });
    expect(Boolean(screen.queryByTestId(`public-blog-day-cover-${DAY}`))).toBe(count > 0);
    expect(screen.queryAllByTestId(/^public-blog-photo-/)).toHaveLength(tiles);
    if (count === 12) expect(screen.getByTestId('day-media-overflow-count')).toHaveTextContent('+9');
  });

  it('opens the rest of the photos from the +N tile', async () => {
    const screen = await open({ items: Array.from({ length: 12 }, (_, index) => photo(`p${index}`)) });
    await act(async () => { fireEvent.press(screen.getByTestId('day-media-overflow')); });
    expect(await screen.findByText('4 of 12')).toBeTruthy();
  });

  it('shows a place review, and no authoring controls to a signed-in traveler', async () => {
    mockSession = { token: 't' };
    const screen = await open({ items: [note, review, photo('a')] });
    expect(screen.getByText(/★★★★☆ Colosseum/)).toBeTruthy();
    fireEvent.press(await screen.findByText(/3 comments/));
    expect(await screen.findByTestId(`public-comment-input-${DAY}`)).toBeTruthy();
    expect(screen.queryByText(/^(Edit|\+ Add|Delete|Move up|Limit who sees this)$/)).toBeNull();
    expect(screen.queryByText(/🔒/)).toBeNull();
  });

  it('keeps one day reaction bar even when a story entry already has reactions', async () => {
    const screen = await open({ items: [note, review] });
    await waitFor(() => expect(screen.getAllByLabelText(/^React with heart/)).toHaveLength(1));
    expect(screen.getAllByText(/3 comments/)).toHaveLength(1);
  });

  it('keeps the earlier layout while the flag is off', async () => {
    const screen = await open({ simplified: false, items: [note, photo('a')] });
    expect(screen.queryByTestId(`public-blog-day-cover-${DAY}`)).toBeNull();
    expect(screen.getByTestId('public-blog-photo-a')).toBeTruthy();
  });
});
