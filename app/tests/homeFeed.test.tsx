/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
// The Home feed (docs/social-feed-and-stories-plan.md, step 5).
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import HomeFeedTab, { type FeedCard } from '../tabs/homeFeed';
import { readPublicSelections } from '../utils/publicReactions';

const json = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
const engagement = { reactionCounts: {}, reactionTotal: 0, commentCount: 0, userReaction: null };
const tripCard: FeedCard = {
  id: 'trip:day-1', source: 'follower', localDate: '2026-12-20', tripTitle: 'Harbour Week', headline: 'Ferry day', excerpt: 'Out to the island', coverUrl: 'https://img.test/thumb.jpg', coverAlt: 'A ferry',
  photoCount: 3, people: ['Olive F.', 'Mats F.', 'Ines F.'], postedAt: '2026-12-20T10:00:00.000Z', tripId: 'trip-1', dayId: 'day-1', publicPath: null, engagement: { ...engagement, commentCount: 2 },
};
const blogCard: FeedCard = {
  ...tripCard, id: 'blog:/olive/coast/2026-12-18', source: 'blog', localDate: '2026-12-18', tripTitle: 'Coast', headline: null, excerpt: null, coverUrl: null, photoCount: 1, people: ['Olive F.'], tripId: null, dayId: null, publicPath: '/olive/coast', engagement,
};
const show = (props: Partial<React.ComponentProps<typeof HomeFeedTab>> = {}) =>
  render(<HomeFeedTab backendUrl="http://api.test" headers={{ Authorization: 'Bearer t' }} onOpenTripDay={jest.fn()} {...props} />);

// The Stories row loads its own data; stories.test.tsx covers it.
jest.mock('../components/StoriesRow', () => ({ __esModule: true, default: () => null }));

