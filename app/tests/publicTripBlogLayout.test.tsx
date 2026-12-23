/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));
jest.mock('../utils/backendUrl', () => ({ resolveBackendUrl: () => 'https://api.test' }));
jest.mock('../utils/session', () => ({ loadSession: () => null }));

import PublicTripBlogPage from '../components/PublicTripBlogPage';

const photo = (assetId: string) => ({
  assetId, mediaKind: 'photo', primaryUrl: `https://img.test/${assetId}.jpg`, thumbnailUrl: `https://img.test/${assetId}-t.jpg`, caption: null, altText: null,
});

const DOC = {
  title: 'Two Weeks in Brazil',
  subtitle: 'Rio and the coast',
  introduction: 'Fourteen days up the coast.',
  days: [
    {
      localDate: '2026-09-01', headline: 'Arrival in Rio', summary: 'Long flight, short nap.',
      items: [
        { id: 'n1', kindKey: 'core.text', body: '<p>We landed at <strong>Galeão</strong>.</p><ul><li>Beach</li></ul>' },
        { id: 'p1', kindKey: 'media.photo', ...photo('a1') },
      ],
    },
    {
      localDate: '2026-09-02', headline: 'Maracanã', summary: null,
      items: [{ id: 'g1', kindKey: 'core.gallery', caption: 'Match day', assets: [photo('a2'), photo('a3'), photo('a4')] }],
    },
    { localDate: '2026-09-03', headline: null, summary: null, items: [] },
    { localDate: '2026-09-04', headline: null, summary: null, items: [] },
    { localDate: '2026-09-05', headline: 'Salvador', summary: null, items: [{ id: 'n2', kindKey: 'core.text', body: '<p>Old town.</p>' }] },
  ],
};

const installFetch = (document: unknown = DOC) => {
  (global as any).fetch = jest.fn((url: string) => {
    const u = String(url);
    if (u.includes('/public/blog/') && !u.includes('/engagement') && !u.endsWith('/maps') && !u.endsWith('/viewer')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(document) });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
  });
};

