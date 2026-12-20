import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { app } from '../../src/app';
import * as db from '../../src/db';
import * as socketModule from '../../src/socket';
import { SERVER_EVENTS } from '../../src/socket/messaging';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, followTripAs } from '../providerRows';

// Plan task 1.24: the REST surface of itinerary drafts.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const FORBIDDEN_KEYS = ['baseSnapshot', 'base', 'before', 'afterHash', 'idempotencyHash', 'requestHash', 'lineage', 'steps', 'listed'];

const deepKeys = (value: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) value.forEach((v) => deepKeys(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.add(k); deepKeys(v, out); }
  return out;
};

/** A valid payload padded with a long guide to reach roughly `bytes`. */
const paddedPayload = (tripId: string, bytes: number) => {
  const base = { ...fixture.payload, tripId };
  const days = base.days.map((day: any) => ({ ...day, items: day.items.map((item: any) => ({ ...item, notes: 'n'.repeat(2000) })) }));
  const payload = { ...base, days };
  let size = Buffer.byteLength(JSON.stringify(payload));
  const extra: any[] = [];
  let i = 0;
  while (size < bytes) {
    extra.push({ ref: `pad_${i}`, kind: 'note', title: `Padding ${i}`, notes: 'x'.repeat(2000) });
    size += 2100; i += 1;
  }
  // Spread padding over the three days to stay under 40 items per day.
  extra.forEach((item, index) => payload.days[index % payload.days.length].items.push(item));
  return payload;
};

