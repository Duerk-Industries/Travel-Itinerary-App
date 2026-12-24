/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { chooseBlogAction } from './blogActions';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import TripBlogTab from '../tabs/tripBlog';

const styles: Record<string, any> = { card: {}, sectionTitle: {}, button: {}, buttonText: {}, linkText: {} };
const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const tripId = 'trip-1';

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

const textItem = {
  id: 'item-1', tripId, kindKey: 'core.text', schemaVersion: 1, audience: 'trip', sortKey: 'a', authorUserId: 'user-1',
  lastEditorUserId: 'user-1', version: 3, body: '<p>Sunset at Arpoador</p>', dayDate: '2026-09-01',
  createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
};
const day = (id: string, localDate: string, items: unknown[]) => ({ id, tripId, localDate, headline: null, summary: null, coverItemId: null, coverIsExplicit: false, items, activities: [] });
const baseBlog = {
  id: 'blog-1', tripId, title: 'Rio', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [day('day-1', '2026-09-01', [textItem]), day('day-2', '2026-09-02', []), day('day-3', '2026-09-03', [])],
};

describe('Trip blog cleanup', () => {
  let fetchMock: jest.Mock;
  let starter: { status: number; body?: unknown };
  let blogBody: typeof baseBlog;

  beforeEach(() => {
    blogBody = baseBlog;
    starter = { status: 200, body: { draft: 'Flew Boston to Rio.\nCheck in at Hotel Copacabana.', sources: ['flight'] } };
    fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/blog/capabilities')) return jsonResponse({ features: { trip_blog_day_starter: true, trip_blog_authoring_assist: true }, limits: {} });
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      if (url.includes('/starter')) return jsonResponse(starter.body ?? {}, starter.status);
      if (method === 'GET' && url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(blogBody);
      if (method === 'PATCH' && url.includes('/blog/items/')) return jsonResponse({},200);
      if (method === 'DELETE' && url.includes('/blog/items/item-1')) return jsonResponse({}, 204);
      return jsonResponse({}, 404);
    });
    (global as any).fetch = fetchMock;
  });

  const renderTab = () => render(
    <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false} />,
  );
  const starterCalls = () => fetchMock.mock.calls.filter(([url]: [string]) => String(url).includes('/starter'));

  it('keeps an unfinished photo out of the reading view and lets its uploader finish it in edit mode', async () => {
    const photo = { id: 'photo-post', assetId: 'photo-asset', kindKey: 'media.photo', mediaKind: 'photo',
      state: 'uploading', uploaderUserId: 'user-1', version: 1 };
    blogBody = { ...baseBlog, days: [day('day-1', '2026-09-01', [textItem, photo])] };
    const defaultFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      if (String(input).endsWith('/blog/media/photo-asset/complete')) {
        blogBody = { ...baseBlog, days: [day('day-1', '2026-09-01', [textItem, { ...photo, state: 'ready', primaryUrl: 'https://example.test/photo.jpg' }])] };
        return jsonResponse({ id: photo.assetId, state: 'ready' });
      }
      return defaultFetch(input, init);
    });
    const view = render(<TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId}
      styles={styles} theme={{ colors: {} }} currentUserId="user-1" />);
    await view.findByTestId('blog-day-2026-09-01');
    expect(view.queryByText(/Photo — upload/)).toBeNull();
    await chooseBlogAction(view);
    expect(await view.findByText(/Photo — upload incomplete/)).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByText('Retry finishing upload')); });
    expect(view.queryByText(/Photo — upload incomplete/)).toBeNull();
    expect(view.getByTestId('day-media-grid-tile-photo-post')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/media/photo-asset/complete`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ recover: true }) }),
    );
  });

  it('shows an empty day as one quiet line, without loading a Day Starter for it', async () => {
    const view = renderTab();
    await chooseBlogAction(view);
    expect(await view.findByTestId('blog-day-empty-2026-09-02')).toBeTruthy();
    expect(view.getByTestId('blog-day-empty-2026-09-03')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(starterCalls()).toHaveLength(0);
    expect(view.queryByText(/Day Starter/)).toBeNull();
  });

  it('drafts from the itinerary only when asked, into the note being written', async () => {
    const view = renderTab();
    await chooseBlogAction(view);
    await view.findByTestId('blog-day-empty-2026-09-02');
    fireEvent.press(view.getAllByText(/Add note/)[1]);
    fireEvent.press(await view.findByTestId('blog-draft-from-itinerary-2026-09-02'));
    const editorContent = () => within(view.getByTestId('blog-new-note-editor-2026-09-02')).UNSAFE_getByType('rich-text' as never).props.editor.getHTML();
    await waitFor(async () => expect(await editorContent()).toBe('<p>Flew Boston to Rio.</p><p>Check in at Hotel Copacabana.</p>'));
    expect(starterCalls()).toHaveLength(1);
    // Accepting the draft posts it only through Add to blog, never straight from the starter endpoint.
    expect(fetchMock.mock.calls.some(([url]: [string]) => String(url).includes('/starter/accept'))).toBe(false);
  });

  it('lets a traveler edit and remove published itinerary facts without updating the itinerary', async () => {
    blogBody = { ...baseBlog, days:[day('day-1','2026-09-01',[{...textItem,journalDetails:{recap:true,facts:[
      {sourceId:'hike',kind:'activity',label:'Hike'},{sourceId:'hotel',kind:'stay',label:'Stay'},
    ]}}])] };
    const view = renderTab();
    await chooseBlogAction(view);
    fireEvent.press(await view.findByText('Edit planning facts and recap'));
    fireEvent.changeText(view.getAllByLabelText('Shared fact label')[0],'A better hike');
    fireEvent.press(view.getByText('Remove Stay'));
    fireEvent.press(view.getByText('Save planning facts'));
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([url,init]) => String(url).endsWith('/blog/items/item-1') && init?.method === 'PATCH');
      expect(JSON.parse(patch?.[1].body)).toEqual({version:3,journalDetails:{recap:true,facts:[
        {sourceId:'hike',kind:'activity',label:'A better hike'},
      ]}});
    });
    expect(fetchMock.mock.calls.some(([url,init])=>String(url).includes('/api/activities') && init?.method === 'PATCH')).toBe(false);
  });

  it('has no writing prompts in the note editor', async () => {
    const view = renderTab();
    await chooseBlogAction(view);
    await view.findByTestId('blog-day-empty-2026-09-02');
    fireEvent.press(view.getAllByText(/Add note/)[1]);
    await view.findByTestId('blog-new-note-editor-2026-09-02');
    expect(view.queryByTestId('blog-writing-prompts-2026-09-02')).toBeNull();
    expect(view.queryByText('What surprised you today?')).toBeNull();
  });

  it('shows only the next day that has not happened yet, plus any future day with posts', async () => {
    const futurePost = { ...textItem, id: 'item-future', dayDate: '2099-01-05' };
    blogBody = { ...baseBlog, days: [
      ...baseBlog.days,
      day('day-4', '2099-01-01', []), day('day-5', '2099-01-02', []), day('day-6', '2099-01-05', [futurePost]),
    ] };
    const view = renderTab();
    await chooseBlogAction(view);
    expect(await view.findByTestId('blog-day-empty-2099-01-01')).toBeTruthy();
    expect(view.getByTestId('blog-day-empty-2026-09-03')).toBeTruthy();
    expect(view.queryByTestId('blog-day-empty-2099-01-02')).toBeNull();
    expect(view.getByTestId('blog-item-delete-item-future')).toBeTruthy();
  });

  it('says so when the itinerary has nothing to draft from', async () => {
    starter = { status: 204 };
    const view = renderTab();
    await chooseBlogAction(view);
    await view.findByTestId('blog-day-empty-2026-09-02');
    fireEvent.press(view.getAllByText(/Add note/)[1]);
    fireEvent.press(await view.findByTestId('blog-draft-from-itinerary-2026-09-02'));
    expect(await view.findByText('Nothing on this day is marked Completed yet, so there is nothing to draft from.')).toBeTruthy();
  });

  it('marks a day that has posts but falls outside the trip dates', async () => {
    const view = render(
      <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false}
        trips={[{ id: tripId, name: 'Rio', startDate: '2026-09-02', endDate: '2026-09-03' }]} tripEndDate="2026-09-03" />,
    );
    await chooseBlogAction(view);
    expect(await view.findByTestId('blog-day-outside-trip-2026-09-01')).toBeTruthy();
    expect(view.queryByTestId('blog-day-outside-trip-2026-09-02')).toBeNull();
  });

  it('asks before deleting a post, and Cancel keeps it', async () => {
    const view = renderTab();
    await chooseBlogAction(view);
    fireEvent.press(await view.findByTestId('blog-item-delete-item-1'));
    const dialog = await view.findByTestId('blog-delete-confirm');
    expect(within(dialog).getByText('Delete this post?')).toBeTruthy();
    fireEvent.press(within(dialog).getByText('Cancel'));
    await waitFor(() => expect(view.queryByTestId('blog-delete-confirm')).toBeNull());
    expect(fetchMock.mock.calls.some(([, init]: [string, RequestInit?]) => init?.method === 'DELETE')).toBe(false);

    fireEvent.press(view.getByTestId('blog-item-delete-item-1'));
    fireEvent.press(within(await view.findByTestId('blog-delete-confirm')).getByText('Delete'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/items/item-1`,
      expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ version: 3 }) }),
    ));
    await waitFor(() => expect(view.queryByTestId('blog-delete-confirm')).toBeNull());
  });
});
