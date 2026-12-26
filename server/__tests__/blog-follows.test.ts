import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import * as apiLimits from '../src/config/apiLimits';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { clearBlogProfileCacheForTesting } from '../src/services/blogFollowService';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { changeBlogPrivacy } from '../src/services/blogVisibilityService';
import { addTripMember, canonicalAlias, docs, firestore, isFirebase, setDateOfBirth, sql } from './providerRows';
import { registerAndLoginWebUser, seedTiersForTest } from './helpers';
import { notificationRepository } from '../src/services/notificationRepository';
import { clearPostAlertQueueForTesting } from '../src/services/postAlertQueue';
import { runPlanningNotifications } from '../src/services/planningNotificationScheduler';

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
    expect(response.body.viewer).toEqual({ signedIn: false, isSelf: false, following: false, postAlerts: null });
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
    expect((await follow(viewer, owner.handle).expect(201)).body).toEqual({ following: true, handle: owner.handle, postAlerts: null });
    await follow(viewer, owner.handle.toUpperCase()).expect(201); // repeat is harmless
    await follow(viewer, viewer.handle).expect(400);
    expect((await profile(owner.handle, viewer).expect(200)).body.viewer).toEqual({ signedIn: true, isSelf: false, following: true, postAlerts: null });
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

  it('lets a person block a follower who has no profile, but nobody else can find them', async () => {
    await follow(kid, owner.handle).expect(201);
    await request(app).post('/api/safety/blocks').set(auth(viewer)).send({ handle: kid.handle }).expect(404);
    await request(app).post('/api/safety/blocks').set(auth(owner)).send({ handle: kid.handle }).expect(201, { blocked: true });
    expect(await followers(owner)).toEqual([]);
    await db.deleteUserBlock(owner.userId, kid.userId);
  });

  describe('alerts', () => {
    const inbox = async (user: Account, category: string) =>
      (await notificationRepository().listNotifications(user.userId, { limit: 50 })).filter((row) => row.category === category);
    const setAlerts = (as: Account, handle: string, postAlerts: unknown) =>
      request(app).patch(`/api/account/blog-follows/${handle}`).set(auth(as)).send({ postAlerts });
    const clearWork = async () => {
      clearPostAlertQueueForTesting();
      if (isFirebase()) for (const job of await docs('notification_work')) await firestore().collection('notification_work').doc(job._id).delete();
      else await sql('DELETE FROM notification_work');
    };
    const jobs = async (): Promise<number> => isFirebase()
      ? (await docs('notification_work')).filter((job) => job.data?.postAlert).length
      : (await sql<{ data: any }>('SELECT data FROM notification_work')).rows.filter((row) => (typeof row.data === 'string' ? JSON.parse(row.data) : row.data).postAlert).length;
    const queued = async (count: number) => {
      for (let i = 0; i < 100 && await jobs() < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await jobs()).toBe(count);
    };
    // Making the queued work due now is the same as waiting for it.
    const deliver = async () => {
      if (isFirebase()) for (const job of await docs('notification_work', [['completed', false]])) await firestore().collection('notification_work').doc(job._id).update({ dueAt: 0 });
      else await sql('UPDATE notification_work SET due_at = 0 WHERE completed = false');
      await runPlanningNotifications();
    };
    const setAlertFlags = async (enabled: boolean) => {
      for (const flag of ['notifications_in_app', 'planning_notifications']) await db.setFeatureFlag(flag, enabled, null);
      clearFeatureFlagCacheForTesting();
    };
    let casey: Account, drew: Account, author: Account, tripId = '';
    const post = (audience: string) => request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(author))
      .send({ kindKey: 'core.text', dayDate: '2027-05-02', body: 'A new note', audience }).expect(201);

    beforeEach(async () => {
      await setAlertFlags(true);
      [author, casey, drew] = await Promise.all([person('Ada', '1980-01-01'), person('Cas', '1981-01-01'), person('Drew', '1982-01-01')]);
      const trip = await request(app).post('/api/trips/wizard').set(auth(author)).send({ name: 'Autumn in Japan', startDate: '2027-05-02', endDate: '2027-05-05', participants: [] }).expect(201);
      tripId = trip.body.trip?.id ?? trip.body.id;
      await request(app).get(`/api/trips/${tripId}/blog`).set(auth(author)).expect(200);
      await post('public');
      await request(app).post(`/api/trips/${tripId}/blog/publication/request`).set(auth(author)).expect(201);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await clearWork();
      await follow(casey, author.handle).expect(201);
      await follow(drew, author.handle).expect(201);
    });
    afterAll(async () => { await clearWork(); await setAlertFlags(false); });

    it('tells a person about a new follower once, even after unfollowing and following again', async () => {
      const [first, second] = await inbox(author, 'new_follower');
      expect([first.body, second.body].sort().map((body) => body.split(' now ')[0])).toEqual(['Cas R.', 'Drew R.']);
      expect(JSON.stringify([first, second])).not.toContain(casey.email);
      await request(app).delete(`/api/account/blog-follows/${author.handle}`).set(auth(casey)).expect(204);
      await follow(casey, author.handle).expect(201);
      expect(await inbox(author, 'new_follower')).toHaveLength(2);
      // Publishing the blog sends its own notice, which is unread too.
      const published = (await notificationRepository().listNotifications(author.userId, { limit: 50 })).filter((row) => row.category !== 'new_follower');
      expect(published.map((row) => row.body).join(' ')).toMatch(/Anyone can read it at/);
      expect((await request(app).get('/api/notifications').set(auth(author)).expect(200)).body.unreadCount).toBe(2 + published.length);
      expect((await request(app).get(`/api/notifications/${first.id}/open`).set(auth(author)).expect(200)).body).toEqual({ tripId: null, page: 'account-privacy' });
    });

    it('is off until chosen, and can only be set for someone you follow', async () => {
      expect((await profile(author.handle, casey).expect(200)).body.viewer.postAlerts).toBe(false);
      await setAlerts(casey, author.handle, 'yes').expect(400);
      await setAlerts(casey, author.handle, true).expect(200, { postAlerts: true });
      expect((await profile(author.handle, casey).expect(200)).body.viewer.postAlerts).toBe(true);
      expect((await request(app).get('/api/account/blog-follows').set(auth(casey)).expect(200)).body.following[0].postAlerts).toBe(true);
      await setAlerts(viewer, author.handle, true).expect(409);
      await setAlertFlags(false);
      await setAlerts(casey, author.handle, true).expect(404);
      expect((await profile(author.handle, casey).expect(200)).body.viewer.postAlerts).toBeNull();
    });

    it('sends one alert a day for public posts, only to followers who asked, and opens the public page', async () => {
      await setAlerts(casey, author.handle, true).expect(200);
      await post('travelers');
      await post('followers');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await jobs()).toBe(0);
      await post('public');
      await queued(1);
      await deliver();
      const [alert, ...others] = await inbox(casey, 'person_posted');
      expect(others).toEqual([]);
      expect(alert).toMatchObject({ title: 'Ada R. posted' });
      expect(alert.body).toContain('Autumn in Japan');
      expect(await inbox(drew, 'person_posted')).toEqual([]);

      const alias = await canonicalAlias(tripId);
      const open = () => request(app).get(`/api/notifications/${alert.id}/open`).set(auth(casey));
      expect((await open().expect(200)).body).toEqual({ tripId: null, page: 'public_blog', publicPath: `/${alias!.usernameSlug}/${alias!.tripSlug}?day=2027-05-02` });

      await clearWork();
      await post('public');
      await queued(1);
      await deliver();
      expect(await inbox(casey, 'person_posted')).toHaveLength(1);

      // Once blocked, the old alert no longer opens.
      await request(app).post('/api/safety/blocks').set(auth(author)).send({ handle: casey.handle }).expect(201);
      clearUserBlockCacheForTesting();
      expect((await open()).status).toBeGreaterThanOrEqual(403);
    });

    it('rechecks before sending: post removed, or blog made private', async () => {
      await setAlerts(casey, author.handle, true).expect(200);
      const item = await post('public');
      await queued(1);
      await request(app).delete(`/api/trips/${tripId}/blog/items/${item.body.item?.id ?? item.body.id}`).set(auth(author));
      // The setup's own public post is recent too, so remove it as well.
      const left = isFirebase() ? (await docs('blog_items', [['tripId', tripId]])).map((row) => row._id)
        : (await sql<{ id: string }>('SELECT i.id FROM blog_items i JOIN blog_days d ON d.id = i.blog_day_id WHERE d.trip_id = $1', [tripId])).rows.map((row) => row.id);
      for (const id of left) await request(app).delete(`/api/trips/${tripId}/blog/items/${id}`).set(auth(author));
      await deliver();
      expect(await inbox(casey, 'person_posted')).toEqual([]);

      await clearWork();
      await post('public');
      await queued(1);
      await changeBlogPrivacy(tripId, author.userId, { optOut: true });
      await deliver();
      expect(await inbox(casey, 'person_posted')).toEqual([]);

      // Going public again tells people about the posts already there.
      await clearWork();
      await changeBlogPrivacy(tripId, author.userId, { optOut: false });
      await queued(1);
      await deliver();
      expect((await inbox(casey, 'person_posted')).map((row) => row.title)).toEqual(['Ada R. has a new public trip blog']);
    });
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
