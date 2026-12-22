import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import { createContentReport, createUserBlock, deleteUserBlock, deleteUserRecord, ensureUserFollowsTrip, importLegacyCommentReports, initDb, setFeatureFlag } from '../src/db';
import { blogEngagementRepository } from '../src/blog/engagementRepository';
import { notify } from '../src/services/notificationService';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { addTripMember, docs, followTripAs, isFirebase, publishUploadedAsset, sql } from './providerRows';
import { cleanupTestUsersByEmail, confirmWebUser, futureDateString, loginWebUser, makeAdminUser, registerWebUser, waitFor } from './helpers';

// Step 1 of docs/social-feed-and-stories-plan.md: blocking, reporting, the admin review queue and
// posting suspension. Runs on pg-mem and on Firestore (npm run test:firestore).
const DAY = futureDateString(30);
const password = 'Password123!';
const person = (name: string) => ({ firstName: name, lastName: 'Safety', email: `safety-${name.toLowerCase()}@example.com`, password });

const owner = person('Owner');
const traveler = person('Traveler');
const follower = person('Follower');
const stranger = person('Stranger');
const admin = person('Admin');

type Login = { token: string; id: string };
const signIn = async (user: ReturnType<typeof person>): Promise<Login> => {
  await registerWebUser(user);
  await confirmWebUser(user.email);
  const login = await loginWebUser(user);
  return { token: login.body.token, id: login.body.user.id };
};
const auth = (login: { token: string }) => ({ Authorization: `Bearer ${login.token}` });

const notificationsFor = async (userId: string): Promise<Array<{ category: string; dedupeKey?: string | null }>> => {
  if (isFirebase()) return (await docs('notifications', [['userId', userId]])).map((row) => ({ category: row.category, dedupeKey: row.dedupeKey }));
  return (await sql<{ category: string; dedupe_key: string | null }>('SELECT category, dedupe_key FROM notifications WHERE user_id = $1', [userId]))
    .rows.map((row) => ({ category: row.category, dedupeKey: row.dedupe_key }));
};

