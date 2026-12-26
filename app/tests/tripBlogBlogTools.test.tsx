/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { chooseBlogAction, openBlogActions } from './blogActions';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import TripBlogTab from '../tabs/tripBlog';
import { getAppTheme } from '../theme/theme';
import type { BlogPublicationStatus } from '../../server/src/blog/visibilityTypes';

const styles: Record<string, any> = { card: {}, sectionTitle: {}, button: {}, buttonText: {} };
const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer t' };
const tripId = 'trip-1';
const mergedStyle = (style: any) => Object.assign({}, ...(Array.isArray(style) ? style : [style]));

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

const blogBody = {
  id: 'blog-1', tripId, title: 'Blog', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [{ id: 'day-1', tripId, localDate: '2026-09-01', headline: null, summary: null, coverItemId: null, updateVersion: 1, activities: [],
    // Days with no posts are hidden outside edit mode, so the fixture day needs one to render.
    items: [{ id: 'item-1', kindKey: 'core.text', body: 'A day worth reading', audience: 'travelers', updateVersion: 1 }] }],
};

const mount = (readOnly: boolean, features: Record<string, boolean>, options: {
  theme?: any; blog?: any; facts?: any[]; tripEndDate?: string | null; publication?: BlogPublicationStatus;
} = {}) => {
  (global as any).fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/blog/publication/status')) {
      return options.publication ? jsonResponse(options.publication) : jsonResponse({}, 404);
    }
    if (url.includes('/blog/capabilities')) return jsonResponse({ features, limits: {} });
    if (url.includes('/blog/days/') && url.includes('/facts')) return jsonResponse({ facts: options.facts ?? [] });
    if ((init?.method ?? 'GET') === 'GET' && url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(options.blog ?? blogBody);
    return jsonResponse({}, 404);
  });
  return render(<TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} tripEndDate={options.tripEndDate ?? null} styles={styles} theme={options.theme ?? { colors: {} }} readOnly={readOnly} />);
};

