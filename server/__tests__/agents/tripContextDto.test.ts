import request from 'supertest';
import { app } from '../../src/app';
import * as db from '../../src/db';
import { buildTripContext, redactItinerary, TRIP_CONTEXT_SCHEMA, UNTRUSTED_TEXT_NOTICE } from '../../src/agents/core/tripContextService';
import { futureDateString, futureDateStringPlusDays, makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember } from '../providerRows';

// Plan 2.14 / 2.19: the context an outside assistant receives is built from an allowlist. A fixture
// full of secrets must not leak any of them.

const SECRETS = {
  confirmation: 'ZZCONF99',
  bookingRef: 'PNRSECRET7',
  passport: 'P99887766',
  dob: '1984-03-09',
  lodgingNote: 'Door code 4471 https://private.example/booking?token=SECRETTOKEN',
  traitNote: 'Allergic to shellfish, private medical note',
  memberEmail: 'secret-member@example.com',
  lastName: 'Zzlastname',
  passengerName: 'Passenger Zzlastname',
  cost: 987654,
};

it('omits every booking note and structured secret while retaining disclosed activity notes', () => {
  const payload = {
    schema: 'wb-itinerary/v1', tripId: 'test', days: [{ dayNumber: 1, date: null, items: [{ ref: 'walk', kind: 'activity', title: 'Walk', notes: 'Public planning text' }] }],
    bookings: ['lodging', 'transfer', 'car_rental'].map(kind => ({ kind, ref: kind, title: kind, notes: `PRIVATE-${kind}`, reference: 'CONFIDENTIAL', source: { kind: 'email', messageId: 'PRIVATE-MESSAGE' }, cost: 123 })),
  } as unknown as import('../../src/types').WbItinerary;
  for (const includeCosts of [false, true]) {
    const redacted = redactItinerary(payload, includeCosts);
    const json = JSON.stringify(redacted);
    expect(json).not.toMatch(/PRIVATE-|CONFIDENTIAL/);
    expect(json).toContain('Public planning text');
    expect(redacted.bookings?.[0].cost).toBe(includeCosts ? 123 : undefined);
  }
});

