import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import * as apiLimits from '../src/config/apiLimits';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { clearBlogProfileCacheForTesting } from '../src/services/blogFollowService';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { addTripMember, canonicalAlias, docs, isFirebase, setDateOfBirth, sql } from './providerRows';
import { registerAndLoginWebUser, seedTiersForTest } from './helpers';

// Step 3 of docs/social-feed-and-stories-plan.md: public profiles and blog follows. Runs on pg-mem
// and on Firestore (npm run test:firestore).
type Account = { token: string; userId: string; handle: string; email: string };

describe('blog follows and public profiles', () => {
  let owner: Account, blair: Account, viewer: Account, kid: Account, unknownAge: Account;
  let publicTripId = '';
  let privateTripId = '';
  let emptyTripId = '';

  const auth = (user: Account) => ({ Authorization: `Bearer ${user.token}` });
  const person = async (firstName: string, dateOfBirth: string | null): Promise<Account> => {
    const email = `follows-${randomUUID()}@example.com`;
    const account = await registerAndLoginWebUser({ firstName, lastName: 'Rivers', email, password: 'secret123' });
    await setDateOfBirth(account.userId, dateOfBirth);
    const user = await db.getUserById(account.userId);
    return { ...account, handle: String(user?.username ?? '').toLowerCase(), email };
  };
  const createTrip = async (name: string): Promise<string> => {
    const trip = await request(app).post('/api/trips/wizard').set(auth(owner))
      .send({ name: `${name} ${randomUUID().slice(0, 6)}`, startDate: '2027-05-02', endDate: '2027-05-05', participants: [] }).expect(201);
    const id = trip.body.trip?.id ?? trip.body.id;
    await db.setTripTimezone(id, 'America/New_York');
    await request(app).get(`/api/trips/${id}/blog`).set(auth(owner)).expect(200);
    return id;
  };
  const postPublic = (tripId: string, body: string) => request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(owner))
    .send({ kindKey: 'core.text', dayDate: '2027-05-02', body, audience: 'public' }).expect(201);
  const profile = (handle: string, as?: Account) => {
    const call = request(app).get(`/api/people/${handle}`);
    return as ? call.set(auth(as)) : call;
  };
  const follow = (as: Account, handle: string) => request(app).post('/api/account/blog-follows').set(auth(as)).send({ handle });
  const following = async (as: Account): Promise<string[]> =>
    (await request(app).get('/api/account/blog-follows').set(auth(as)).expect(200)).body.following.map((row: any) => row.handle);
  const followers = async (as: Account): Promise<string[]> =>
    (await request(app).get('/api/account/blog-followers').set(auth(as)).expect(200)).body.followers.map((row: any) => row.handle);
  const setFlag = async (enabled: boolean) => { await db.setFeatureFlag('blog_following', enabled, null); clearFeatureFlagCacheForTesting(); };

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    for (const flag of ['trip_blog', 'trip_blog_public_sharing', 'user_blocking', 'content_reports']) await db.setFeatureFlag(flag, true, null);
    await setFlag(true);
    owner = await person('Alex', '1990-01-01');
    blair = await person('Blair', '1991-02-02');
    viewer = await person('Casey', '1992-03-03');
    kid = await person('Kit', '2015-06-06');
    unknownAge = await person('Uma', null);

    publicTripId = await createTrip('Public Coast');
    await addTripMember(publicTripId, blair.userId);
    await postPublic(publicTripId, 'Sunset over the harbour');
    await request(app).post(`/api/trips/${publicTripId}/blog/publication/request`).set(auth(owner)).expect(201);

    // Not public yet (no early release, trip in the future), though it has a public post.
    privateTripId = await createTrip('Private Hills');
    await postPublic(privateTripId, 'Not public yet');
    // Public, but nothing in it is public.
    emptyTripId = await createTrip('Empty Public');
    await request(app).post(`/api/trips/${emptyTripId}/blog/publication/request`).set(auth(owner)).expect(201);
  });

  beforeEach(() => { clearBlogProfileCacheForTesting(); clearUserBlockCacheForTesting(); });

  afterEach(async () => {
    for (const [a, b] of [[viewer, owner], [owner, viewer], [viewer, blair]]) {
      await db.deleteBlogFollow(a.userId, b.userId);
      await db.deleteUserBlock(a.userId, b.userId);
    }
    await setFlag(true);
  });

  it('is off without a flag row or with the flag off', async () => {
    await setFlag(false);
    await profile(owner.handle).expect(404);
    await follow(viewer, owner.handle).expect(404);
    await request(app).get('/api/account/blog-follows').set(auth(viewer)).expect(404);
    const alias = await canonicalAlias(publicTripId);
    const travelers = await request(app).get(`/public/blog/${alias!.usernameSlug}/${alias!.tripSlug}/travelers`).expect(200);
    expect(travelers.body.travelers).toEqual([]);
  });

  it('shows only public trip blogs with public posts, to everyone, without private details', async () => {
    const response = await profile(owner.handle).expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.displayName).toBe('Alex R.');
    expect(response.body.viewer).toEqual({ signedIn: false, isSelf: false, following: false });
    const alias = await canonicalAlias(publicTripId);
    expect(response.body.trips).toHaveLength(1);
    expect(response.body.trips[0]).toMatchObject({ path: `/${alias!.usernameSlug}/${alias!.tripSlug}`, postCount: 1 });
    expect(response.body.trips[0].title).toContain('Public Coast');
    const raw = JSON.stringify(response.body);
    for (const secret of [owner.email, owner.userId, publicTripId, privateTripId, 'Not public yet', 'Private Hills', 'Empty Public']) expect(raw).not.toContain(secret);

    // A joint blog is on every traveller's profile (decision 2).
    expect((await profile(blair.handle).expect(200)).body.trips.map((trip: any) => trip.path)).toEqual([`/${alias!.usernameSlug}/${alias!.tripSlug}`]);
  });

  it('removes a trip from a cached profile as soon as a traveler opts out', async () => {
    expect((await profile(owner.handle).expect(200)).body.trips).toHaveLength(1);
    await db.writeBlogPrivacyChoice(publicTripId, owner.userId, { optOut: true });
    try {
      expect((await profile(owner.handle).expect(200)).body.trips).toEqual([]);
    } finally {
      await db.writeBlogPrivacyChoice(publicTripId, owner.userId, { optOut: false });
    }
  });

  it('has no profile for people under 16 or of unknown age, and never looks people up by email', async () => {
    await profile(kid.handle).expect(404);
    await profile(unknownAge.handle).expect(404);
    await follow(viewer, kid.handle).expect(404);
    await follow(viewer, unknownAge.handle).expect(404);
    await profile(encodeURIComponent(owner.email)).expect(404);
    await follow(viewer, owner.email).expect(404);
    await profile('no-such-person-here').expect(404);
  });

  it('follows at once, lists both sides, and never gives access to the trip', async () => {
    expect((await follow(viewer, owner.handle).expect(201)).body).toEqual({ following: true, handle: owner.handle });
    await follow(viewer, owner.handle.toUpperCase()).expect(201); // repeat is harmless
    await follow(viewer, viewer.handle).expect(400);
    expect((await profile(owner.handle, viewer).expect(200)).body.viewer).toEqual({ signedIn: true, isSelf: false, following: true });
    expect((await profile(owner.handle, owner).expect(200)).body.viewer.isSelf).toBe(true);
    expect(await following(viewer)).toEqual([owner.handle]);
    expect(await followers(owner)).toEqual([viewer.handle]);

    const trip = await request(app).get(`/api/trips/${publicTripId}/blog`).set(auth(viewer));
    expect([403, 404]).toContain(trip.status);
    expect(await db.ensureUserFollowsTrip(publicTripId, viewer.userId)).toBe(false);

    await request(app).delete(`/api/account/blog-follows/${owner.handle}`).set(auth(viewer)).expect(204);
    expect(await following(viewer)).toEqual([]);
  });

  it('lets a person remove a follower', async () => {
    await follow(viewer, owner.handle).expect(201);
    await request(app).delete(`/api/account/blog-followers/${viewer.handle}`).set(auth(owner)).expect(204);
    expect(await following(viewer)).toEqual([]);
    expect(await followers(owner)).toEqual([]);
  });

  it('caps how many people one person can follow', async () => {
    const real = apiLimits.getApiCacheSetting;
    const spy = jest.spyOn(apiLimits, 'getApiCacheSetting').mockImplementation(((group: string, key: string) =>
      group === 'blogFollowing' && key === 'maxFollowingPerUser' ? 1 : real(group as any, key as any)) as any);
    try {
      await follow(viewer, owner.handle).expect(201);
      const blocked = await follow(viewer, blair.handle).expect(409);
      expect(blocked.body.code).toBe('FOLLOW_LIMIT_REACHED');
    } finally {
      spy.mockRestore();
    }
  });

  it('reports and blocks a public profile by handle without disclosing the account id', async () => {
    const report = () => request(app).post('/api/safety/reports').set(auth(viewer))
      .send({ targetKind: 'profile', targetId: owner.handle, reason: 'spam' });
    await report().expect(201, { reported: true });
    await report().expect(200, { reported: true });
    await request(app).post('/api/safety/blocks').set(auth(viewer)).send({ handle: kid.handle }).expect(404);
    await request(app).post('/api/safety/blocks').set(auth(viewer)).send({ handle: owner.handle }).expect(201, { blocked: true });
    await profile(owner.handle, viewer).expect(404);
  });

  it('removes follows on a block, and blocked people cannot follow or see each other\'s profile', async () => {
    await follow(viewer, owner.handle).expect(201);
    await request(app).post('/api/safety/blocks').set(auth(owner)).send({ userId: viewer.userId }).expect(201);
    clearUserBlockCacheForTesting();
    expect(await following(viewer)).toEqual([]);
    await follow(viewer, owner.handle).expect(404);
    await profile(owner.handle, viewer).expect(404);
    await profile(viewer.handle, owner).expect(404);
    // A public profile still opens signed out: blocking can't hide what is public.
    await profile(owner.handle).expect(200);
  });

  it('lists the travellers on a public trip blog, each with a follow state', async () => {
    const alias = await canonicalAlias(publicTripId);
    const url = `/public/blog/${alias!.usernameSlug}/${alias!.tripSlug}/travelers`;
    const signedOut = (await request(app).get(url).expect(200)).body.travelers;
    expect(signedOut.map((row: any) => row.handle).sort()).toEqual([owner.handle, blair.handle].sort());
    expect(signedOut.find((row: any) => row.handle === owner.handle)).toEqual({ handle: owner.handle, displayName: 'Alex R.', following: false, isSelf: false });
    expect(JSON.stringify(signedOut)).not.toContain(owner.userId);

    await follow(viewer, blair.handle).expect(201);
    const signedIn = (await request(app).get(url).set(auth(viewer)).expect(200)).body.travelers;
    expect(signedIn.find((row: any) => row.handle === blair.handle).following).toBe(true);
    // The private trip has no public page, so no traveller list either.
    const privateAlias = await canonicalAlias(privateTripId);
    if (privateAlias) await request(app).get(`/public/blog/${privateAlias.usernameSlug}/${privateAlias.tripSlug}/travelers`).expect(404);
  });

  it('deletes a person\'s blog follows, both ways, with their account', async () => {
    const leaving = await person('Lee', '1985-01-01');
    await follow(leaving, owner.handle).expect(201);
    await follow(viewer, leaving.handle).expect(201);
    await db.deleteUserRecord(leaving.userId);
    if (isFirebase()) {
      expect(await docs('blog_follows', [['followerUserId', leaving.userId]])).toHaveLength(0);
      expect(await docs('blog_follows', [['followedUserId', leaving.userId]])).toHaveLength(0);
    } else {
      expect((await sql('SELECT 1 FROM blog_follows WHERE follower_user_id = $1 OR followed_user_id = $1', [leaving.userId])).rows).toHaveLength(0);
    }
  });
});