describe('user safety: blocking, reporting and review', () => {
  let ownerLogin: Login;
  let travelerLogin: Login;
  let followerLogin: Login;
  let strangerLogin: Login;
  let adminLogin: { token: string; userId: string };
  let tripId = '';

  const createTrip = async (login: Login, name: string): Promise<string> => {
    const trip = await request(app).post('/api/trips/wizard').set(auth(login))
      .send({ name, startDate: DAY, endDate: DAY, participants: [] }).expect(201);
    const id = trip.body.trip?.id ?? trip.body.id;
    await request(app).get(`/api/trips/${id}/blog`).set(auth(login)).expect(200);
    return id;
  };
  const postItem = async (login: Login, body: string, audience = 'followers', trip = tripId): Promise<string> =>
    (await request(app).post(`/api/trips/${trip}/blog/items`).set(auth(login))
      .send({ kindKey: 'core.text', dayDate: DAY, body, audience }).expect(201)).body.id;
  const postComment = (login: Login, itemId: string, body: string, extra: Record<string, unknown> = {}) =>
    request(app).post(`/api/trips/${tripId}/blog/item/${itemId}/comments`).set(auth(login))
      .set('Idempotency-Key', randomUUID()).send({ body, ...extra });
  const dayComments = async (login: Login): Promise<any[]> =>
    (await request(app).get(`/api/trips/${tripId}/blog/comments`).query({ dayDate: DAY }).set(auth(login)).expect(200)).body.comments;
  const blogItemBodies = async (login: Login): Promise<string[]> => {
    const blog = await request(app).get(`/api/trips/${tripId}/blog`).set(auth(login)).expect(200);
    return blog.body.days.flatMap((day: any) => day.items.map((item: any) => item.body)).filter(Boolean);
  };
  const block = (by: Login, userId: string) => request(app).post('/api/safety/blocks').set(auth(by)).send({ userId });
  const unblock = (by: Login, userId: string) => request(app).delete(`/api/safety/blocks/${userId}`).set(auth(by)).expect(204);

  beforeAll(async () => {
    await initDb();
    for (const flag of ['trip_blog', 'trip_blog_social_layer', 'trip_blog_comments', 'trip_blog_reactions', 'trip_blog_mentions', 'trip_blog_photo_uploads', 'user_blocking', 'content_reports']) {
      await setFeatureFlag(flag, true, null);
    }
    ownerLogin = await signIn(owner);
    travelerLogin = await signIn(traveler);
    followerLogin = await signIn(follower);
    strangerLogin = await signIn(stranger);
    adminLogin = await makeAdminUser(admin);
    tripId = await createTrip(ownerLogin, 'Safety Trip');
    await addTripMember(tripId, travelerLogin.id);
    await followTripAs(tripId, followerLogin.id);
  });

  // Each test starts clean: no blocks between the test people, and the follower following the trip
  // (blocking correctly removes that follow, and unblocking doesn't bring it back).
  afterEach(async () => {
    const ids = [ownerLogin, travelerLogin, followerLogin, strangerLogin].map((login) => login.id);
    for (const a of ids) for (const b of ids) if (a !== b) await deleteUserBlock(a, b);
    clearUserBlockCacheForTesting();
    if (!(await ensureUserFollowsTrip(tripId, followerLogin.id))) await followTripAs(tripId, followerLogin.id);
  });
  afterAll(async () => { await cleanupTestUsersByEmail([owner.email, traveler.email, follower.email, stranger.email, admin.email]); });

  describe('blocking', () => {
    it('blocks, lists and unblocks, and only the blocker sees the block', async () => {
      await block(travelerLogin, strangerLogin.id).expect(201);
      await block(travelerLogin, strangerLogin.id).expect(200);
      const mine = await request(app).get('/api/safety/blocks').set(auth(travelerLogin)).expect(200);
      expect(mine.body.people).toEqual([expect.objectContaining({ userId: strangerLogin.id, displayName: 'Stranger Safety' })]);
      const theirs = await request(app).get('/api/safety/blocks').set(auth(strangerLogin)).expect(200);
      expect(theirs.body.people).toEqual([]);
      await unblock(travelerLogin, strangerLogin.id);
      expect((await request(app).get('/api/safety/blocks').set(auth(travelerLogin)).expect(200)).body.people).toEqual([]);
    });

    it('refuses to block yourself or someone who does not exist', async () => {
      await block(travelerLogin, travelerLogin.id).expect(400);
      await block(travelerLogin, randomUUID()).expect(404);
      await request(app).post('/api/safety/blocks').set(auth(travelerLogin)).send({}).expect(400);
    });

    it('hides blocked people\'s posts and comments in both directions, and changes the cached page', async () => {
      const ownerItem = await postItem(ownerLogin, 'Owner post for blocking');
      const travelerItem = await postItem(travelerLogin, 'Traveler post for blocking');
      await postComment(travelerLogin, ownerItem, 'Traveler comment for blocking').expect(201);
      await postComment(ownerLogin, travelerItem, 'Owner comment for blocking').expect(201);

      const before = await request(app).get(`/api/trips/${tripId}/blog`).set(auth(ownerLogin)).expect(200);
      expect(await blogItemBodies(ownerLogin)).toContain('Traveler post for blocking');

      await block(ownerLogin, travelerLogin.id).expect(201);

      // The page's cache tag changes, so a browser holding the old page gets the new one.
      await request(app).get(`/api/trips/${tripId}/blog`).set(auth(ownerLogin)).set('If-None-Match', before.headers.etag).expect(200);
      expect(await blogItemBodies(ownerLogin)).not.toContain('Traveler post for blocking');
      expect(await blogItemBodies(travelerLogin)).not.toContain('Owner post for blocking');
      const ownerSees = JSON.stringify(await dayComments(ownerLogin));
      const travelerSees = JSON.stringify(await dayComments(travelerLogin));
      expect(ownerSees).not.toContain('Traveler comment for blocking');
      expect(travelerSees).not.toContain('Owner comment for blocking');
      // The follower, who blocked nobody, still sees both.
      expect(await blogItemBodies(followerLogin)).toEqual(expect.arrayContaining(['Owner post for blocking', 'Traveler post for blocking']));

      // Neither can comment on or react to the other's posts: to them, the post doesn't exist.
      await postComment(travelerLogin, ownerItem, 'Should not post').expect(404);
      await request(app).put(`/api/trips/${tripId}/blog/item/${ownerItem}/reactions`).set(auth(travelerLogin)).send({ emoji: 'heart' }).expect(404);

      await unblock(ownerLogin, travelerLogin.id);
      expect(await blogItemBodies(ownerLogin)).toContain('Traveler post for blocking');
    });

    it('stops follows in both directions on trips the other person owns, and leaves shared trips alone', async () => {
      const strangerTrip = await createTrip(strangerLogin, 'Stranger Trip');
      await followTripAs(strangerTrip, ownerLogin.id);
      await request(app).get(`/api/trips/${tripId}/blog`).set(auth(followerLogin)).expect(200);

      await block(ownerLogin, followerLogin.id).expect(201);
      // The follower lost access to the owner's trip.
      const followerView = await request(app).get(`/api/trips/${tripId}/blog`).set(auth(followerLogin));
      expect([403, 404]).toContain(followerView.status);
      await unblock(ownerLogin, followerLogin.id);
      // Unblocking does not restore the follow.
      const afterUnblock = await request(app).get(`/api/trips/${tripId}/blog`).set(auth(followerLogin));
      expect([403, 404]).toContain(afterUnblock.status);
      await followTripAs(tripId, followerLogin.id);

      // The blocker also stops following the blocked person's trips.
      await request(app).get(`/api/trips/${strangerTrip}/blog`).set(auth(ownerLogin)).expect(200);
      await block(ownerLogin, strangerLogin.id).expect(201);
      const ownerView = await request(app).get(`/api/trips/${strangerTrip}/blog`).set(auth(ownerLogin));
      expect([403, 404]).toContain(ownerView.status);
      await unblock(ownerLogin, strangerLogin.id);

      // Travelers on the same trip stay on it after a block.
      await block(ownerLogin, travelerLogin.id).expect(201);
      await request(app).get(`/api/trips/${tripId}/blog`).set(auth(travelerLogin)).expect(200);
      await unblock(ownerLogin, travelerLogin.id);
    });

    it('drops notifications between blocked people', async () => {
      await block(followerLogin, ownerLogin.id).expect(201);
      const dedupe = `safety-test:${randomUUID()}`;
      await notify({ userIds: [followerLogin.id, travelerLogin.id], category: 'blog_comment_reply', actorUserId: ownerLogin.id, tripId, title: 'Reply', body: 'A reply', dedupeKey: dedupe });
      expect((await notificationsFor(followerLogin.id)).some((row) => row.dedupeKey === dedupe)).toBe(false);
      expect((await notificationsFor(travelerLogin.id)).some((row) => row.dedupeKey === dedupe)).toBe(true);
      await unblock(followerLogin, ownerLogin.id);
    });

    it('only notifies @mentioned people who are on the trip and have no block with the author', async () => {
      const itemId = await postItem(ownerLogin, 'Mention target post');
      await block(travelerLogin, ownerLogin.id).expect(201);
      const comment = await postComment(ownerLogin, itemId, 'Hello all', { mentions: [followerLogin.id, strangerLogin.id, travelerLogin.id, ownerLogin.id] }).expect(201);
      const dedupe = `comment:${comment.body.id}:mention`;
      await waitFor(async () => (await notificationsFor(followerLogin.id)).some((row) => row.dedupeKey === dedupe));
      expect((await notificationsFor(strangerLogin.id)).some((row) => row.dedupeKey === dedupe)).toBe(false);
      expect((await notificationsFor(travelerLogin.id)).some((row) => row.dedupeKey === dedupe)).toBe(false);
      expect((await notificationsFor(ownerLogin.id)).some((row) => row.dedupeKey === dedupe)).toBe(false);
      await unblock(travelerLogin, ownerLogin.id);
    });
  });

  describe('reporting', () => {
    it('accepts a report once per person, and refuses your own post, bad input and content you cannot see', async () => {
      const itemId = await postItem(ownerLogin, 'A post to report');
      const report = (login: Login, body: Record<string, unknown>) => request(app).post('/api/safety/reports').set(auth(login)).send(body);
      await report(followerLogin, { targetKind: 'item', targetId: itemId, tripId, reason: 'spam' }).expect(201);
      await report(followerLogin, { targetKind: 'item', targetId: itemId, tripId, reason: 'spam' }).expect(200);
      await report(ownerLogin, { targetKind: 'item', targetId: itemId, tripId, reason: 'spam' }).expect(403);
      await report(followerLogin, { targetKind: 'item', targetId: itemId, tripId, reason: 'not-a-reason' }).expect(400);
      await report(followerLogin, { targetKind: 'recipe', targetId: itemId, tripId, reason: 'spam' }).expect(400);
      // The trip blog isn't public, so a stranger can't see the post, and is told it doesn't exist.
      await report(strangerLogin, { targetKind: 'item', targetId: itemId, tripId, reason: 'spam' }).expect(404);
      // A follower can't see posts for travelers only.
      const privateItem = await postItem(ownerLogin, 'Travelers only', 'travelers');
      await report(followerLogin, { targetKind: 'item', targetId: privateItem, tripId, reason: 'spam' }).expect(404);
      await report(strangerLogin, { targetKind: 'user', targetId: ownerLogin.id, reason: 'harassment', detail: 'Sent rude messages' }).expect(201);
      await report(strangerLogin, { targetKind: 'user', targetId: strangerLogin.id, reason: 'harassment' }).expect(403);
    });

    it('routes comment reports from the comment menu into the same queue, with the new reason', async () => {
      const itemId = await postItem(ownerLogin, 'Post with a reported comment');
      const comment = await postComment(travelerLogin, itemId, 'Reported comment text').expect(201);
      await request(app).post(`/api/trips/${tripId}/blog/comments/${comment.body.id}/report`).set(auth(followerLogin))
        .send({ reason: 'inappropriate' }).expect(204);
      const queue = await request(app).get('/api/admin/reports').set(auth(adminLogin)).expect(200);
      const entry = queue.body.entries.find((row: any) => row.targetKind === 'comment' && row.targetId === comment.body.id);
      expect(entry).toEqual(expect.objectContaining({ reportCount: 1, targetUserId: travelerLogin.id, reasons: { inappropriate: 1 } }));
      expect(entry.preview).toEqual(expect.objectContaining({ text: 'Reported comment text', status: 'visible' }));
    });

    it('copies open reports from the older comment report table, once', async () => {
      const itemId = await postItem(ownerLogin, 'Post with an old report');
      const comment = await postComment(travelerLogin, itemId, 'Old reported comment').expect(201);
      await blogEngagementRepository().reportComment(comment.body.id, followerLogin.id, 'spam', null);
      expect(await importLegacyCommentReports()).toBeGreaterThanOrEqual(1);
      await importLegacyCommentReports();
      const queue = await request(app).get('/api/admin/reports').set(auth(adminLogin)).expect(200);
      const matches = queue.body.entries.filter((row: any) => row.targetId === comment.body.id);
      expect(matches).toHaveLength(1);
      expect(matches[0].reportCount).toBe(1);
    });
  });

  describe('admin review queue', () => {
    it('is admin only', async () => {
      await request(app).get('/api/admin/reports').set(auth(ownerLogin)).expect(403);
    });

    it('lists the most-reported first and never hides anything on its own', async () => {
      const itemId = await postItem(ownerLogin, 'Often reported');
      const comment = await postComment(ownerLogin, itemId, 'Reported by three people').expect(201);
      for (const login of [travelerLogin, followerLogin]) {
        await request(app).post(`/api/trips/${tripId}/blog/comments/${comment.body.id}/report`).set(auth(login)).send({ reason: 'spam' }).expect(204);
      }
      const stored = await blogEngagementRepository().getCommentById(comment.body.id);
      expect(stored?.hiddenAt).toBeNull();
      const queue = await request(app).get('/api/admin/reports').set(auth(adminLogin)).expect(200);
      const counts = queue.body.entries.map((row: any) => row.reportCount);
      expect(counts).toEqual([...counts].sort((a: number, b: number) => b - a));
      expect(queue.body.entries.find((row: any) => row.targetId === comment.body.id).actions).toEqual(['hide', 'restore', 'dismiss']);
    });

    it('hides and restores a comment, closes its reports, and writes the audit log', async () => {
      const itemId = await postItem(ownerLogin, 'Comment to hide');
      const comment = await postComment(travelerLogin, itemId, 'Hide me').expect(201);
      await request(app).post(`/api/trips/${tripId}/blog/comments/${comment.body.id}/report`).set(auth(followerLogin)).send({ reason: 'harassment' }).expect(204);
      const resolve = (body: Record<string, unknown>) => request(app).post('/api/admin/reports/resolve').set(auth(adminLogin)).send(body);
      await resolve({ targetKind: 'comment', targetId: comment.body.id, action: 'hide' }).expect(400);
      await resolve({ targetKind: 'comment', targetId: comment.body.id, action: 'remove', reason: 'Harassment' }).expect(400);
      const hidden = await resolve({ targetKind: 'comment', targetId: comment.body.id, action: 'hide', reason: 'Harassment confirmed' }).expect(200);
      expect(hidden.body.closedReports).toBe(1);
      expect((await blogEngagementRepository().getCommentById(comment.body.id))?.hiddenAt).toBeTruthy();
      const open = await request(app).get('/api/admin/reports').set(auth(adminLogin)).expect(200);
      expect(open.body.entries.some((row: any) => row.targetId === comment.body.id)).toBe(false);
      const actioned = await request(app).get('/api/admin/reports').query({ state: 'actioned' }).set(auth(adminLogin)).expect(200);
      expect(actioned.body.entries.find((row: any) => row.targetId === comment.body.id)).toEqual(expect.objectContaining({ resolution: 'hide' }));
      await resolve({ targetKind: 'comment', targetId: comment.body.id, action: 'restore', reason: 'Mistake' }).expect(200);
      expect((await blogEngagementRepository().getCommentById(comment.body.id))?.hiddenAt).toBeNull();
      const audit = await request(app).get('/api/admin/audit-log').set(auth(adminLogin));
      if (audit.status === 200) expect(JSON.stringify(audit.body)).toContain('CONTENT_REPORT_RESOLVED');
    });

    it('removes a reported post for everyone', async () => {
      const itemId = await postItem(travelerLogin, 'Remove this post');
      await request(app).post('/api/safety/reports').set(auth(followerLogin)).send({ targetKind: 'item', targetId: itemId, tripId, reason: 'inappropriate' }).expect(201);
      await request(app).post('/api/admin/reports/resolve').set(auth(adminLogin))
        .send({ targetKind: 'item', targetId: itemId, action: 'remove', reason: 'Inappropriate content' }).expect(200);
      expect(await blogItemBodies(ownerLogin)).not.toContain('Remove this post');
      const queue = await request(app).get('/api/admin/reports').query({ state: 'actioned' }).set(auth(adminLogin)).expect(200);
      expect(queue.body.entries.find((row: any) => row.targetId === itemId).preview.status).toBe('removed');
    });

    it('hides a reported photo from followers and restores it', async () => {
      const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set(auth(travelerLogin))
        .set('Idempotency-Key', randomUUID()).send({ dayDate: DAY, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024 }).expect(201);
      const assetId = init.body.asset.id;
      await request(app).post(`/api/trips/${tripId}/blog/media/${assetId}/complete`).set(auth(travelerLogin)).send({ physicalBytes: 1024 }).expect(200);
      await publishUploadedAsset(assetId);
      const followerAssets = async () => (await request(app).get(`/api/trips/${tripId}/blog/media`).set(auth(followerLogin)).expect(200)).body.media
        .map((asset: any) => asset.id);
      expect(await followerAssets()).toContain(assetId);

      await request(app).post('/api/safety/reports').set(auth(followerLogin)).send({ targetKind: 'asset', targetId: assetId, tripId, reason: 'inappropriate' }).expect(201);
      await request(app).post('/api/admin/reports/resolve').set(auth(adminLogin))
        .send({ targetKind: 'asset', targetId: assetId, action: 'hide', reason: 'Inappropriate photo' }).expect(200);
      expect(await followerAssets()).not.toContain(assetId);
      await request(app).post('/api/admin/reports/resolve').set(auth(adminLogin))
        .send({ targetKind: 'asset', targetId: assetId, action: 'restore', reason: 'Fine after review' }).expect(200);
      expect(await followerAssets()).toContain(assetId);
    });

    it('suspends and restores posting, which still lets the person read', async () => {
      const itemId = await postItem(ownerLogin, 'Suspension post');
      const suspend = (suspended: boolean) => request(app).put(`/api/admin/users/${travelerLogin.id}/posting-suspension`).set(auth(adminLogin))
        .send({ suspended, reason: 'Repeated harassment' });
      await request(app).put(`/api/admin/users/${travelerLogin.id}/posting-suspension`).set(auth(adminLogin)).send({ suspended: true }).expect(400);
      await request(app).put(`/api/admin/users/${adminLogin.userId}/posting-suspension`).set(auth(adminLogin)).send({ suspended: true, reason: 'Testing myself' }).expect(400);
      expect((await suspend(true).expect(200)).body.suspendedAt).toBeTruthy();
      await postComment(travelerLogin, itemId, 'Suspended comment').expect(403);
      await request(app).post(`/api/trips/${tripId}/blog/items`).set(auth(travelerLogin)).send({ kindKey: 'core.text', dayDate: DAY, body: 'Suspended post' }).expect(403);
      await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set(auth(travelerLogin))
        .set('Idempotency-Key', randomUUID()).send({ dayDate: DAY, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024 }).expect(403);
      await request(app).get(`/api/trips/${tripId}/blog`).set(auth(travelerLogin)).expect(200);
      expect((await suspend(false).expect(200)).body.suspendedAt).toBeNull();
      await postComment(travelerLogin, itemId, 'Allowed again').expect(201);
    });
  });

  it('deletes the blocks and reports of a deleted account', async () => {
    const leaving = await signIn(person('Leaving'));
    await createUserBlock(leaving.id, strangerLogin.id);
    await createUserBlock(ownerLogin.id, leaving.id);
    await createContentReport({ targetKind: 'user', targetId: strangerLogin.id, tripId: null, targetUserId: strangerLogin.id, reporterUserId: leaving.id, reason: 'spam', detail: null });
    await deleteUserRecord(leaving.id);
    if (isFirebase()) {
      expect(await docs('user_blocks', [['blockerUserId', leaving.id]])).toHaveLength(0);
      expect(await docs('user_blocks', [['blockedUserId', leaving.id]])).toHaveLength(0);
      expect(await docs('content_reports', [['reporterUserId', leaving.id]])).toHaveLength(0);
    } else {
      expect((await sql('SELECT 1 FROM user_blocks WHERE blocker_user_id = $1 OR blocked_user_id = $1', [leaving.id])).rows).toHaveLength(0);
      expect((await sql('SELECT 1 FROM content_reports WHERE reporter_user_id = $1', [leaving.id])).rows).toHaveLength(0);
    }
  });
});