describe('PublicTripBlogPage layout', () => {
  afterEach(() => { jest.clearAllMocks(); });

  it('uses the resolved itinerary cover rather than the first daily photo', async () => {
    installFetch({ ...DOC, cover: { assetId: null, url: 'https://img.test/itinerary.jpg', source: 'itinerary' } });
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    const image = await screen.findByLabelText('Trip main picture');
    expect(image.props.source.uri).toBe('https://img.test/itinerary.jpg');
    expect(screen.getByTestId('public-blog-photo-a1')).toBeTruthy();
  });

  it('does not promote a daily photo when there is no itinerary cover', async () => {
    installFetch();
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    await screen.findByText('Two Weeks in Brazil');
    expect(screen.queryByLabelText('Trip main picture')).toBeNull();
    expect(screen.getByTestId('public-blog-photo-a1')).toBeTruthy();
  });

  it('puts the whole blog in one scrolling area', async () => {
    installFetch();
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    await waitFor(() => expect(screen.getByText('Two Weeks in Brazil')).toBeTruthy());
    const scroll = screen.getByTestId('public-blog-scroll');
    expect(scroll.type).toMatch(/ScrollView/);
    expect(screen.getByText('Fourteen days up the coast.')).toBeTruthy();
    expect(screen.getByTestId('public-blog-day-2026-09-05')).toBeTruthy();
  });

  it('shows a meta line, day links and a gap row for the days without posts', async () => {
    installFetch();
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    await waitFor(() => expect(screen.getByTestId('public-blog-meta')).toBeTruthy());
    expect(screen.getByTestId('public-blog-meta').props.children).toMatch(/5 days  ·  4 photos/);
    expect(screen.getByTestId('public-blog-day-link-2026-09-01')).toBeTruthy();
    expect(screen.getByTestId('public-blog-day-link-2026-09-05')).toBeTruthy();
    expect(screen.getByTestId('public-blog-gap-2026-09-03')).toBeTruthy();
    expect(screen.getByText(/^Day 5\s.*Sat, Sep 5$/)).toBeTruthy();
  });

  it('navigates between published days across gaps', async () => {
    installFetch();
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    expect(await screen.findByTestId('public-blog-day-link-2026-09-05')).toHaveTextContent('Day 5 · Salvador');
    expect(screen.getByTestId('public-blog-next-2026-09-02')).toHaveTextContent('Next · Day 5 · Salvador');
    expect(screen.getByTestId('public-blog-previous-2026-09-05')).toHaveTextContent('Previous · Day 2 · Maracanã');
    expect(screen.queryByTestId('public-blog-day-link-2026-09-03')).toBeNull();
    expect(screen.queryByTestId('public-blog-next-2026-09-05')).toBeNull();
    expect(screen.queryByTestId('public-blog-previous-2026-09-01')).toBeNull();
  });

  it('keeps long day indexes compact with access to every published day', async () => {
    installFetch({ ...DOC, days: Array.from({ length: 8 }, (_, index) => ({
      localDate: `2026-09-0${index + 1}`, headline: `Stop ${index + 1}`, summary: null, items: [],
    })) });
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    const expand = await screen.findByText('Show all 8 days with entries');
    expect(screen.getByTestId('public-blog-day-link-2026-09-08')).toBeTruthy();
    expect(screen.queryByTestId('public-blog-day-link-2026-09-04')).toBeNull();
    fireEvent.press(expand);
    expect(screen.getByTestId('public-blog-day-link-2026-09-04')).toHaveTextContent('Day 4 · Stop 4');
    fireEvent.press(screen.getByText('Show fewer days'));
    expect(screen.queryByTestId('public-blog-day-link-2026-09-04')).toBeNull();
    expect(screen.getByTestId('public-blog-day-2026-09-04')).toBeTruthy();
  });

  it('uses only projected photos and facts in the reader views', async () => {
    installFetch({ ...DOC, days: DOC.days.map((day,index) => index === 0 ? {
      ...day, items: day.items.map(item => item.id === 'n1' ? {
        ...item, journalRecap:true,journalFacts:[{kind:'activity',label:'Walk the coast',status:'Completed'}],
      } : item.id === 'p1' ? { ...item, caption:'The morning ferry',altText:'Boat on the bay' } : item),
    } : day) });
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    fireEvent.press(await screen.findByText('Photos'));
    expect(screen.getByTestId('public-blog-photos-view')).toBeTruthy();
    expect(screen.getByText('The morning ferry')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Boat on the bay'));
    expect(await screen.findByTestId('day-media-full-photo')).toBeTruthy();
    fireEvent.press(screen.getByText('Close'));
    fireEvent.press(screen.getByText('Day 1 · Arrival in Rio'));
    expect(screen.getByTestId('public-blog-day-2026-09-01')).toBeTruthy();
    fireEvent.press(screen.getByText('Itinerary'));
    expect(screen.getByText('Walk the coast · Completed')).toBeTruthy();
    fireEvent.press(screen.getByText('Recap'));
    expect(screen.getByTestId('public-blog-recap-view')).toBeTruthy();
    expect(screen.getByText('Walk the coast · Completed')).toBeTruthy();
  });

  it('adds photos by itself as the reader nears the end of the Photos view', async () => {
    installFetch({ ...DOC, days: [{ ...DOC.days[0], items: [{ id: 'many', kindKey: 'core.gallery', assets: Array.from({ length: 60 }, (_, index) => ({ ...photo(`m${index}`), altText: `Photo ${index}` })) }] }] });
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    fireEvent.press(await screen.findByText('Photos'));
    const shown = () => screen.getAllByLabelText(/^Photo \d+$/).length;
    const scrollTo = (y: number, height: number) => fireEvent.scroll(screen.getByTestId('public-blog-scroll'), {
      nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 900 }, contentSize: { height } },
    });
    expect(shown()).toBe(24);
    scrollTo(100, 4000);
    expect(shown()).toBe(24);
    scrollTo(2600, 4000);
    expect(shown()).toBe(48);
    scrollTo(2620, 4000); // still the old height: the new photos are not laid out yet
    expect(shown()).toBe(48);
    scrollTo(6500, 8000);
    expect(shown()).toBe(60);
    expect(screen.queryByText('Show more photos')).toBeNull();
  });

  it('renders notes as formatted text and galleries as a grid of every photo', async () => {
    installFetch();
    const screen = render(<PublicTripBlogPage username="ada" tripSlug="brazil" />);
    await waitFor(() => expect(screen.getByTestId('public-blog-note-n1')).toBeTruthy());
    expect(screen.queryByText(/<strong>/)).toBeNull();
    expect(screen.getByTestId('public-blog-gallery-g1')).toBeTruthy();
    for (const id of ['a2', 'a3', 'a4']) expect(screen.getByTestId(`public-blog-photo-${id}`)).toBeTruthy();
    expect(screen.getByText('Match day')).toBeTruthy();
    expect(screen.getByTestId('public-blog-photo-a1')).toBeTruthy();
  });
});