describe('TripBlogTab — blog menus', () => {
  it('shows Add photo and groups publishing and keepsake actions in More at phone width', async () => {
    const native = require('react-native') as typeof import('react-native');
    const viewport = jest.spyOn(native, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    try {
      const publicPath = '/ada/trip';
      const screen = mount(false, {
        trip_blog_day_editor: true, trip_blog_photo_composer: true, trip_blog_keepsake_export: true, agent_blog_photos: true,
      }, {
        blog: { ...blogBody, publicPath },
        publication: { state: 'public', isPublic: true, date: null, publicPath, actions: ['view', 'copy_link', 'make_private'] },
      });
      await screen.findByText('Public');
      fireEvent.press(await screen.findByTestId('blog-camera-capture'));
      expect(screen.getByText('Choose existing photos')).toBeTruthy();
      expect(screen.getByText('Take a photo')).toBeTruthy();
      expect(screen.queryByTestId('blog-share-menu')).toBeNull();
      expect(screen.queryByTestId('blog-publication-view')).toBeNull();
      expect(screen.queryByTestId('blog-edit-toggle')).toBeNull();
      expect(screen.getByTestId('blog-masthead-layout').props.style.flexDirection).toBe('column');
      expect(screen.getByTestId('blog-masthead-actions').props.style.justifyContent).toBe('flex-end');
      await openBlogActions(screen);
      expect(screen.getByTestId('blog-actions-menu-panel')).toBeTruthy();
      expect(screen.getByText('Edit blog details')).toBeTruthy();
      expect(screen.getByText('View Public')).toBeTruthy();
      expect(screen.getByText('Copy Link')).toBeTruthy();
      expect(screen.getByText('Make Private')).toBeTruthy();
      expect(screen.getByText('Review photo suggestions')).toBeTruthy();
      expect(screen.getByText('Sharing settings')).toBeTruthy();
      fireEvent.press(await screen.findByTestId('blog-keepsake-export'));
      expect(await screen.findByTestId('keepsake-theme-picker')).toBeTruthy();
      expect(screen.getByText('Blog')).toBeTruthy();
    } finally {
      viewport.mockRestore();
    }
  });

  it('offers Make Public in More for a scheduled blog and keeps Preview next to the status', async () => {
    const screen = mount(false, {}, {
      publication: { state: 'scheduled', isPublic: false, date: '2026-09-01', publicPath: null, actions: ['preview', 'make_public_now', 'make_private'] },
    });
    expect(await screen.findByTestId('blog-publication-preview')).toBeTruthy();
    expect(screen.queryByText('Make Public')).toBeNull();
    await openBlogActions(screen);
    expect(screen.getByText('Make Public')).toBeTruthy();
    expect(screen.getByText('New post')).toBeTruthy();
    expect(screen.queryByText('View Public')).toBeNull();
  });

  it('is hidden for a follower who has nothing in it', async () => {
    const screen = mount(true, {});
    await waitFor(() => expect(screen.queryByTestId('blog-day-2026-09-01')).toBeTruthy());
    expect(screen.queryByTestId('blog-tools-toggle')).toBeNull();
  });

  it('keeps spend out of the blog and retains sharing settings in More', async () => {
    const screen = mount(false, { trip_blog_spend_summary: true });
    await chooseBlogAction(screen, 'blog-open-sharing-settings');
    expect(screen.getByTestId('blog-shared-map-settings')).toBeTruthy();
    expect(screen.queryByTestId('blog-tools-toggle')).toBeNull();
    expect(screen.queryByText(/trip spend/i)).toBeNull();
  });

  it('hides media counts, places, and planned comparisons when leaving edit mode', async () => {
    const publicBlog = { ...blogBody, visibilityState: 'public', days: blogBody.days.map((day) => ({ ...day, items: day.items.map((item) => ({ ...item, audience: 'public' })) })) };
    const facts = [
      { key: 'media', label: 'Photos & videos', value: '5 photos' },
      { key: 'places', label: 'Places', value: 'Bucharest' },
      { key: 'plannedVsActual', label: 'Planned vs. actual', value: '3 completed of 3 planned' },
      { key: 'weather', label: 'Weather', value: 'Sunny' },
    ];
    const screen = mount(false, {}, { blog: publicBlog, facts });
    await chooseBlogAction(screen);
    await waitFor(() => expect(screen.getByText('Places: Bucharest')).toBeTruthy());
    expect(screen.queryByText(/Photos & videos:/)).toBeNull();
    expect(screen.getByText('Planned vs. actual: 3 completed of 3 planned')).toBeTruthy();
    await chooseBlogAction(screen);
    await waitFor(() => expect(screen.queryByText('Places: Bucharest')).not.toBeOnTheScreen());
    expect(screen.queryByText(/Planned vs\. actual:/)).toBeNull();
    expect(screen.getByTestId('blog-day-fact-2026-09-01-weather')).toBeTruthy();
  });

  it.each(['light', 'dark'] as const)('uses readable menu-button text in %s mode', async (mode) => {
    const theme = getAppTheme(mode, mode);
    const screen = mount(false, {}, { theme });
    const menu = await screen.findByTestId('blog-actions-menu');
    expect(mergedStyle(menu.props.style).backgroundColor).toBe(theme.colors.cta);
    expect(mergedStyle(screen.getByText(/^More/).props.style).color).toBe(theme.colors.onCta);
    await chooseBlogAction(screen);
    await openBlogActions(screen);
    expect(screen.getByText('Done editing')).toBeTruthy();
  });
});

describe('Relive this trip availability', () => {
  it.each([[-1, true], [0, false], [1, false], [null, false]] as const)(
    'only shows after the final trip day (end offset %s)', async (offset, visible) => {
      const date = new Date();
      if (offset != null) date.setDate(date.getDate() + offset);
      const end = offset == null ? null : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const screen = mount(false, { trip_blog_recap: true }, { tripEndDate: end });
      await screen.findByTestId('blog-actions-menu');
      await waitFor(() => expect(Boolean(screen.queryByTestId('trip-blog-build-recap'))).toBe(visible));
    },
  );
});
