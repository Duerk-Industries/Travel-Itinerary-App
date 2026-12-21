import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import ItineraryDraftReview from '../components/ItineraryDraftReview';
import type { DraftView } from '../tabs/itineraryDrafts';

const response = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

const draft = {
  id: 'draft-1', tripId: 'trip-1', title: 'Paris in spring', visibility: 'private' as const, status: 'open' as const,
  source: { kind: 'agent', agentName: 'Planner' }, forkedFrom: null, latestRevision: 1, createdBy: 'user-1',
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', sharedAt: null,
};

const view: DraftView = {
  draft,
  revision: {
    revision: 1,
    payload: {
      schema: 'wb-itinerary/v1', tripId: 'trip-1', basedOnRevision: null,
      days: [{ dayNumber: 1, date: '2027-04-12', items: [
        { ref: 'louvre', kind: 'activity', title: 'Louvre', estimatedCost: 22, estimatedCostCurrency: 'EUR' },
        { ref: 'dinner', kind: 'activity', title: 'Dinner' },
      ] }],
      openQuestions: [{ id: 'q1', text: 'Do you like museums?' }],
    },
    suggestions: [{ kind: 'transfer', title: 'Train to Versailles', details: {} }],
    summary: null,
    author: { kind: 'agent', userId: null },
    createdAt: '2026-12-01T00:00:00Z',
  },
  diff: {
    revision: 1, planningRevision: 'lp1_x',
    summary: { added: 1, updated: 0, moved: 0, removed: 0, conflicts: 1, other: 0 },
    operations: [
      { id: 'op-add', kind: 'add', ref: 'louvre', target: null, itemKind: 'activity', title: 'Louvre', day: 1, moved: false, requiresHuman: false, selectable: true, conflict: null, possibleDuplicateOf: null, changes: [] },
      { id: 'op-conflict', kind: 'conflict', ref: 'dinner', target: { type: 'activity', id: 'a1' }, itemKind: 'activity', title: 'Dinner', day: 1, moved: false, requiresHuman: false, selectable: true,
        conflict: { reason: 'CONCURRENT_EDIT', fields: ['time'] }, possibleDuplicateOf: null, changes: [{ field: 'time', from: '19:00', to: '20:00' }] },
    ],
  },
};

const makeFetcher = () => jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
  const path = String(url);
  if (path.endsWith('/apply')) {
    return response(200, {
      application: { id: 'app-1', revision: 1, actorUserId: 'user-1', operationIds: ['op-add'], changes: [{ operationId: 'op-add', kind: 'add', target: { type: 'activity', id: 'new' } }], createdAt: '', undoneAt: null },
      replayed: false,
      draft: { ...draft, status: 'partially_applied' },
      diff: { ...view.diff, summary: { ...view.diff.summary, added: 0 }, operations: [view.diff.operations[1]] },
    });
  }
  if (path.endsWith('/feedback') && init?.method === 'POST') return response(201, { feedback: {} });
  if (path.endsWith('/feedback')) return response(200, { feedback: [] });
  return response(200, view);
});

