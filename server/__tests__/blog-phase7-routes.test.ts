import { randomUUID } from 'crypto';
import request from 'supertest';
import { app } from '../src/app';
import { initDb, setFeatureFlag } from '../src/db';
import { blogItemExists } from './providerRows';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { cleanupTestUsersByEmail, confirmWebUser, loginWebUser, registerWebUser } from './helpers';

describe('Phase 7 blog discovery and offline replay routes', () => {
  const user = { firstName: 'Phase', lastName: 'Seven', email: 'blog-phase7@example.com', password: 'Password123!' };
  let token = '';
  let userId = '';
  let tripId = '';
  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    await initDb();
    for (const flag of ['trip_blog', 'trip_blog_search', 'trip_blog_places', 'trip_blog_audio']) await setFeatureFlag(flag, true, null);
    clearFeatureFlagCacheForTesting();
    await registerWebUser(user); await confirmWebUser(user.email);
    const login = await loginWebUser(user); token = login.body.token; userId = login.body.user.id;
    const trip = await request(app).post('/api/trips/wizard').set(auth()).send({ name: 'Phase 7 Trip', startDate: '2027-04-01', endDate: '2027-04-03', participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
    await request(app).get(`/api/trips/${tripId}/blog`).set(auth()).expect(200);
    await request(app).post('/api/activities').set(auth())
      .send({ tripId, date: '2027-04-02', name: 'Market walk', startLocation: 'Pike Place Market', startTime: '09:00', duration: '2 hours', cost: '0', status: 'Completed' }).expect(201);
  });
  afterAll(async () => { await cleanupTestUsersByEmail([user.email]); });

  it('makes queued text replay idempotent and searchable without returning raw HTML', async () => {
    const endpoint = `/api/trips/${tripId}/blog/items`;
    const first = await request(app).post(endpoint).set(auth()).set('Idempotency-Key', 'offline-entry-1').send({ kindKey: 'core.text', dayDate: '2027-04-02', body: '<p>Rainy market morning</p>' });
    if (first.status !== 201) throw new Error(`create failed ${first.status}: ${JSON.stringify(first.body)}`);
    const replay = await request(app).post(endpoint).set(auth()).set('Idempotency-Key', 'offline-entry-1').send({ kindKey: 'core.text', dayDate: '2027-04-02', body: '<p>different retry body</p>' }).expect(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(await blogItemExists(first.body.id)).toBe(1);
    const search = await request(app).get(`/api/trips/${tripId}/blog/search?q=market`).set(auth());
    if (search.status !== 200) throw new Error(`search failed ${search.status}: ${JSON.stringify(search.body)}`);
    expect(search.body.results[0]).toEqual(expect.objectContaining({ id: first.body.id, localDate: '2027-04-02', snippet: 'Rainy market morning' }));
  });

  it('derives a bounded maps-ready places index without a geocoding call', async () => {
    const response = await request(app).get(`/api/trips/${tripId}/blog/places`).set(auth()).expect(200);
    expect(response.body.places).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Pike Place Market', firstDate: '2027-04-02', sourceTypes: ['activities'] })]));
  });

  it('rates a place with stars: Completed items take it, the rest are reported, nothing else is touched', async () => {
    await request(app).post('/api/activities').set(auth())
      .send({ tripId, date: '2027-04-03', name: 'Boat tour', startLocation: 'Elliott Bay Dock', startTime: '10:00', duration: '1 hour', cost: '0', status: 'Proposed' }).expect(201);
    const rate = (place: string, stars: unknown) => request(app).post(`/api/trips/${tripId}/blog/places/rating`).set(auth()).send({ place, stars });

    const completed = await rate('  pike   place MARKET ', 4).expect(200);
    expect(completed.body).toEqual({ matched: 1, rated: 1, notCompleted: 0, firstDate: '2027-04-02' });
    const proposed = await rate('Elliott Bay Dock', 2).expect(200);
    expect(proposed.body).toEqual({ matched: 1, rated: 0, notCompleted: 1, firstDate: '2027-04-03' });
    expect((await rate('Nowhere in particular', 1).expect(200)).body).toMatchObject({ matched: 0, rated: 0 });

    const rated = await request(app).get(`/api/activities?tripId=${tripId}`).set(auth()).expect(200);
    expect(rated.body.find((a: any) => a.name === 'Market walk')).toMatchObject({ userStars: 4, averageRating: 4 });
    expect(rated.body.find((a: any) => a.name === 'Boat tour')).toMatchObject({ userStars: null });

    const repeat = await request(app).post('/api/activities').set(auth())
      .send({ tripId, date: '2027-04-02', name: 'Market walk', startLocation: 'Pike Place Market', startTime: '17:30', duration: '1 hour', cost: '0', status: 'Completed' }).expect(201);
    const repeatedPlace = await rate('Pike Place Market', 5).expect(200);
    expect(repeatedPlace.body).toMatchObject({ matched: 2, rated: 1, notCompleted: 0 });
    const afterRepeat = await request(app).get(`/api/activities?tripId=${tripId}`).set(auth()).expect(200);
    expect(afterRepeat.body.find((activity: { id: string }) => activity.id === repeat.body.id)).toMatchObject({ userStars: null });
    expect(afterRepeat.body.find((activity: { userStars: number | null }) => activity.userStars === 5)).toMatchObject({ name: 'Market walk', ratingCount: 1 });

    await rate('', 1).expect(400);
    await rate('Pike Place Market', 0).expect(400);
    await rate('Pike Place Market', 6).expect(400);
    await rate('Pike Place Market', 3.5).expect(400);
    await rate('Pike Place Market', 'up').expect(400);
    await request(app).post(`/api/trips/${tripId}/blog/places/rating`).send({ place: 'Pike Place Market', stars: 1 }).expect(401);
  });

  it('does not create a voice note when object storage is unavailable', async () => {
    // Simulate the outage explicitly: whether real signing works depends on the machine's credentials.
    const signing = jest.spyOn(require('../src/services/blogStorageClient') as typeof import('../src/services/blogStorageClient'), 'createBlogUploadUrl').mockResolvedValue(null);
    try {
    const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set(auth()).set('Idempotency-Key', 'voice-1')
      .send({ dayDate: '2027-04-02', mediaKind: 'audio', mimeType: 'audio/m4a', byteSize: 1024, tags: ['voice-memory-unique'] }).expect(503);
    expect(init.body.error).toMatch(/storage is unavailable/i);
    await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set(auth()).set('Idempotency-Key', 'voice-too-large')
      .send({ dayDate: '2027-04-02', mediaKind: 'audio', mimeType: 'audio/m4a', byteSize: 26214401 }).expect(400);
    await request(app).post(`/api/trips/${tripId}/blog/modalities`).set(auth()).send({ dayDate: '2027-04-02', kindKey: 'media.audio', payload: {} }).expect(409);
    } finally { signing.mockRestore(); }
  });
});
