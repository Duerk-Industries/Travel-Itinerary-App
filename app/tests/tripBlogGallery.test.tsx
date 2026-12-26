/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { chooseBlogAction } from './blogActions';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import TripBlogTab from '../tabs/tripBlog';

const styles: Record<string, any> = {
  card: {},
  sectionTitle: {},
  button: {},
  buttonText: {},
};

const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const tripId = 'trip-1';

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);

const galleryAsset = (id: string, position: number) => ({
  id, assetId: id, mediaKind: 'photo', kindKey: 'media.photo', state: 'ready',
  primaryUrl: `https://cdn.test/${id}/primary.jpg`, thumbnailUrl: `https://cdn.test/${id}/thumb.jpg`,
  position, dayDate: '2026-09-01', caption: null, altText: null,
});

// A core.gallery blog_item groups a batch of uploaded assets — see blogRoutes.ts. The client
// flattens `assets` back out into the same combined per-day set standalone media.* items use
// (DayMediaGallery/DayMediaLightbox), so a traveler sees one browsable day gallery regardless of
// which upload flow produced any given photo.
const galleryItem = {
  id: 'gallery-item-1', tripId, kindKey: 'core.gallery', schemaVersion: 1, audience: 'public',
  sortKey: 'gallery-1', authorUserId: 'user-1', lastEditorUserId: 'user-1', version: 1,
  caption: null, dayDate: '2026-09-01', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
  assets: [galleryAsset('asset-1', 0), galleryAsset('asset-2', 1), galleryAsset('asset-3', 2)],
};

const blogBody = {
  id: 'blog-1', tripId, title: 'Test Blog', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [{ id: 'day-1', tripId, localDate: '2026-09-01', headline: null, summary: null, coverItemId: 'asset-1', coverIsExplicit: false, items: [galleryItem], activities: [{ id: 'activity-1', name: 'Rainier hike', activityType: 'Hike', date: '2026-09-01', startTime: null, duration: null, status: null, startLocation: null, notes: null }] }],
};

