import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import * as db from '../src/db';
import { blogRepository } from '../src/blog/repository';
import { blogRecapRepository } from '../src/blog/recapRepository';
import { loadVisibleDayMedia } from '../src/blog/dayMedia';
import { ANY_FOLLOWER, canViewItem, PUBLIC_VIEWER, resolveBlogViewer, type BlogViewer } from '../src/blog/viewerAccess';
import * as socket from '../src/socket';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { notifyBlogPhotoFollowers } from '../src/services/blogPhotoNotificationService';
import { docs, addTripMember, followTripAs, isFirebase, setDateOfBirth, sql } from './providerRows';
import { futureDateString, registerAndLoginWebUser, waitFor } from './helpers';

// Step 4 of docs/social-feed-and-stories-plan.md: named audiences. Every way of reading a blog is
// checked with a Trip Follower who is not on the list. Runs on pg-mem and on Firestore.
const DAY = futureDateString(40);
const SECRET = 'Lantern supper';
type Account = { token: string; userId: string };

describe('who can see an item (viewerAccess)', () => {
  const viewer = (over: Partial<BlogViewer>): BlogViewer => ({ userId: 'v', membership: 'follower', lists: new Map(), blockedIds: new Set(), blogIsPublic: false, ...over });
  const item = (audience: string | null, audienceListIds: string[] = []) => ({ audience, audienceListIds, authorUserId: 'author' });
  const onList = new Map([['family', 'author']]);

  it.each([
    ['traveler', { membership: 'traveler' as const }, [true, true, true, true]],
    ['follower on the list', { lists: onList }, [false, true, true, true]],
    ['follower on no list', {}, [false, true, true, false]],
    ['blog follower on the list, public blog', { membership: 'public' as const, lists: onList, blogIsPublic: true }, [false, false, true, false]],
    ['blog follower, private blog', { membership: 'public' as const }, [false, false, false, false]],
    ['blocked traveler', { membership: 'traveler' as const, blockedIds: new Set(['author']) }, [false, false, false, false]],
  ])('%s', (_name, over, expected) => {
    expect([item('travelers'), item('followers'), item('public'), item('lists', ['family'])].map((entry) => canViewItem(viewer(over), entry))).toEqual(expected);
  });

  it('only counts the author\'s own lists, and shows nothing for an unknown audience', () => {
    expect(canViewItem(viewer({ lists: new Map([['family', 'someone-else']]) }), item('lists', ['family']))).toBe(false);
    expect(canViewItem(viewer({ lists: onList }), item('lists', []))).toBe(false);
    expect(canViewItem(viewer({ lists: onList }), item('something-new', ['family']))).toBe(false);
  });
});

