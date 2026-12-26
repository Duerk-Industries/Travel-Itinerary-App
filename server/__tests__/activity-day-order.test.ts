/// <reference types="jest" />
/// <reference types="node" />
import request from 'supertest';
import { app } from '../src/app';
import * as db from '../src/db';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { orderDayActivities } from '../src/utils/dayOrder';
import { futureDateString, futureDateStringPlusDays, registerAndLoginWebUser, seedTiersForTest } from './helpers';

describe('PUT /api/activities/day-order', () => {
  const uniq = Date.now();
  let token: string;
  let outsiderToken: string;
  let tripId: string;
  let otherTripId: string;
  const DAY = futureDateStringPlusDays(1);
  const OTHER_DAY = futureDateStringPlusDays(2);

  const create = async (name: string, startTime: string, date = DAY, trip = () => tripId) =>
    (
      await request(app)
        .post('/api/activities')
        .set('Authorization', `Bearer ${token}`)
        .send({ tripId: trip(), date, name, startLocation: `${name} St`, startTime, duration: '1h', cost: '0' })
        .expect(201)
    ).body.id as string;

  const reorder = (body: Record<string, unknown>, authToken = token) =>
    request(app).put('/api/activities/day-order').set('Authorization', `Bearer ${authToken}`).send(body);

  const listDay = async (date: string) =>
    ((await request(app).get(`/api/activities?tripId=${tripId}`).set('Authorization', `Bearer ${token}`).expect(200)).body as any[])
      .filter((a) => a.date === date);

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await db.initDb();
    await seedTiersForTest();
    ({ token } = await registerAndLoginWebUser({ firstName: 'Day', lastName: 'Order', email: `day-order+${uniq}@example.com`, password: 'secret123' }));
    ({ token: outsiderToken } = await registerAndLoginWebUser({ firstName: 'Out', lastName: 'Sider', email: `day-order-out+${uniq}@example.com`, password: 'secret123' }));
    const group = await request(app).post('/api/groups').set('Authorization', `Bearer ${token}`).send({ name: `Order group ${uniq}` }).expect(201);
    const trip = await request(app).post('/api/trips').set('Authorization', `Bearer ${token}`).send({ groupId: group.body.id, name: 'Order trip', startDate: futureDateString(), endDate: futureDateStringPlusDays(4) }).expect(201);
    tripId = trip.body.id;
    const other = await request(app).post('/api/trips').set('Authorization', `Bearer ${token}`).send({ groupId: group.body.id, name: 'Other trip', startDate: futureDateString(), endDate: futureDateStringPlusDays(4) }).expect(201);
    otherTripId = other.body.id;
    await db.setFeatureFlag('planning_day_order', true, null);
    clearFeatureFlagCacheForTesting();
  });

  it('stores the new order, which then wins over start time everywhere activities are listed', async () => {
    const a = await create('Alpha', '09:00');
    const b = await create('Bravo', '10:00');
    const c = await create('Charlie', '11:00');
    const res = await reorder({ tripId, date: DAY, expectedIds: [a, b, c], orderedIds: [c, a, b] }).expect(200);
    expect(res.body.order).toEqual([c, a, b]);

    const stored = await listDay(DAY);
    const byId = new Map(stored.map((x) => [x.id, x.dayPosition]));
    expect([byId.get(c), byId.get(a), byId.get(b)]).toEqual([0, 1, 2]);
  });

  it('persists pins with an expected-pin check and refuses invalid or stale pins atomically', async () => {
    const date = futureDateString();
    const a = await create('Pinned stop', '09:00', date), b = await create('Flexible stop', '10:00', date);
    const body = { tripId, date, expectedIds: [a, b], orderedIds: [a, b], pinnedIds: [a], expectedPinnedIds: [] };
    await reorder(body).expect(200);
    expect((await listDay(date)).find(row => row.id === a).dayOrderPinned).toBe(true);
    await reorder({ ...body, orderedIds: [b, a] }).expect(409);
    await reorder({ ...body, pinnedIds: ['outside-day'], expectedPinnedIds: [a] }).expect(409);
    await reorder({ ...body, pinnedIds: undefined }).expect(400);
    await reorder({ ...body, pinnedIds: [], expectedPinnedIds: [a] }).expect(200);
    expect((await listDay(date)).find(row => row.id === a).dayOrderPinned).toBe(false);
  });

  it('moves an activity to another day on its own, keeping who shares its cost', async () => {
    const auth = { Authorization: `Bearer ${token}` };
    const trips = (await request(app).get('/api/trips').set(auth).expect(200)).body as any[];
    const groupId = trips.find((trip) => trip.id === tripId).groupId ?? trips.find((trip) => trip.id === tripId).group_id;
    await request(app).post(`/api/groups/${groupId}/members`).set(auth).send({ guestName: 'Not Going' }).expect(201);
    const members = (await request(app).get(`/api/groups/${groupId}/members`).set(auth).expect(200)).body as any[];
    expect(members.length).toBeGreaterThan(1);
    const going = String(members.find((member) => member.guestName !== 'Not Going' && member.guest_name !== 'Not Going').id);
    const created = await request(app).post('/api/activities').set(auth)
      .send({ tripId, date: DAY, name: 'Shared stop', startLocation: 'Pier', startTime: '15:00', duration: '1h', cost: '40', paidBy: [going], travelerIds: [going] }).expect(201);
    const expense = async () => ((await request(app).get(`/api/expenses?tripId=${tripId}`).set(auth).expect(200)).body as any[])
      .find((item) => (item.sourceId ?? item.source_id) === created.body.id);
    expect((await expense()).forIds).toEqual([going]);

    const moved = await request(app).patch(`/api/activities/${created.body.id}`).set(auth).send({ date: OTHER_DAY }).expect(200);
    expect(moved.body).toMatchObject({ date: OTHER_DAY, name: 'Shared stop', startTime: '15:00', travelerIds: [going] });
    const after = await expense();
    expect(after.forIds).toEqual([going]);
    expect(String(after.expenseDate ?? after.expense_date).slice(0, 10)).toBe(OTHER_DAY);
    await request(app).delete(`/api/activities/${created.body.id}`).set(auth).expect(204);
  });

  it('rejects a stale expected order with 409 and the current order, writing nothing', async () => {
    const x = await create('X-ray', '09:00', OTHER_DAY);
    const y = await create('Yankee', '10:00', OTHER_DAY);
    await reorder({ tripId, date: OTHER_DAY, expectedIds: [x, y], orderedIds: [y, x] }).expect(200);

    // A second client still thinks the day is [x, y].
    const stale = await reorder({ tripId, date: OTHER_DAY, expectedIds: [x, y], orderedIds: [x, y] }).expect(409);
    expect(stale.body.code).toBe('DAY_ORDER_STALE');
    expect(stale.body.currentOrder).toEqual([y, x]);
    const after = await listDay(OTHER_DAY);
    expect(after.find((r) => r.id === y)?.dayPosition).toBe(0);
  });

  it('rejects an order that adds, drops or repeats an activity', async () => {
    const day = futureDateStringPlusDays(3);
    const p = await create('Papa', '09:00', day);
    const q = await create('Quebec', '10:00', day);
    const dropped = await reorder({ tripId, date: day, expectedIds: [p, q], orderedIds: [p] }).expect(409);
    expect(dropped.body.code).toBe('DAY_ORDER_MISMATCH');
    await reorder({ tripId, date: day, expectedIds: [p, q], orderedIds: [p, p] }).expect(409);
    await reorder({ tripId, date: day, expectedIds: [p, q], orderedIds: [p, '00000000-0000-0000-0000-000000000000'] }).expect(409);
    const unchanged = await listDay(day);
    expect(unchanged.every((r) => r.dayPosition == null)).toBe(true);
  });

  it('only touches the requested day and the requested trip', async () => {
    const day = futureDateStringPlusDays(4);
    const m = await create('Mike', '09:00', day);
    const n = await create('November', '10:00', day);
    const otherDayId = await create('Oscar', '09:00', futureDateString());
    const otherTripActivity = await create('Papa-other-trip', '09:00', day, () => otherTripId);
    await reorder({ tripId, date: day, expectedIds: [m, n], orderedIds: [n, m] }).expect(200);

    expect((await listDay(futureDateString())).find((r) => r.id === otherDayId)?.dayPosition ?? null).toBeNull();
    const otherTrip = ((await request(app).get(`/api/activities?tripId=${otherTripId}`).set('Authorization', `Bearer ${token}`).expect(200)).body as any[]);
    expect(otherTrip.find((r) => r.id === otherTripActivity)?.dayPosition ?? null).toBeNull();
  });

  it('clears a stop\'s position when it is moved to a different day', async () => {
    const day = futureDateStringPlusDays(1);
    const moving = await create('Zulu', '08:00', day);
    const anchor = await create('Zebra', '08:30', day);
    const current = orderDayActivities(await listDay(day)).map((r) => r.id);
    await reorder({ tripId, date: day, expectedIds: current, orderedIds: [...current], pinnedIds: [moving], expectedPinnedIds: [] }).expect(200);
    await request(app).put(`/api/activities/${moving}`).set('Authorization', `Bearer ${token}`).send({ date: futureDateStringPlusDays(3) }).expect(200);
    const moved = (await listDay(futureDateStringPlusDays(3))).find((r) => r.id === moving);
    expect(moved?.dayPosition ?? null).toBeNull();
    expect(moved?.dayOrderPinned).toBe(false);
    expect((await listDay(day)).some((r) => r.id === anchor)).toBe(true);
  });

  it('refuses people outside the trip', async () => {
    const day = futureDateStringPlusDays(1);
    const ids = (await listDay(day)).map((r) => r.id);
    await reorder({ tripId, date: day, expectedIds: ids, orderedIds: [...ids].reverse() }, outsiderToken).expect(403);
  });

  it('validates the request shape', async () => {
    await reorder({ tripId: 'not-a-uuid', date: DAY, expectedIds: [], orderedIds: [] }).expect(400);
    await reorder({ tripId, date: 'May 2', expectedIds: [], orderedIds: [] }).expect(400);
    await reorder({ tripId, date: DAY }).expect(400);
  });

  it('gates optimization independently from manual reordering', async () => {
    await db.setFeatureFlag('planning_optimize_order', false, null);
    clearFeatureFlagCacheForTesting();
    let caps = await request(app).get(`/api/trips/${tripId}/planning-capabilities`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(caps.body.dayOrder).toBe(true);
    expect(caps.body.optimizeOrder).toBe(false);
    await db.setFeatureFlag('planning_optimize_order', true, null);
    clearFeatureFlagCacheForTesting();
    caps = await request(app).get(`/api/trips/${tripId}/planning-capabilities`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(caps.body.optimizeOrder).toBe(true);
    await db.setFeatureFlag('planning_optimize_order', false, null);
    clearFeatureFlagCacheForTesting();
  });

  it('is unavailable while the rollout flag is off, and is reported by planning-capabilities', async () => {
    let caps = await request(app).get(`/api/trips/${tripId}/planning-capabilities`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(caps.body.dayOrder).toBe(true);

    await db.setFeatureFlag('planning_day_order', false, null);
    clearFeatureFlagCacheForTesting();
    const off = await reorder({ tripId, date: DAY, expectedIds: [], orderedIds: [] }).expect(404);
    expect(off.body.code).toBe('FEATURE_DISABLED');
    caps = await request(app).get(`/api/trips/${tripId}/planning-capabilities`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(caps.body.dayOrder).toBe(false);

    await db.setFeatureFlag('planning_day_order', true, null);
    clearFeatureFlagCacheForTesting();
  });
});
