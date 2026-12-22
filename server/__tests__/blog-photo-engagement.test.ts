import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import { deleteUserBlock, ensureUserFollowsTrip, initDb, setFeatureFlag } from '../src/db';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { addTripMember, docs, followTripAs, isFirebase, publishUploadedAsset, sql } from './providerRows';
import { cleanupTestUsersByEmail, confirmWebUser, futureDateString, loginWebUser, registerWebUser, waitFor } from './helpers';

// Step 2 of docs/social-feed-and-stories-plan.md: reactions and comments on photos, the owner's
// notification for a new comment, and blocking applied to both. Runs on pg-mem and on Firestore.
const DAY = futureDateString(30);
const password = 'Password123!';
const person = (name: string) => ({ firstName: name, lastName: 'Photo', email: `photo-engagement-${name.toLowerCase()}@example.com`, password });
const owner = person('Owner');
const traveler = person('Traveler');
const follower = person('Follower');

type Login = { token: string; id: string };
const signIn = async (user: ReturnType<typeof person>): Promise<Login> => {
  await registerWebUser(user);
  await confirmWebUser(user.email);
  const login = await loginWebUser(user);
  return { token: login.body.token, id: login.body.user.id };
};
const auth = (login: Login) => ({ Authorization: `Bearer ${login.token}` });

type Row = { category: string; body: string; dedupeKey: string | null };
const notificationsFor = async (userId: string): Promise<Row[]> => {
  if (isFirebase()) return (await docs('notifications', [['userId', userId]])).map((row) => ({ category: row.category, body: row.body, dedupeKey: row.dedupeKey ?? null }));
  return (await sql<{ category: string; body: string; dedupe_key: string | null }>('SELECT category, body, dedupe_key FROM notifications WHERE user_id = $1', [userId]))
    .rows.map((row) => ({ category: row.category, body: row.body, dedupeKey: row.dedupe_key }));
};

