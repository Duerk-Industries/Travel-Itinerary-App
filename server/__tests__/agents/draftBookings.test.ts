import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../../src/app';
import * as db from '../../src/db';
import {
  addRevision,
  applyDraft,
  createDraft,
  previewDraft,
  undoApplication,
  type DraftActor,
} from '../../src/agents/core/itineraryDraftService';
import { stripEstimates } from '../../src/agents/core/agentOperations';
import { loadLiveItinerary } from '../../src/agents/core/tripContextService';
import type { DraftOperation, WbBooking, WbItinerary } from '../../src/types';
import { makeAdminUser, seedTiersForTest } from '../helpers';
import { docs, isFirebase, sql } from '../providerRows';
import { decideProposal, dismissedProposals } from '../../src/agents/core/proposalDecisions';

// Drafts that add and change lodging, transfers and car rentals, and record what a confirmation
// says (Booked, real cost, confirmation number) once a person accepts it. Runs on pg-mem by
// default and on the Firestore emulator with `npm run test:firestore`.

const human = (userId: string): DraftActor => ({ userId, kind: 'human' });
const agent = (userId: string): DraftActor => ({ userId, kind: 'agent', grantId: 'grant_test', clientId: 'client_test' });
const source = { kind: 'mcp' as const, grantId: 'grant_test', clientId: 'client_test', agentName: 'Test assistant' };

const isoDay = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10);
const expectCode = async (promise: Promise<unknown>, code: string) => {
  await expect(promise).rejects.toMatchObject({ code });
};
const all = (ops: DraftOperation[]) => ops.map((op) => op.id);

const payload = (tripId: string, bookings: WbBooking[], extra: Partial<WbItinerary> = {}): WbItinerary => ({
  schema: 'wb-itinerary/v1', tripId, basedOnRevision: null, days: [], bookings, ...extra,
});

const told = { kind: 'user' as const, evidence: 'confirmation' as const };
/** What a confirmation email says, as an assistant would write it. */
const confirmedLodging = (over: Partial<WbBooking> = {}): WbBooking => ({
  ref: 'signal-mountain', kind: 'lodging', title: 'Signal Mountain Lodge', checkInDate: '2027-07-06', checkOutDate: '2027-07-09',
  address: 'Inner Park Rd, Moran, WY', checkInTime: '16:00', checkOutTime: '10:00', rooms: 1, status: 'Booked', cost: 900, reference: 'SML-4471', notes: 'Lakeview room', source: told, ...over,
} as WbBooking);
const confirmedFlight: WbBooking = {
  ref: 'ua-1234', kind: 'transfer', title: 'United 1234', transferType: 'Flight', departureDate: '2027-07-06', departureTime: '08:15',
  arrivalDate: '2027-07-06', arrivalTime: '11:40', from: 'den', to: 'JAC', carrier: 'United', number: 'UA 1234',
  status: 'Booked', cost: 420, reference: 'K7Q2ZP', source: told,
};
const confirmedCar: WbBooking = {
  ref: 'hertz', kind: 'car_rental', title: 'Hertz', pickupDate: '2027-07-06', dropoffDate: '2027-07-15',
  pickupLocation: 'Jackson Hole Airport', dropoffLocation: 'Jackson Hole Airport', pickupTime: '12:30', dropoffTime: '09:15', model: 'Jeep Wrangler', status: 'Booked', cost: 610, reference: 'H-99812', source: told,
};

