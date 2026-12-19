import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import InlineDraftProposals from '../components/InlineDraftProposals';
import { defaultSelection, toggleSelection, type DraftSummary, type DraftView } from '../tabs/itineraryDrafts';

jest.mock('../utils/socket', () => ({
  SERVER_EVENTS: { ITINERARY_DRAFTS_CHANGED: 'itinerary_drafts_changed' },
  getSocket: () => ({ on: jest.fn(), off: jest.fn() }),
}));

const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const draft: DraftSummary = {
  id: 'draft-1',
  tripId: 'trip-1',
  title: 'Gmail confirmations',
  visibility: 'private',
  status: 'open',
  source: { kind: 'mcp', agentName: 'Gemini' },
  forkedFrom: null,
  latestRevision: 1,
  createdBy: 'user-1',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  sharedAt: null,
};

/** A draft that proposes new trip dates, as the server sends it. */
const tripChange: DraftView = {
  draft: { ...draft, id: 'draft-2', title: 'Trip change' },
  revision: { revision: 1, payload: { schema: 'wb-itinerary/v1', tripId: 'trip-1', basedOnRevision: null, days: [], tripChanges: { startDate: '2027-04-12', endDate: '2027-04-20', reason: 'Your return flight is on 20 April' } }, suggestions: [], summary: null, author: { kind: 'agent', userId: 'user-1' }, createdAt: '2026-12-01T00:00:00Z' },
  diff: { revision: 1, planningRevision: 'lp1_x', summary: { added: 0, updated: 0, moved: 0, removed: 0, conflicts: 0, other: 1 }, operations: [{
    id: 'op-dates', kind: 'update_trip', ref: null, target: null, itemKind: null, title: 'Trip dates: 2027-04-12 to 2027-04-20', day: null, moved: false, requiresHuman: true, humanReason: 'trip', tripField: 'dates',
    note: '1 item already in the trip would fall outside these dates. It stays as it is.', selectable: true, conflict: null, possibleDuplicateOf: null,
    changes: [{ field: 'startDate', from: '2027-04-12', to: '2027-04-12' }, { field: 'endDate', from: '2027-04-14', to: '2027-04-20' }],
  }] },
};

const view: DraftView = {
  draft,
  revision: {
    revision: 1,
    payload: {
      schema: 'wb-itinerary/v1',
      tripId: 'trip-1',
      basedOnRevision: null,
      days: [{ dayNumber: 1, date: '2027-04-12', items: [{ ref: 'cafe', kind: 'activity', title: 'Cafe de Flore' }] }],
      bookings: [{ ref: 'hotel', kind: 'lodging', title: 'Hotel Montmartre', status: 'Booked', cost: 600, costCurrency: 'EUR', reference: 'HTL-889', source: { kind: 'email', evidence: 'confirmation', subject: 'Your stay is confirmed', reason: 'Confirmed hotel near your arrival station', url: 'https://example.com/confirmation' } }],
    },
    suggestions: [],
    summary: null,
    author: { kind: 'agent', userId: 'user-1' },
    createdAt: '2026-12-01T00:00:00Z',
  },
  diff: {
    revision: 1,
    planningRevision: 'lp1_x',
    summary: { added: 2, updated: 0, moved: 0, removed: 0, conflicts: 0, other: 0 },
    operations: [
      {
        id: 'op-cafe',
        kind: 'add',
        ref: 'cafe',
        target: null,
        itemKind: 'activity',
        title: 'Cafe de Flore',
        day: 1,
        moved: false,
        requiresHuman: false,
        selectable: true,
        conflict: null,
        possibleDuplicateOf: null,
        changes: [{ field: 'locationText', from: null, to: 'Saint-Germain, Paris' }],
      },
      {
        id: 'op-hotel',
        kind: 'add',
        ref: 'hotel',
        target: null,
        itemKind: 'lodging',
        title: 'Hotel Montmartre',
        day: null,
        moved: false,
        requiresHuman: true,
        humanReason: 'booking',
        selectable: true,
        conflict: null,
        possibleDuplicateOf: null,
        changes: [
          { field: 'status', from: null, to: 'Booked' },
          { field: 'cost', from: null, to: 600 },
          { field: 'costCurrency', from: null, to: 'EUR' },
          { field: 'reference', from: null, to: 'HTL-889' },
        ],
      },
    ],
  },
};

