import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import ItineraryDraftsPanel from '../components/ItineraryDraftsPanel';
import { fetchDrafts, type DraftSummary } from '../tabs/itineraryDrafts';

jest.mock('../tabs/itineraryDrafts', () => ({ fetchDrafts: jest.fn() }));
jest.mock('../utils/socket', () => ({ getSocket: () => { throw new Error('offline'); }, SERVER_EVENTS: {} }));
jest.mock('../components/DailyTripReview', () => () => null);
jest.mock('../components/KeyboardAwareModal', () => ({ visible, children }: { visible: boolean; children: React.ReactNode }) => visible ? children : null);
jest.mock('../components/ItineraryDraftReview', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: ({ onClose }: { onClose: () => void }) => <Text testID="close-review" onPress={onClose}>Close review</Text> };
});
const props = { backendUrl: 'https://api.test', headers: {}, tripId: 't1', currentUserId: 'u1', onTripChanged: jest.fn() };
const draft = (id: string, status: DraftSummary['status']): DraftSummary => ({
  id, tripId: 't1', title: id, status, visibility: 'private', source: { kind: 'import', agentName: null },
  forkedFrom: null, latestRevision: 1, createdBy: 'u1', createdAt: '', updatedAt: '', sharedAt: null,
});
const fetchMock = jest.mocked(fetchDrafts);
beforeEach(() => fetchMock.mockReset());

it('shows pending drafts and hides completed drafts from the banner', async () => {
  fetchMock.mockResolvedValue([draft('pending', 'partially_applied'), draft('done', 'applied')]);
  const screen = render(<ItineraryDraftsPanel {...props} compact />);
  await screen.findByTestId('itinerary-draft-open-pending');
  expect(screen.queryByTestId('itinerary-draft-open-done')).toBeNull();
});

it('removes the banner after applying a draft and closing review', async () => {
  fetchMock.mockResolvedValueOnce([draft('plan', 'open')]).mockResolvedValue([draft('plan', 'applied')]);
  const screen = render(<ItineraryDraftsPanel {...props} compact />);
  fireEvent.press(await screen.findByTestId('itinerary-draft-open-plan'));
  fireEvent.press(screen.getByTestId('close-review'));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByTestId('itinerary-drafts-banner')).toBeNull());
});

it('requests and opens applied and discarded drafts from history', async () => {
  fetchMock.mockResolvedValue([draft('done', 'applied'), draft('old', 'discarded')]);
  const screen = render(<ItineraryDraftsPanel {...props} historyOnly />);
  fireEvent.press(await screen.findByTestId('itinerary-draft-open-done'));
  expect(screen.getByTestId('close-review')).toBeTruthy();
  expect(screen.getByTestId('itinerary-draft-open-old')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith(expect.anything(), 't1', true);
});
