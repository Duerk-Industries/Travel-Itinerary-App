import {
  applyDraftOperations,
  addedItemDetails,
  bookingFactsSummary,
  defaultSelection,
  describeChange,
  DraftApiError,
  editItemInPayload,
  fetchDrafts,
  formatEstimate,
  groupOperationsByDay,
  type DraftOperation,
  type WbPayload,
} from '../tabs/itineraryDrafts';

const op = (over: Partial<DraftOperation>): DraftOperation => ({
  id: 'op', kind: 'add', ref: 'r', target: null, itemKind: 'activity', title: 'T', day: 1, moved: false,
  requiresHuman: false, selectable: true, conflict: null, possibleDuplicateOf: null, changes: [], ...over,
});

const response = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

describe('itinerary draft helpers', () => {
  it('labels estimates as estimates and ignores missing amounts', () => {
    expect(formatEstimate(22, 'EUR')).toMatch(/^est\. .*22/);
    expect(formatEstimate(22.5, 'usd')).toMatch(/^est\. .*22\.5/);
    expect(formatEstimate(null, 'EUR')).toBeNull();
    expect(formatEstimate(5, 'NOT-A-CODE')).toBe('est. 5 NOT-A-CODE');
  });

  it('groups by day with unscheduled and trip-wide changes last', () => {
    const groups = groupOperationsByDay([op({ id: 'a', day: null }), op({ id: 'b', day: 2 }), op({ id: 'c', day: 1 }), op({ id: 'd', day: 2 })]);
    expect(groups.map((g) => [g.day, g.operations.map((o) => o.id)])).toEqual([[1, ['c']], [2, ['b', 'd']], [null, ['a']]]);
  });

  it('preselects only safe changes: no conflicts, removals or protected items', () => {
    const ops = [
      op({ id: 'add' }),
      op({ id: 'concurrent', kind: 'conflict', conflict: { reason: 'CONCURRENT_EDIT' } }),
      op({ id: 'protected', kind: 'conflict', selectable: false, conflict: { reason: 'PROTECTED' } }),
      op({ id: 'remove', kind: 'remove', requiresHuman: true }),
      op({ id: 'update', kind: 'update' }),
    ];
    expect(defaultSelection(ops)).toEqual(['add', 'update']);
  });

  it('preselects a booking a person must accept, but not a removal', () => {
    const ops = [
      op({ id: 'booked', itemKind: 'lodging', day: null, requiresHuman: true, humanReason: 'booking' }),
      op({ id: 'remove', kind: 'remove', requiresHuman: true, humanReason: 'removal' }),
    ];
    expect(defaultSelection(ops)).toEqual(['booked']);
  });

  it('puts lodging, transfers and car rentals in their own group, first', () => {
    const groups = groupOperationsByDay([op({ id: 'a', day: 1 }), op({ id: 'f', itemKind: 'transfer', day: null }), op({ id: 'n', day: null }),
      op({ id: 'l', kind: 'update', itemKind: 'lodging', target: { type: 'lodging', id: 'x' }, day: null })]);
    expect(groups.map((g) => [g.bookings ?? false, g.day, g.operations.map((o) => o.id)])).toEqual([[true, null, ['f', 'l']], [false, 1, ['a']], [false, null, ['n']]]);
  });

  it('describes a new booking: its dates, route and what accepting it records', () => {
    const flight = op({
      itemKind: 'transfer', day: null, requiresHuman: true, humanReason: 'booking', changes: [
        { field: 'startDate', from: null, to: '2027-07-06' }, { field: 'time', from: null, to: '08:15' },
        { field: 'endDate', from: null, to: '2027-07-06' }, { field: 'endTime', from: null, to: '11:40' },
        { field: 'locationText', from: null, to: 'DEN' }, { field: 'endLocationText', from: null, to: 'JAC' },
        { field: 'status', from: null, to: 'Booked' }, { field: 'reference', from: null, to: 'K7Q2ZP' },
      ],
    });
    expect(addedItemDetails(flight)).toEqual({ when: '2027-07-06 08:15 → 2027-07-06 11:40', location: 'DEN → JAC', notes: null });
    // No cost in the changes (the viewer cannot see costs): it is simply left out.
    expect(bookingFactsSummary(flight, 'USD')).toBe('Booked · Confirmation K7Q2ZP');
    expect(describeChange({ field: 'reference', from: null, to: 'K7Q2ZP' })).toBe('Confirmation: — → K7Q2ZP');
  });

  it('edits a booking in the payload, without giving a transfer notes', () => {
    const payload: WbPayload = {
      schema: 'wb-itinerary/v1', tripId: 't', basedOnRevision: 1, days: [],
      bookings: [{ ref: 'f', kind: 'transfer', title: 'UA 1' }, { ref: 'l', kind: 'lodging', title: 'Inn' }],
    };
    expect(editItemInPayload(payload, 'f', { title: 'United 1', notes: null }, 2).bookings![0]).toEqual({ ref: 'f', kind: 'transfer', title: 'United 1' });
    expect(editItemInPayload(payload, 'l', { title: 'The Inn', notes: 'Late check-in' }, 2).bookings![1]).toEqual({ ref: 'l', kind: 'lodging', title: 'The Inn', notes: 'Late check-in' });
  });

  it('describes a field change in words', () => {
    expect(describeChange({ field: 'time', from: '09:00', to: '10:30' })).toBe('Time: 09:00 → 10:30');
    expect(describeChange({ field: 'notes', from: null, to: 'Bring water' })).toBe('Notes: — → Bring water');
    expect(describeChange({ field: 'needsBooking', from: false, to: true })).toBe('Needs booking: no → yes');
  });

  it('edits one item and bases the new payload on the latest revision', () => {
    const payload: WbPayload = {
      schema: 'wb-itinerary/v1', tripId: 't', basedOnRevision: 1,
      days: [{ dayNumber: 1, date: null, items: [{ ref: 'a', kind: 'activity', title: 'Louvre', estimatedCost: 22 }, { ref: 'b', kind: 'note', title: 'Note' }] }],
    };
    const next = editItemInPayload(payload, 'a', { title: 'Musée du Louvre', notes: 'Book ahead' }, 3);
    expect(next.basedOnRevision).toBe(3);
    expect(next.days[0].items[0]).toEqual({ ref: 'a', kind: 'activity', title: 'Musée du Louvre', notes: 'Book ahead', estimatedCost: 22 });
    expect(next.days[0].items[1]).toBe(payload.days[0].items[1]);
    expect(payload.days[0].items[0].title).toBe('Louvre');
  });
});

describe('itinerary draft API helpers', () => {
  it('treats a 404 (feature off or a follower) as no drafts', async () => {
    const fetcher = jest.fn(async () => response(404, { error: 'Not found' }));
    await expect(fetchDrafts({ backendUrl: 'https://api.test', headers: {}, fetcher }, 'trip-1')).resolves.toEqual([]);
  });

  it('sends the apply request with an idempotency key and surfaces error codes', async () => {
    const fetcher = jest.fn(async () => response(409, { error: 'The trip changed', code: 'OPERATIONS_STALE' }));
    const api = { backendUrl: 'https://api.test', headers: { Authorization: 'Bearer t' }, fetcher };
    const error = await applyDraftOperations(api, 'trip-1', 'draft-1', 2, ['op-a'], 'op-key-12345').catch((e) => e);
    expect(error).toBeInstanceOf(DraftApiError);
    expect(error.code).toBe('OPERATIONS_STALE');
    expect(fetcher).toHaveBeenCalledWith('https://api.test/api/trips/trip-1/itinerary-drafts/draft-1/apply', expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 2, operationIds: ['op-a'], operationKey: 'op-key-12345' }),
    }));
  });
});
