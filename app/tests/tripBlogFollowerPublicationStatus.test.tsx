/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

// Followers open the blog read-only. Publication status is for the trip's travelers and the server answers 403 to
// anyone else, which opened the global "Permission Denied" popup each time a follower opened a blog.
import React from 'react';
import { render, waitFor } from '@testing-library/react-native';
import TripBlogTab from '../tabs/tripBlog';

const styles: Record<string, any> = { card: {}, sectionTitle: {}, button: {}, buttonText: {} };
const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const tripId = 'trip-1';

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

const blogBody = {
  id: 'blog-1', tripId, title: 'Test Blog', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [{ id: 'day-1', tripId, localDate: '2026-09-01', headline: null, summary: null, coverItemId: null, coverIsExplicit: false, items: [], activities: [] }],
};

describe('TripBlogTab publication status', () => {
  const fetcher = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/blog/publication/status')) return jsonResponse({ isPublic: false, state: 'private' });
    if (/\/blog\?/.test(url)) return jsonResponse(blogBody);
    return jsonResponse({});
  });
  beforeEach(() => { global.fetch = fetcher as unknown as typeof fetch; });
  afterEach(() => jest.clearAllMocks());

  const requested = (part: string) => fetcher.mock.calls.some(([input]) => String(input).includes(part));
  const renderTab = (readOnly: boolean) =>
    render(<TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={readOnly} />);

  it('is never requested for a follower', async () => {
    renderTab(true);
    await waitFor(() => expect(requested('/blog?')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requested('/blog/publication/status')).toBe(false);
  });

  it('is still loaded for a traveler', async () => {
    renderTab(false);
    await waitFor(() => expect(requested('/blog/publication/status')).toBe(true));
  });
});
