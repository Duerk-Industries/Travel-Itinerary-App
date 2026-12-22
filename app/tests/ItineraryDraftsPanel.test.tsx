import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import ItineraryDraftsPanel from '../components/ItineraryDraftsPanel';
import { fetchDrafts, type DraftSummary } from '../tabs/itineraryDrafts';

jest.mock('../tabs/itineraryDrafts', () => ({ fetchDrafts: jest.fn() }));
jest.mock('../utils/socket', () => ({ getSocket: () => { throw new Error('offline'); }, SERVER_EVENTS: {} }));
jest.mock('../components/DailyTripReview', () => () => null);
jest.mock('../components/KeyboardAwareModal', () => ({ visible, children }: { visible: boolean; children: React.ReactNode }) => visible ? children : null);
jest.mock('../components/ItineraryDraftReview', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: ({ onClose, onTripChanged }: { onClose: () => void; onTripChanged: () => void }) => <><Text testID="apply-reviewed-draft" onPress={onTripChanged}>Apply</Text><Text testID="close-review" onPress={onClose}>Close review</Text></> };
});
const props = { backendUrl: 'https://api.test', headers: {}, tripId: 't1', currentUserId: 'u1', onTripChanged: jest.fn() };
const draft = (id: string, status: DraftSummary['status']): DraftSummary => ({
  id, tripId: 't1', title: id, status, visibility: 'private', source: { kind: 'import', agentName: null },
  forkedFrom: null, latestRevision: 1, createdBy: 'u1', createdAt: '', updatedAt: '', sharedAt: null,
});
const fetchMock = jest.mocked(fetchDrafts);
beforeEach(() => { fetchMock.mockReset(); });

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

it('shows loading and a retryable error instead of an empty history', async () => {
  fetchMock.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce([draft('restored', 'applied')]);
  const view = render(<ItineraryDraftsPanel {...props} historyOnly />);
  expect(view.getByText('Loading itinerary drafts…')).toBeTruthy();
  fireEvent.press(await view.findByTestId('itinerary-drafts-retry'));
  expect(view.queryByText('No itinerary drafts yet.')).toBeNull();
  await view.findByTestId('itinerary-draft-open-restored');
});

it('ignores old responses and removes open private reviews on an account/trip switch', async () => {
  let resolveOld!: (rows: DraftSummary[]) => void;
  fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; })).mockResolvedValueOnce([draft('new-account', 'open')]);
  const view = render(<ItineraryDraftsPanel {...props} historyOnly />);
  view.rerender(<ItineraryDraftsPanel {...props} currentUserId="u2" tripId="t2" historyOnly />);
  await view.findByTestId('itinerary-draft-open-new-account');
  await act(async () => { resolveOld([draft('old-private', 'open')]); });
  expect(view.queryByTestId('itinerary-draft-open-old-private')).toBeNull();
  fireEvent.press(view.getByTestId('itinerary-draft-open-new-account'));
  expect(view.getByTestId('close-review')).toBeTruthy();
  fetchMock.mockResolvedValueOnce([]);
  view.rerender(<ItineraryDraftsPanel {...props} currentUserId="u3" historyOnly />);
  expect(view.queryByTestId('close-review')).toBeNull();
  expect(view.queryByTestId('itinerary-draft-open-new-account')).toBeNull();
});

it('has no JSON importer or daily-review settings in the normal itinerary panel', async () => {
  fetchMock.mockResolvedValue([draft('pending', 'open')]);
  const view = render(<ItineraryDraftsPanel {...props} />);
  await view.findByTestId('itinerary-draft-open-pending');
  expect(view.queryByTestId('itinerary-draft-import-open')).toBeNull();
  expect(view.queryByText(/JSON/)).toBeNull();
  expect(view.queryByTestId('daily-trip-review')).toBeNull();
});

it('hides applied drafts immediately after applying, while keeping the review open', async () => {
  fetchMock.mockResolvedValueOnce([draft('plan', 'open')]).mockResolvedValue([draft('plan', 'applied')]);
  const view = render(<ItineraryDraftsPanel {...props} />);
  fireEvent.press(await view.findByTestId('itinerary-draft-open-plan'));
  fireEvent.press(view.getByTestId('apply-reviewed-draft'));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.queryByTestId('itinerary-drafts-banner')).toBeNull());
  expect(view.getByTestId('close-review')).toBeTruthy();
  expect(props.onTripChanged).toHaveBeenCalled();
});

it('renders no inline section for already applied drafts in the full itinerary', async () => {
  fetchMock.mockResolvedValue([draft('done', 'applied'), draft('old', 'discarded')]);
  const view = render(<ItineraryDraftsPanel {...props} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(view.queryByTestId('itinerary-drafts-panel')).toBeNull();
});

it('does not request drafts for a read-only trip', () => {
  render(<ItineraryDraftsPanel {...props} readOnly />);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('clears private drafts and closes review when access is withdrawn', async () => {
  fetchMock.mockResolvedValueOnce([draft('private', 'open')]).mockRejectedValueOnce(Object.assign(new Error('Access withdrawn'), { status: 403 }));
  const view = render(<ItineraryDraftsPanel {...props} historyOnly />);
  fireEvent.press(await view.findByTestId('itinerary-draft-open-private'));
  expect(view.getByTestId('close-review')).toBeTruthy();
  view.rerender(<ItineraryDraftsPanel {...props} headers={{}} historyOnly />);
  await view.findByTestId('itinerary-drafts-retry');
  expect(view.queryByTestId('itinerary-draft-open-private')).toBeNull();
  expect(view.queryByTestId('close-review')).toBeNull();
});
