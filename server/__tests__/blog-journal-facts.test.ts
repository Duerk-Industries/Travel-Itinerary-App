import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { registerAndLoginWebUser } from './helpers';
import { firestore, isFirebase } from './providerRows';

// Planning facts in trip blog notes (docs/implementation_plans/trip-blog-benchmark-implementation.md).
// Runs on pg-mem and on Firestore.
describe('trip blog planning facts', () => {
  let token = '', userId = '', tripId = '';
  const start = '2027-03-01';
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const send = (path: string, body: object) => request(app).post(path).set(auth()).send(body);
  const note = (facts: object[]) => send(`/api/trips/${tripId}/blog/items`, { kindKey: 'core.text', dayDate: start, body: 'A note', audience: 'travelers', journalDetails: { recap: false, facts } });
  const blog = async () => (await request(app).get(`/api/trips/${tripId}/blog`).set(auth()).expect(200)).body;

  beforeAll(async () => {
    await db.initDb();
    await db.setFeatureFlag('trip_blog', true, null);
    clearFeatureFlagCacheForTesting();
    ({ token, userId } = await registerAndLoginWebUser({ firstName: 'Fact', lastName: 'Writer', email: `facts-${randomUUID()}@example.com`, password: 'secret123' }));
    const trip = (await send('/api/trips/wizard', { name: 'Coast road', startDate: start, endDate: '2027-03-03', participants: [] }).expect(201)).body;
    tripId = trip.trip?.id ?? trip.id;
  });

  it('makes a complete blog when the first thing to happen is a post', async () => {
    await note([]).expect(201);
    expect(await blog()).toMatchObject({ title: 'Coast road', visibilityState: expect.any(String), contentRevision: expect.any(Number) });
    if (isFirebase()) expect((await firestore().collection('trip_blogs').doc(tripId).get()).data()).toHaveProperty('visibilityState');
  });

  it('accepts a transfer and a stay, and reads their status from the itinerary', async () => {
    const transfer = (await send('/api/transfers', { tripId, passengerName: 'Fact Writer', passengerIds: [userId], departureDate: start, departureTime: '08:00', arrivalTime: '10:00',
      departureLocation: 'BOS', arrivalLocation: 'PWM', carrier: 'Test Air', flightNumber: 'T1', bookingReference: 'SECRET1', cost: 0, status: 'Completed', paidBy: [userId] }).expect(201)).body;
    const stay = (await send('/api/lodgings', { tripId, name: 'Hotel Secret', checkInDate: start, checkOutDate: '2027-03-02', rooms: 1, totalCost: 100, costPerNight: 100,
      address: '1 Main St', status: 'Booked', paidBy: [userId] }).expect(201)).body;
    const facts = [{ sourceId: transfer.id, kind: 'transport', label: 'Morning flight' }, { sourceId: stay.id, kind: 'stay', label: 'Overnight stay' }];
    const { id } = (await note(facts).expect(201)).body;
    const shown = async () => (await blog()).days.flatMap((day: any) => day.items).find((item: any) => item.id === id).journalFacts.map((fact: any) => [fact.label, fact.status]);
    expect(await shown()).toEqual([['Morning flight', 'Completed'], ['Overnight stay', 'Planned']]);
    // The wrong kind, or an item that is not there, is refused.
    await note([{ ...facts[0], kind: 'stay' }]).expect(404);
    await note([{ ...facts[1], sourceId: randomUUID() }]).expect(404);
    if (!isFirebase()) return;
    // Items saved before statuses existed have none. They count as booked, like in the itinerary.
    const { FieldValue } = require('firebase-admin/firestore') as typeof import('firebase-admin/firestore');
    await firestore().collection('lodgings').doc(stay.id).update({ status: FieldValue.delete() });
    expect(await shown()).toEqual([['Morning flight', 'Completed'], ['Overnight stay', 'Planned']]);
    await note([facts[1]]).expect(201);
  });
});
