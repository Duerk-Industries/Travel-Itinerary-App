/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

// "Load more days", then editing, used to throw the reader back to where the list ended before they paged: the cache
// kept calling the first load's onCached callback with its cached first page, and that copy replaced every day paged
// in since. These tests replay that late callback.
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { chooseBlogAction } from './blogActions';
import TripBlogTab from '../tabs/tripBlog';
import { screenFetch } from '../cache/screenFetch';

jest.mock('../cache/screenFetch', () => ({ screenFetch: jest.fn() }));

const styles: Record<string, any> = { card: {}, sectionTitle: {}, button: {}, buttonText: {} };
const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const tripId = 'trip-1';

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

const day = (index: number) => {
  const localDate = `2026-09-${String(index + 1).padStart(2, '0')}`;
  return {
    id: `day-${index}`, tripId, localDate, headline: null, summary: null, coverItemId: null, coverIsExplicit: false, activities: [],
    items: [{ id: `item-${index}`, dayId: `day-${index}`, kindKey: 'core.text', body: `<p>Notes for ${localDate}</p>`, version: 1, position: 0 }],
  };
};
const blog = (days: ReturnType<typeof day>[]) => ({
  id: 'blog-1', tripId, title: 'Test Blog', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null, days,
});
const firstPage = Array.from({ length: 7 }, (_, index) => day(index));
const secondPage = Array.from({ length: 7 }, (_, index) => day(index + 7));

const shownDays = (view: ReturnType<typeof render>) =>
  view.queryAllByTestId(/^blog-day-\d{4}-\d\d-\d\d$/).length;

describe('TripBlogTab keeps days paged in with "Load more days"', () => {
  let firstLoadOnCached: ((value: unknown) => void) | undefined;

  beforeEach(() => {
    firstLoadOnCached = undefined;
    (screenFetch as jest.Mock).mockImplementation(async (input: RequestInfo | URL, options: { onCached?: (value: unknown) => void } = {}) => {
      const url = String(input);
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      if (/\/blog\?/.test(url)) {
        if (url.includes('cursor=')) return jsonResponse(blog(secondPage));
        if (!firstLoadOnCached && options.onCached) firstLoadOnCached = options.onCached;
        return jsonResponse(blog(firstPage));
      }
      return jsonResponse({});
    });
  });
  afterEach(() => jest.clearAllMocks());

  const renderPaged = async () => {
    const view = render(<TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false} />);
    fireEvent.press(await view.findByText('Load more days'));
    await waitFor(() => expect(shownDays(view)).toBe(14));
    expect(firstLoadOnCached).toBeDefined();
    return view;
  };

  it('ignores a late cached first page while reading', async () => {
    const view = await renderPaged();
    act(() => firstLoadOnCached!(blog(firstPage)));
    expect(shownDays(view)).toBe(14);
  });

  it('ignores a late cached first page while editing', async () => {
    const view = await renderPaged();
    await chooseBlogAction(view);
    await view.findByTestId('blog-masthead-title-input');
    act(() => firstLoadOnCached!(blog(firstPage)));
    expect(shownDays(view)).toBe(14);
  });
});