describe('HomeFeedTab', () => {
  beforeEach(() => window.localStorage.clear());

  it('opens a trip day in the app, and a followed blog on its public page', async () => {
    (global as any).fetch = jest.fn(() => json({ days: [tripCard, blogCard], nextCursor: null }));
    const windowOpen = jest.spyOn(window, 'open').mockImplementation(() => null);
    const onOpenTripDay = jest.fn();
    const view = show({ onOpenTripDay });
    await waitFor(() => expect(view.getByText('Ferry day')).toBeTruthy());
    expect(view.getByText('Olive F., Mats F. and 1 more  ·  3 photos')).toBeTruthy();
    expect(view.getByText(/Public blog/)).toBeTruthy();

    fireEvent.press(view.getByTestId('feed-open-2026-12-20'));
    expect(onOpenTripDay).toHaveBeenCalledWith('trip-1', '2026-12-20');
    fireEvent.press(view.getByText('2 comments'));
    expect(onOpenTripDay).toHaveBeenCalledTimes(2);

    fireEvent.press(view.getByTestId('feed-open-2026-12-18'));
    expect(onOpenTripDay).toHaveBeenCalledTimes(2);
    const { Platform } = require('react-native');
    if (Platform.OS === 'web') expect(windowOpen).toHaveBeenCalledWith('/olive/coast?day=2026-12-18', '_blank', 'noopener');
    windowOpen.mockRestore();
  });

  it('reacts with the account on a trip, and with this browser on a public blog', async () => {
    const fetchMock = jest.fn((url: string, init?: any): any => {
      if (url.includes('/api/feed')) return json({ days: [tripCard, blogCard], nextCursor: null });
      return json({ reactionCounts: { heart: 1 }, reactionTotal: 1, commentCount: 0, userReaction: init?.method === 'PUT' ? 'heart' : null });
    });
    (global as any).fetch = fetchMock;
    const view = show();
    await waitFor(() => expect(view.getByTestId('feed-reactions-2026-12-20-add')).toBeTruthy());
    fireEvent.press(view.getByTestId('feed-reactions-2026-12-20-add'));
    await act(async () => { fireEvent.press(view.getByTestId('feed-reactions-2026-12-20-pick-heart')); });
    expect(fetchMock).toHaveBeenLastCalledWith('http://api.test/api/trips/trip-1/blog/day/day-1/reactions', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ emoji: 'heart' }) }));
    expect(view.getByTestId('feed-reactions-2026-12-20-chip-heart')).toBeTruthy();

    fireEvent.press(view.getByTestId('feed-reactions-2026-12-18-add'));
    await act(async () => { fireEvent.press(view.getByTestId('feed-reactions-2026-12-18-pick-heart')); });
    const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(url).toBe('http://api.test/public/blog/olive/coast/engagement/day/2026-12-18/reaction');
    // The public endpoint must not learn who is reacting.
    expect(init.headers.Authorization).toBeUndefined();
    expect(readPublicSelections('/olive/coast')).toEqual({ '2026-12-18': 'heart' });
  });

  it('loads earlier days without repeating a card', async () => {
    const fetchMock = jest.fn((url: string) => url.includes('cursor=')
      ? json({ days: [tripCard, blogCard], nextCursor: null }) : json({ days: [tripCard], nextCursor: '2026-12-20T10:00:00.000Z' }));
    (global as any).fetch = fetchMock;
    const view = show();
    await waitFor(() => expect(view.getByTestId('home-feed-more')).toBeTruthy());
    await act(async () => { fireEvent.press(view.getByTestId('home-feed-more')); });
    expect(view.getAllByTestId(/^feed-card-/)).toHaveLength(2);
    expect(view.queryByTestId('home-feed-more')).not.toBeOnTheScreen();
  });

  it('explains an empty feed, and offers to try again after a problem', async () => {
    let fail = true;
    (global as any).fetch = jest.fn(() => (fail ? json({ error: 'The feed is busy right now.' }, 429) : json({ days: [], nextCursor: null })));
    const view = show();
    await waitFor(() => expect(view.getByText('The feed is busy right now.')).toBeTruthy());
    fail = false;
    await act(async () => { fireEvent.press(view.getByTestId('home-feed-retry')); });
    expect(view.getByTestId('home-feed-empty')).toBeTruthy();
  });

  it('uses the initial cache, clears blocked content on a failed reload, and bypasses cache on retry', async () => {
    let failRefresh = true;
    const fetchMock = jest.fn((url:string) => {
      if (url.includes('contributions?')) return json({blocking:true,reporting:true,people:[{name:'Olive',posts:[{ref:'post',label:'Lighthouse'}]}]});
      if (url.endsWith('/block')) return json({blocked:true});
      if (url.endsWith('refresh=1')) return failRefresh ? json({error:'Reload failed'},503) : json({days:[],nextCursor:null});
      return json({days:[{...blogCard,contributionRef:'opaque'}]});
    });
    global.fetch = fetchMock as typeof fetch;
    const view = show();
    fireEvent.press(await view.findByText('More'));
    expect(fetchMock.mock.calls[0][0]).toBe('http://api.test/api/feed');
    fireEvent.press(await view.findByText('Block person'));
    fireEvent.press(view.getByText('Confirm block'));
    expect(await view.findByText('Reload failed')).toBeTruthy();
    expect(view.queryByText('Lighthouse')).toBeNull();
    expect(view.queryByText('Coast')).toBeNull();
    failRefresh = false;
    await act(async () => { fireEvent.press(view.getByTestId('home-feed-retry')); });
    expect(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]).toBe('http://api.test/api/feed?refresh=1');
    expect(view.getByTestId('home-feed-empty')).toBeTruthy();
  });

  it('restarts on a stale cursor after an empty page',async()=>{
    global.fetch = jest.fn((url:string) => url.includes('cursor=') ? json({code:'INVALID_CURSOR'},400)
      : url.includes('refresh=1') ? json({days:[tripCard]}) : json({days:[],nextCursor:'old'})) as typeof fetch;
    const view = show();
    fireEvent.press(await view.findByText('Show earlier days'));
    expect(await view.findByText('Ferry day')).toBeTruthy();
  });

  it('shows counts but no reaction controls when read only', async () => {
    (global as any).fetch = jest.fn(() => json({ days: [tripCard], nextCursor: null }));
    const view = show({ readOnly: true });
    await waitFor(() => expect(view.getByText('2 comments')).toBeTruthy());
    expect(view.queryByTestId('feed-reactions-2026-12-20-add')).not.toBeOnTheScreen();
  });
});