describe('ItineraryDraftReview', () => {
  it('shares only after the traveler confirms, and only the revision they were shown', async () => {
    const base = makeFetcher();
    const fetcher = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith('/share')
      ? response(200, { draft: { ...draft, visibility: 'group' } })
      : base(url, init)));
    const shares = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/share'));
    const screen = render(<ItineraryDraftReview api={{ backendUrl: 'https://api.test', headers: {}, fetcher }} tripId="trip-1" draftId="draft-1" currentUserId="user-1" onClose={jest.fn()} />);
    fireEvent.press(await screen.findByTestId('draft-review-share'));
    expect(shares()).toHaveLength(0);
    fireEvent.press(screen.getByTestId('draft-review-share-cancel'));
    fireEvent.press(screen.getByTestId('draft-review-share'));
    fireEvent.press(screen.getByTestId('draft-review-share-approve'));
    await waitFor(() => expect(screen.getByTestId('draft-review-notice').props.children).toBe('Shared with the group.'));
    expect(shares()).toHaveLength(1);
    expect(JSON.parse(String(shares()[0][1]?.body))).toEqual({ revision: 1 });
    expect(screen.queryByTestId('draft-review-share')).not.toBeOnTheScreen();
  });

  it('offers undo immediately when reopening an applied draft', async () => {
    const onTripChanged = jest.fn();
    const fetcher = jest.fn(async (url: RequestInfo | URL) => {
      const path = String(url);
      if (path.endsWith('/applications')) return response(200, { applications: [{ id: 'previous-apply', undoneAt: null }] });
      if (path.endsWith('/undo')) return response(200, { application: { id: 'previous-apply', undoneAt: 'now' } });
      if (path.endsWith('/feedback')) return response(200, { feedback: [] });
      return response(200, { ...view, draft: { ...draft, status: 'applied' } });
    });
    const screen = render(<ItineraryDraftReview api={{ backendUrl: 'https://api.test', headers: {}, fetcher }} tripId="trip-1" draftId="draft-1" currentUserId="user-1" onClose={jest.fn()} onTripChanged={onTripChanged} />);
    fireEvent.press(await screen.findByTestId('draft-review-undo'));
    await waitFor(() => expect(onTripChanged).toHaveBeenCalled());
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/applications/previous-apply/undo'))).toBe(true);
  });

  it('shows the diff with estimates, a conflict, suggestions and questions', async () => {
    const fetcher = makeFetcher();
    const screen = render(<ItineraryDraftReview api={{ backendUrl: 'https://api.test', headers: {}, fetcher }} tripId="trip-1" draftId="draft-1" currentUserId="user-1" onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('Paris in spring')).toBeTruthy());
    expect(screen.getByTestId('draft-op-estimate-op-add').props.children.join('')).toMatch(/est\. .*22/);
    expect(screen.getByTestId('draft-op-conflict-op-conflict')).toBeTruthy();
    expect(screen.getByTestId('draft-review-suggestions')).toBeTruthy();
    expect(screen.getByText('Do you like museums?')).toBeTruthy();
    // The new item is preselected; the concurrent edit is not.
    expect(screen.getByTestId('draft-op-toggle-op-add').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('draft-op-toggle-op-conflict').props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.getByTestId('draft-review-share')).toBeTruthy();
  });

  it('applies only the selected changes and offers undo', async () => {
    const fetcher = makeFetcher();
    const onTripChanged = jest.fn();
    const screen = render(<ItineraryDraftReview api={{ backendUrl: 'https://api.test', headers: {}, fetcher }} tripId="trip-1" draftId="draft-1" currentUserId="user-1" onClose={jest.fn()} onTripChanged={onTripChanged} />);
    await waitFor(() => expect(screen.getByTestId('draft-review-apply')).toBeTruthy());
    fireEvent.press(screen.getByTestId('draft-review-apply'));
    await waitFor(() => expect(onTripChanged).toHaveBeenCalled());
    const applyCall = fetcher.mock.calls.find(([url]) => String(url).endsWith('/apply'))!;
    expect(JSON.parse(String(applyCall[1]!.body))).toMatchObject({ revision: 1, operationIds: ['op-add'] });
    expect(screen.getByTestId('draft-review-notice').props.children).toBe('1 change applied to the trip.');
    expect(screen.getByTestId('draft-review-undo')).toBeTruthy();
  });

  it('sends an answer to an open question', async () => {
    const fetcher = makeFetcher();
    const screen = render(<ItineraryDraftReview api={{ backendUrl: 'https://api.test', headers: {}, fetcher }} tripId="trip-1" draftId="draft-1" currentUserId="someone-else" onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('draft-answer-q1')).toBeTruthy());
    expect(screen.queryByTestId('draft-review-share')).toBeNull();
    fireEvent.changeText(screen.getByTestId('draft-answer-q1'), 'Yes, a lot');
    fireEvent.press(screen.getByTestId('draft-answer-send-q1'));
    await waitFor(() => {
      const post = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/feedback') && init?.method === 'POST');
      expect(JSON.parse(String(post![1]!.body))).toEqual({ revision: 1, kind: 'answer', questionId: 'q1', value: 'Yes, a lot' });
    });
  });

  it('shows filled-in place location and notes on new items and hides them when empty', async () => {
    const withDetails: DraftView = {
      ...view,
      diff: {
        ...view.diff,
        summary: { added: 2, updated: 0, moved: 0, removed: 0, conflicts: 0, other: 0 },
        operations: [
          {
            id: 'op-rich', kind: 'add', ref: 'louvre', target: null, itemKind: 'activity', title: 'Cafe de Flore', day: null,
            moved: false, requiresHuman: false, selectable: true, conflict: null, possibleDuplicateOf: null,
            changes: [
              { field: 'locationText', from: null, to: '172 Bd Saint-Germain, Paris' },
              { field: 'notes', from: null, to: 'Rating: 4.3★ (15,200 reviews) · $$$\nHours: 07:30-01:30 daily' },
            ],
          },
          {
            id: 'op-bare', kind: 'add', ref: 'dinner', target: null, itemKind: 'activity', title: 'Simple Walk', day: null,
            moved: false, requiresHuman: false, selectable: true, conflict: null, possibleDuplicateOf: null,
            changes: [{ field: 'title', from: null, to: 'Simple Walk' }],
          },
        ],
      },
    };
    const fetcher = jest.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith('/feedback') ? response(200, { feedback: [] }) : response(200, withDetails));
    const screen = render(<ItineraryDraftReview api={{ backendUrl: 'https://api.test', headers: {}, fetcher }} tripId="trip-1" draftId="draft-1" currentUserId="user-1" onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('draft-op-location-op-rich')).toBeTruthy());
    expect(screen.getByTestId('draft-op-location-op-rich').props.children).toBe('172 Bd Saint-Germain, Paris');
    expect(screen.getByTestId('draft-op-notes-op-rich').props.children).toContain('Hours: 07:30-01:30 daily');
    expect(screen.queryByTestId('draft-op-location-op-bare')).toBeNull();
    expect(screen.queryByTestId('draft-op-notes-op-bare')).toBeNull();
  });

  it('groups bookings, shows what accepting one records, preselects it and leaves removals opt-in', async () => {
    const withBookings: DraftView = {
      ...view,
      revision: {
        ...view.revision,
        payload: {
          ...view.revision.payload,
          bookings: [{ ref: 'sml', kind: 'lodging', title: 'Signal Mountain Lodge', status: 'Booked', cost: 900, costCurrency: 'USD', reference: 'SML-4471' }],
        },
      },
      diff: {
        ...view.diff,
        summary: { added: 1, updated: 0, moved: 0, removed: 1, conflicts: 0, other: 0 },
        operations: [
          {
            id: 'op-remove', kind: 'remove', ref: null, target: { type: 'activity', id: 'a9' }, itemKind: 'activity', title: 'Old tour', day: 1,
            moved: false, requiresHuman: true, humanReason: 'removal', selectable: true, conflict: null, possibleDuplicateOf: null, changes: [],
          },
          {
            id: 'op-lodging', kind: 'add', ref: 'sml', target: null, itemKind: 'lodging', title: 'Signal Mountain Lodge', day: null,
            moved: false, requiresHuman: true, humanReason: 'booking', selectable: true, conflict: null, possibleDuplicateOf: null,
            changes: [
              { field: 'startDate', from: null, to: '2027-07-06' }, { field: 'endDate', from: null, to: '2027-07-09' },
              { field: 'locationText', from: null, to: 'Moran, WY' }, { field: 'status', from: null, to: 'Booked' },
              { field: 'cost', from: null, to: 900 }, { field: 'reference', from: null, to: 'SML-4471' },
            ],
          },
        ],
      },
    };
    const fetcher = jest.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith('/feedback') ? response(200, { feedback: [] }) : response(200, withBookings));
    const screen = render(<ItineraryDraftReview api={{ backendUrl: 'https://api.test', headers: {}, fetcher }} tripId="trip-1" draftId="draft-1" currentUserId="user-1" onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('draft-review-bookings')).toBeTruthy());
    expect(screen.getByText('Lodging, transfers and car rentals')).toBeTruthy();
    expect(screen.getByTestId('draft-op-when-op-lodging').props.children).toBe('2027-07-06 → 2027-07-09');
    expect(screen.getByTestId('draft-op-location-op-lodging').props.children).toBe('Moran, WY');
    const booking = [screen.getByTestId('draft-op-booking-op-lodging').props.children].flat().join('');
    expect(booking).toMatch(/^Records the booking: Booked · .*900 · Confirmation SML-4471\./);
    expect(screen.getByTestId('draft-op-toggle-op-lodging').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('draft-op-toggle-op-remove').props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.getByText('Removes an item from the trip.')).toBeTruthy();
  });
});