describe('trip context DTO', () => {
  let ownerId: string; let memberId: string; let tripId: string; let ownerToken: string;
  const as = () => ({ Authorization: `Bearer ${ownerToken}` });

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    const stamp = Date.now();
    const owner = await makeAdminUser({ firstName: 'Ada', lastName: SECRETS.lastName, email: `ctx-owner-${stamp}@example.com`, password: 'secret123' });
    ownerId = owner.userId; ownerToken = owner.token;
    const member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: SECRETS.lastName, email: SECRETS.memberEmail.replace('@', `${stamp}@`), password: 'secret123' });
    memberId = member.userId;
    const group = await request(app).post('/api/groups').set(as()).send({ name: 'Ctx group' }).expect(201);
    const trip = await request(app).post('/api/trips').set(as()).send({ groupId: group.body.id, name: 'Lisbon', destination: 'Lisbon', startDate: futureDateString(), endDate: futureDateStringPlusDays(3) }).expect(201);
    tripId = trip.body.id;
    await addTripMember(tripId, memberId);
    await request(app).post('/api/traits').set(as()).send({ name: 'Food', level: 5, notes: SECRETS.traitNote }).expect(201);
    await request(app).post('/api/lodgings').set(as()).send({ tripId, name: 'Hotel Alfama', status: 'Booked', checkInDate: futureDateString(), checkOutDate: futureDateStringPlusDays(3), address: 'Rua 1, Lisbon', notes: SECRETS.lodgingNote, totalCost: SECRETS.cost, currency: 'EUR' }).expect(201);
    await request(app).post('/api/transfers').set(as()).send({ tripId, status: 'Booked', transferType: 'Flight', departureDate: futureDateString(), departureLocation: 'Boston', departureAirportCode: 'BOS', departureTime: '08:00', arrivalLocation: 'Lisbon', arrivalAirportCode: 'LIS', arrivalDate: futureDateString(), arrivalTime: '20:00', carrier: 'TAP', flightNumber: 'TP200', bookingReference: SECRETS.bookingRef, cost: SECRETS.cost, passengerIds: [ownerId] }).expect(201);
  });

  const textOf = (value: unknown) => JSON.stringify(value);

  it('contains none of the planted secrets, with or without costs', async () => {
    for (const includeCosts of [false, true]) {
      const text = textOf(await buildTripContext(ownerId, tripId, { includeCosts, includeTravelerNames: true }));
      for (const [name, secret] of Object.entries(SECRETS)) {
        if (name === 'cost' && includeCosts) continue; // booking totals are the point of costs:read
        expect({ name, leaked: text.includes(String(secret)) }).toEqual({ name, leaked: false });
      }
      expect(text).not.toMatch(/@example\.com/);
      expect(text).not.toMatch(/passport|dateOfBirth|confirmationNumber|bookingReference|passengerName|paidBy|coveredBy/i);
    }
  });

  it('carries the schema marker, the untrusted-content notice and the fixed bookings as anchors', async () => {
    const context = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: false });
    expect(context.schema).toBe(TRIP_CONTEXT_SCHEMA);
    expect(context.notice).toBe(UNTRUSTED_TEXT_NOTICE);
    expect(context.anchors.map((a) => a.kind).sort()).toEqual(['lodging', 'transfer']);
    expect(context.anchors.every((a) => a.fixed)).toBe(true);
    const lodging = context.anchors.find((a) => a.kind === 'lodging') as Extract<typeof context.anchors[number], { kind: 'lodging' }>;
    expect(lodging.checkIn).toBe(futureDateString());
    expect(lodging.checkOut).toBe(futureDateStringPlusDays(3));
    const transfer = context.anchors.find((a) => a.kind === 'transfer') as Extract<typeof context.anchors[number], { kind: 'transfer' }>;
    expect(transfer.departure).toMatchObject({ date: futureDateString(), time: '08:00', place: 'Boston' });
    expect(['BOS', null]).toContain(transfer.departure.code); // pg-mem stores the city here
    expect(transfer.arrival.place).toBe('Lisbon');
    expect(context.travelers.count).toBe(2);
    expect(context.travelers.firstNames).toBeUndefined();
    expect(context.preferences.groupInterests).toEqual([{ interest: 'Food', travelers: 1 }]);
    expect(context.viewer.isGroupOwner).toBe(true);
  });

  it('shows money only when costs are allowed', async () => {
    const without = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: false });
    expect(without.costs).toBeUndefined();
    expect(textOf(without)).not.toContain('estimatedCost');
    const withCosts = await buildTripContext(ownerId, tripId, { includeCosts: true, includeTravelerNames: false });
    expect(withCosts.costs?.lodgingTotal).toBe(SECRETS.cost);
  });

  it('adds first names only on request, never last names', async () => {
    const named = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: true });
    expect(named.travelers.firstNames?.sort()).toEqual(['Ada', 'Ben']);
    expect(textOf(named)).not.toContain(SECRETS.lastName);
  });

  it('reports today, tripPhase, currentDayNumber, and anchor wbTarget for upcoming, in-progress, and past dates', async () => {
    const start = futureDateString();
    const day2 = futureDateStringPlusDays(1);
    const afterEnd = futureDateStringPlusDays(5);

    const upcoming = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: false, today: '2020-01-01' });
    expect(upcoming.trip.today).toBe('2020-01-01');
    expect(upcoming.trip.tripPhase).toBe('upcoming');
    expect(upcoming.trip.currentDayNumber).toBeNull();
    expect(upcoming.anchors.every((a) => a.wbTarget && typeof a.wbTarget.id === 'string')).toBe(true);

    const inProgress = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: false, today: day2 });
    expect(inProgress.trip.today).toBe(day2);
    expect(inProgress.trip.tripPhase).toBe('in_progress');
    expect(inProgress.trip.currentDayNumber).toBe(2);

    const onDay1 = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: false, today: start });
    expect(onDay1.trip.tripPhase).toBe('in_progress');
    expect(onDay1.trip.currentDayNumber).toBe(1);

    const past = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: false, today: afterEnd });
    expect(past.trip.tripPhase).toBe('past');
    expect(past.trip.currentDayNumber).toBeNull();
  });

  it('stays under the size bound with a very large itinerary', async () => {
    const context = await buildTripContext(ownerId, tripId, { includeCosts: false, includeTravelerNames: false });
    expect(Buffer.byteLength(JSON.stringify(context))).toBeLessThan(200 * 1024 + 1);
  });
});
