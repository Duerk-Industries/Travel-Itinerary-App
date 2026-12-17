/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />

import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import TripBlogTab from '../tabs/tripBlog';

const tripId = 'trip-1';
const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
const blog = {
  id: 'blog-1', tripId, title: 'Rio', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [{ id: 'day-1', tripId, localDate: '2026-09-01', headline: null, summary: null, coverItemId: null, coverIsExplicit: false, items: [], activities: [] }],
};

it('bounces even when the days fit, and a pull reloads the blog and its publication status', async () => {
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/blog/capabilities')) return jsonResponse({ features: {}, limits: {} });
    if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
    if (url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(blog);
    return jsonResponse({}, 404);
  });
  (global as any).fetch = fetchMock;
  const view = render(
    <TripBlogTab backendUrl="https://wanderbunnies.test" headers={{}} activeTripId={tripId} styles={{}} theme={{ colors: {} }} readOnly={false} />,
  );
  const scroll = await view.findByTestId('blog-scroll');
  expect(scroll.props.alwaysBounceVertical).toBe(true);
  const blogLoads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes(`/api/trips/${tripId}/blog?`)).length;
  const statusLoads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/blog/publication/status')).length;
  await waitFor(() => expect(blogLoads()).toBeGreaterThan(0));
  const [blogBefore, statusBefore] = [blogLoads(), statusLoads()];

  const refresh = view.getByTestId('blog-scroll').props.refreshControl;
  await act(async () => { refresh.props.onRefresh(); });
  expect(blogLoads()).toBe(blogBefore + 1);
  expect(statusLoads()).toBe(statusBefore + 1);
  expect(view.getByTestId('blog-scroll').props.refreshControl.props.refreshing).toBe(false);
});
