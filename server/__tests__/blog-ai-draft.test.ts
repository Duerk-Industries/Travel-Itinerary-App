// AI Draft for the trip blog (docs/implementation_plans/ai-draft-trip-blog-plan.md). Runs on pg-mem and on
// Firestore (npm run test:firestore). The AI and Wikipedia are always replaced; nothing here calls out.
import request from 'supertest';
import axios from 'axios';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import * as apiLimits from '../src/config/apiLimits';
import { registerAiProviderForTesting } from '../src/ai/registry/aiProviderRegistry';
import type { AiChatRequest } from '../src/ai/types/aiChat';
import { blogMediaRepository, blogRepository } from '../src/blog/repository';
import { changeDraft, changeRun, getDraft, getPhotoLocations, getRun } from '../src/blog/aiDraftStore';
import { AI_DRAFT_NOTICE_VERSION } from '../src/blog/aiDraftTypes';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { clearNearbyArticleCacheForTesting } from '../src/services/blogAiDraftPlaces';
import { setDraftPictureLoaderForTesting } from '../src/services/blogAiDraftDay';
import { eraseAiDraftPerson, pruneAiDrafts, takeNextDay } from '../src/services/blogAiDraftService';
import { processAiDraftRun } from '../src/services/blogAiDraftWorker';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { registerAndLoginWebUser, seedTiersForTest } from './helpers';
import { addTripMember, followTripAs } from './providerRows';

jest.mock('../src/services/blogStorageClient', () => ({
  ...jest.requireActual('../src/services/blogStorageClient'), createBlogUploadUrl: async () => null, createBlogReadUrl: async () => null, objectExists: async () => false,
}));

type Person = { token: string; userId: string };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const D = [day(-9), day(-8), day(-7), day(-6), day(-5)];
const HOTEL = 'Pensao Azul', LANDMARK = { lat: 38.6916, lng: -9.216 };
const goodBody = 'We spent the day walking by the water and took our time along the wide stone path. The photos show pale walls, open sky and long shadows, and we stopped often to look at the details.';
const reply = (over: Record<string, unknown> = {}) => JSON.stringify({ headline: 'A day by the water', body: goodBody, stops: [], ...over });