describe('audience lists', () => {
  let owner: Account, traveler: Account, insider: Account, outsider: Account, blogFollower: Account;
  let tripId = '';
  let listId = '';
  let noteId = '';
  let photoId = '';
  let photoItemId = '';

  const auth = (user: Account) => ({ Authorization: `Bearer ${user.token}` });
  const person = async (firstName: string): Promise<Account> => {
    const account = await registerAndLoginWebUser({ firstName, lastName: 'Lists', email: `lists-${randomUUID()}@example.com`, password: 'secret123' });
    await setDateOfBirth(account.userId, '1990-01-01');
    return account;
  };
  const lists = (user: Account) => request(app).get('/api/account/audience-lists').set(auth(user));
  const createList = (user: Account, name: string) => request(app).post('/api/account/audience-lists').set(auth(user)).send({ name });
  const addPerson = (user: Account, id: string, member: Account) => request(app).put(`/api/account/audience-lists/${id}/people/${member.userId}`).set(auth(user));
  const blogPath = (rest = '') => `/api/trips/${tripId}/blog${rest}`;
  const post = (user: Account, body: string, extra: Record<string, unknown> = {}) =>
    request(app).post(blogPath('/items')).set(auth(user)).set('Idempotency-Key', randomUUID()).send({ kindKey: 'core.text', dayDate: DAY, body, ...extra });
  const page = async (user: Account) => (await request(app).get(blogPath()).set(auth(user)).expect(200)).body;
  const bodies = async (user: Account): Promise<string[]> => (await page(user)).days.flatMap((day: any) => day.items.map((item: any) => item.body).filter(Boolean));
  const itemFor = async (user: Account, id: string) => (await page(user)).days.flatMap((day: any) => day.items).find((item: any) => item.id === id);
  const setAudience = (user: Account, id: string, body: object) => request(app).put(blogPath(`/items/${id}/audience`)).set(auth(user)).send(body);
  const comment = (user: Account, kind: string, id: string, body: string) =>
    request(app).post(blogPath(`/${kind}/${id}/comments`)).set(auth(user)).set('Idempotency-Key', randomUUID()).send({ body });
  const commentsFor = async (user: Account): Promise<any[]> => (await request(app).get(blogPath('/comments')).query({ dayDate: DAY }).set(auth(user)).expect(200)).body.comments;
  const flag = async (enabled: boolean) => { await db.setFeatureFlag('blog_audience_lists', enabled, null); clearFeatureFlagCacheForTesting(); };

  beforeAll(async () => {
    await db.initDb();
    for (const key of ['trip_blog', 'trip_blog_social_layer', 'trip_blog_comments', 'trip_blog_reactions', 'trip_blog_photo_uploads', 'trip_blog_search', 'trip_blog_public_sharing', 'user_blocking', 'content_reports', 'blog_audience_lists']) {
      await db.setFeatureFlag(key, true, null);
    }
    [owner, traveler, insider, outsider, blogFollower] = [await person('Olive'), await person('Tara'), await person('Ines'), await person('Otto'), await person('Bo')];
    const trip = await request(app).post('/api/trips/wizard').set(auth(owner)).send({ name: 'Lantern Trip', startDate: DAY, endDate: DAY, participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
    await page(owner);
    await addTripMember(tripId, traveler.userId);
    await followTripAs(tripId, insider.userId);
    await followTripAs(tripId, outsider.userId);

    listId = (await createList(owner, 'Family').expect(201)).body.id;
    await addPerson(owner, listId, insider).expect(204);
    noteId = (await post(owner, SECRET, { audience: 'followers', audienceListIds: [listId] }).expect(201)).body.id;
    const init = await request(app).post(blogPath('/media/upload-init')).set(auth(owner)).set('Idempotency-Key', randomUUID())
      .send({ dayDate: DAY, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, caption: SECRET, audience: 'followers', audienceListIds: [listId] }).expect(201);
    photoId = init.body.asset.id;
    await request(app).post(blogPath(`/media/${photoId}/complete`)).set(auth(owner)).send({ physicalBytes: 1024 }).expect(200);
    if (isFirebase()) await (require('../src/db.firebase') as typeof import('../src/db.firebase')).getDb().collection('blog_media_assets').doc(photoId).set({ state: 'ready' }, { merge: true });
    else await sql("UPDATE blog_media_assets SET state = 'ready' WHERE id = $1", [photoId]);
    photoItemId = (await request(app).get(blogPath('/media')).set(auth(owner)).expect(200)).body.media.find((asset: any) => asset.id === photoId).blogItemId;
  });

  afterEach(async () => {
    await flag(true);
    for (const user of [traveler, insider, outsider]) { await db.deleteUserBlock(owner.userId, user.userId); await db.deleteUserBlock(user.userId, owner.userId); }
    clearUserBlockCacheForTesting();
  });

  describe('managing lists', () => {
    it('offers only Trip Followers, without emails, and keeps lists private', async () => {
      const { body } = await lists(owner).expect(200);
      expect(body.lists).toEqual([{ id: listId, name: 'Family', memberUserIds: [insider.userId] }]);
      expect(body.people.map((row: any) => row.userId).sort()).toEqual([insider.userId, outsider.userId].sort());
      expect(JSON.stringify(body)).not.toContain('@');
      expect(body.limits).toEqual({ lists: 10, peoplePerList: 200 });

      expect((await lists(insider).expect(200)).body.lists).toEqual([]);
      await addPerson(insider, listId, outsider).expect(400);
      await request(app).patch(`/api/account/audience-lists/${listId}`).set(auth(insider)).send({ name: 'Mine' }).expect(404);
      await request(app).delete(`/api/account/audience-lists/${listId}`).set(auth(insider)).expect(404);
      await addPerson(owner, listId, traveler).expect(400);
      await addPerson(owner, listId, blogFollower).expect(400);
    });

    it('checks names and caps the number of lists', async () => {
      await createList(owner, '   ').expect(400);
      await createList(owner, 'x'.repeat(41)).expect(400);
      await createList(owner, 'family').expect(409);
      const created: string[] = [];
      for (let i = 0; i < 9; i += 1) created.push((await createList(owner, `List ${i}`).expect(201)).body.id);
      expect((await createList(owner, 'One more').expect(409)).body.code).toBe('LIST_LIMIT_REACHED');
      await request(app).patch(`/api/account/audience-lists/${created[0]}`).set(auth(owner)).send({ name: 'Family' }).expect(409);
      await request(app).patch(`/api/account/audience-lists/${created[0]}`).set(auth(owner)).send({ name: 'Close friends' }).expect(204);
      expect((await lists(owner)).body.lists.map((row: any) => row.name)).toContain('Close friends');
      for (const id of created) await request(app).delete(`/api/account/audience-lists/${id}`).set(auth(owner)).expect(200);
    });

    it('caps the people on a list', async () => {
      expect(await db.addAudienceListMember(owner.userId, listId, outsider.userId, 1)).toBe('limit');
      expect(await db.addAudienceListMember(owner.userId, listId, insider.userId, 1)).toBe('ok');
    });

    it('is off without the flag', async () => {
      await flag(false);
      await lists(owner).expect(404);
      await createList(owner, 'Nope').expect(404);
      expect((await request(app).get(blogPath('/capabilities')).set(auth(owner)).expect(200)).body.features.blog_audience_lists).toBe(false);
    });
  });

  describe('reading', () => {
    it('shows the blog page item to travelers and people on the list only', async () => {
      for (const user of [owner, traveler, insider]) expect(await bodies(user)).toContain(SECRET);
      const outside = await page(outsider);
      expect(JSON.stringify(outside)).not.toContain(SECRET);
      expect(JSON.stringify(outside)).not.toContain(photoId);
      expect(outside.days.flatMap((day: any) => day.contributors ?? [])).toEqual([]);
      await request(app).get(blogPath()).set(auth(blogFollower)).expect(403);
    });

    it('tells only the author that lists are used', async () => {
      expect(await itemFor(owner, noteId)).toMatchObject({ audience: 'followers', audienceListIds: [listId] });
      for (const user of [traveler, insider]) {
        const text = JSON.stringify(await page(user));
        expect(text).not.toContain(listId);
        expect(text).not.toContain('audienceListIds');
        expect(text).not.toContain('"lists"');
        expect((await itemFor(user, noteId)).audience).toBe('followers');
      }
    });

    it('filters the media list and search', async () => {
      const media = async (user: Account) => JSON.stringify((await request(app).get(blogPath('/media')).set(auth(user)).expect(200)).body);
      expect(await media(insider)).toContain(photoId);
      expect(await media(insider)).not.toContain(listId);
      expect(await media(outsider)).not.toContain(photoId);
      const search = async (user: Account) => (await request(app).get(blogPath('/search')).query({ q: 'Lantern' }).set(auth(user)).expect(200)).body.results.map((row: any) => row.id);
      expect(await search(traveler)).toContain(noteId);
      expect(await search(insider)).toContain(noteId);
      expect(await search(outsider)).toEqual([]);
    });

    it('finds later matches past a run of hidden ones', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 4; i += 1) ids.push((await post(owner, `Paging hidden ${i}`, { audience: 'travelers' }).expect(201)).body.id);
      const shown = (await post(owner, 'Paging shown', { audience: 'followers' }).expect(201)).body.id;
      const viewer = { userId: outsider.userId, membership: 'follower' as const, lists: new Map([['x', 'y']]), blockedIds: new Set<string>(), blogIsPublic: false };
      for (const id of ids) await blogRepository().setItemAudience(tripId, id, 'lists', [listId]);
      expect((await blogRepository().searchBlog(tripId, 'Paging', viewer, { limit: 1 })).map((row: any) => row.id)).toEqual([shown]);
      for (const id of [...ids, shown]) expect(await blogRepository().deleteBlogItem(owner.userId, id)).toBe(true);
    });

    it('hides comments and reactions, and refuses new ones, off the list', async () => {
      await comment(insider, 'item', noteId, 'From the list').expect(201);
      const mine = (await commentsFor(insider)).find((row) => row.body === 'From the list');
      expect(mine.audience).toBe('followers');
      expect((await commentsFor(owner)).map((row) => row.body)).toContain('From the list');
      expect((await commentsFor(outsider)).map((row) => row.body)).not.toContain('From the list');
      await comment(outsider, 'item', noteId, 'Let me in').expect(404);
      await request(app).get(blogPath(`/comments/${mine.id}/replies`)).set(auth(outsider)).expect(404);

      await request(app).put(blogPath(`/asset/${photoId}/reactions`)).set(auth(insider)).send({ emoji: 'heart' }).expect(200);
      await request(app).put(blogPath(`/asset/${photoId}/reactions`)).set(auth(outsider)).send({ emoji: 'heart' }).expect(404);
      await request(app).get(blogPath(`/asset/${photoId}/reactions`)).set(auth(outsider)).expect(404);
      const seen = (await page(insider)).days.flatMap((day: any) => day.items).find((item: any) => item.assetId === photoId);
      expect(seen.engagement.reactionTotal).toBe(1);

      // Shown to all followers later, the post does not take the list's comment with it.
      await setAudience(owner, noteId, { audience: 'followers' }).expect(200);
      expect(await bodies(outsider)).toContain(SECRET);
      expect((await commentsFor(outsider)).map((row) => row.body)).not.toContain('From the list');
      expect((await itemFor(outsider, noteId)).engagement.commentCount).toBe(0);
      // Narrowed to travelers, its comments go with it, even those written while followers saw it.
      await comment(outsider, 'item', noteId, 'While open').expect(201);
      await setAudience(owner, noteId, { audience: 'travelers' }).expect(200);
      expect((await commentsFor(insider)).map((row) => row.body)).not.toContain('While open');
      await setAudience(owner, noteId, { audience: 'followers', audienceListIds: [listId] }).expect(200);
    });

    it('is left out of day facts, maps and the followers\' recap', async () => {
      const day = async (viewer: BlogViewer) => (await loadVisibleDayMedia(tripId, DAY, viewer)).map((row) => row.id);
      expect(await day(await resolveBlogViewer(tripId, insider.userId))).toEqual([photoId]);
      expect(await day(await resolveBlogViewer(tripId, traveler.userId))).toEqual([photoId]);
      expect(await day(await resolveBlogViewer(tripId, outsider.userId))).toEqual([]);
      expect(await day(await resolveBlogViewer(tripId, blogFollower.userId))).toEqual([]);
      for (const viewer of [ANY_FOLLOWER, PUBLIC_VIEWER]) expect(await day(viewer)).toEqual([]);
      expect(JSON.stringify(await blogRecapRepository().getRecapSource(tripId, 'followers'))).not.toContain(photoId);
      expect(JSON.stringify(await blogRecapRepository().getRecapSource(tripId, 'travelers'))).toContain(photoId);
    });

    it('sends live updates only to people who are shown the item', async () => {
      const received: Record<string, any[]> = {};
      const socketFor = (user: Account) => ({
        data: { user: { id: user.userId, role: 'user' }, sessionIssuedAtMs: Date.now() + 1000, sessionExpiresAtMs: Date.now() + 600_000 },
        emit: (event: string, payload: any) => { (received[user.userId] ??= []).push({ event, payload }); },
        leave: async () => undefined, disconnect: () => undefined,
      });
      const rooms: Record<string, Account[]> = { travelers: [owner, traveler], followers: [insider, outsider] };
      const io = { in: (room: string) => ({ fetchSockets: async () => (rooms[room.split(':').pop()!] ?? []).map(socketFor) }) };
      const spy = jest.spyOn(socket, 'getIo').mockReturnValue(io as any);
      try {
        await comment(traveler, 'item', noteId, 'Live hello').expect(201);
        await waitFor(async () => Boolean(received[traveler.userId]?.length && received[insider.userId]?.length));
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(received[insider.userId][0]).toMatchObject({ event: 'BLOG_COMMENT_NEW', payload: { comment: { audience: 'followers' } } });
        expect(received[outsider.userId]).toBeUndefined();
      } finally { spy.mockRestore(); }
    });

    it('cannot be reported by, or notify, someone who is not shown it', async () => {
      const report = (user: Account) => request(app).post('/api/safety/reports').set(auth(user)).send({ tripId, targetKind: 'asset', targetId: photoId, reason: 'spam' });
      expect((await report(outsider)).status).toBe(404);
      expect((await report(insider)).status).toBeLessThan(300);
      expect(await notifyBlogPhotoFollowers(owner.userId, tripId, [photoId])).toEqual({ notified: 1 });
    });

    it('keeps list-limited and other non-public items off the public page', async () => {
      const open = (await post(owner, 'Open to all', { audience: 'public' }).expect(201)).body.id;
      const requested = await request(app).post(blogPath('/publication/request')).set(auth(owner));
      expect(requested.status).toBe(201);
      const publicPath = (await page(owner)).publicPath;
      if (publicPath) {
        const text = JSON.stringify((await request(app).get(`/api/public/blog/${publicPath.replace(/^\/+(blog\/)?/, '')}`)).body);
        expect(text).not.toContain(SECRET);
      }
      await blogRepository().deleteBlogItem(owner.userId, open);
    });

    it('hides a blocked person\'s items even from someone on the list', async () => {
      await db.createUserBlock(insider.userId, owner.userId);
      clearUserBlockCacheForTesting();
      expect(await bodies(insider)).not.toContain(SECRET);
      expect((await request(app).get(blogPath('/search')).query({ q: 'Lantern' }).set(auth(insider)).expect(200)).body.results).toEqual([]);
    });
  });

  describe('changing who sees an item', () => {
    const patch = async (user: Account, body: object) => {
      const version = (await itemFor(owner, noteId)).version;
      return request(app).patch(blogPath(`/items/${noteId}`)).set(auth(user)).send({ version, ...body });
    };

    it('is not widened by an app that knows nothing about lists, or by a co-traveler', async () => {
      expect((await patch(owner, { audience: 'followers' })).status).toBe(200);
      expect((await patch(traveler, { audience: 'followers' })).status).toBe(200);
      expect(await bodies(outsider)).not.toContain(SECRET);
      expect((await patch(traveler, { audience: 'public' })).status).toBe(403);
      await setAudience(traveler, noteId, { audience: 'public' }).expect(403);
      expect((await patch(owner, { audience: 'followers', audienceListIds: [] })).body.audience).toBe('followers');
      expect(await bodies(outsider)).toContain(SECRET);
      expect((await patch(owner, { audience: 'followers', audienceListIds: [listId] })).body.audienceListIds).toEqual([listId]);
      expect(await bodies(outsider)).not.toContain(SECRET);
    });

    it('accepts only the author\'s own lists, with the followers audience', async () => {
      await post(owner, 'x', { audience: 'public', audienceListIds: [listId] }).expect(400);
      await post(owner, 'x', { audience: 'followers', audienceListIds: [randomUUID()] }).expect(400);
      await post(traveler, 'x', { audience: 'followers', audienceListIds: [listId] }).expect(400);
      // The stored value is not something a client can ask for.
      expect((await post(owner, 'raw', { audience: 'lists' }).expect(201)).body.audience).toBe('public');
      await setAudience(owner, noteId, { audience: 'lists' }).expect(400);
      await setAudience(insider, noteId, { audience: 'public' }).expect(403);
    });

    it('changes a photo\'s audience', async () => {
      await setAudience(owner, photoItemId, { audience: 'followers', audienceListIds: [] }).expect(200);
      const media = async () => JSON.stringify((await request(app).get(blogPath('/media')).set(auth(outsider)).expect(200)).body);
      expect(await media()).toContain(photoId);
      await setAudience(owner, photoItemId, { audience: 'followers', audienceListIds: [listId] }).expect(200);
      expect(await media()).not.toContain(photoId);
    });
  });

  it('hides list-limited items from every follower while the flag is off, and refuses new ones', async () => {
    await flag(false);
    expect(await bodies(insider)).not.toContain(SECRET);
    expect(await bodies(traveler)).toContain(SECRET);
    expect((await itemFor(owner, noteId)).audience).toBe('travelers');
    await post(owner, 'x', { audience: 'followers', audienceListIds: [listId] }).expect(409);
    // The plain choices don't need lists, so an author can still open up or close a photo.
    await setAudience(owner, photoItemId, { audience: 'travelers', audienceListIds: [] }).expect(200);
    expect((await itemFor(owner, photoItemId)).audience).toBe('travelers');
    await setAudience(owner, photoItemId, { audience: 'followers', audienceListIds: [listId] }).expect(409);
    await flag(true);
    await setAudience(owner, photoItemId, { audience: 'followers', audienceListIds: [listId] }).expect(200);
  });

  it('takes a blocked person off the list for good', async () => {
    await request(app).post('/api/safety/blocks').set(auth(owner)).send({ userId: insider.userId }).expect(201);
    expect(await db.listAudienceMemberships(insider.userId)).toEqual([]);
    await db.deleteUserBlock(owner.userId, insider.userId);
    clearUserBlockCacheForTesting();
    if (!(await db.ensureUserFollowsTrip(tripId, insider.userId))) await followTripAs(tripId, insider.userId);
    expect(await bodies(insider)).not.toContain(SECRET);
    await addPerson(owner, listId, insider).expect(204);
    expect(await bodies(insider)).toContain(SECRET);
  });

  it('makes items travelers-only when their last list is deleted', async () => {
    const second = (await createList(owner, 'Second').expect(201)).body.id;
    await setAudience(owner, noteId, { audience: 'followers', audienceListIds: [listId, second] }).expect(200);
    expect((await request(app).delete(`/api/account/audience-lists/${listId}`).set(auth(owner)).expect(200)).body).toEqual({ postsNowTravelersOnly: 1 }); // the photo
    expect(await itemFor(owner, noteId)).toMatchObject({ audience: 'followers', audienceListIds: [second] });
    expect((await request(app).delete(`/api/account/audience-lists/${second}`).set(auth(owner)).expect(200)).body).toEqual({ postsNowTravelersOnly: 1 });
    expect((await itemFor(owner, noteId)).audience).toBe('travelers');
    for (const user of [insider, outsider]) expect(await bodies(user)).not.toContain(SECRET);
  });

  it('removes a person\'s lists, and them from others\' lists, with their account', async () => {
    const leaving = await person('Lee');
    await followTripAs(tripId, leaving.userId);
    const mine = (await createList(owner, 'Leaving').expect(201)).body.id;
    await addPerson(owner, mine, leaving).expect(204);
    await createList(leaving, 'Theirs').expect(201);
    await db.deleteUserRecord(leaving.userId);
    expect(await db.listAudienceLists(leaving.userId)).toEqual([]);
    expect((await db.listAudienceLists(owner.userId)).find((list) => list.id === mine)?.memberUserIds).toEqual([]);
    if (isFirebase()) expect(await docs('audience_lists', [['ownerUserId', leaving.userId]])).toHaveLength(0);
  });
});
