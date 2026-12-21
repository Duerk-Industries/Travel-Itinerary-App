import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import * as ingestion from '../src/ingestion/shared/repository';
import * as images from '../src/image-service';
import { makeAdminUser, registerAndLoginWebUser } from './helpers';
import { followTripAs, isFirebase, firestore } from './providerRows';
import { processPendingErasureJobs, subjectHash } from '../src/services/privacyRightsService';
import { followerPlanningResponse } from '../src/services/followerPlanningService';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';

const api = (token: string) => ({ Authorization: `Bearer ${token}` });
const person = (label: string) => ({ email: `privacy-fix-${label}-${randomUUID()}@example.com`, firstName: 'Privacy', lastName: label, password: 'SecretPass123!' });

describe('privacy remediation boundaries (database adapter parity)', () => {
  let owner: { userId: string; token: string };
  let follower: { userId: string; token: string };
  let outsider: { userId: string; token: string };
  let tripId: string;
  beforeAll(async () => {
    await db.initDb();
    jest.spyOn(images, 'getGooglePlaceImage').mockResolvedValue(null);
    owner = await makeAdminUser(person('owner'));
    follower = await makeAdminUser(person('follower'));
    outsider = await makeAdminUser(person('outsider'));
    const groupId = (await request(app).get('/api/groups').set(api(owner.token)).expect(200)).body[0].id;
    const memberId = (await request(app).get(`/api/groups/${groupId}/members`).set(api(owner.token)).expect(200)).body[0].id;
    tripId = (await request(app).post('/api/trips').set(api(owner.token)).send({ name: 'Privacy fixture', groupId }).expect(201)).body.id;
    const common = { tripId, status: 'Booked', cost: 123, paidBy: [memberId], travelerIds: [memberId], notes: 'PRIVATE-NOTES', reference: 'PRIVATE-REFERENCE' };
    await request(app).post('/api/transfers').set(api(owner.token)).send({ ...common, passengerIds: [memberId], departureDate: '2099-07-10', departureTime: '09:00', arrivalTime: '11:00', carrier: 'TestAir', flightNumber: 'TA123', bookingReference: 'PRIVATE-REFERENCE' }).expect(201);
    await request(app).post('/api/lodgings').set(api(owner.token)).send({ ...common, name: 'Fixture Hotel', checkInDate: '2099-07-10', checkOutDate: '2099-07-11', totalCost: 123, costPerNight: 123, address: 'Paris' }).expect(201);
    await request(app).post('/api/activities').set(api(owner.token)).send({ ...common, name: 'Fixture Museum', date: '2099-07-10', activityType: 'Tour', startLocation: 'Paris', startTime: '12:00', duration: '1 hour', bookedOn: '2099-01-01' }).expect(201);
    await request(app).post('/api/car-rentals').set(api(owner.token)).send({ ...common, vendor: 'Fixture Rental', pickupLocation: 'Paris', pickupDate: '2099-07-10', dropoffLocation: 'Paris', dropoffDate: '2099-07-11', model: 'Car', prepaid: 'Yes' }).expect(201);
    await followTripAs(tripId, follower.userId);
  });
  afterAll(async () => { jest.restoreAllMocks(); await db.closePool(); });

  it.each(['transfers', 'flights', 'lodgings', 'activities', 'car-rentals'])('protects scoped and unscoped %s views while preserving traveler access', async endpoint => {
    for (const suffix of [`?tripId=${tripId}`, '']) {
      const full = (await request(app).get(`/api/${endpoint}${suffix}`).set(api(owner.token)).expect(200)).body;
      expect(full).toHaveLength(1);
      expect(JSON.stringify(full)).toContain(endpoint === 'lodgings' ? 'PRIVATE-NOTES' : 'PRIVATE-REFERENCE');
      const safe = (await request(app).get(`/api/${endpoint}${suffix}`).set(api(follower.token)).expect(200)).body;
      expect(safe).toHaveLength(1);
      expect(safe[0].id).toBe(full[0].id);
      expect(safe[0].status).toBe('Booked');
      expect(JSON.stringify(safe)).not.toMatch(/PRIVATE-|bookingReference|passenger|paid[Bb]y|paid_by|traveler|userId|user_id|cost|Cost|reference|notes/);
      const denied = (await request(app).get(`/api/${endpoint}${suffix}`).set(api(outsider.token)).expect(200)).body;
      expect(denied).toEqual([]);
    }
  });

  it('excludes unknown and nested booking fields by default and rechecks access', async () => {
    const row = { id: 'fixture', tripId, status: 'Booked', name: 'Museum', futurePrivateField: 'SECRET', image: { url: 'https://example.com/image', bookingReference: 'SECRET' } };
    expect(await followerPlanningResponse(follower.userId, 'activity', [row])).toEqual([{ privateFieldsHidden: true, id: 'fixture', tripId, status: 'Booked', name: 'Museum', image: { url: 'https://example.com/image' } }]);
    expect(await followerPlanningResponse(outsider.userId, 'activity', [row])).toEqual([]);
    expect(await followerPlanningResponse(owner.userId, 'activity', [row])).toEqual([row]);
  });

  it('prevents HTTP caching of private content, auth errors and planning bundles', async () => {
    const previous = process.env.TRIP_BUNDLE_VERSIONING;
    process.env.TRIP_BUNDLE_VERSIONING = '1';
    await db.setFeatureFlag('trip_bundle', true, null);
    clearFeatureFlagCacheForTesting();
    try {
    for (const path of ['/api/account', '/api/trips', `/api/trips/${tripId}/bundle`, `/api/transfers?tripId=${tripId}`]) {
      const result = await request(app).get(path).set(api(owner.token));
      expect(result.status).toBe(200);
      expect(result.header['cache-control']).toContain('no-store');
      expect(result.header.vary).toContain('Authorization');
    }
    const denied = await request(app).get('/api/account').expect(401);
    expect(denied.header['cache-control']).toContain('no-store');
    const invalid = await request(app).post('/api/web-auth/login').send({}).expect(400);
    expect(invalid.header['cache-control']).toContain('no-store');
    } finally {
      if (previous === undefined) delete process.env.TRIP_BUNDLE_VERSIONING;
      else process.env.TRIP_BUNDLE_VERSIONING = previous;
    }
  });

  it('projects each trip independently in a mixed member/follower list', async () => {
    const groupId = (await request(app).get('/api/groups').set(api(follower.token)).expect(200)).body[0].id;
    const memberId = (await request(app).get(`/api/groups/${groupId}/members`).set(api(follower.token)).expect(200)).body[0].id;
    const ownTrip = (await request(app).post('/api/trips').set(api(follower.token)).send({ name: 'Own trip', groupId }).expect(201)).body.id;
    await request(app).post('/api/transfers').set(api(follower.token)).send({ tripId: ownTrip, passengerIds: [memberId], departureDate: '2099-07-10', departureTime: '09:00', arrivalTime: '11:00', carrier: 'TestAir', flightNumber: 'TA123', bookingReference: 'OWN-REFERENCE', cost: 42, paidBy: [memberId] }).expect(201);
    const rows: Array<{ tripId: string; bookingReference?: string; cost?: number }> = (await request(app).get('/api/transfers').set(api(follower.token)).expect(200)).body;
    expect(rows.find(row => row.tripId === ownTrip)).toMatchObject({ bookingReference: 'OWN-REFERENCE', cost: 42 });
    const followed = rows.find(row => row.tripId === tripId)!;
    expect(followed).toBeDefined();
    expect(followed).not.toHaveProperty('bookingReference');
    expect(followed).not.toHaveProperty('cost');
  });

  it('keeps an account when its durable erasure job cannot be saved', async () => {
    const user = await registerAndLoginWebUser(person('persist-failure'));
    const failure = jest.spyOn(db, 'saveErasureJob').mockRejectedValueOnce(new Error('Synthetic storage outage'));
    await request(app).delete('/api/account').set(api(user.token)).expect(500);
    failure.mockRestore();
    expect(await db.getUserById(user.userId)).not.toBeNull();
    await request(app).get('/api/trips').set(api(user.token)).expect(200);
  });

  it('retains failed ingestion cleanup for recovery after identity deletion', async () => {
    const user = await registerAndLoginWebUser(person('cleanup-recovery'));
    const failure = jest.spyOn(ingestion, 'deleteUserIngestionData').mockRejectedValueOnce(new Error('Synthetic ingestion outage'));
    const result = await request(app).delete('/api/account').set(api(user.token)).expect(202);
    expect(result.body.status).toBe('cleanup_pending');
    const job = await db.getErasureJob(result.body.erasureJobId);
    expect(job).toMatchObject({ status: 'failed', userId: user.userId, steps: { ingestion_data: { status: 'failed' } } });
    expect(await db.getUserById(user.userId)).toBeNull();
    failure.mockRestore();
    await processPendingErasureJobs();
    expect(await db.getErasureJob(job!.id)).toMatchObject({ status: 'completed', userId: null, steps: { ingestion_data: { status: 'done' } } });
  });

  it('selects oldest eligible cleanup work before limiting and lets admins resume exhausted jobs', async () => {
    const oldestId = randomUUID();
    for (let index = 0; index <= 101; index += 1) {
      await db.saveErasureJob({ id: index === 0 ? oldestId : randomUUID(), userId: owner.userId, subjectHash: subjectHash(owner.userId), scope: 'analytics', status: 'failed', steps: {}, attempts: index < 2 ? 1 : 5, lastError: 'Synthetic failure', requestedBy: 'system', requestedAt: new Date(Date.UTC(2090, 0, 1, 0, 0, index)).toISOString(), dueAt: '2090-02-01T00:00:00.000Z', completedAt: null });
    }
    expect((await db.listErasureJobs({ status: 'failed', maxAttemptsExclusive: 5, oldestFirst: true, limit: 1 }))[0].id).toBe(oldestId);
    expect((await processPendingErasureJobs()).retried).toBe(2);
    expect(await db.getErasureJob(oldestId)).toMatchObject({ status: 'completed', attempts: 2 });
    const exhausted = (await db.listErasureJobs({ status: 'failed', minAttempts: 5, limit: 1 }))[0];
    const attention = await request(app).get('/api/admin/privacy/erasure-jobs?needsAttention=true').set(api(owner.token)).expect(200);
    expect(attention.body.jobs).toHaveLength(100);
    expect(attention.body.jobs.every((entry: { needsAttention: boolean; userId?: string }) => entry.needsAttention && !entry.userId)).toBe(true);
    await request(app).post(`/api/admin/privacy/erasure-jobs/${exhausted.id}/retry`).set(api(owner.token)).send({}).expect(400);
    const normal = await registerAndLoginWebUser(person('normal'));
    await request(app).post(`/api/admin/privacy/erasure-jobs/${exhausted.id}/retry`).set(api(normal.token)).send({ reason: 'Recovered storage' }).expect(403);
    await request(app).post(`/api/admin/privacy/erasure-jobs/${exhausted.id}/retry`).set(api(owner.token)).send({ reason: 'Recovered storage' }).expect(200);
    expect(await db.getErasureJob(exhausted.id)).toMatchObject({ status: 'completed', userId: null });
    await request(app).post(`/api/admin/privacy/erasure-jobs/${exhausted.id}/retry`).set(api(owner.token)).send({ reason: 'Do not rerun completed work' }).expect(409);
    expect((await db.listAuditLog({ action: 'PRIVACY_ERASURE_REQUESTED' })).entries.some(entry => entry.reason === 'Recovered storage')).toBe(true);
  });

  it('paginates Firebase ingestion cleanup beyond one write batch', async () => {
    if (!isFirebase()) return;
    const userId = randomUUID();
    for (let offset = 0; offset < 501; offset += 200) {
      const batch = firestore().batch();
      for (let i = offset; i < Math.min(offset + 200, 501); i += 1) batch.set(firestore().collection('ingested_documents').doc(`${userId}-${i}`), { userId });
      await batch.commit();
    }
    await ingestion.deleteUserIngestionData(userId);
    expect((await firestore().collection('ingested_documents').where('userId', '==', userId).get()).empty).toBe(true);
  });

  it('propagates Firebase collection read failures so cleanup can be retried', async () => {
    if (!isFirebase()) return;
    const userId = randomUUID();
    await firestore().collection('ingested_documents').doc(userId).set({ userId });
    const target = firestore().collection('ingested_documents').where('userId', '==', userId).limit(200);
    const prototype = Object.getPrototypeOf(target) as FirebaseFirestore.Query;
    const original = prototype.get;
    const spy = jest.spyOn(prototype, 'get').mockImplementation(function (this: FirebaseFirestore.Query) {
      if (this.isEqual(target)) return Promise.reject(new Error('Synthetic collection read outage'));
      return original.call(this);
    });
    try { await expect(ingestion.deleteUserIngestionData(userId)).rejects.toThrow('Synthetic collection read outage'); }
    finally { spy.mockRestore(); }
    await ingestion.deleteUserIngestionData(userId);
    expect((await firestore().collection('ingested_documents').doc(userId).get()).exists).toBe(false);
  });
});