describe('itinerary drafts: bookings', () => {
  let owner: string; let ownerToken: string;

  const newTrip = async () => {
    const group = await request(app).post('/api/groups').set('Authorization', `Bearer ${ownerToken}`).send({ name: `Bookings ${randomUUID().slice(0, 6)}` }).expect(201);
    const trip = await request(app).post('/api/trips').set('Authorization', `Bearer ${ownerToken}`)
      .send({ groupId: group.body.id, name: 'Tetons', destination: 'Grand Teton', currency: 'USD', startDate: '2027-07-06', endDate: '2027-07-15' }).expect(201);
    return trip.body.id as string;
  };
  /** The ledger mirrors: `sourceType:amount`, sorted. */
  const mirrors = async (tripId: string): Promise<string[]> => {
    const rows: any[] = isFirebase()
      ? await docs('expenses', [['tripId', tripId]])
      : (await sql('SELECT source_type as "sourceType", amount FROM expenses WHERE trip_id = $1', [tripId])).rows;
    return rows.map((r) => `${r.sourceType}:${Number(r.amount)}`).sort();
  };

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    ({ userId: owner, token: ownerToken } = await makeAdminUser({
      firstName: 'Bo', lastName: 'Owner', email: `draft-bookings-${Date.now()}@example.com`, password: 'secret123',
    }));
  });

  it('adds booked lodging, a flight and a car rental only when a person applies them, and undoes them', async () => {
    const tripId = await newTrip();
    const { draft } = await createDraft(agent(owner), tripId, { payload: payload(tripId, [confirmedLodging(), confirmedFlight, confirmedCar]), source });
    const { diff } = await previewDraft(human(owner), tripId, draft.id);
    expect(diff.operations.map((op) => [op.kind, op.itemKind, op.requiresHuman, op.humanReason])).toEqual([
      ['add', 'lodging', true, 'booking'], ['add', 'transfer', true, 'booking'], ['add', 'car_rental', true, 'booking'],
    ]);

    // An assistant cannot mark anything booked or record what it cost.
    await expectCode(applyDraft(agent(owner), tripId, draft.id, { revision: 1, operationIds: all(diff.operations), operationKey: 'agent-try' }), 'HUMAN_REVIEW_REQUIRED');

    const applied = await applyDraft(human(owner), tripId, draft.id, { revision: 1, operationIds: all(diff.operations), operationKey: 'accept' });
    expect(applied.application.steps).toHaveLength(3);

    // The app's own reads see real records.
    const [lodging] = await db.listLodgings(owner, tripId) as any[];
    expect(lodging).toMatchObject({ name: 'Signal Mountain Lodge', status: 'Booked', address: 'Inner Park Rd, Moran, WY' });
    // Lodging has no confirmation-number column: it is kept as a notes line the engine reads back.
    expect(lodging.notes).toBe('Lakeview room\nConfirmation: SML-4471');
    expect(isoDay(lodging.checkInDate ?? lodging.check_in_date)).toBe('2027-07-06');
    const liveWithTimes = await loadLiveItinerary(tripId);
    expect(liveWithTimes.bookings?.find(b => b.kind === 'lodging')).toMatchObject({ checkInTime: '16:00', checkOutTime: '10:00' });
    expect(liveWithTimes.bookings?.find(b => b.kind === 'car_rental')).toMatchObject({ pickupTime: '12:30', dropoffTime: '09:15' });
    expect(isoDay(lodging.checkOutDate ?? lodging.check_out_date)).toBe('2027-07-09');
    expect(Number(lodging.totalCost ?? lodging.total_cost)).toBe(900);
    expect(Number(lodging.costPerNight ?? lodging.cost_per_night)).toBe(300);

    const [flight] = await db.listFlights(owner, tripId) as any[];
    expect(flight).toMatchObject({ status: 'Booked', carrier: 'United', flightNumber: 'UA 1234', bookingReference: 'K7Q2ZP', departureTime: '08:15', arrivalTime: '11:40', transferType: 'Flight' });
    expect(isoDay(flight.departureDate)).toBe('2027-07-06');
    expect(flight.departureLocation ?? flight.departure_location).toBe('DEN');
    expect(flight.arrivalLocation ?? flight.arrival_location).toBe('JAC');
    expect(Number(flight.cost)).toBe(420);

    const [car] = await db.listCarRentals(owner, tripId) as any[];
    expect(car).toMatchObject({ status: 'Booked', vendor: 'Hertz', model: 'Jeep Wrangler', reference: 'H-99812', pickupLocation: 'Jackson Hole Airport' });
    expect(isoDay(car.pickupDate)).toBe('2027-07-06');
    expect(isoDay(car.dropoffDate)).toBe('2027-07-15');
    expect(Number(car.cost)).toBe(610);

    // Each booking gets its ledger expense, as one entered in the app does.
    expect(await mirrors(tripId)).toEqual(['car_rental:610', 'flight:420', 'lodging:900']);
    // What was stored reads back exactly as proposed: nothing is left to apply, and nothing churns.
    expect((await previewDraft(human(owner), tripId, draft.id)).diff.operations).toEqual([]);

    await undoApplication(human(owner), tripId, draft.id, applied.application.id);
    expect(await db.listLodgings(owner, tripId)).toHaveLength(0);
    expect(await db.listFlights(owner, tripId)).toHaveLength(0);
    expect(await db.listCarRentals(owner, tripId)).toHaveLength(0);
    expect(await mirrors(tripId)).toEqual([]);
  });

  it('lets an assistant apply a plain proposed lodging itself, but not one with a cost', async () => {
    const tripId = await newTrip();
    const plain = confirmedLodging({ ref: 'canyon', title: 'Canyon Lodge', checkInDate: '2027-07-12', checkOutDate: '2027-07-15', status: undefined, cost: undefined, reference: undefined } as Partial<WbBooking>);
    const priced = confirmedLodging({ ref: 'old-faithful', title: 'Old Faithful Inn', checkInDate: '2027-07-09', checkOutDate: '2027-07-12', status: 'Proposed', cost: 750, reference: undefined } as Partial<WbBooking>);
    const { draft } = await createDraft(agent(owner), tripId, { payload: payload(tripId, [plain, priced]), source });
    const { diff } = await previewDraft(agent(owner), tripId, draft.id);
    const [plainOp, pricedOp] = diff.operations;
    expect(plainOp.requiresHuman).toBe(false);
    expect(pricedOp.requiresHuman).toBe(true);
    await applyDraft(agent(owner), tripId, draft.id, { revision: 1, operationIds: [plainOp.id], operationKey: 'agent-plain' });
    const [lodging] = await db.listLodgings(owner, tripId) as any[];
    expect(lodging).toMatchObject({ name: 'Canyon Lodge', status: 'Proposed' });
    expect(Number(lodging.totalCost ?? lodging.total_cost)).toBe(0);
  });

  it('will not undo an added booking once someone has recorded who paid for it', async () => {
    const tripId = await newTrip();
    const { draft } = await createDraft(agent(owner), tripId, { payload: payload(tripId, [confirmedLodging()]), source });
    const { diff } = await previewDraft(human(owner), tripId, draft.id);
    const applied = await applyDraft(human(owner), tripId, draft.id, { revision: 1, operationIds: all(diff.operations), operationKey: 'paid' });
    const lodgingId = applied.application.steps[0].target.id;
    const trip = await db.getTripById(tripId);
    await db.upsertExpenseForSource({
      userId: owner, tripId, groupId: trip!.groupId, expenseDate: '2027-07-06', category: 'Lodging', amount: 900,
      payerIds: [owner], forIds: [owner], sourceType: 'lodging', sourceId: lodgingId,
    });
    await expect(undoApplication(human(owner), tripId, draft.id, applied.application.id))
      .rejects.toMatchObject({ code: 'UNDO_CONFLICT', blockers: [expect.objectContaining({ reason: 'HAS_SHARED_STATE' })] });
    expect(await db.listLodgings(owner, tripId)).toHaveLength(1);
  });

  it('changes a lodging already in the trip by its wbTarget, as a person, and undo restores it', async () => {
    const tripId = await newTrip();
    const existing = await db.insertLodging({
      userId: owner, tripId, status: 'Proposed', name: 'Signal Mountain Lodge', checkInDate: '2027-07-06', checkOutDate: '2027-07-08',
      rooms: 1, totalCost: 0, costPerNight: 0, address: 'Moran, WY', notes: 'Held by phone',
    });
    // The assistant sees it, without notes, costs or confirmation numbers, and with a target.
    const live = await loadLiveItinerary(tripId);
    expect(live.bookings).toEqual([expect.objectContaining({ kind: 'lodging', title: 'Signal Mountain Lodge', wbTarget: { type: 'lodging', id: existing.id }, checkOutDate: '2027-07-08' })]);
    expect(JSON.stringify(live.bookings)).not.toContain('Held by phone');

    const change = confirmedLodging({ wbTarget: { type: 'lodging', id: existing.id }, checkOutDate: '2027-07-09', address: undefined, notes: undefined } as Partial<WbBooking>);
    const { draft } = await createDraft(agent(owner), tripId, { payload: payload(tripId, [change]), source });
    const { diff } = await previewDraft(human(owner), tripId, draft.id);
    expect(diff.operations).toHaveLength(1);
    const [op] = diff.operations;
    expect(op.kind).toBe('update');
    expect(op.requiresHuman).toBe(true);
    expect(op.changes.map((c) => c.field).sort()).toEqual(['cost', 'endDate', 'endTime', 'reference', 'status', 'time']);
    const applied = await applyDraft(human(owner), tripId, draft.id, { revision: 1, operationIds: [op.id], operationKey: 'accept-change' });

    let [lodging] = await db.listLodgings(owner, tripId) as any[];
    expect(lodging).toMatchObject({ status: 'Booked', notes: 'Held by phone\nConfirmation: SML-4471', address: 'Moran, WY' });
    expect(isoDay(lodging.checkOutDate ?? lodging.check_out_date)).toBe('2027-07-09');
    expect(Number(lodging.totalCost ?? lodging.total_cost)).toBe(900);
    expect(await mirrors(tripId)).toContain('lodging:900');

    // Undo works even though the item is now Booked: the apply itself booked it.
    await undoApplication(human(owner), tripId, draft.id, applied.application.id);
    [lodging] = await db.listLodgings(owner, tripId) as any[];
    expect(lodging).toMatchObject({ status: 'Proposed', notes: 'Held by phone' });
    expect(isoDay(lodging.checkOutDate ?? lodging.check_out_date)).toBe('2027-07-08');
    expect(Number(lodging.totalCost ?? lodging.total_cost)).toBe(0);
    expect(await mirrors(tripId)).not.toContain('lodging:900');
  });

  it('records a booked activity with its cost and confirmation number', async () => {
    const tripId = await newTrip();
    const p: WbItinerary = {
      schema: 'wb-itinerary/v1', tripId, basedOnRevision: null,
      days: [{ date: '2027-07-07', items: [{ ref: 'float', kind: 'activity', title: 'Snake River float', time: '09:00', status: 'Booked', cost: 180, reference: 'SRF-22', source: told }] }],
    };
    const { draft } = await createDraft(agent(owner), tripId, { payload: p, source });
    const { diff } = await previewDraft(human(owner), tripId, draft.id);
    expect(diff.operations[0].humanReason).toBe('booking');
    await applyDraft(human(owner), tripId, draft.id, { revision: 1, operationIds: all(diff.operations), operationKey: 'float' });
    const [activity] = await db.listActivities(owner, tripId) as any[];
    expect(activity).toMatchObject({ name: 'Snake River float', status: 'Booked', reference: 'SRF-22' });
    expect(Number(activity.cost)).toBe(180);
    expect((await previewDraft(human(owner), tripId, draft.id)).diff.operations).toEqual([]);
    expect(await mirrors(tripId)).toEqual(['activity:180']);
  });

  it('flags a booking that looks like one already in the trip', async () => {
    const tripId = await newTrip();
    await db.insertLodging({ userId: owner, tripId, status: 'Booked', name: 'Signal Mountain Lodge', checkInDate: '2027-07-06', checkOutDate: '2027-07-09', rooms: 1, totalCost: 900, costPerNight: 300 });
    const { draft } = await createDraft(agent(owner), tripId, { payload: payload(tripId, [confirmedLodging()]), source });
    const [op] = (await previewDraft(human(owner), tripId, draft.id)).diff.operations;
    expect(op.kind).toBe('add');
    expect(op.possibleDuplicateOf?.type).toBe('lodging');
  });

  it('accepts a booking in a foreign currency and records its currency in the expense mirror on apply', async () => {
    const tripId = await newTrip();
    const { draft } = await createDraft(agent(owner), tripId, {
      payload: payload(tripId, [confirmedLodging({ costCurrency: 'EUR' } as Partial<WbBooking>)]),
      source,
    });
    const { diff } = await previewDraft(human(owner), tripId, draft.id);
    expect(diff.operations).toHaveLength(1);
    expect(diff.operations[0].requiresHuman).toBe(true);
    expect(diff.operations[0].humanReason).toBe('booking');
    expect(diff.operations[0].changes.find((c) => c.field === 'costCurrency')?.to).toBe('EUR');

    await applyDraft(human(owner), tripId, draft.id, { revision: 1, operationIds: all(diff.operations), operationKey: 'foreign-eur' });
    const expenses = await db.listExpenses(owner, tripId) as any[];
    const lodgingExpense = expenses.find((e) => (e.sourceType ?? e.source_type) === 'lodging');
    expect(lodgingExpense).toBeTruthy();
    expect(Number(lodgingExpense.amount)).toBe(900);
    expect(lodgingExpense.currency).toBe('EUR');
  });

  it('deduplicates the same email reservation across independent AI connections', async () => {
    const tripId = await newTrip();
    const booking = confirmedLodging({ source: { kind: 'email', provider: 'gmail', messageId: 'opaque-message', itemKey: 'hotel-1', evidence: 'confirmation' } });
    const first = await createDraft(agent(owner), tripId, { payload: payload(tripId, [booking]), source });
    const other = await createDraft({ ...agent(owner), grantId: 'another-ai' }, tripId, {
      payload: payload(tripId, [{ ...booking, ref: 'another-ref' }]), source: { ...source, grantId: 'another-ai' },
    });
    expect(first.revision.lineage[booking.ref]).toBe(other.revision.lineage['another-ref']);
    const preview = await previewDraft(human(owner), tripId, first.draft.id);
    await applyDraft(human(owner), tripId, first.draft.id, { revision: 1, operationIds: all(preview.diff.operations), operationKey: 'first-email-accept' });
    const remaining = await previewDraft(human(owner), tripId, other.draft.id);
    expect(remaining.diff.operations.filter(op => op.kind === 'add')).toEqual([]);
    expect(await db.listLodgings(owner, tripId)).toHaveLength(1);
  });

  it('keeps dismissals durable and personal, validates stale revisions, and restores a booking proposal', async () => {
    const tripId = await newTrip();
    const { draft } = await createDraft(agent(owner), tripId, { payload: payload(tripId, [confirmedLodging()]), source });
    const { diff } = await previewDraft(human(owner), tripId, draft.id);
    const operationId = diff.operations[0].id;
    await decideProposal(human(owner), tripId, draft.id, 1, operationId, 'dismissed');
    expect(await dismissedProposals(draft.id, owner)).toEqual([operationId]);
    expect(await dismissedProposals(draft.id, 'someone-else')).toEqual([]);
    await expectCode(decideProposal(human(owner), tripId, draft.id, 2, operationId, 'restored'), 'REVISION_CONFLICT');
    await decideProposal(human(owner), tripId, draft.id, 1, operationId, 'restored');
    expect(await dismissedProposals(draft.id, owner)).toEqual([]);
    expect((await previewDraft(human(owner), tripId, draft.id)).revision.revision).toBe(1);
  });

  it('requires confirmation evidence for booked email items and rejects repeated source keys in one draft', async () => {
    const tripId = await newTrip();
    const quote = confirmedLodging({ source: { kind: 'email', messageId: 'email', evidence: 'quote', itemKey: 'hotel' } });
    await expectCode(createDraft(agent(owner), tripId, { payload: payload(tripId, [quote]), source }), 'CONFIRMATION_REQUIRED');
    const proposed = { ...quote, status: 'Proposed' as const };
    await expectCode(createDraft(agent(owner), tripId, { payload: payload(tripId, [proposed, { ...proposed, ref: 'copy' }]), source }), 'DUPLICATE_EMAIL_ITEM');
  });

  it('refuses removals of bookings, invalid date ranges, and strips costs from an assistant without cost access', async () => {
    const tripId = await newTrip();
    await expectCode(createDraft(agent(owner), tripId, {
      payload: payload(tripId, [], { removals: [{ wbTarget: { type: 'lodging', id: randomUUID() } } as never] }), source,
    }), 'INVALID_ITINERARY');
    await expectCode(createDraft(agent(owner), tripId, { payload: payload(tripId, [confirmedLodging({ checkOutDate: '2027-07-05' } as Partial<WbBooking>)]), source }), 'INVALID_ITINERARY');

    const stripped = stripEstimates(payload(tripId, [confirmedLodging()]));
    expect(stripped.bookings?.[0]).not.toHaveProperty('cost');
    expect(stripped.bookings?.[0]).toMatchObject({ status: 'Booked', reference: 'SML-4471' });
  });

  it('needs an assistant to say what confirms a newly Booked item, and lets existing bookings pass', async () => {
    const tripId = await newTrip();
    const make = (actor: DraftActor, over: Record<string, unknown>) => createDraft(actor, tripId, { payload: payload(tripId, [confirmedLodging(over as Partial<WbBooking>)]), source });
    await expectCode(make(agent(owner), { source: undefined }), 'CONFIRMATION_REQUIRED');
    await expectCode(make(agent(owner), { source: { kind: 'ai', evidence: 'confirmation' } }), 'CONFIRMATION_REQUIRED');
    await expectCode(make(agent(owner), { source: { kind: 'email', evidence: 'confirmation' } }), 'EMAIL_ID_REQUIRED');
    await make(agent(owner), { source: { kind: 'email', evidence: 'confirmation', messageId: 'msg-1' } });
    const { draft } = await make(human(owner), { source: undefined }); // a person needs no evidence

    // A revision may carry the already Booked item along, but not book another one unexplained.
    const carried = confirmedLodging({ source: undefined, notes: 'Quiet room' } as Partial<WbBooking>);
    await addRevision(agent(owner), tripId, draft.id, payload(tripId, [carried], { basedOnRevision: 1 }));
    await expectCode(addRevision(agent(owner), tripId, draft.id, payload(tripId, [carried, { ...confirmedCar, source: undefined }], { basedOnRevision: 2 })), 'CONFIRMATION_REQUIRED');

    // An item already Booked in the trip is echoed back by get_itinerary without its source.
    const live = await db.insertLodging({ userId: owner, tripId, status: 'Booked', name: 'Jenny Lake Lodge', checkInDate: '2027-07-09', checkOutDate: '2027-07-11', rooms: 1, totalCost: 500, costPerNight: 250 });
    await make(agent(owner), { source: undefined, ref: 'jenny', title: 'Jenny Lake Lodge', checkInDate: '2027-07-09', checkOutDate: '2027-07-11', wbTarget: { type: 'lodging', id: live.id } });
  });
});
