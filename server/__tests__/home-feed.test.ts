import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import { homeFeedRepository, recomputeDayActivity } from '../src/blog/dayActivity';
import { blogMediaRepository, blogRepository } from '../src/blog/repository';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { synchronizeBlogVisibility } from '../src/services/blogVisibilityService';
import { clearHomeFeedCacheForTesting, countNewFollowedDays } from '../src/services/homeFeedService';
import { notificationRepository } from '../src/services/notificationRepository';
import { runPlanningNotifications } from '../src/services/planningNotificationScheduler';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { addTripMember, docs, firestore, followTripAs, isFirebase, setDateOfBirth, sql } from './providerRows';
import { registerAndLoginWebUser } from './helpers';

// Step 5 of docs/social-feed-and-stories-plan.md: the Home feed. Runs on pg-mem and on Firestore.
type Account = { token: string; userId: string };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const [DAY1, DAY2, DAY3] = [day(-2), day(-1), day(0)];

describe('home feed', () => {
  let owner: Account, mate: Account, follower: Account, blogFollower: Account, stranger: Account;
  let tripId = '';
  const auth = (user: Account) => ({ Authorization: `Bearer ${user.token}` });
  const person = async (firstName: string): Promise<Account> => {
    const account = await registerAndLoginWebUser({ firstName, lastName: 'Feedson', email: `feed-${randomUUID()}@example.com`, password: 'secret123' });
    await setDateOfBirth(account.userId, '1990-01-01');
    return account;
  };
  const flag = async (key: string, enabled: boolean) => { await db.setFeatureFlag(key, enabled, null); clearFeatureFlagCacheForTesting(); };
  const createTrip = async (user: Account, name: string): Promise<string> => {
    const trip = await request(app).post('/api/trips/wizard').set(auth(user)).send({ name, startDate: DAY1, endDate: DAY3, participants: [] }).expect(201);
    const id = trip.body.trip?.id ?? trip.body.id;
    await request(app).get(`/api/trips/${id}/blog`).set(auth(user)).expect(200);
    return id;
  };
  const post = async (user: Account, dayDate: string, body: string, audience = 'public', trip = tripId): Promise<string> => {
    const res = await request(app).post(`/api/trips/${trip}/blog/items`).set(auth(user)).set('Idempotency-Key', randomUUID()).send({ kindKey: 'core.text', dayDate, body, audience }).expect(201);
    return res.body.id;
  };
  const remove = (user: Account, id: string) => request(app).delete(`/api/trips/${tripId}/blog/items/${id}`).set(auth(user)).expect(204);
  const uploadPhoto = async (user: Account, dayDate: string, audience = 'public'): Promise<{ id: string; itemId: string }> => {
    const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set(auth(user)).set('Idempotency-Key', randomUUID())
      .send({ dayDate, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, audience }).expect(201);
    const asset = await blogMediaRepository().completeUpload(user.userId, init.body.asset.id, 1024);
    return { id: asset.id, itemId: asset.blogItemId };
  };
  const feed = async (user: Account, query: Record<string, string> = { refresh: '1' }) =>
    (await request(app).get('/api/feed').query(query).set(auth(user)).expect(200)).body as { days: any[]; nextCursor: string | null };
  const dates = async (user: Account) => (await feed(user)).days.map((card) => card.localDate);
  const stored = async (localDate: string, trip = tripId): Promise<{ feed: string | null; pub: string | null }> => {
    if (isFirebase()) { const row = (await docs('blog_days', [['tripId', trip], ['localDate', localDate]]))[0]; return { feed: row.feedActivityAt ?? null, pub: row.publicActivityAt ?? null }; }
    const row = (await sql('SELECT feed_activity_at, public_activity_at FROM blog_days WHERE trip_id = $1 AND local_date = $2::date', [trip, localDate])).rows[0];
    return { feed: row.feed_activity_at ? new Date(row.feed_activity_at).toISOString() : null, pub: row.public_activity_at ? new Date(row.public_activity_at).toISOString() : null };
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

  beforeAll(async () => {
    await db.initDb();
    for (const key of ['trip_blog', 'trip_blog_social_layer', 'trip_blog_comments', 'trip_blog_reactions', 'trip_blog_public_engagement', 'trip_blog_photo_uploads', 'trip_blog_public_sharing', 'user_blocking', 'blog_following', 'blog_audience_lists', 'notifications_in_app', 'home_feed']) await db.setFeatureFlag(key, true, null);
    clearFeatureFlagCacheForTesting();
    [owner, mate, follower, blogFollower, stranger] = [await person('Olive'), await person('Mats'), await person('Fern'), await person('Bo'), await person('Sid')];
    tripId = await createTrip(owner, 'Harbour Week');
    await addTripMember(tripId, mate.userId);
    await followTripAs(tripId, follower.userId);
    await db.createBlogFollow(blogFollower.userId, mate.userId);
    await synchronizeBlogVisibility(tripId);

    await post(owner, DAY1, '<b>Ferry</b> to the *island*');
    await pause();
    await post(owner, DAY2, 'Quiet family day', 'followers');
    await pause();
    await post(mate, DAY3, 'Private grumble', 'travelers');
  });

  beforeEach(() => clearHomeFeedCacheForTesting());

  if (process.env.MEASURE_FEED === '1') {
    it('measures feed reads', async () => {
      await flag('trip_stories', true);
      const { measureFeedReads } = await import('../scripts/measure-feed-reads');
      await measureFeedReads(firestore(), owner.userId, String((await db.getUserById(owner.userId))?.username), tripId);
    }, 120000);
    return;
  }

  it('repairs stale activity once per UTC day across workers', async () => {
    const { reconcileFeedActivity } = await import('../src/services/feedReconciliation');
    if (isFirebase()) {
      const row = await firestore().collection('blog_days').where('tripId','==',tripId).where('localDate','==',DAY1).get();
      await row.docs[0].ref.update({followersActivityAt:null});
    } else await sql('UPDATE blog_days SET followers_activity_at=NULL WHERE trip_id=$1 AND local_date=$2::date',[tripId,DAY1]);
    const now = new Date();
    expect(await reconcileFeedActivity([tripId],now,'first')).toBeGreaterThanOrEqual(3);
    expect(await reconcileFeedActivity([tripId],now,'second')).toBe(0);
    const days = await homeFeedRepository().listFeedDays([tripId],'followers',{activityAt:new Date(Date.now()+60000).toISOString()},20);
    expect(days.map(d=>d.localDate)).toEqual([DAY2,DAY1]);
  });

  it('shows each kind of viewer only the days they may see, newest first', async () => {
    expect(await dates(owner)).toEqual([DAY3, DAY2, DAY1]);
    expect(await dates(mate)).toEqual([DAY3, DAY2, DAY1]);
    expect(await dates(follower)).toEqual([DAY2, DAY1]);
    expect(await dates(blogFollower)).toEqual([DAY1]);
    expect(await dates(stranger)).toEqual([]);
  });

  it('links cards on my trips to the day, with plain text and short names', async () => {
    const card = (await feed(follower)).days.find((entry) => entry.localDate === DAY1);
    expect(card).toMatchObject({ source: 'follower', tripId, tripTitle: 'Harbour Week', excerpt: 'Ferry to the island', people: ['Olive F.'], publicPath: null });
    expect(card.dayId).toBeTruthy();
    expect(card.engagement).toMatchObject({ reactionTotal: 0, commentCount: 0 });
  });

  it('gives a blog follower the public page and nothing that identifies the trip', async () => {
    const page = await feed(blogFollower);
    expect(page.days[0]).toMatchObject({ source: 'blog', tripId: null, dayId: null, localDate: DAY1, people: expect.arrayContaining(['Olive F.', 'Mats F.']) });
    expect(page.days[0].publicPath).toMatch(/^\/[^/]+\/[^/]+$/);
    const text = JSON.stringify(page);
    for (const secret of [tripId, owner.userId, mate.userId, 'Feedson', '@example.com', 'Private grumble', 'Quiet family day']) expect(text).not.toContain(secret);
    await request(app).get(`/public/blog${page.days[0].publicPath}`).expect(200);
    await request(app).get(`/api/trips/${tripId}/blog`).set(auth(blogFollower)).expect(403);
  });

  it('never moves a blog card for a private post, or shows its time', async () => {
    const before = (await feed(blogFollower)).days[0].postedAt;
    await pause();
    const id = await post(owner, DAY1, 'Only for us', 'travelers');
    expect((await feed(blogFollower)).days[0].postedAt).toBe(before);
    // Nor for a Trip Follower, who can see the day but not this post.
    expect((await feed(follower)).days.find((card) => card.localDate === DAY1).postedAt).toBe(before);
    expect((await feed(owner)).days[0].localDate).toBe(DAY1);
    await remove(owner, id);
  });

  it('works out the public date again when a post is removed or shown to fewer people', async () => {
    const id = await post(owner, DAY2, 'Now public');
    expect((await stored(DAY2)).pub).toBeTruthy();
    expect(await dates(blogFollower)).toEqual([DAY2, DAY1]);
    await request(app).put(`/api/trips/${tripId}/blog/items/${id}/audience`).set(auth(owner)).send({ audience: 'followers' }).expect(200);
    expect((await stored(DAY2)).pub).toBeNull();
    expect(await dates(blogFollower)).toEqual([DAY1]);
    await request(app).put(`/api/trips/${tripId}/blog/items/${id}/audience`).set(auth(owner)).send({ audience: 'public' }).expect(200);
    expect(await dates(blogFollower)).toEqual([DAY2, DAY1]);
    await remove(owner, id);
    expect((await stored(DAY2)).pub).toBeNull();
    expect((await stored(DAY2)).feed).toBeTruthy();
  });

  it('counts a photo once it is ready, and stops when it is hidden by moderation or deleted', async () => {
    const photo = await uploadPhoto(owner, DAY2);
    expect((await stored(DAY2)).pub).toBeTruthy();
    expect((await feed(blogFollower)).days.find((card) => card.localDate === DAY2)).toMatchObject({ photoCount: 1, excerpt: null });
    await blogMediaRepository().setAssetModerationState(photo.id, 'blocked');
    expect((await stored(DAY2)).pub).toBeNull();
    expect(await dates(blogFollower)).toEqual([DAY1]);
    await blogMediaRepository().setAssetModerationState(photo.id, 'pending');
    expect(await dates(blogFollower)).toEqual([DAY2, DAY1]);
    await blogRepository().deleteBlogItem(owner.userId, photo.itemId);
    expect((await stored(DAY2)).pub).toBeNull();
  });

  it('is not moved by edits or a cover photo', async () => {
    const photo = await uploadPhoto(owner, DAY1);
    const before = await stored(DAY1);
    await pause();
    await request(app).post(`/api/trips/${tripId}/blog/days/${DAY1}/cover`).set(auth(owner)).send({ assetId: photo.id }).expect((res) => { if (res.status >= 300) throw new Error(String(res.status)); });
    const blog = (await request(app).get(`/api/trips/${tripId}/blog`).set(auth(owner)).expect(200)).body;
    const note = blog.days.find((entry: any) => entry.localDate === DAY1).items.find((item: any) => item.kindKey === 'core.text');
    await request(app).patch(`/api/trips/${tripId}/blog/items/${note.id}`).set(auth(owner)).send({ version: note.version, body: 'Ferry to the island' }).expect(200);
    expect(await stored(DAY1)).toEqual(before);
    await blogRepository().deleteBlogItem(owner.userId, photo.itemId);
  });

  it('does not fill the feed with notes the app copied from the itinerary', async () => {
    const entries = await homeFeedRepository().loadDayEntries({ tripId, localDate: DAY2 });
    const { activityOf } = await import('../src/blog/dayActivity');
    expect(activityOf(entries.map((entry) => ({ ...entry, fromItinerary: true })))).toEqual({ feedActivityAt: null, followersActivityAt: null, publicActivityAt: null });
  });

  it('gives a recomputed day the same dates as posting did (the backfill)', async () => {
    const before = await stored(DAY1);
    if (isFirebase()) for (const row of await docs('blog_days', [['tripId', tripId]])) await firestore().collection('blog_days').doc(row._id).update({ feedActivityAt: null, publicActivityAt: null });
    else await sql('UPDATE blog_days SET feed_activity_at = NULL, public_activity_at = NULL WHERE trip_id = $1', [tripId]);
    expect(await dates(owner)).toEqual([]);
    for (const date of await homeFeedRepository().listDayDates(tripId)) await recomputeDayActivity(tripId, date);
    expect(await stored(DAY1)).toEqual(before);
    expect(await dates(owner)).toEqual([DAY3, DAY2, DAY1]);
  });

  it('reads a page at a time without repeats or gaps', async () => {
    const limits = require('../src/config/apiLimits') as typeof import('../src/config/apiLimits');
    const real = limits.getApiCacheSetting;
    const spy = jest.spyOn(limits, 'getApiCacheSetting').mockImplementation((group: any, key: any) => (group === 'homeFeed' && key === 'daysPerPage' ? 1 : real(group, key)) as any);
    try {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: { days: any[]; nextCursor: string | null } = await feed(owner, cursor ? { cursor } : { refresh: '1' });
        seen.push(...page.days.map((card) => card.localDate));
        cursor = page.nextCursor;
      } while (cursor && seen.length < 10);
      expect(seen).toEqual([DAY3, DAY2, DAY1]);
    } finally { spy.mockRestore(); }
    await request(app).get('/api/feed').query({ cursor: 'nonsense' }).set(auth(owner)).expect(400);
  });

  it('continues through days with identical activity times', async () => {
    const at = new Date().toISOString();
    if (isFirebase()) {
      for (const row of await docs('blog_days', [['tripId', tripId]])) await firestore().collection('blog_days').doc(row._id).update({ feedActivityAt: at });
    } else await sql('UPDATE blog_days SET feed_activity_at = $1 WHERE trip_id = $2', [at, tripId]);
    try {
      const repo = homeFeedRepository();
      const first = await repo.listFeedDays([tripId], 'feed', { activityAt: new Date(Date.now() + 1000).toISOString() }, 1);
      const rest = await repo.listFeedDays([tripId], 'feed', first[0], 3);
      expect([...first, ...rest].map(day => day.localDate).sort()).toEqual([DAY1, DAY2, DAY3]);
    } finally {
      for (const date of await homeFeedRepository().listDayDates(tripId)) await recomputeDayActivity(tripId, date);
    }
  });

  it('checks visibility again even with a warm first page', async () => {
    await feed(follower, {});
    const id = await post(owner, DAY3, 'Fresh news');
    expect((await feed(follower, {})).days.map((card) => card.localDate)).toEqual([DAY3, DAY2, DAY1]);
    await remove(owner, id);
    expect((await feed(follower, {})).days.map((card) => card.localDate)).toEqual([DAY2, DAY1]);

    await feed(mate, {});
    await db.createUserBlock(owner.userId, mate.userId);
    clearUserBlockCacheForTesting();
    expect((await feed(mate, {})).days.map((card) => card.localDate)).toEqual([DAY3]);
    await db.deleteUserBlock(owner.userId, mate.userId);
    clearUserBlockCacheForTesting();
  });

  it('drops blog cards when the blog stops being public, the person is unfollowed, or following is off', async () => {
    expect(await dates(blogFollower)).toEqual([DAY1]);
    await request(app).put(`/api/trips/${tripId}/blog/visibility`).set(auth(owner)).send({ optOut: true });
    await db.writeBlogPrivacyChoice(tripId, owner.userId, { optOut: true });
    expect((await feed(blogFollower, {})).days).toEqual([]);
    await db.writeBlogPrivacyChoice(tripId, owner.userId, { optOut: false });
    await synchronizeBlogVisibility(tripId);
    expect(await dates(blogFollower)).toEqual([DAY1]);
    await flag('blog_following', false);
    expect(await dates(blogFollower)).toEqual([]);
    await flag('blog_following', true);
    await db.deleteBlogFollow(blogFollower.userId, mate.userId);
    expect(await dates(blogFollower)).toEqual([]);
    await db.createBlogFollow(blogFollower.userId, mate.userId);
  });

  it('shows reactions: mine on trips, and the counts on public blogs', async () => {
    const card = (await feed(follower)).days.find((entry) => entry.localDate === DAY1);
    await request(app).put(`/api/trips/${tripId}/blog/day/${card.dayId}/reactions`).set(auth(follower)).send({ emoji: 'heart' }).expect(200);
    expect((await feed(follower)).days.find((entry) => entry.localDate === DAY1).engagement.userReaction).toBe('heart');

    const visitorId = randomUUID();
    const publicCard = (await feed(blogFollower)).days[0];
    await request(app).post(`/public/blog${publicCard.publicPath}/engagement/day/${DAY1}/reaction`).type('form').send({ visitorId, action: 'set', emoji: 'wow' }).expect(200);
    expect((await feed(blogFollower)).days[0].engagement).toMatchObject({ userReaction: null, reactionCounts: expect.objectContaining({ wow: 1 }) });
  });

  it('leaves out trips with nothing posted in the last 30 days that are not under way', async () => {
    const old = await createTrip(stranger, 'Old trip');
    await post(stranger, DAY1, 'Long ago', 'public', old);
    expect(await dates(stranger)).toEqual([DAY1]);
    const past = '2020-01-01T00:00:00.000Z';
    if (isFirebase()) { await firestore().collection('trip_blogs').doc(old).update({ lastActivityAt: past }); await firestore().collection('trips').doc(old).update({ endDate: DAY1 }); }
    else { await sql('UPDATE trip_blogs SET last_activity_at = $2 WHERE trip_id = $1', [old, past]); await sql('UPDATE trips SET end_date = $2::date WHERE id = $1', [old, DAY1]); }
    expect(await dates(stranger)).toEqual([]);
  });

  describe('daily summary', () => {
    const window = [`${DAY3}T00:00:00.000Z`, `${day(1)}T00:00:00.000Z`] as const;

    it('counts followed days only, never my own trips', async () => {
      expect(await countNewFollowedDays(follower.userId, ...window)).toBe(2);
      expect(await countNewFollowedDays(blogFollower.userId, ...window)).toBe(1);
      expect(await countNewFollowedDays(owner.userId, ...window)).toBe(0);
      expect(await countNewFollowedDays(follower.userId, '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z')).toBe(0);
    });

    it('is off until chosen, then sends one a day', async () => {
      const prefs = async (user: Account) => (await request(app).get('/api/notifications/preferences').set(auth(user)).expect(200)).body.preferences.find((row: any) => row.category === 'feed_digest');
      expect(await prefs(follower)).toMatchObject({ inApp: false, push: false, email: false });
      await request(app).patch('/api/notifications/preferences').set(auth(follower)).send({ preferences: [{ category: 'feed_digest', inApp: true, push: false, email: false }] }).expect(204);
      expect((await homeFeedRepository().listNotificationSubscribers('feed_digest', '', 25)).userIds).toContain(follower.userId);

      await db.setFeatureFlag('planning_notifications', true, null);
      await db.setFeatureFlag('notifications_in_app', true, null);
      clearFeatureFlagCacheForTesting();
      await runPlanningNotifications();
      // Queued for after the day ends. Moving the queued job is the same as waiting; moving the clock breaks the Firestore client.
      if (isFirebase()) for (const job of await docs('notification_work', [['kind', 'digest']])) { expect(job.dueAt).toBe(Date.parse(window[1])); await firestore().collection('notification_work').doc(job._id).update({ dueAt: 0 }); }
      else await sql("UPDATE notification_work SET due_at = 0 WHERE kind = 'digest'");
      await runPlanningNotifications();
      await runPlanningNotifications();
      const mine = (await notificationRepository().listNotifications(follower.userId, { limit: 50 })).filter((row) => row.category === 'feed_digest');
      expect(mine).toHaveLength(1);
      expect(mine[0].body).toBe('2 new days from trips and people you follow.');
      const open = (await request(app).get(`/api/notifications/${mine[0].id}/open`).set(auth(follower)).expect(200)).body;
      expect(open).toMatchObject({ page: 'feed', tripId: null });
    });
  });

  it('shows a first post made before anyone opened the blog', async () => {
    const author = await person('Nia');
    const trip = await request(app).post('/api/trips/wizard').set(auth(author)).send({ name: 'Unopened blog', startDate: DAY1, endDate: DAY3, participants: [] }).expect(201);
    await post(author, DAY1, 'Posted straight away', 'public', trip.body.trip?.id ?? trip.body.id);
    expect((await feed(author)).days.map((card) => card.excerpt)).toEqual(['Posted straight away']);
  });

  it.each([1,2,20])('orders hidden updates by visible time across pages of %i', async size => {
    const privateId = await post(owner,DAY1,'Later hidden update','travelers');
    const limits = require('../src/config/apiLimits') as typeof import('../src/config/apiLimits');
    const real = limits.getApiCacheSetting;
    const spy = jest.spyOn(limits,'getApiCacheSetting').mockImplementation((group,key) => {
      if (group === 'homeFeed' && key === 'daysPerPage') return size;
      if (group === 'homeFeed' && key === 'maxDaysCheckedPerRequest') return 2;
      return real(group,key);
    });
    try {
      let cursor = '';
      const seen: string[] = [];
      for (let i=0;i<6;i++) {
        const page = await feed(follower,cursor ? {cursor} : {refresh:'1'});
        expect(page.days.length).toBeLessThanOrEqual(size);
        seen.push(...page.days.map(day=>day.localDate));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
        expect(cursor.length).toBeLessThan(4096);
        if (i===0) await request(app).get('/api/feed').query({cursor}).set(auth(mate)).expect(400);
      }
      expect(seen).toEqual([DAY2,DAY1]);
    } finally { spy.mockRestore(); await remove(owner,privateId); }
  });

  it('rechecks contribution references and blocks just the selected author', async () => {
    await flag('content_reports',true);
    const current = await post(mate,DAY1,'Other author');
    const contributions = (user:Account,ref:string) => request(app).get('/api/feed/contributions').set(auth(user)).query({ref});
    const card = (await feed(blogFollower)).days[0];
    await contributions(owner,card.contributionRef).expect(404);
    await contributions(blogFollower,card.contributionRef+'x').expect(404);
    const response = await contributions(blogFollower,card.contributionRef).expect(200);
    for (const id of [tripId,owner.userId,mate.userId,current]) expect(response.text).not.toContain(id);
    expect(response.body.people).toHaveLength(2);
    const target = response.body.people.flatMap((person:{posts:unknown[]})=>person.posts).find((post:{label:string})=>post.label==='Other author');
    const act = (action:string,ref:string) => request(app).post('/api/feed/'+action).set(auth(blogFollower)).send({ref,reason:'spam'});
    await act('report',target.ref).expect(200);
    await act('report',target.ref).expect(200);
    await remove(mate,current);
    await act('block',target.ref).expect(404);
    const other = response.body.people.find((person:{name:string})=>person.name.startsWith('Olive'));
    await act('block',other.posts[0].ref).expect(200);
    expect(await dates(blogFollower)).toEqual([]);
    await db.deleteUserBlock(blogFollower.userId,owner.userId);
    clearUserBlockCacheForTesting();
  });

  it('tells apart two contributors with one name, and blocking one keeps the other\'s card', async () => {
    const [twin, tripReader, publicReader] = [await person('Olive'), await person('Tess'), await person('Pim')];
    const joint = await createTrip(owner, 'Joint Week');
    await addTripMember(joint, twin.userId);
    await followTripAs(joint, tripReader.userId);
    for (const author of [owner, twin]) await db.createBlogFollow(publicReader.userId, author.userId);
    await synchronizeBlogVisibility(joint);
    await post(owner, DAY1, 'Written by the first Olive', 'public', joint);
    await post(twin, DAY1, 'Written by the second Olive', 'public', joint);
    const cardFor = async (user: Account) => (await feed(user)).days.find((card) => /second Olive|first Olive/.test(card.excerpt ?? ''));
    const contributions = (user: Account, ref: string) => request(app).get('/api/feed/contributions').set(auth(user)).query({ ref });
    // A card holding only your own posts has nothing to report or block.
    const alone = await createTrip(twin, 'Solo Week');
    await post(twin, DAY1, 'Only mine', 'public', alone);
    expect((await feed(twin)).days.find((card) => card.excerpt === 'Only mine').contributionRef).toBeUndefined();

    // A trip card, and a public card where both people are followed.
    for (const reader of [tripReader, publicReader]) {
      const card = await cardFor(reader);
      const { people } = (await contributions(reader, card.contributionRef).expect(200)).body;
      expect(people.map((entry: any) => entry.name)).toEqual(['Olive F.', 'Olive F.']);
      expect(people.map((entry: any) => entry.posts.map((item: any) => item.label)).sort()).toEqual([['Written by the first Olive'], ['Written by the second Olive']]);
      const second = people.find((entry: any) => entry.posts[0].label.includes('second')).posts[0].ref;
      await request(app).post('/api/feed/block').set(auth(reader)).send({ ref: card.contributionRef }).expect(404); // names no one
      await request(app).post('/api/feed/report').set(auth(reader)).send({ ref: second, reason: 'nonsense' }).expect(400);
      await request(app).post('/api/feed/block').set(auth(reader)).send({ ref: second }).expect(200);
      const after = await cardFor(reader);
      expect(after.excerpt).toBe('Written by the first Olive');
      expect((await contributions(reader, after.contributionRef).expect(200)).body.people).toHaveLength(1);
      await request(app).post('/api/feed/report').set(auth(reader)).send({ ref: second, reason: 'spam' }).expect(404);
    }
    await flag('content_reports', false); await flag('user_blocking', false);
    expect((await cardFor(tripReader)).contributionRef).toBeUndefined();
    await flag('content_reports', true); await flag('user_blocking', true);
  }, 60_000);

  it('is off without its flag', async () => {
    await flag('home_feed', false);
    await request(app).get('/api/feed').set(auth(owner)).expect(404);
    expect((await request(app).get('/api/notifications/preferences').set(auth(owner)).expect(200)).body.preferences.some((row: any) => row.category === 'feed_digest')).toBe(false);
    await flag('home_feed', true);
    await request(app).get('/api/feed').expect(401);
  });
});