describe('InlineDraftProposals', () => {
  beforeEach(() => {
    (global as any).fetch = jest.fn();
  });

  it('shows matching booking proposal cards and applies/undoes with 1 tap', async () => {
    const fetchMock = (global as any).fetch as jest.Mock;
    let applied = false;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/itinerary-drafts')) return json(200, { drafts: [draft] });
      if (url.endsWith('/draft-1')) {
        return json(200, applied ? { ...view, diff: { ...view.diff, operations: [view.diff.operations[0]] } } : view);
      }
      if (url.endsWith('/apply') && init?.method === 'POST') {
        applied = true;
        return json(200, {
          application: { id: 'app-1', revision: 1, actorUserId: 'user-1', operationIds: ['op-hotel'], changes: [], createdAt: '', undoneAt: null },
          replayed: false,
          draft: { ...draft, status: 'partially_applied' },
          diff: { ...view.diff, operations: [view.diff.operations[0]] },
        });
      }
      if (url.endsWith('/applications/app-1/undo') && init?.method === 'POST') {
        applied = false;
        return json(200, { application: { id: 'app-1', undoneAt: '2026-12-01T01:00:00Z' } });
      }
      return json(404, {});
    });

    const onTripChanged = jest.fn();
    const screen = render(
      <InlineDraftProposals
        backendUrl="https://api.test"
        headers={{ Authorization: 'Bearer tok' }}
        tripId="trip-1"
        tripCurrency="USD"
        currentUserId="user-1"
        filter={{ kind: 'booking', bookingKind: 'lodging' }}
        onTripChanged={onTripChanged}
      />
    );

    expect(await screen.findByTestId('inline-proposal-card-op-hotel')).toBeTruthy();
    expect(screen.queryByTestId('inline-proposal-card-op-cafe')).toBeNull();
    expect(screen.getByText('Booking from Gemini')).toBeTruthy();
    expect(screen.getByText('Hotel Montmartre')).toBeTruthy();
    expect(screen.getByText('Booked after acceptance')).toBeTruthy();
    expect(screen.getByText('Email confirmation (as reported by the assistant) · Your stay is confirmed')).toBeTruthy();
    expect(screen.getByText('Why: Confirmed hotel near your arrival station')).toBeTruthy();
    expect(screen.getByText('Accept booking')).toBeTruthy();

    fireEvent.press(screen.getByTestId('inline-proposal-accept-op-hotel'));
    await waitFor(() => expect(onTripChanged).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('inline-draft-undo-bar')).toBeTruthy();

    fireEvent.press(screen.getByTestId('inline-draft-undo-button'));
    await waitFor(() => expect(onTripChanged).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('inline-proposal-card-op-hotel')).toBeTruthy();
  });

  it('persists dismissal per traveler and can restore it without rewriting the draft', async () => {
    const fetchMock = (global as any).fetch as jest.Mock;
    let dismissed = false;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/itinerary-drafts')) return json(200, { drafts: [draft] });
      if (url.endsWith('/draft-1')) {
        return json(200, { ...view, dismissedOperationIds: dismissed ? ['op-cafe'] : [] });
      }
      if (url.endsWith('/decisions') && init?.method === 'POST') {
        dismissed = JSON.parse(String(init.body)).decision === 'dismissed';
        return json(200, { dismissedOperationIds: dismissed ? ['op-cafe'] : [] });
      }
      return json(404, {});
    });

    const screen = render(
      <InlineDraftProposals
        backendUrl="https://api.test"
        headers={{ Authorization: 'Bearer tok' }}
        tripId="trip-1"
        tripCurrency="USD"
        currentUserId="user-1"
        filter={{ kind: 'day', dayNumber: 1 }}
        onTripChanged={jest.fn()}
      />
    );

    expect(await screen.findByTestId('inline-proposal-card-op-cafe')).toBeTruthy();
    fireEvent.press(screen.getByTestId('inline-proposal-dismiss-op-cafe'));
    await waitFor(() => {
      const revCall = fetchMock.mock.calls.find(([url, init]: [string, RequestInit]) => url.endsWith('/decisions') && init?.method === 'POST');
      expect(revCall).toBeTruthy();
    }, { timeout: 2000 });
    await waitFor(() => expect(screen.queryByTestId('inline-proposal-card-op-cafe')).toBeNull(), { timeout: 2000 });
    const revCall = fetchMock.mock.calls.find(([url, init]: [string, RequestInit]) => url.endsWith('/decisions') && init?.method === 'POST');
    expect(JSON.parse(String(revCall[1].body))).toEqual({ revision: 1, operationId: 'op-cafe', decision: 'dismissed' });
    fireEvent.press(screen.getByTestId('inline-show-dismissed'));
    expect(await screen.findByTestId('inline-proposal-card-op-cafe')).toBeTruthy();
    fireEvent.press(screen.getByText('Restore'));
    await waitFor(() => expect(dismissed).toBe(false));
    expect(fetchMock.mock.calls.some(([url]: [string]) => url.endsWith('/revisions'))).toBe(false);
  });

  it('shows saved places without a day under their own heading', async () => {
    const [cafe, hotel] = view.diff.operations;
    const unscheduled = { ...view, dismissedOperationIds: ['op-hotel'], diff: { ...view.diff, operations: [{ ...cafe, id: 'op-idea', title: 'Canal walk', day: null }, cafe, hotel] } };
    ((global as any).fetch as jest.Mock).mockImplementation(async (url: string) =>
      url.endsWith('/itinerary-drafts') ? json(200, { drafts: [draft] }) : json(200, unscheduled));
    const screen = render(
      <InlineDraftProposals backendUrl="https://api.test" headers={{}} tripId="trip-1" currentUserId="user-1"
        filter={{ kind: 'day', dayNumber: null, includeUnscheduled: true }} heading="Ideas without a day" onTripChanged={jest.fn()} />
    );
    expect(await screen.findByTestId('inline-proposal-card-op-idea')).toBeTruthy();
    expect(screen.getByText('Ideas without a day (1)')).toBeTruthy();
    expect(screen.queryByTestId('inline-proposal-card-op-cafe')).toBeNull();
    // The dismissed hotel belongs to the lodging page, so this view does not offer to restore it.
    expect(screen.queryByTestId('inline-show-dismissed')).toBeNull();
  });
});