describe('itinerary draft routes', () => {
  let ownerToken: string; let memberToken: string; let followerToken: string; let tripId: string; let ownerId: string;
  const base = () => `/api/trips/${tripId}/itinerary-drafts`;
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    const stamp = Date.now();
    ({ token: ownerToken, userId: ownerId } = await makeAdminUser({ firstName: 'Ada', lastName: 'Routes', email: `routes-owner-${stamp}@example.com`, password: 'secret123' }));
    const member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Routes', email: `routes-member-${stamp}@example.com`, password: 'secret123' });
    const follower = await registerAndLoginWebUser({ firstName: 'Cy', lastName: 'Routes', email: `routes-follower-${stamp}@example.com`, password: 'secret123' });
    memberToken = member.token; followerToken = follower.token;
    const group = await request(app).post('/api/groups').set(as(ownerToken)).send({ name: 'Routes group' }).expect(201);
    const trip = await request(app).post('/api/trips').set(as(ownerToken))
      .send({ groupId: group.body.id, name: 'Paris', destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' }).expect(201);
    tripId = trip.body.id;
    await addTripMember(tripId, member.userId);
    await followTripAs(tripId, follower.userId);
    await db.setFeatureFlag('itinerary_drafts', true, null);
    clearFeatureFlagCacheForTesting();
  });

  it('is invisible when the flag is off and leaves existing endpoints alone', async () => {
    await db.setFeatureFlag('itinerary_drafts', false, null);
    clearFeatureFlagCacheForTesting();
    await request(app).get(base()).set(as(ownerToken)).expect(404);
    await request(app).get(`/api/trips/${tripId}`).set(as(ownerToken)).expect(200);
    await db.setFeatureFlag('itinerary_drafts', true, null);
    clearFeatureFlagCacheForTesting();
  });

  it('accepts a 200 KiB itinerary, rejects 330 KiB, and returns no server-only fields', async () => {
    const ok = await request(app).post(base()).set(as(ownerToken)).send({ payload: paddedPayload(tripId, 200 * 1024) });
    expect(ok.status).toBe(201);
    const view = await request(app).get(`${base()}/${ok.body.draft.id}`).set(as(ownerToken)).expect(200);
    const keys = deepKeys(view.body);
    for (const key of FORBIDDEN_KEYS) expect(keys.has(key)).toBe(false);
    expect(view.body.diff.operations.length).toBeGreaterThan(0);
    const big = await request(app).post(base()).set(as(ownerToken)).send({ payload: paddedPayload(tripId, 330 * 1024) });
    expect(big.status).toBe(413);
    await request(app).post(`${base()}/${ok.body.draft.id}/discard`).set(as(ownerToken)).expect(200);
  });

  it('lists discarded drafts in history while keeping private drafts and follower access protected', async () => {
    const created = await request(app).post(base()).set(as(ownerToken)).send({ payload: { ...fixture.payload, tripId } }).expect(201);
    const draftId = created.body.draft.id;
    await request(app).post(`${base()}/${draftId}/discard`).set(as(ownerToken)).expect(200);
    const normal = await request(app).get(base()).set(as(ownerToken)).expect(200);
    expect(normal.body.drafts.map((d: { id: string }) => d.id)).not.toContain(draftId);
    const history = await request(app).get(`${base()}?includeClosed=true`).set(as(ownerToken)).expect(200);
    expect(history.body.drafts.map((d: { id: string }) => d.id)).toContain(draftId);
    const memberHistory = await request(app).get(`${base()}?includeClosed=true`).set(as(memberToken)).expect(200);
    expect(memberHistory.body.drafts.map((d: { id: string }) => d.id)).not.toContain(draftId);
    await request(app).get(`${base()}?includeClosed=true`).set(as(followerToken)).expect(404);
  });

  it('reports schema problems with paths', async () => {
    const bad = await request(app).post(base()).set(as(ownerToken)).send({ payload: { ...fixture.payload, tripId, days: [{ date: '2027-02-30', items: [] }] } }).expect(422);
    expect(bad.body.code).toBe('INVALID_ITINERARY');
    expect(bad.body.issues.length).toBeGreaterThan(0);
  });

  it('hides a private draft from other travelers and followers until it is shared, one-way', async () => {
    const created = await request(app).post(base()).set(as(ownerToken)).send({ payload: { ...fixture.payload, tripId }, title: 'Ideas' }).expect(201);
    const draftId = created.body.draft.id;
    await request(app).get(`${base()}/${draftId}`).set(as(memberToken)).expect(404);
    await request(app).get(`${base()}/${draftId}`).set(as(followerToken)).expect(404);
    await request(app).get(base()).set(as(followerToken)).expect(404);
    expect((await request(app).get(base()).set(as(memberToken)).expect(200)).body.drafts.map((d: any) => d.id)).not.toContain(draftId);
    await request(app).post(`${base()}/${draftId}/share`).set(as(memberToken)).expect(404);
    await request(app).post(`${base()}/${draftId}/share`).set(as(ownerToken)).expect(200);
    await request(app).get(`${base()}/${draftId}`).set(as(memberToken)).expect(200);
    await request(app).get(`${base()}/${draftId}`).set(as(followerToken)).expect(404);
    expect((await request(app).post(`${base()}/${draftId}/share`).set(as(ownerToken)).expect(200)).body.draft.visibility).toBe('group');
  });

  it('applies, returns a refreshed diff, replays, undoes and takes feedback', async () => {
    const created = await request(app).post(base()).set(as(ownerToken)).send({ payload: { ...fixture.payload, tripId } }).expect(201);
    const draftId = created.body.draft.id;
    await request(app).post(`${base()}/${draftId}/share`).set(as(ownerToken)).expect(200);
    const view = await request(app).get(`${base()}/${draftId}`).set(as(memberToken)).expect(200);
    const add = view.body.diff.operations.find((op: any) => op.kind === 'add');
    const key = randomUUID();
    const applied = await request(app).post(`${base()}/${draftId}/apply`).set(as(memberToken)).send({ revision: 1, operationIds: [add.id], operationKey: key }).expect(200);
    expect(applied.body.diff.operations.map((op: any) => op.id)).not.toContain(add.id);
    const replay = await request(app).post(`${base()}/${draftId}/apply`).set(as(memberToken)).send({ revision: 1, operationIds: [add.id], operationKey: key }).expect(200);
    expect(replay.body.replayed).toBe(true);
    await request(app).post(`${base()}/${draftId}/applications/${applied.body.application.id}/undo`).set(as(memberToken)).expect(200);

    const feedback = await request(app).post(`${base()}/${draftId}/feedback`).set(as(memberToken))
      .send({ revision: 1, kind: 'answer', questionId: 'q_versailles_start', value: 'Yes, 8am is fine' }).expect(201);
    expect(feedback.body.feedback.sequence).toBe(1);
    await request(app).post(`${base()}/${draftId}/feedback`).set(as(memberToken)).send({ revision: 1, kind: 'reaction', itemRef: 'itm_louvre', value: 1 }).expect(201);
    const since = await request(app).get(`${base()}/${draftId}/feedback?sequence=1`).set(as(ownerToken)).expect(200);
    expect(since.body.feedback.map((f: any) => f.kind)).toEqual(['reaction']);
    expect(since.body.applications).toHaveLength(1);
    expect(since.body.applications[0].undoneAt).toBeTruthy();
    await request(app).get(`${base()}/${draftId}/revisions`).set(as(memberToken)).expect(200);
  });

  it('removes estimates from responses for viewers without cost tracking', async () => {
    const created = await request(app).post(base()).set(as(ownerToken)).send({ payload: { ...fixture.payload, tripId } }).expect(201);
    expect(JSON.stringify(created.body)).toContain('estimatedCost');
    await db.setFeatureFlag('cost_tracking', false, null);
    clearFeatureFlagCacheForTesting();
    try {
      const view = await request(app).get(`${base()}/${created.body.draft.id}`).set(as(ownerToken)).expect(200);
      expect(JSON.stringify(view.body)).not.toContain('estimatedCost');
    } finally {
      await db.setFeatureFlag('cost_tracking', true, null);
      clearFeatureFlagCacheForTesting();
    }
    expect(ownerId).toBeTruthy();
  });

  it('keeps estimates a viewer without cost tracking could not see when they save an edit', async () => {
    const created = await request(app).post(base()).set(as(ownerToken)).send({ payload: { ...fixture.payload, tripId } }).expect(201);
    const draftId = created.body.draft.id;
    const itemsOf = (payload: { days: Array<{ items: Array<Record<string, unknown>> }> }) => payload.days.flatMap((day) => day.items);
    const priced = itemsOf(created.body.revision.payload).find((item) => typeof item.estimatedCost === 'number')!;
    expect(priced).toBeTruthy();
    await db.setFeatureFlag('cost_tracking', false, null);
    clearFeatureFlagCacheForTesting();
    try {
      const view = await request(app).get(`${base()}/${draftId}`).set(as(ownerToken)).expect(200);
      const redacted = view.body.revision.payload;
      expect(JSON.stringify(redacted)).not.toContain('estimatedCost');
      redacted.basedOnRevision = 1;
      redacted.summary = 'Edited without seeing costs';
      await request(app).post(`${base()}/${draftId}/revisions`).set(as(ownerToken)).send({ payload: redacted }).expect(201);
    } finally {
      await db.setFeatureFlag('cost_tracking', true, null);
      clearFeatureFlagCacheForTesting();
    }
    const latest = await request(app).get(`${base()}/${draftId}`).set(as(ownerToken)).expect(200);
    expect(latest.body.revision.revision).toBe(2);
    const kept = itemsOf(latest.body.revision.payload).find((item) => item.ref === priced.ref)!;
    expect(kept.estimatedCost).toBe(priced.estimatedCost);
    expect(kept.estimatedCostCurrency).toBe(priced.estimatedCostCurrency);
  });

  it('notifies only the author room on private draft creation, never the trip room', async () => {
    const emitted: Array<{ room: string; event: string; data: unknown }> = [];
    const spy = jest.spyOn(socketModule, 'getIo').mockReturnValue({
      to: (room: string) => ({
        emit: (event: string, data: unknown) => {
          emitted.push({ room, event, data });
        },
      }),
    } as any);
    try {
      await request(app).post(base()).set(as(ownerToken)).send({ payload: { ...fixture.payload, tripId } }).expect(201);
      expect(emitted).toContainEqual({
        room: `user:${ownerId}`,
        event: SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED,
        data: { tripId },
      });
      expect(emitted.some((e) => e.room === `trip:${tripId}`)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
