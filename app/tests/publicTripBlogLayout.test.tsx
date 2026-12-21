/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { render, waitFor } from '@testing-library/react-native';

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
