/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
// Save to my trip and Saved places (docs/social-feed-and-stories-plan.md, step 6).
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import SaveToTripButton from '../components/SaveToTripButton';
import SavedPlacesSection from '../components/SavedPlacesSection';
import { fetchTripChoices } from '../tabs/savedPlaces';

const json = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
const headers = { Authorization: 'Bearer t' };
const API = 'http://api.test';
const trips = [{ id: 'past', name: 'Last summer', startDate: '2026-07-01', endDate: '2026-07-09' }, { id: 'idea', name: 'Someday', startDate: null }, { id: 'later', name: 'Spring', startDate: '2027-04-01', endDate: '2027-04-08' }, { id: 'now', name: 'This week', startDate: '2026-12-20', endDate: '2026-12-27' }];
const place = { id: 'p1', placeId: null, name: 'Old Lighthouse', address: '1 Pier Road', activityType: 'Sights & Landmarks', savedAt: '2026-12-20T10:00:00.000Z' };

describe('trip choices', () => {
  it('puts current and coming trips first and past ones last', async () => {
    (global as any).fetch = jest.fn(() => json(trips));
    expect((await fetchTripChoices(API, headers, '2026-12-22')).map((trip) => trip.id)).toEqual(['now', 'later', 'idea', 'past']);
  });
});

describe('SaveToTripButton', () => {
  const show = () => render(<SaveToTripButton testID="save" backendUrl={API} headers={headers} placeName="Old Lighthouse" source={{ itemId: 'item-1' }} />);
  const open = async (view: ReturnType<typeof show>) => { await act(async () => { fireEvent.press(view.getByTestId('save-open')); }); };

  it('asks which trip, then adds the place there', async () => {
    const fetchMock = jest.fn((url: string): any => (url.endsWith('/api/trips') ? json(trips) : json({ message: 'Saved from a trip you follow.' }, 201)));
    (global as any).fetch = fetchMock;
    const view = show();
    // The trips are only read once someone wants to save.
    expect(fetchMock).not.toHaveBeenCalled();
    await open(view);
    await act(async () => { fireEvent.press(view.getByTestId('save-trip-later')); });
    expect(fetchMock).toHaveBeenLastCalledWith(`${API}/api/account/saved-places/to-trip`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ tripId: 'later', itemId: 'item-1' }) }));
    expect(view.getByText('Saved from a trip you follow.')).toBeTruthy();
    expect(view.queryByTestId('save-choices')).not.toBeOnTheScreen();
  });

  it('can keep the place for later, and cancel', async () => {
    const fetchMock = jest.fn((url: string): any => (url.endsWith('/api/trips') ? json([]) : json({ message: 'Already in your saved places.' })));
    (global as any).fetch = fetchMock;
    const view = show();
    await open(view);
    fireEvent.press(view.getByTestId('save-cancel'));
    expect(view.queryByTestId('save-choices')).not.toBeOnTheScreen();
    await open(view);
    expect(view.getByText("You don't have any trips yet.")).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('save-later')); });
    expect(fetchMock).toHaveBeenLastCalledWith(`${API}/api/account/saved-places`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ itemId: 'item-1' }) }));
    expect(view.getByText('Already in your saved places.')).toBeTruthy();
  });

  it('keeps the choices open and says why when saving fails', async () => {
    (global as any).fetch = jest.fn((url: string): any => (url.endsWith('/api/trips') ? json(trips) : json({ error: 'This place is no longer available' }, 404)));
    const view = show();
    await open(view);
    await act(async () => { fireEvent.press(view.getByTestId('save-trip-now')); });
    expect(view.getByText('This place is no longer available')).toBeTruthy();
    expect(view.getByTestId('save-choices')).toBeTruthy();
  });
});

describe('SavedPlacesSection', () => {
  const show = () => render(<SavedPlacesSection backendUrl={API} headers={headers} styles={{}} />);

  it('lists, adds to a trip, pages and removes', async () => {
    const fetchMock = jest.fn((url: string, init?: any): any => {
      if (init?.method === 'DELETE') return json({}, 204);
      if (init?.method === 'POST') return json({ message: 'Added to your trip.' }, 201);
      if (url.endsWith('/api/trips')) return json(trips);
      return url.includes('cursor=') ? json({ places: [{ ...place, id: 'p2', name: 'Fish Market', activityType: 'Other', address: '' }], nextCursor: null }) : json({ places: [place], nextCursor: place.savedAt });
    });
    (global as any).fetch = fetchMock;
    const view = show();
    await waitFor(() => expect(view.getByText('Old Lighthouse')).toBeTruthy());
    expect(view.getByText('Sights & Landmarks  ·  1 Pier Road')).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('saved-places-more')); });
    expect(view.getByText('Fish Market')).toBeTruthy();
    expect(view.queryByTestId('saved-places-more')).not.toBeOnTheScreen();

    await act(async () => { fireEvent.press(view.getByTestId('saved-place-add-p1-open')); });
    // It is already saved, so only trips are offered.
    expect(view.queryByTestId('saved-place-add-p1-later')).not.toBeOnTheScreen();
    await act(async () => { fireEvent.press(view.getByTestId('saved-place-add-p1-trip-now')); });
    expect(fetchMock).toHaveBeenLastCalledWith(`${API}/api/account/saved-places/to-trip`, expect.objectContaining({ body: JSON.stringify({ tripId: 'now', savedPlaceId: 'p1' }) }));
    await act(async () => { fireEvent.press(view.getByTestId('saved-place-remove-p1')); });
    expect(view.queryByText('Old Lighthouse')).not.toBeOnTheScreen();
  });

  it('is hidden while the feature is off', async () => {
    (global as any).fetch = jest.fn(() => json({ error: 'Not found' }, 404));
    const view = show();
    await act(async () => { await Promise.resolve(); });
    expect(view.queryByTestId('saved-places-section')).not.toBeOnTheScreen();
  });
});