describe('photo reactions and comments', () => {
  let ownerLogin: Login;
  let travelerLogin: Login;
  let followerLogin: Login;
  let tripId = '';
  let assetId = '';

  const comment = (login: Login, body: string, extra: Record<string, unknown> = {}) =>
    request(app).post(`/api/trips/${tripId}/blog/asset/${assetId}/comments`).set(auth(login))
      .set('Idempotency-Key', randomUUID()).send({ body, ...extra });
  const photoComments = async (login: Login): Promise<string[]> =>
    (await request(app).get(`/api/trips/${tripId}/blog/comments`).query({ dayDate: DAY }).set(auth(login)).expect(200)).body.comments
      .filter((row: any) => row.targetKind === 'asset' && row.targetId === assetId).map((row: any) => row.body);
  const block = (by: Login, userId: string) => request(app).post('/api/safety/blocks').set(auth(by)).send({ userId }).expect(201);

  beforeAll(async () => {
    await initDb();
    for (const flag of ['trip_blog', 'trip_blog_social_layer', 'trip_blog_comments', 'trip_blog_reactions', 'trip_blog_mentions', 'trip_blog_photo_uploads', 'user_blocking']) {
      await setFeatureFlag(flag, true, null);
    }
    ownerLogin = await signIn(owner);
    travelerLogin = await signIn(traveler);
    followerLogin = await signIn(follower);
    const trip = await request(app).post('/api/trips/wizard').set(auth(ownerLogin))
      .send({ name: 'Photo Engagement Trip', startDate: DAY, endDate: DAY, participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
    await request(app).get(`/api/trips/${tripId}/blog`).set(auth(ownerLogin)).expect(200);
    await addTripMember(tripId, travelerLogin.id);
    await followTripAs(tripId, followerLogin.id);

    const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set(auth(ownerLogin))
      .set('Idempotency-Key', randomUUID()).send({ dayDate: DAY, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024 }).expect(201);
    assetId = init.body.asset.id;
    await request(app).post(`/api/trips/${tripId}/blog/media/${assetId}/complete`).set(auth(ownerLogin)).send({ physicalBytes: 1024 }).expect(200);
    await publishUploadedAsset(assetId);
  });

  afterEach(async () => {
    for (const [a, b] of [[ownerLogin, travelerLogin], [travelerLogin, ownerLogin], [ownerLogin, followerLogin], [followerLogin, ownerLogin]]) {
      await deleteUserBlock(a.id, b.id);
    }
    clearUserBlockCacheForTesting();
    if (!(await ensureUserFollowsTrip(tripId, followerLogin.id))) await followTripAs(tripId, followerLogin.id);
  });

  afterAll(async () => { await cleanupTestUsersByEmail([owner.email, traveler.email, follower.email]); });

  it('lets a traveler react to a photo and lists who reacted', async () => {
    await request(app).put(`/api/trips/${tripId}/blog/asset/${assetId}/reactions`).set(auth(travelerLogin)).send({ emoji: 'heart' }).expect(200);
    const reactors = (await request(app).get(`/api/trips/${tripId}/blog/asset/${assetId}/reactions`).set(auth(ownerLogin)).expect(200)).body.reactors;
    expect(reactors.map((row: any) => row.userId)).toContain(travelerLogin.id);
  });

  it('notifies the photo owner of a new comment, by name, but not of their own or of replies', async () => {
    const first = await comment(travelerLogin, 'What a view').expect(201);
    await waitFor(async () => (await notificationsFor(ownerLogin.id)).some((row) => row.dedupeKey === `comment:${first.body.id}:owner`));
    const row = (await notificationsFor(ownerLogin.id)).find((n) => n.dedupeKey === `comment:${first.body.id}:owner`)!;
    expect(row.category).toBe('blog_comment');
    expect(row.body).toBe('Traveler Photo commented on your photo');

    const own = await comment(ownerLogin, 'Thanks!').expect(201);
    const reply = await comment(followerLogin, 'Agreed', { parentCommentId: first.body.id }).expect(201);
    // The reply goes to the parent comment's author, not to the photo's owner.
    await waitFor(async () => (await notificationsFor(travelerLogin.id)).some((n) => n.dedupeKey === `comment:${reply.body.id}:reply`));
    const ownerKeys = (await notificationsFor(ownerLogin.id)).map((n) => n.dedupeKey);
    expect(ownerKeys).not.toContain(`comment:${own.body.id}:owner`);
    expect(ownerKeys).not.toContain(`comment:${reply.body.id}:owner`);
  });

  it('sends one notification, the mention, when the owner is also @mentioned', async () => {
    const mentioned = await comment(travelerLogin, 'Look at this', { mentions: [ownerLogin.id] }).expect(201);
    await waitFor(async () => (await notificationsFor(ownerLogin.id)).some((n) => n.dedupeKey === `comment:${mentioned.body.id}:mention`));
    expect((await notificationsFor(ownerLogin.id)).map((n) => n.dedupeKey)).not.toContain(`comment:${mentioned.body.id}:owner`);
  });

  it('hides photo comments and reactions between blocked people, both ways', async () => {
    await request(app).put(`/api/trips/${tripId}/blog/asset/${assetId}/reactions`).set(auth(followerLogin)).send({ emoji: 'fire' }).expect(200);
    await comment(followerLogin, 'Follower photo comment').expect(201);
    expect(await photoComments(ownerLogin)).toContain('Follower photo comment');

    await block(ownerLogin, followerLogin.id);
    // The block removed the follow; restore it to check that content stays hidden from a follower.
    if (!(await ensureUserFollowsTrip(tripId, followerLogin.id))) await followTripAs(tripId, followerLogin.id);
    expect(await photoComments(ownerLogin)).not.toContain('Follower photo comment');
    const reactors = (await request(app).get(`/api/trips/${tripId}/blog/asset/${assetId}/reactions`).set(auth(ownerLogin)).expect(200)).body.reactors;
    expect(reactors.map((row: any) => row.userId)).not.toContain(followerLogin.id);

    // The blocked person can't react to or comment on the blocker's photo.
    await request(app).put(`/api/trips/${tripId}/blog/asset/${assetId}/reactions`).set(auth(followerLogin)).send({ emoji: 'heart' }).expect(404);
    await comment(followerLogin, 'Another try').expect(404);
    // And no longer sees the photo's comments from the blocker.
    await comment(ownerLogin, 'Owner photo comment').expect(201);
    expect(await photoComments(followerLogin)).not.toContain('Owner photo comment');
  });

  it('does not notify the owner about a comment from someone they blocked', async () => {
    await block(ownerLogin, travelerLogin.id);
    // Travelers stay on the trip after a block, but can no longer comment on the blocker's photo.
    await comment(travelerLogin, 'Blocked comment').expect(404);
    expect((await notificationsFor(ownerLogin.id)).filter((n) => n.body === 'Traveler Photo commented on your photo')).toHaveLength(1);
  });
});
