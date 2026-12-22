import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import DailyTripReview from '../components/DailyTripReview';
import type { DraftApi } from '../tabs/itineraryDrafts';

const response = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;
const schedule = { id: 'schedule', tripId: 'trip', userId: 'user', enabled: false, time: '07:00', timezone: 'Europe/Paris', nextRunAt: 1807506000000, lastDraftId: 'draft', lastRunAt: null, lastError: null };
it('loads and saves the traveler schedule and opens the latest review', async () => {
  const fetcher = jest.fn().mockResolvedValueOnce(response(200, { schedule }))
    .mockResolvedValueOnce(response(200, { schedule: { ...schedule, enabled: true, time: '08:30' } }));
  const api: DraftApi = { backendUrl: 'https://api.test', headers: { Authorization: 'Bearer token' }, fetcher };
  const onOpenDraft = jest.fn();
  const screen = render(<DailyTripReview api={api} tripId="trip" onOpenDraft={onOpenDraft} />);
  await waitFor(() => expect(screen.getByLabelText('Daily review timezone').props.value).toBe('Europe/Paris'));
  fireEvent(screen.getByLabelText('Daily review enabled'), 'valueChange', true);
  fireEvent.changeText(screen.getByLabelText('Daily review time'), '08:30');
  fireEvent.press(screen.getByText('Save daily review'));
  expect(await screen.findByText('Daily review settings saved.')).toBeTruthy();
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ enabled: true, time: '08:30', timezone: 'Europe/Paris' });
  fireEvent.press(screen.getByText('Open latest review'));
  expect(onOpenDraft).toHaveBeenCalledWith('draft');
});
it('hides settings when the feature is unavailable', async () => {
  const api: DraftApi = { backendUrl: 'https://api.test', headers: {}, fetcher: jest.fn(async () => response(404, {})) };
  const screen = render(<DailyTripReview api={api} tripId="trip" onOpenDraft={jest.fn()} />);
  await waitFor(() => expect(screen.queryByTestId('daily-trip-review')).not.toBeOnTheScreen());
});