describe('trip change proposals', () => {
  const fetchMock = () => jest.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') return json(200, { application: { id: 'app-1' }, draft: tripChange.draft, diff: tripChange.diff });
    return json(200, String(url).includes('/draft-2') ? tripChange : { drafts: [tripChange.draft], nextCursor: null });
  });
  const show = (filter: React.ComponentProps<typeof InlineDraftProposals>['filter']) => render(
    <InlineDraftProposals backendUrl="http://x" headers={{}} tripId="trip-1" currentUserId="user-1" filter={filter} heading="Suggested trip changes" onTripChanged={jest.fn()} />,
  );

  it('shows why, what changes and what it affects, and applies it', async () => {
    const mock = fetchMock();
    global.fetch = mock as unknown as typeof fetch;
    const screen = show({ kind: 'trip' });
    await waitFor(() => screen.getByText('Suggested trip changes (1)'));
    screen.getByText('Why: Your return flight is on 20 April');
    screen.getByText('Trip ends: 2027-04-14 → 2027-04-20');
    expect(screen.queryByText(/Trip starts|From:/)).toBeNull();
    screen.getByText(/1 item already in the trip would fall outside/);
    fireEvent.press(screen.getByTestId('inline-proposal-accept-op-dates'));
    await waitFor(() => expect(mock.mock.calls.some(([url, init]) => init?.method === 'POST' && String(url).endsWith('/draft-2/apply'))).toBe(true));
  });

  it('stays out of the list of ideas without a day', async () => {
    const mock = fetchMock();
    global.fetch = mock as unknown as typeof fetch;
    const screen = show({ kind: 'day', dayNumber: null, includeUnscheduled: true });
    await waitFor(() => expect(mock.mock.calls.some(([url]) => String(url).includes('/draft-2'))).toBe(true));
    expect(screen.queryAllByText(/Trip dates/)).toHaveLength(0);
  });

  it('keeps new dates apart from item changes in a selection', () => {
    const dates = tripChange.diff.operations[0];
    const item = { ...dates, id: 'op-item', kind: 'add' as const, tripField: null, requiresHuman: false, humanReason: null };
    expect(defaultSelection([dates, item])).toEqual(['op-item']);
    expect([...toggleSelection([dates, item], new Set(['op-item']), dates)]).toEqual(['op-dates']);
    expect([...toggleSelection([dates, item], new Set(['op-dates']), item)]).toEqual(['op-item']);
    expect([...toggleSelection([dates, item], new Set(['op-item']), item)]).toEqual([]);
  });
});
