import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import { placeNameOf } from '../src/blog/placeName';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { synchronizeBlogVisibility } from '../src/services/blogVisibilityService';
import { addTripMember, docs, followTripAs, isFirebase, setDateOfBirth, sql } from './providerRows';
import { registerAndLoginWebUser } from './helpers';

// Step 6 of docs/social-feed-and-stories-plan.md: Save to my trip. Runs on pg-mem and on Firestore.
type Account = { token: string; userId: string };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('save to my trip', () => {
  let owner: Account, mate: Account, follower: Account, stranger: Account;
  let tripId = '', itineraryId = '', strangerTrip = '';
  const auth = (user: Account) => ({ Authorization: `Bearer ${user.token}` });
  const person = async (firstName: string): Promise<Account> => {
    const account = await registerAndLoginWebUser({ firstName, lastName: 'Saver', email: `save-${randomUUID()}@example.com`, password: 'secret123' });
    await setDateOfBirth(account.userId, '1990-01-01');
    return account;
  };
  const flag = async (key: string, enabled: boolean) => { await db.setFeatureFlag(key, enabled, null); clearFeatureFlagCacheForTesting(); };
  const createTrip = async (user: Account, name: string): Promise<string> => {
    const trip = await request(app).post('/api/trips/wizard').set(auth(user)).send({ name, startDate: day(-2), endDate: day(0), participants: [] }).expect(201);
    return trip.body.trip?.id ?? trip.body.id;
  };
  const addStop = async (activity: string, noteBody: string, kind = 'place'): Promise<string> =>
    (await request(app).post(`/api/itineraries/${itineraryId}/details`).set(auth(owner)).send({ day: 1, kind, activity, noteBody }).expect(201)).body.id;
  const itemFor = async (sourceId: string, user = owner): Promise<any> => {
    const blog = await request(app).get(`/api/trips/${tripId}/blog`).set(auth(user)).expect(200);
    return blog.body.days.flatMap((d: any) => d.items).find((item: any) => item.sourceId === sourceId);
  };
  const setAudience = (itemId: string, audience: string) => request(app).put(`/api/trips/${tripId}/blog/items/${itemId}/audience`).set(auth(owner)).send({ audience, audienceListIds: [] }).expect(200);
  const saveLater = (user: Account, itemId: string) => request(app).post('/api/account/saved-places').set(auth(user)).send({ itemId });
  const toTrip = (user: Account, body: Record<string, unknown>) => request(app).post('/api/account/saved-places/to-trip').set(auth(user)).send(body);
  const list = async (user: Account) => (await request(app).get('/api/account/saved-places').set(auth(user)).expect(200)).body.places as any[];
  const activities = async (user: Account, trip: string): Promise<any[]> => (await request(app).get('/api/activities').query({ tripId: trip }).set(auth(user)).expect(200)).body;

  let lighthouse: any;
  beforeAll(async () => {
    await db.initDb();
    for (const key of ['trip_blog', 'trip_blog_social_layer', 'trip_blog_public_sharing', 'user_blocking', 'blog_audience_lists', 'itinerary_item_kinds', 'save_to_trip']) await db.setFeatureFlag(key, true, null);
    clearFeatureFlagCacheForTesting();
    [owner, mate, follower, stranger] = [await person('Olive'), await person('Mats'), await person('Fern'), await person('Sid')];
    tripId = await createTrip(owner, 'Harbour Week');
    strangerTrip = await createTrip(stranger, 'My own trip');
    await addTripMember(tripId, mate.userId);
    await followTripAs(tripId, follower.userId);
    itineraryId = (await request(app).post('/api/itineraries').set(auth(owner)).send({ tripId, destination: 'Harbour', days: 3 }).expect(201)).body.id;
    // The trip's own booking for the same place, with everything that must never be copied.
    await request(app).post('/api/activities').set(auth(owner)).send({ tripId, status: 'Booked', activityType: 'Sights & Landmarks', date: day(-2), name: 'Old Lighthouse', startLocation: '1 Pier Road', startTime: '10:00', duration: '2h',
      cost: 120, bookedOn: 'SecretBookingSite', reference: 'CONF-9876', notes: 'Gate code 4411', paidBy: [], travelerIds: [] }).expect(201);
    lighthouse = await itemFor(await addStop('Old Lighthouse', 'the view is worth the climb'));
    await synchronizeBlogVisibility(tripId);
  });

  it('publishes reviewed itinerary facts and copies only approved labels from a recap', async () => {
    const create = async (user:Account, trip:string, name:string, status:string) => (await request(app)
      .post('/api/activities').set(auth(user)).send({tripId:trip,status,activityType:'Other',date:day(-2),name,
        startLocation:'Private dock',cost:45,reference:'Secret reservation',notes:'Private notes',paidBy:[],travelerIds:[]}).expect(201)).body;
    const completed = await create(owner,tripId,'Original completed name','Completed');
    const planned = await create(owner,tripId,'Future activity','Proposed');
    const copyTrip = await createTrip(stranger,'Copy of coastal recap');
    const unrelated = await create(stranger,copyTrip,'Another trip','Proposed');
    const base = '/api/trips/'+tripId+'/blog';
    const post = (journalDetails:unknown, key = randomUUID()) => request(app).post(base+'/items').set(auth(owner)).set('Idempotency-Key',key).send({
      kindKey:'core.text',dayDate:day(-2),body:'What we learned at the lighthouse',audience:'public',journalDetails,
    });
    const completedFact = {sourceId:completed.id,kind:'activity',label:'Coastal hike',tip:'Bring water',distanceKm:8,copyable:true};
    const plannedFact = {sourceId:planned.id,kind:'activity',label:'Planned return walk'};
    await post({recap:true,facts:[{...completedFact,sourceId:unrelated.id}]}).expect(404);
    await post({recap:true,facts:[{...completedFact,routeUrl:'javascript:alert(1)'}]}).expect(400);
    const mutationKey = randomUUID();
    const item = (await post({recap:true,facts:[completedFact,plannedFact]},mutationKey).expect(201)).body;
    const replay = await post({recap:true,facts:[completedFact,plannedFact]},mutationKey);
    expect({status:replay.status, itemId:replay.body.id, error:replay.body.error}).toEqual({status:201,itemId:item.id});
    const {publicPath} = (await request(app).get(base).set(auth(owner)).expect(200)).body;
    const publicItem = async () => {
      const page = await request(app).get('/public/blog'+publicPath).expect(200);
      for (const secret of [completed.id, planned.id, 'Private dock','Secret reservation','Private notes','Original completed name']) {
        expect(page.text).not.toContain(secret);
      }
      return page.body.days.flatMap((row:any) => row.items).find((row:any) => row.id === item.id);
    };
    expect(await publicItem()).toMatchObject({ journalRecap:true, journalFacts:[
      {label:'Coastal hike',status:'Completed',copyable:true},
      {label:'Planned return walk',status:'Planned',copyable:false},
    ] });
    const copy = () => request(app).post('/api/account/saved-places/copy-recap').set(auth(stranger))
      .send({tripId:copyTrip, recapItemId:item.id});
    await copy().expect(200);
    await copy().expect(200);
    const added = (await activities(stranger,copyTrip)).filter(activity=>activity.name==='Coastal hike');
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({status:'Proposed',date:'',notes:'',reference:''});
    const updated = (await request(app).patch(base+'/items/'+item.id).set(auth(owner)).send({
      version:item.version,journalDetails:{recap:true,facts:[{...plannedFact,label:'Updated walking tip'}]},
    }).expect(200)).body;
    expect((await publicItem()).journalFacts).toEqual([{kind:'activity',label:'Updated walking tip',status:'Planned',copyable:false}]);
    expect((await activities(owner,tripId)).find(activity=>activity.id===planned.id).name).toBe('Future activity');
    await request(app).delete('/api/activities/'+planned.id).set(auth(owner)).expect(res => expect([200,204]).toContain(res.status));
    expect((await publicItem()).journalFacts).toEqual([]);
    await request(app).patch(base+'/items/'+item.id).set(auth(owner)).send({
      version:updated.version,journalDetails:null,
    }).expect(200);
    expect(await publicItem()).not.toHaveProperty('journalRecap');
    await copy().expect(404);
  });

  it('marks only notes written from an itinerary place', async () => {
    expect(lighthouse.placeName).toBe('Old Lighthouse');
    expect((await itemFor(await addStop('Packing', 'bring a coat', 'note'))).placeName).toBeNull();
    const own = await request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(owner)).send({ kindKey: 'core.text', dayDate: day(-2), body: 'Just a note', audience: 'public' }).expect(201);
    await saveLater(owner, own.body.id).expect(404);
  });

  it('copies the place and nothing else into a trip, as a Proposed activity with no day', async () => {
    const mine = await createTrip(follower, 'Next year');
    const res = await toTrip(follower, { tripId: mine, itemId: lighthouse.id }).expect(201);
    expect(res.body).toMatchObject({ alreadyThere: false, message: 'Saved from a trip you follow.' });
    const [copy, ...rest] = await activities(follower, mine);
    expect(rest).toEqual([]);
    expect(copy).toMatchObject({ name: 'Old Lighthouse', status: 'Proposed', activityType: 'Sights & Landmarks', startLocation: '1 Pier Road', date: '' });
    expect(Number(copy.cost)).toBe(0);
    expect(copy.paidBy).toEqual([]);
    expect(copy.travelerIds).toEqual([]);
    expect(JSON.stringify(copy)).not.toMatch(/SecretBookingSite|CONF-9876|4411|10:00|worth the climb/);
    // A second tap does not add it again.
    expect((await toTrip(follower, { tripId: mine, itemId: lighthouse.id }).expect(200)).body).toMatchObject({ alreadyThere: true, activityId: copy.id });
    expect(await activities(follower, mine)).toHaveLength(1);
  });

  it('gives someone with no trip access only the public place', async () => {
    const saved = (await saveLater(stranger, lighthouse.id).expect(201)).body;
    // The address and category come from the trip's plans, which a public reader can't see.
    expect(saved.place).toMatchObject({ name: 'Old Lighthouse', address: '', activityType: 'Other' });
    expect(JSON.stringify(saved)).not.toContain(tripId);
    expect(JSON.stringify(await list(stranger))).not.toMatch(new RegExp(`${tripId}|${stranger.userId}|Pier Road`));
    const added = await toTrip(stranger, { tripId: strangerTrip, savedPlaceId: saved.place.id }).expect(201);
    expect((await activities(stranger, strangerTrip))[0]).toMatchObject({ id: added.body.activityId, name: 'Old Lighthouse', startLocation: 'Old Lighthouse', status: 'Proposed' });
    // The public page names the place too, but never the booking.
    const { publicPath } = (await request(app).get(`/api/trips/${tripId}/blog`).set(auth(owner)).expect(200)).body;
    const page = (await request(app).get(`/public/blog${publicPath}`).expect(200)).body;
    expect(page.days.flatMap((d: any) => d.items).find((item: any) => item.id === lighthouse.id).placeName).toBe('Old Lighthouse');
    expect((await request(app).get(`/public/blog${publicPath}/viewer`).set(auth(stranger)).expect(200)).body).toEqual({ signedIn: true, role: null, canSavePlaces: true });
  });

  it('refuses a note the person cannot see, the same way as one that does not exist', async () => {
    const hidden = await itemFor(await addStop('Family Cabin', 'we meet cousins there'));
    await setAudience(hidden.id, 'travelers');
    const missing = (await saveLater(follower, randomUUID()).expect(404)).body;
    for (const user of [follower, stranger]) expect((await saveLater(user, hidden.id).expect(404)).body).toEqual(missing);
    expect((await toTrip(stranger, { tripId: strangerTrip, itemId: hidden.id }).expect(404)).body).toEqual(missing);
    await setAudience(hidden.id, 'followers');
    await saveLater(follower, hidden.id).expect(201);
    await saveLater(stranger, hidden.id).expect(404);
    await db.createUserBlock(follower.userId, owner.userId);
    const { clearUserBlockCacheForTesting } = await import('../src/services/userBlockService');
    clearUserBlockCacheForTesting();
    await saveLater(follower, lighthouse.id).expect(404);
    await db.deleteUserBlock(follower.userId, owner.userId);
    clearUserBlockCacheForTesting();
  });

  it('never offers a name the author has taken out of the note', async () => {
    const item = await itemFor(await addStop('Secret Beach', 'nobody goes'));
    await saveLater(mate, item.id).expect(201);
    const edit = (version: number, body: string) => request(app).patch(`/api/trips/${tripId}/blog/items/${item.id}`).set(auth(owner)).send({ version, body }).expect(200);
    await edit(item.version, '<p>We loved <b>Secret Beach</b> at dusk</p>');
    expect((await itemFor(item.sourceId)).placeName).toBe('Secret Beach');
    await edit(item.version + 1, 'We loved a beach we will not name');
    expect((await itemFor(item.sourceId)).placeName).toBeNull();
    await saveLater(stranger, item.id).expect(404);
    // The copy made earlier is the saver's own and stays.
    expect((await list(mate)).map((place) => place.name)).toEqual(['Secret Beach']);
  });

  it('adds only to trips the person travels on, and reads only their own list', async () => {
    await toTrip(stranger, { tripId, itemId: lighthouse.id }).expect(403);
    await toTrip(follower, { tripId, itemId: lighthouse.id }).expect(403);
    await toTrip(stranger, { tripId: 'nope', itemId: lighthouse.id }).expect(400);
    const [place] = await list(mate);
    await toTrip(stranger, { tripId: strangerTrip, savedPlaceId: place.id }).expect(404);
    await request(app).delete(`/api/account/saved-places/${place.id}`).set(auth(stranger)).expect(204);
    expect(await list(mate)).toHaveLength(1);
    await request(app).get('/api/account/saved-places').expect(401);
  });

  it('keeps one copy of a place, pages the list, removes, and stops at the limit', async () => {
    const limits = require('../src/config/apiLimits');
    const real = limits.getApiCacheSetting;
    const spy = jest.spyOn(limits, 'getApiCacheSetting').mockImplementation((...args: unknown[]) => {
      const [group, key] = args;
      return group === 'savedPlaces' && (key === 'maxPerUser' || key === 'perPage') ? (key === 'maxPerUser' ? 2 : 1) : real(...args);
    });
    try {
      await saveLater(mate, lighthouse.id).expect(201);
      expect((await saveLater(mate, lighthouse.id).expect(200)).body).toMatchObject({ alreadySaved: true });
      const third = await itemFor(await addStop('Fish Market', 'open early'));
      expect((await saveLater(mate, third.id).expect(409)).body.code).toBe('SAVED_PLACE_LIMIT');
      const page = async (cursor?: string) => (await request(app).get('/api/account/saved-places').query(cursor ? { cursor } : {}).set(auth(mate)).expect(200)).body;
      const first = await page();
      const second = await page(first.nextCursor);
      expect([first, second].map((p) => p.places.map((place: any) => place.name))).toEqual([['Old Lighthouse'], ['Secret Beach']]);
      await request(app).delete(`/api/account/saved-places/${first.places[0].id}`).set(auth(mate)).expect(204);
      await saveLater(mate, third.id).expect(201);
      await request(app).get('/api/account/saved-places').query({ cursor: 'yesterday' }).set(auth(mate)).expect(400);
    } finally { spy.mockRestore(); }
  });

  it('is deleted with the account', async () => {
    const leaving = await person('Leo');
    await saveLater(leaving, lighthouse.id).expect(201);
    const rows = async () => (isFirebase() ? (await docs('saved_places', [['userId', leaving.userId]])).length : (await sql('SELECT id FROM saved_places WHERE user_id = $1', [leaving.userId])).rows.length);
    expect(await rows()).toBe(1);
    await db.deleteUserRecord(leaving.userId);
    expect(await rows()).toBe(0);
  });

  it('is off without its flag', async () => {
    await flag('save_to_trip', false);
    await saveLater(owner, lighthouse.id).expect(404);
    await toTrip(owner, { tripId, itemId: lighthouse.id }).expect(404);
    await request(app).get('/api/account/saved-places').set(auth(owner)).expect(404);
    expect((await request(app).get(`/api/trips/${tripId}/blog/capabilities`).set(auth(owner)).expect(200)).body.features.save_to_trip).toBe(false);
    await flag('save_to_trip', true);
  });
});

describe('placeNameOf', () => {
  it('reads the name from notes saved before it was stored', () => {
    const body = 'Museum of Art is included as a stop on your day.';
    expect(placeNameOf({ sourceType: 'itinerary_detail', body })).toBe('Museum of Art');
    expect(placeNameOf({ sourceType: 'itinerary_detail', body: 'Bring tickets' })).toBeNull();
    expect(placeNameOf({ sourceType: null, body })).toBeNull();
    expect(placeNameOf({ sourceType: 'itinerary_detail', placeName: 'Fish & Chips', body: '<p>Fish &amp; Chips by the pier</p>' })).toBe('Fish & Chips');
  });
});