describe('AI Draft', () => {
  let owner: Person, mate: Person, follower: Person, stranger: Person;
  let tripId = '';
  let answer: (req: AiChatRequest) => string | Promise<string>;
  let requests: AiChatRequest[] = [];
  let geo: jest.SpyInstance;
  let limits: Record<string, number> = {};
  // Creating trips and stays looks for pictures too; only place lookups count here.
  const lookups = () => geo.mock.calls.filter(([address]) => String(address).includes('wikipedia'));
  const auth = (person: Person) => ({ Authorization: `Bearer ${person.token}` });
  const url = (path = '') => `/api/trips/${tripId}/blog/ai-drafts${path}`;
  const person = async (firstName: string): Promise<Person> => registerAndLoginWebUser({ firstName, lastName: 'Quennell', email: `ai-${randomUUID()}@example.com`, password: 'secret123' });
  const allow = (who: Person, more: Record<string, unknown> = {}) => request(app).put('/api/account/blog-ai-draft').set(auth(who))
    .send({ allowed: true, noticeVersion: AI_DRAFT_NOTICE_VERSION, useSavedLocations: true, keepLocations: true, lookupPlaces: true, ...more }).expect(200);
  const photo = async (who: Person, date: string, more: Record<string, unknown> = {}): Promise<string> => {
    const { asset } = await blogMediaRepository().initUpload(who.userId, { tripId, dayDate: date, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, idempotencyKey: randomUUID(), audience: 'travelers', capturedAt: `${date}T10:00:00`, ...more } as any);
    await blogMediaRepository().completeUpload(who.userId, asset.id, 1024);
    return asset.id;
  };
  const activity = (date: string, name: string, status: string, more: Record<string, unknown> = {}) => request(app).post('/api/activities').set(auth(owner))
    .send({ tripId, date, name, activityType: 'Other', status, notes: 'Secret planner note', paidBy: [], travelerIds: [], ...more }).expect(201);
  const press = (who = owner) => request(app).post(url('/runs')).set(auth(who));
  const pressAndFinish = async (who = owner) => { const res = await press(who); await processAiDraftRun(tripId); return res; };
  const overview = async (who = owner) => (await request(app).get(url()).set(auth(who)).expect(200)).body;
  const draftOf = async (date: string, who = owner) => (await overview(who)).drafts.find((item: any) => item.date === date);
  const states = async () => Object.fromEntries((await overview()).drafts.map((item: any) => [item.date, item.state]));
  const entries = async (date: string) => ((await request(app).get(`/api/trips/${tripId}/blog?date=${date}`).set(auth(owner)).expect(200)).body.days.find((item: any) => item.localDate === date)?.items ?? [])
    .filter((item: any) => item.sourceType === 'ai_draft');
  const lastText = () => JSON.stringify(requests[requests.length - 1].messages.map((message) => (typeof message.content === 'string' ? message.content : message.content.filter((part) => part.type === 'text'))));

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    // One trip per test is more than the free plan allows.
    await db.upsertTierLimit((await db.getTierByKey('free'))!.id, 'max_active_trips', -1);
    for (const flag of ['trip_blog', 'trip_blog_ai_drafts', 'user_blocking', 'trip_blog_photo_uploads']) await db.setFeatureFlag(flag, true, null);
    process.env.ANTHROPIC_API_KEY = 'test-key-never-used';
    delete process.env.AI_BLOG_DRAFT_PROVIDER; delete process.env.AI_BLOG_DRAFT_MODEL;
    registerAiProviderForTesting({ id: 'anthropic', supportedModels: ['claude-haiku-5-5'], chatCompletion: async (req) => {
      requests.push(req);
      return { id: randomUUID(), choices: [{ message: { content: await answer(req) } }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } };
    } });
    setDraftPictureLoaderForTesting(async () => ({ data: 'cGljdHVyZQ==', mediaType: 'image/jpeg', width: 768, height: 576 }));
    [owner, mate, follower, stranger] = [await person('Ottoline'), await person('Marguerite'), await person('Fenella'), await person('Sybilla')];
  });
  afterAll(() => setDraftPictureLoaderForTesting(null));

  beforeEach(async () => {
    clearFeatureFlagCacheForTesting(); clearUserBlockCacheForTesting(); clearNearbyArticleCacheForTesting();
    requests = [];
    const real = apiLimits.getApiCacheSetting;
    limits = { draftsPerDayPerUser: 1000, draftsPerMonthPerUser: 1000 };
    jest.spyOn(apiLimits, 'getApiCacheSetting').mockImplementation((group, key) => (group === 'blogAiDraft' && key in limits ? limits[key] : real(group, key)));
    answer = () => reply();
    geo = jest.spyOn(axios, 'get').mockImplementation(async (address: string) => {
      if (!String(address).includes('wikipedia')) throw new Error('unexpected request');
      return { data: { query: { pages: { 1: { index: 1, title: 'Belém Tower', extract: 'Belém Tower is a 16th-century fortification in Lisbon. It served as a ceremonial gateway.', fullurl: 'https://en.wikipedia.org/wiki/Bel%C3%A9m_Tower', coordinates: [{ lat: LANDMARK.lat, lon: LANDMARK.lng }] } } } } } as any;
    });
    const trip = await request(app).post('/api/trips/wizard').set(auth(owner)).send({ name: `Draft trip ${randomUUID().slice(0, 6)}`, startDate: D[0], endDate: day(4), participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
    await db.setTripTimezone(tripId, 'UTC');
    await request(app).get(`/api/trips/${tripId}/blog`).set(auth(owner)).expect(200);
    await addTripMember(tripId, mate.userId);
    await allow(owner); await allow(mate);
  });
  afterEach(async () => { geo.mockRestore(); jest.restoreAllMocks(); await db.deleteUserBlock(owner.userId, mate.userId); });

  it('is off without the flag, and closed to followers, strangers and signed-out visitors', async () => {
    await followTripAs(tripId, follower.userId);
    for (const who of [follower, stranger]) {
      await request(app).get(url()).set(auth(who)).expect(403);
      await press(who).expect(403);
      await request(app).post(url(`/${D[0]}/post`)).set(auth(who)).send({ version: 1 }).expect(403);
      await request(app).delete(url(`/${D[0]}`)).set(auth(who)).expect(403);
    }
    await request(app).get(url()).expect(401);
    await db.setFeatureFlag('trip_blog_ai_drafts', false, null); clearFeatureFlagCacheForTesting();
    await press().expect(404);
    expect((await request(app).get(`/api/trips/${tripId}/blog/capabilities`).set(auth(owner)).expect(200)).body.features.trip_blog_ai_drafts).toBe(false);
    await db.setFeatureFlag('trip_blog_ai_drafts', true, null); clearFeatureFlagCacheForTesting();
    expect((await request(app).get(`/api/trips/${tripId}/blog/capabilities`).set(auth(owner)).expect(200)).body.features.trip_blog_ai_drafts).toBe(true);
  });

  it('asks for permission first, and says when there is nothing to draft', async () => {
    await request(app).put('/api/account/blog-ai-draft').set(auth(owner)).send({ allowed: false }).expect(200);
    expect((await press().expect(409)).body.code).toBe('CONSENT_REQUIRED');
    await request(app).put('/api/account/blog-ai-draft').set(auth(owner)).send({ allowed: true, noticeVersion: 99 }).expect(409);
    await allow(owner);
    expect((await press().expect(200)).body).toEqual({ run: null, nothingToDraft: 'NOTHING_TO_USE' });
  });

  it('drafts each eligible day once from a single press and skips the rest', async () => {
    await photo(owner, D[0]);
    await photo(mate, D[1]);
    await activity(D[2], 'Tile museum', 'Completed');
    await activity(D[3], 'Harbor cruise', 'Booked');
    await photo(owner, D[4]);
    await request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(owner)).send({ dayDate: D[4], body: '<p>My own words</p>', audience: 'travelers' }).expect(201);
    const started = await press().expect(202);
    expect(started.body.run.days.map((item: any) => [item.date, item.status])).toEqual([[D[0], 'queued'], [D[1], 'queued'], [D[2], 'queued']]);
    // A second press before any work, from someone else: the same run.
    expect((await press(mate).expect(202)).body.run.runId).toBe(started.body.run.runId);
    await processAiDraftRun(tripId);
    expect(requests).toHaveLength(3);
    const run = (await request(app).get(url(`/runs/${started.body.run.runId}`)).set(auth(owner)).expect(200)).body.run;
    expect(run.state).toBe('done');
    expect(run.days.every((item: any) => item.status === 'ready')).toBe(true);
    expect(await states()).toEqual({ [D[0]]: 'draft', [D[1]]: 'draft', [D[2]]: 'draft' });
    expect((await draftOf(D[0], mate)).headline).toBe('A day by the water');
    expect((await press().expect(200)).body.nothingToDraft).toBe('ALL_DONE');
    await photo(owner, D[3]);
    expect((await pressAndFinish()).body.run.days.map((item: any) => item.date)).toEqual([D[3]]);
    expect(requests).toHaveLength(4);
  });

  it('keeps drafts out of the blog, search and a follower\'s view until posted, then posts one entry', async () => {
    await photo(owner, D[0]);
    answer = () => reply({ headline: 'Zebrafish headline' });
    await pressAndFinish();
    await followTripAs(tripId, follower.userId);
    for (const who of [owner, follower]) expect(JSON.stringify((await request(app).get(`/api/trips/${tripId}/blog`).set(auth(who)).expect(200)).body)).not.toContain('Zebrafish');
    const { version } = await draftOf(D[0]);
    const posts = await Promise.all([owner, mate, owner].map((who) => request(app).post(url(`/${D[0]}/post`)).set(auth(who)).send({ version })));
    expect(posts.some((res) => res.status === 200)).toBe(true);
    const after = await request(app).post(url(`/${D[0]}/post`)).set(auth(mate)).send({ version }).expect(200);
    expect(after.body.alreadyPosted).toBe(true);
    const [entry, ...others] = await entries(D[0]);
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ id: after.body.itemId, audience: 'travelers', body: `<p><strong>Zebrafish headline</strong></p><p>${goodBody}</p>` });
    expect(await draftOf(D[0])).toMatchObject({ state: 'posted', headline: null, body: null });
    expect(JSON.stringify((await request(app).get(`/api/trips/${tripId}/blog`).set(auth(follower)).expect(200)).body)).not.toContain('Zebrafish');
    // Removing the entry never brings a new one back, and the day can't be drafted again by name.
    await request(app).delete(`/api/trips/${tripId}/blog/items/${entry.id}`).set(auth(owner));
    expect((await press().expect(200)).body.run).toBeNull();
    expect((await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({}).expect(409)).body.code).toBe('ALREADY_POSTED');
    expect((await request(app).post(url(`/${D[0]}/post`)).set(auth(owner)).send({ version }).expect(200)).body.alreadyPosted).toBe(true);
    expect(await entries(D[0])).toEqual([]);
  });

  it('refuses an old version, and posts nothing when the draft changed under the poster', async () => {
    await photo(owner, D[0]);
    await pressAndFinish();
    const { version } = await draftOf(D[0]);
    const edit = await request(app).patch(url(`/${D[0]}`)).set(auth(mate)).send({ version, headline: 'Mate wrote this', body: '<p>Edited</p>' }).expect(200);
    expect(edit.body.draft).toMatchObject({ version: version + 1, editedByPerson: true, state: 'draft' });
    await request(app).patch(url(`/${D[0]}`)).set(auth(owner)).send({ version, body: '<p>Old</p>' }).expect(409);
    await request(app).post(url(`/${D[0]}/post`)).set(auth(owner)).send({ version }).expect(409);
    await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({ version }).expect(409);
    await request(app).post(url(`/${D[0]}/post`)).set(auth(owner)).send({ version: version + 1, audience: 'everyone' }).expect(400);
    expect(await entries(D[0])).toEqual([]);
    await request(app).post(url(`/${D[0]}/post`)).set(auth(owner)).send({ version: version + 1, audience: 'followers' }).expect(200);
    expect((await entries(D[0]))[0]).toMatchObject({ audience: 'followers', body: '<p><strong>Mate wrote this</strong></p><p>Edited</p>' });
  });

  it('leaves a deleted or expired day alone until someone asks for it by name', async () => {
    await photo(owner, D[0]); await photo(owner, D[1]);
    await pressAndFinish();
    const { version } = await draftOf(D[0]);
    await request(app).delete(url(`/${D[0]}`)).set(auth(mate)).send({ version: version + 1 }).expect(409);
    expect((await draftOf(D[0])).version).toBe(version);
    await request(app).delete(url(`/${D[0]}`)).set(auth(mate)).send({ version }).expect(204);
    expect(await pruneAiDrafts(Date.now() + 91 * 86_400_000)).toBeGreaterThanOrEqual(1);
    expect(await states()).toEqual({ [D[0]]: 'deleted', [D[1]]: 'expired' });
    expect(await getDraft(tripId, D[1])).toMatchObject({ body: null, headline: null, photoIds: [], sources: [] });
    expect((await press().expect(200)).body.run).toBeNull();
    for (const date of [D[0], D[1]]) await request(app).post(url(`/${date}`)).set(auth(owner)).send({}).expect(202);
    await processAiDraftRun(tripId);
    expect(await states()).toEqual({ [D[0]]: 'draft', [D[1]]: 'draft' });
  });

  it('drafts a day with someone\'s own text only when asked for by name', async () => {
    await photo(owner, D[0]);
    await request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(mate)).send({ dayDate: D[0], body: '<p>Mine</p>', audience: 'travelers' }).expect(201);
    expect((await press().expect(200)).body.nothingToDraft).toBe('ALL_DONE');
    await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({}).expect(202);
    await processAiDraftRun(tripId);
    expect((await draftOf(D[0])).state).toBe('draft');
  });

  it('discards a draft when someone writes the day themselves meanwhile', async () => {
    await photo(owner, D[0]);
    answer = async () => { await blogRepository().createBlogTextItem(mate.userId, tripId, { dayDate: D[0], body: '<p>First!</p>', audience: 'travelers' }); return reply(); };
    await pressAndFinish();
    expect((await getRun(tripId))!.days[D[0]]).toMatchObject({ status: 'skipped', reason: 'HAS_TEXT' });
    expect((await draftOf(D[0])).body).toBeNull();
  });

  it('keeps the old text while redrafting, and drops the replacement if someone edits first', async () => {
    await photo(owner, D[0]);
    await pressAndFinish();
    const first = await draftOf(D[0]);
    await photo(owner, D[0]);
    expect((await draftOf(D[0])).newPhotoCount).toBe(1);
    answer = async () => {
      expect(await draftOf(D[0])).toMatchObject({ state: 'draft', isRewriting: true, headline: first.headline });
      await request(app).patch(url(`/${D[0]}`)).set(auth(mate)).send({ version: first.version, headline: 'Kept edit' }).expect(200);
      return reply({ headline: 'Too late' });
    };
    await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({ version: first.version }).expect(202);
    await processAiDraftRun(tripId);
    expect((await draftOf(D[0])).headline).toBe('Kept edit');
    // A failed redraft leaves the draft as it was.
    answer = () => { throw new Error('provider down'); };
    const { version } = await draftOf(D[0]);
    await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({ version }).expect(202);
    await processAiDraftRun(tripId);
    expect(await draftOf(D[0])).toMatchObject({ state: 'draft', headline: 'Kept edit', errorCode: 'AI_UNAVAILABLE' });
    // Three replacements, then no more.
    answer = () => reply({ headline: 'Replacement' });
    for (let count = 0; count < 3; count += 1) {
      await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({ version: (await draftOf(D[0])).version }).expect(202);
      await processAiDraftRun(tripId);
    }
    expect(await draftOf(D[0])).toMatchObject({ headline: 'Replacement', canRedraft: false, newPhotoCount: 0 });
    await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({ version: (await draftOf(D[0])).version }).expect(429);
  }, 90_000); // Six drafts, which take a while on the Firestore emulator.

  it('carries on after a worker stops, and ignores a slow worker\'s late result', async () => {
    await photo(owner, D[0]); await photo(owner, D[1]);
    await press().expect(202);
    // The server dies holding the first day.
    expect((await takeNextDay(tripId))!.localDate).toBe(D[0]);
    await processAiDraftRun(tripId);
    expect((await getRun(tripId))!.days).toMatchObject({ [D[0]]: { status: 'writing' }, [D[1]]: { status: 'ready' } });
    await changeRun(tripId, (run) => ({ ...run!, days: { ...run!.days, [D[0]]: { ...run!.days[D[0]], takenUntil: 1 } } }));
    let calls = 0;
    answer = async () => {
      calls += 1;
      // While this request is slow its hold runs out and another worker takes the day and finishes.
      if (calls === 1) {
        await changeDraft(tripId, D[0], (draft) => ({ ...draft!, state: 'draft', resumeState: 'draft', leaseToken: null, leaseUntil: 0, headline: 'Newer', body: '<p>x</p>', version: 7 }));
        return reply({ headline: 'Older' });
      }
      return reply();
    };
    await processAiDraftRun(tripId);
    expect(await draftOf(D[0])).toMatchObject({ headline: 'Newer', version: 7 });
    expect((await getRun(tripId))!.state).toBe('done');
  });

  it('gives up on a day that keeps being interrupted', async () => {
    await photo(owner, D[0]);
    await press().expect(202);
    for (let count = 0; count < 3; count += 1) {
      expect(await takeNextDay(tripId)).not.toBeNull();
      await changeRun(tripId, (run) => ({ ...run!, days: { [D[0]]: { ...run!.days[D[0]], takenUntil: 1 } } }));
    }
    expect(await takeNextDay(tripId)).toBeNull();
    expect(await getRun(tripId)).toMatchObject({ state: 'done', days: { [D[0]]: { status: 'failed', reason: 'INTERRUPTED' } } });
  });

  it('stops on request and resumes with the next press', async () => {
    for (const date of D.slice(0, 3)) await photo(owner, date);
    const { runId } = (await press().expect(202)).body.run;
    await request(app).post(url(`/runs/${runId}/stop`)).set(auth(mate)).expect(200);
    await processAiDraftRun(tripId);
    expect(requests).toHaveLength(0);
    await pressAndFinish();
    expect(Object.values(await states())).toEqual(['draft', 'draft', 'draft']);
  });

  it('uses only photos whose uploader agreed and nobody on the trip has blocked', async () => {
    await photo(owner, D[0], { caption: 'Owner caption' });
    const matePhoto = await photo(mate, D[0], { caption: 'Mate caption' });
    await request(app).put('/api/account/blog-ai-draft').set(auth(mate)).send({ allowed: false }).expect(200);
    await pressAndFinish();
    expect(lastText()).toContain('Owner caption');
    expect(lastText()).not.toContain('Mate caption');
    expect((await getDraft(tripId, D[0]))!.photoIds).not.toContain(matePhoto);
    await allow(mate);
    // Neither can see the other's photos now, so a draft both read uses neither.
    await activity(D[0], 'Tile museum', 'Completed');
    await db.createUserBlock(owner.userId, mate.userId); clearUserBlockCacheForTesting();
    await request(app).post(url(`/${D[0]}`)).set(auth(owner)).send({ version: (await draftOf(D[0])).version }).expect(202);
    await processAiDraftRun(tripId);
    expect(lastText()).toContain('Tile museum');
    expect(lastText()).not.toMatch(/Mate caption|Owner caption/);
  });

  it('turns photo locations into place names without sending coordinates or private names', async () => {
    await allow(owner);
    await photo(owner, D[0], { capturedLat: LANDMARK.lat, capturedLng: LANDMARK.lng, caption: `Ottoline Quennell outside Belém Tower, 38.6916, -9.2160, from ${HOTEL}` });
    await request(app).post('/api/lodgings').set(auth(owner)).send({ tripId, name: HOTEL, checkInDate: D[0], checkOutDate: D[1], rooms: 1, refundBy: '', totalCost: '100', costPerNight: '100', address: '9 Rua Secreta', paidBy: [] }).expect(201);
    await activity(D[0], `Breakfast at ${HOTEL}`, 'Completed');
    answer = () => reply({ body: `${goodBody} We passed Belém Tower, a fortification that once worked as a ceremonial gateway.`, stops: [{ stopId: 'stop1', sourceId: 'stop1s1', basis: 'photo' }] });
    await pressAndFinish();
    expect(lookups()).toHaveLength(1);
    expect(lookups()[0][1].params.ggscoord).toBe('38.692|-9.216');
    const sent = lastText();
    expect(sent).toContain('Belém Tower');
    for (const secret of ['38.69', '-9.21', HOTEL, 'Rua Secreta', 'Ottoline', 'Quennell', 'Secret planner note', owner.userId, tripId]) expect(sent).not.toContain(secret);
    expect(await draftOf(D[0])).toMatchObject({ state: 'draft', needsCheck: false, sources: [{ title: 'Belém Tower', url: 'https://en.wikipedia.org/wiki/Bel%C3%A9m_Tower' }] });
  });

  it('does not use location clues for a photo whose capture date disagrees with the blog day', async () => {
    // A photo goes to the day it was taken unless the traveler picks another day for it.
    await photo(owner, D[0], { useSelectedDay: true, capturedAt: `${D[1]}T10:00:00`, capturedLat: LANDMARK.lat, capturedLng: LANDMARK.lng, caption: 'Belém Tower' });
    await pressAndFinish();
    expect(lookups()).toEqual([]);
    expect(lastText()).not.toContain('Belém Tower');
    expect(await draftOf(D[0])).toMatchObject({ state: 'draft', needsCheck: true });
  });

  it('keeps an evening photo on its own wall-clock day without shifting to UTC', async () => {
    await photo(owner, D[0], { capturedAt: `${D[0]}T22:30:00`, capturedLat: LANDMARK.lat, capturedLng: LANDMARK.lng, caption: 'Belém Tower at dusk' });
    await pressAndFinish();
    expect(lookups()).toHaveLength(1);
    expect(lastText()).toContain('Belém Tower');
    expect(await draftOf(D[0])).toMatchObject({ state: 'draft', needsCheck: false });
  });

  it('neither looks up nor names a place near where the travelers slept, or without lookup permission', async () => {
    await photo(owner, D[0], { capturedLat: LANDMARK.lat, capturedLng: LANDMARK.lng, capturedAt: `${D[0]}T22:00:00` });
    await request(app).post('/api/lodgings').set(auth(owner)).send({ tripId, name: HOTEL, checkInDate: D[0], checkOutDate: D[1], rooms: 1, refundBy: '', totalCost: '100', costPerNight: '100', address: '9 Rua Secreta', paidBy: [] }).expect(201);
    await allow(mate, { lookupPlaces: false });
    await photo(mate, D[2], { capturedLat: LANDMARK.lat, capturedLng: LANDMARK.lng });
    await pressAndFinish();
    expect(Object.values(await states())).toEqual(['draft', 'draft']);
    expect(lookups()).toEqual([]);
    expect(requests.every((req) => !JSON.stringify(req.messages).includes('Belém'))).toBe(true);
    expect((await draftOf(D[0])).needsCheck).toBe(false);
  });

  it('names a landmark seen in a photo, and asks travelers to check it', async () => {
    await photo(owner, D[0]);
    answer = () => reply({ body: `${goodBody} Mount Fuji rose behind the trees.`, landmarks: [{ name: 'Mount Fuji', photo: 'photo1' }] });
    await pressAndFinish();
    expect(await draftOf(D[0])).toMatchObject({ state: 'draft', needsCheck: true, sources: [], body: expect.stringContaining('Mount Fuji') });
    expect(requests).toHaveLength(1);
  });

  it('takes out what a draft claims too much of, and marks the day failed only when nothing is left', async () => {
    await photo(owner, D[0]);
    await activity(D[0], 'Harbor cruise', 'Booked');
    await photo(owner, D[1]);
    answer = (req) => (JSON.stringify(req.messages).includes(D[0]) ? reply({ body: 'We went on the Harbor cruise.' })
      : reply({ headline: 'Pale Walls and Long Shadows', body: `${goodBody} ${goodBody} Then we visited the Colosseum.` }));
    await pressAndFinish();
    expect(await draftOf(D[1])).toMatchObject({ state: 'draft', headline: 'Pale walls and long shadows', body: `<p>${goodBody} ${goodBody}</p>` });
    requests = requests.filter((req) => JSON.stringify(req.messages).includes(D[0]));
    expect(requests).toHaveLength(2);
    expect(lastText()).toContain('was only planned');
    expect((await getRun(tripId))!.days[D[0]]).toMatchObject({ status: 'failed', reason: 'CHECKS_FAILED' });
    expect(await draftOf(D[0])).toMatchObject({ state: 'failed', body: null });
    answer = () => reply();
    await pressAndFinish();
    expect((await draftOf(D[0])).state).toBe('draft');
  });

  it('stops at a person\'s daily limit and at the monthly budget, and keeps finished drafts', async () => {
    limits = { draftsPerDayPerUser: 1 };
    const fresh = await person('Beatrix');
    await addTripMember(tripId, fresh.userId); await allow(fresh);
    await photo(owner, D[0]); await photo(owner, D[1]);
    await pressAndFinish(fresh);
    expect(Object.values((await getRun(tripId))!.days).map((item) => item.reason).sort()).toEqual(['DAILY_LIMIT', null].sort());
    expect(requests).toHaveLength(1);
    limits = { draftsPerDayPerUser: 1000, monthlyBudgetUsd: 0 };
    await pressAndFinish();
    expect(requests).toHaveLength(1);
    expect(Object.values((await getRun(tripId))!.days)).toEqual([expect.objectContaining({ status: 'limited', reason: 'BUDGET' })]);
    expect(Object.values(await states()).filter((state) => state === 'draft')).toHaveLength(1);
  });

  it('keeps a draft-only location apart from the maps, and removes it with permission, photo or account', async () => {
    const place = { capturedLat: LANDMARK.lat, capturedLng: LANDMARK.lng };
    const kept = await photo(mate, D[0], place);
    const alone = await photo(mate, D[1], place);
    await allow(owner, { keepLocations: false });
    const notKept = await photo(owner, D[2], place);
    expect([...(await getPhotoLocations([kept, alone, notKept])).keys()].sort()).toEqual([kept, alone].sort());
    const blog = await request(app).get(`/api/trips/${tripId}/blog`).set(auth(owner)).expect(200);
    expect(JSON.stringify(blog.body)).not.toContain('38.6916');
    const item = (await blogMediaRepository().listMedia(mate.userId, tripId)).find((asset) => asset.id === alone)!;
    expect(item.capturedLat ?? null).toBeNull();
    expect(await blogRepository().deleteBlogItem(mate.userId, item.blogItemId)).toBe(true);
    expect((await getPhotoLocations([alone])).size).toBe(0);
    await pressAndFinish();
    const exported = (await request(app).get('/api/account/export').set(auth(mate)).expect(200)).body.blogAiDraft;
    expect(exported.permission).toMatchObject({ noticeVersion: 1, keepLocations: true });
    expect(exported.photoLocations.filter((row: any) => row.tripId === tripId)).toEqual([{ tripId, assetId: kept, lat: LANDMARK.lat, lng: LANDMARK.lng }]);
    expect(exported.drafts.filter((row: any) => row.tripId === tripId).map((row: any) => [row.localDate, row.headline])).toEqual([[D[0], 'A day by the water']]);
    // A draft edited by someone later blocked is not handed back in the other person's export.
    const { version: v0 } = await draftOf(D[0]);
    await request(app).patch(url(`/${D[0]}`)).set(auth(owner)).send({ version: v0, headline: 'Owner edit' }).expect(200);
    await db.createUserBlock(owner.userId, mate.userId); clearUserBlockCacheForTesting();
    const blockedExport = (await request(app).get('/api/account/export').set(auth(mate)).expect(200)).body.blogAiDraft;
    expect(blockedExport.drafts.filter((row: any) => row.tripId === tripId)).toEqual([]);
    await db.deleteUserBlock(owner.userId, mate.userId); clearUserBlockCacheForTesting();
    // Withdrawing only the location choices clears drafts that used them and keeps the day marked.
    await allow(mate, { keepLocations: false, useSavedLocations: false });
    expect((await getPhotoLocations([kept])).size).toBe(0);
    expect(await states()).toEqual({ [D[0]]: 'expired', [D[2]]: 'draft' });
    await request(app).put('/api/account/blog-ai-draft').set(auth(owner)).send({ allowed: false }).expect(200);
    expect(await states()).toEqual({ [D[0]]: 'expired', [D[2]]: 'expired' });
    await allow(mate);
    const again = await photo(mate, D[3], place);
    await eraseAiDraftPerson(mate.userId);
    expect((await getPhotoLocations([again])).size).toBe(0);
  });

  it('discards a result when permission is withdrawn while it is being written', async () => {
    await photo(mate, D[0]);
    answer = async () => { await request(app).put('/api/account/blog-ai-draft').set(auth(mate)).send({ allowed: false }).expect(200); return reply(); };
    await pressAndFinish();
    expect((await getRun(tripId))!.days[D[0]]).toMatchObject({ status: 'failed', reason: 'PHOTOS_CHANGED' });
    expect((await draftOf(D[0])).body).toBeNull();
  });

  it('rechecks consent after loading images and before sending them to the model', async () => {
    await photo(mate, D[0]);
    setDraftPictureLoaderForTesting(async () => {
      await request(app).put('/api/account/blog-ai-draft').set(auth(mate)).send({ allowed: false }).expect(200);
      return { data: 'cGljdHVyZQ==', mediaType: 'image/jpeg', width: 768, height: 576 };
    });
    try {
      await pressAndFinish();
      expect(requests).toHaveLength(0);
      expect((await getRun(tripId))!.days[D[0]]).toMatchObject({ status: 'failed', reason: 'PHOTOS_CHANGED' });
    } finally {
      setDraftPictureLoaderForTesting(async () => ({ data: 'cGljdHVyZQ==', mediaType: 'image/jpeg', width: 768, height: 576 }));
    }
  });

  it('tracks a photo whose location informed the draft when its image was not loaded', async () => {
    await photo(owner, D[0]);
    const locationOnly = await photo(mate, D[0], { capturedLat: LANDMARK.lat, capturedLng: LANDMARK.lng, caption: 'Belém Tower' });
    setDraftPictureLoaderForTesting(async (_uploader, assetId) => {
      if (assetId === locationOnly) throw new Error('Unavailable picture rendition');
      return { data: 'cGljdHVyZQ==', mediaType: 'image/jpeg', width: 768, height: 576 };
    });
    try {
      await pressAndFinish();
      expect(lastText()).toContain('Belém Tower');
      expect((await getDraft(tripId,D[0]))?.usedPhotoIds).toContain(locationOnly);
      await request(app).put('/api/account/blog-ai-draft').set(auth(mate)).send({ allowed: false }).expect(200);
      expect(await draftOf(D[0])).toMatchObject({ state: 'expired', body: null });
    } finally {
      setDraftPictureLoaderForTesting(async () => ({ data: 'cGljdHVyZQ==', mediaType: 'image/jpeg', width: 768, height: 576 }));
    }
  });

  it('warns before posting a draft whose photo has gone', async () => {
    const id = await photo(owner, D[0]);
    await pressAndFinish();
    const { version } = await draftOf(D[0]);
    const item = (await blogMediaRepository().listMedia(owner.userId, tripId)).find((asset) => asset.id === id)!;
    await blogRepository().deleteBlogItem(owner.userId, item.blogItemId);
    expect((await request(app).post(url(`/${D[0]}/post`)).set(auth(owner)).send({ version }).expect(409)).body.code).toBe('PHOTOS_CHANGED');
    await request(app).post(url(`/${D[0]}/post`)).set(auth(owner)).send({ version, acceptChangedPhotos: true }).expect(200);
  });

  it('needs the worker secret for the worker address', async () => {
    process.env.INGESTION_WORKER_SHARED_SECRET = 'worker-secret-for-this-test';
    await request(app).post('/api/internal/blog/ai-drafts').send({ tripId }).expect(403);
    await photo(owner, D[0]);
    await press().expect(202);
    await request(app).post('/api/internal/blog/ai-drafts').set('X-Ingestion-Worker-Secret', 'worker-secret-for-this-test').send({}).expect(200);
    expect((await draftOf(D[0])).state).toBe('draft');
  });
});