describe('TripBlogTab gallery rendering', () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      if (method === 'GET' && url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(blogBody);
      if (method === 'DELETE' && url.includes('/blog/media/asset-1')) return jsonResponse({}, 204);
      throw new Error(`Unhandled fetch: ${method} ${url}`);
    });
    (global as any).fetch = fetchMock;
  });

  const renderTab = () => render(
    <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false} />
  );

  it('loads a later notification day and opens the specific new photo', async () => {
    const later = { ...blogBody.days[0], id: 'later-day', localDate: '2026-09-10', items: [{ ...galleryItem, assets: [galleryAsset('new-photo', 0)] }] };
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('date=2026-09-10')) return jsonResponse({ ...blogBody, days: [later] });
      if (url.includes('/blog?')) return jsonResponse(blogBody);
      return jsonResponse({}, 404);
    });
    const handled = jest.fn();
    const screen = render(<TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly focusPhoto={{ tripId, dayDate: '2026-09-10', assetId: 'new-photo' }} onPhotoFocusHandled={handled} />);
    expect(await screen.findByTestId('blog-day-2026-09-10')).toBeTruthy();
    expect(await screen.findByText('‹ Back to all photos')).toBeTruthy();
    expect(handled).toHaveBeenCalled();
  });

  it('flattens a gallery item into the combined day view: every asset shown as its own mosaic tile', async () => {
    const { findByTestId } = renderTab();
    // The gallery's three assets are combined into one browsable day mosaic, not rendered as
    // three separate posts, and not hidden one-at-a-time behind prev/next arrows.
    await findByTestId('day-media-grid-tile-asset-1');
    expect(await findByTestId('day-media-grid-tile-asset-2')).toBeTruthy();
    expect(await findByTestId('day-media-grid-tile-asset-3')).toBeTruthy();
  });

  it('never shows linked activities to a reader, only to the editor while actively editing', async () => {
    // Planned activities are an authoring aid (a reminder of what was scheduled, while writing
    // that day's story) -- not something that belongs in the read view, for anyone.
    const readOnlyView = render(
      <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly />
    );
    expect(await readOnlyView.findByText('Traveler/follower view — all shared trip blog content is shown.')).toBeTruthy();
    expect(readOnlyView.queryByText('Rainier hike')).toBeNull();
    expect(readOnlyView.queryByText('Planned activities')).toBeNull();

    const ownerView = renderTab();
    await ownerView.findByTestId('day-media-grid-tile-asset-1');
    expect(ownerView.queryByText('Rainier hike')).toBeNull();
    expect(ownerView.queryByText('Planned activities')).toBeNull();

    await chooseBlogAction(ownerView);
    expect(await ownerView.findByText('Planned activities')).toBeTruthy();
    expect(ownerView.getByText('Rainier hike')).toBeTruthy();
  });

  it('hides linked activities from a fully public read-only preview', async () => {
    const publicBlog = {
      ...blogBody,
      visibilityState: 'public',
      days: blogBody.days.map((day) => ({ ...day, items: [{ ...galleryItem, audience: 'travelers' }] })),
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      if (method === 'GET' && url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(publicBlog);
      throw new Error(`Unhandled fetch: ${method} ${url}`);
    });

    const { queryByText, findByText } = render(
      <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly />
    );

    expect(await findByText('Public preview — only content intended for public sharing is shown.')).toBeTruthy();
    await waitFor(() => expect(queryByText('Rainier hike')).not.toBeOnTheScreen());
    expect(queryByText('Planned activities')).toBeNull();
  });

  it('opens the tiled lightbox on tap and shows every gallery asset as its own tile', async () => {
    const { findByTestId, findByText, getByTestId } = renderTab();
    await findByTestId('day-media-grid-tile-asset-1');
    fireEvent.press(getByTestId('day-media-grid-tile-asset-1'));

    fireEvent.press(await findByText('‹ Back to all photos'));
    await waitFor(() => expect(getByTestId('day-media-tile-asset-1')).toBeTruthy());
    expect(getByTestId('day-media-tile-asset-2')).toBeTruthy();
    expect(getByTestId('day-media-tile-asset-3')).toBeTruthy();
  });

  it('moves a photo from the lightbox into a new mosaic in one request', async () => {
    const photo = { ...galleryAsset('asset-1', 0), id: 'photo-item', blogItemId: 'photo-item', audience: 'public', uploaderUserId: 'user-1' };
    const blog = { ...blogBody, days: [{ ...blogBody.days[0], items: [photo] }] };
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/blog/capabilities')) return jsonResponse({ features: { trip_blog_galleries: true } });
      if (url.includes('/blog?')) return jsonResponse(blog);
      if (url.endsWith('/blog/media/organize') && init?.method === 'POST') return jsonResponse({}, 204);
      return jsonResponse({}, 404);
    });
    const view = render(
      <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} currentUserId="user-1"
        styles={styles} theme={{ colors: {} }} />
    );
    await chooseBlogAction(view);
    fireEvent.press(await view.findByTestId('day-media-grid-tile-photo-item'));
    fireEvent.press(await view.findByTestId('blog-mosaic-move-new'));
    await waitFor(() => {
      const writes = fetchMock.mock.calls.filter(([, init]) => ['POST', 'PUT'].includes(init?.method ?? ''));
      const mosaicWrites = writes.filter(([url]) => /\/blog\/(?:media\/organize|items|media\/[^/]+\/gallery)$/.test(String(url)));
      expect(mosaicWrites).toHaveLength(1);
      expect(mosaicWrites[0][0]).toBe(`${backendUrl}/api/trips/${tripId}/blog/media/organize`);
      expect(JSON.parse(String(mosaicWrites[0][1]?.body))).toEqual({
        action: 'move', sourceDate: '2026-09-01', date: '2026-09-01', destination: 'new_mosaic',
        photos: [{ id: 'asset-1', itemId: 'photo-item' }],
      });
    });
  });

  it('removes a single gallery photo via the per-asset endpoint, not the whole-gallery endpoint', async () => {
    const { findByText, findByTestId } = renderTab();
    const blogGetCalls = () => fetchMock.mock.calls.filter(([reqUrl, reqInit]: [string, RequestInit?]) =>
      String(reqUrl).includes(`/api/trips/${tripId}/blog?`) && (reqInit?.method ?? 'GET') === 'GET').length;

    // The remove control only renders in edit mode.
    await chooseBlogAction({ findByTestId });
    const callsBeforeRemove = blogGetCalls();
    const removeButton = await findByTestId('day-media-remove-asset-1');
    fireEvent.press(removeButton);
    // Removing asks first, and nothing is deleted until the traveler confirms.
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/blog/media/asset-1'), expect.objectContaining({ method: 'DELETE' }));
    fireEvent.press(within(await findByTestId('blog-delete-confirm')).getByText('Delete'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/media/asset-1`,
      expect.objectContaining({ method: 'DELETE' }),
    ));
    // A gallery-member removal must never hit the whole-item endpoint (that would delete the
    // entire gallery, taking the other two photos with it).
    expect(fetchMock).not.toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/items/gallery-item-1`,
      expect.anything(),
    );
    // Removal triggers a fresh GET /blog to pick up the server's post-removal state.
    await waitFor(() => expect(blogGetCalls()).toBeGreaterThan(callsBeforeRemove));
  });
});
