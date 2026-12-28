import request from 'supertest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

// Storage is a map in memory, so the tests can see exactly which files are left.
const files = new Map<string, Buffer>();
const failing = new Set<string>();
const mockLinkEnds: number[] = [];
let signUploads = true;
jest.mock('../src/services/blogStorageClient', () => ({
  ...jest.requireActual('../src/services/blogStorageClient'),
  createBlogUploadUrl: async (key: string) => (signUploads ? `https://storage.test/put/${key}` : null),
  createBlogReadUrl: async (key: string, options?: { expiresAt?: number }) => { if (options?.expiresAt) mockLinkEnds.push(options.expiresAt); return `https://storage.test/get/${key}`; },
  objectExists: async (key: string) => files.has(key),
  downloadBlogObject: async (key: string, to: string) => { fs.writeFileSync(to, files.get(key)!); },
  uploadBlogObject: async (key: string, from: string) => { files.set(key, fs.readFileSync(from)); },
  removeBlogObject: async (key: string) => { if (failing.has(key)) throw new Error('storage is down'); files.delete(key); },
  deleteBlogObject: async (key: string) => { files.delete(key); },
}));

import { app } from '../src/app';
import * as db from '../src/db';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { synchronizeBlogVisibility } from '../src/services/blogVisibilityService';
import { renderPhoto } from '../src/services/blogMediaProcessingService';
import { clearHomeFeedCacheForTesting } from '../src/services/homeFeedService';
import { runStoryExpiryJob } from '../src/services/storyService';
import { listReportQueue, resolveReportedTarget } from '../src/services/contentReportService';
import { clearUserBlockCacheForTesting } from '../src/services/userBlockService';
import { addTripMemberWithId, docs, firestore, followTripAs, isFirebase, setDateOfBirth, sql } from './providerRows';
import { registerAndLoginWebUser } from './helpers';
import { blogMediaRepository, blogRepository } from '../src/blog/repository';
import { phonePhoto } from './photoFixture';

// Step 7 of docs/social-feed-and-stories-plan.md: photo Stories. Runs on pg-mem and on Firestore.
type Account = { token: string; userId: string };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const [DAY1, DAY2] = [day(-1), day(0)];
const HOUR = 3_600_000;

describe('stories', () => {
  let owner: Account, mate: Account, listed: Account, unlisted: Account, blogFollower: Account, stranger: Account, blocker: Account, blocked: Account;
  let publicTrip = '', privateTrip = '', listId = '', jpeg: Buffer;
  const auth = (user: Account) => ({ Authorization: `Bearer ${user.token}` });
  const person = async (firstName: string): Promise<Account> => {
    const account = await registerAndLoginWebUser({ firstName, lastName: 'Storyson', email: `story-${randomUUID()}@example.com`, password: 'secret123' });
    await setDateOfBirth(account.userId, '1990-01-01');
    return account;
  };
  const flag = async (key: string, enabled: boolean) => { await db.setFeatureFlag(key, enabled, null); clearFeatureFlagCacheForTesting(); };
  const createTrip = async (user: Account, name: string): Promise<string> => {
    const trip = await request(app).post('/api/trips/wizard').set(auth(user)).send({ name, startDate: DAY1, endDate: DAY2, participants: [] }).expect(201);
    return trip.body.trip?.id ?? trip.body.id;
  };
  const draft = (user: Account, body: Record<string, unknown> = {}) => request(app).post('/api/stories').set(auth(user))
    .send({ tripId: publicTrip, localDate: DAY2, audience: 'public', photos: [{ mimeType: 'image/jpeg', byteSize: 50_000 }], ...body });
  const put = (uploads: Array<{ uploadUrl: string }>) => uploads.forEach(({ uploadUrl }) => files.set(uploadUrl.split('/put/')[1], jpeg));
  const post = async (user: Account, body: Record<string, unknown> = {}): Promise<{ id: string; photoIds: string[] }> => {
    // The daily limit is tested on its own.
    await clearLimits();
    const created = (await draft(user, body).expect(201)).body;
    put(created.uploads);
    await request(app).post(`/api/stories/${created.id}/publish`).set(auth(user)).expect(200);
    return { id: created.id, photoIds: created.uploads.map((upload: any) => upload.photoId) };
  };
  const clearLimits = async () => {
    if (isFirebase()) { const all = (await firestore().collection('api_usage_counters').get()).docs.filter((doc) => doc.id.includes('story')); await Promise.all(all.map((doc) => doc.ref.delete())); }
    else await sql("DELETE FROM api_usage_counters WHERE window_key LIKE 'story%'");
  };
  const row = async (user: Account) => (await request(app).get('/api/stories').set(auth(user)).expect(200)).body as { mine: any[]; people: any[] };
  const seen = async (user: Account): Promise<string[]> => { const all = await row(user); return [...all.mine, ...all.people.flatMap((entry) => entry.stories)].map((story) => story.id); };
  const remove = (user: Account, id: string) => request(app).delete(`/api/stories/${id}`).set(auth(user)).expect(204);
  const storage = async (user: Account) => {
    const { visibleCommittedBytes, reservedBytes } = (await request(app).get('/api/account/blog-storage').set(auth(user)).expect(200)).body;
    return { used: visibleCommittedBytes, reserved: reservedBytes };
  };
  const filesOf = (ids: string[]) => [...files.keys()].filter((key) => ids.some((id) => key.includes(id))).map((key) => key.split('/').pop()).sort();
  const stored = async (id: string) => (isFirebase() ? (await firestore().collection('stories').doc(id).get()).data() : (await sql('SELECT * FROM stories WHERE id = $1', [id])).rows[0]);
  const expire = async (id: string) => {
    const past = new Date(Date.now() - 1000).toISOString();
    if (isFirebase()) await firestore().collection('stories').doc(id).update({ expiresAt: past });
    else await sql('UPDATE stories SET expires_at = $2 WHERE id = $1', [id, past]);
  };

  beforeAll(async () => {
    jpeg = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#3366aa' } }).jpeg()
      .withExif({ IFD0: { Make: 'SecretCam' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 51/1 30/1' } }).toBuffer();
    await db.initDb();
    for (const key of ['trip_blog', 'trip_blog_social_layer', 'trip_blog_photo_uploads', 'trip_blog_public_sharing', 'user_blocking', 'content_reports', 'blog_following', 'blog_audience_lists', 'home_feed', 'trip_stories']) await db.setFeatureFlag(key, true, null);
    clearFeatureFlagCacheForTesting();
    [owner, mate, listed, unlisted, blogFollower, stranger, blocker, blocked] = await Promise.all(['Olive', 'Mats', 'Lia', 'Una', 'Bo', 'Sid', 'Ken', 'Kay'].map(person));
    [publicTrip, privateTrip] = [await createTrip(owner, 'Harbour Week'), await createTrip(owner, 'Quiet Week')];
    for (const trip of [publicTrip, privateTrip]) {
      await addTripMemberWithId(trip, mate.userId);
      for (const follower of [listed, unlisted, blocker, blocked]) await followTripAs(trip, follower.userId);
    }
    listId = (await request(app).post('/api/account/audience-lists').set(auth(owner)).send({ name: 'Family' }).expect(201)).body.id;
    await db.addAudienceListMember(owner.userId, listId, listed.userId, 200);
    // On a list, but only a blog follower: still sees public Stories only.
    await db.addAudienceListMember(owner.userId, listId, blogFollower.userId, 200);
    await db.createBlogFollow(blogFollower.userId, owner.userId);
    await request(app).patch(`/api/trips/${privateTrip}/blog/publication/privacy`).set(auth(mate)).send({ optOut: true }).expect(200);
    await synchronizeBlogVisibility(publicTrip);
    await request(app).post('/api/safety/blocks').set(auth(blocker)).send({ userId: owner.userId }).expect(201);
    await request(app).post('/api/safety/blocks').set(auth(owner)).send({ userId: blocked.userId }).expect(201);
    clearUserBlockCacheForTesting();
  });

  beforeEach(() => { signUploads = true; failing.clear(); clearHomeFeedCacheForTesting(); });

  it('shows each audience to exactly the right people, on a public blog and on a private one', async () => {
    const audiences = { travelers: { audience: 'travelers' }, followers: { audience: 'followers' }, list: { audience: 'followers', audienceListIds: [listId] }, public: { audience: 'public' } };
    const all = ['travelers', 'followers', 'list', 'public'];
    const expected: Array<[string, Account, string[], string[]]> = [
      ['author', owner, all, all], ['traveler', mate, all, all],
      ['Trip Follower on the list', listed, ['followers', 'list', 'public'], ['followers', 'list', 'public']],
      ['Trip Follower not on the list', unlisted, ['followers', 'public'], ['followers', 'public']],
      ['blog follower, also on the list', blogFollower, ['public'], []],
      ['stranger', stranger, [], []],
      ['someone who blocked the author', blocker, [], []], ['someone the author blocked', blocked, [], []],
    ];
    for (const [trip, column] of [[publicTrip, 2], [privateTrip, 3]] as const) {
      const ids: Record<string, string> = {};
      for (const [name, body] of Object.entries(audiences)) ids[name] = (await post(owner, { ...body, tripId: trip })).id;
      for (const entry of expected) {
        const visible = await seen(entry[1]);
        expect([entry[0], trip === publicTrip, all.filter((name) => visible.includes(ids[name]))]).toEqual([entry[0], trip === publicTrip, entry[column]]);
        // Reacting is a way to ask about a Story directly, and must agree with the row.
        if (entry[1] !== owner) for (const name of all) await request(app).put(`/api/stories/${ids[name]}/reaction`).set(auth(entry[1])).send({ emoji: 'heart' }).expect(entry[column].includes(name) ? 200 : 404);
      }
      for (const id of Object.values(ids)) await remove(owner, id);
    }
    await request(app).get('/api/stories').expect(401);
  });

  it('never appears in the trip blog, the public page or the Home feed', async () => {
    const { id, photoIds } = await post(owner, { caption: 'Only for a day' });
    const pages = [
      (await request(app).get(`/api/trips/${publicTrip}/blog`).set(auth(mate)).expect(200)).text,
      (await request(app).get(`/api/trips/${publicTrip}/blog/media`).set(auth(mate)).expect(200)).text,
      (await request(app).get('/api/feed').query({ refresh: '1' }).set(auth(mate)).expect(200)).text,
      (await request(app).get(`/public/blog${(await row(blogFollower)).people[0].stories[0].publicPath}`).expect(200)).text,
    ];
    for (const page of pages) for (const secret of [id, photoIds[0], 'Only for a day']) expect(page).not.toContain(secret);
    await remove(owner, id);
  });

  it('gives a blog follower the public page and no trip or account id, and tells nobody the audience', async () => {
    const { id } = await post(owner, { audience: 'followers', audienceListIds: [listId] });
    const open = await post(owner, { caption: 'Hello' });
    const page = await row(blogFollower);
    expect(page.people).toEqual([expect.objectContaining({ name: 'Olive S.', stories: [expect.objectContaining({ id: open.id, tripId: null, own: null, caption: 'Hello', publicPath: expect.stringMatching(/^\/[^/]+\/[^/]+$/) })] })]);
    // Photo addresses are signed and hold the author's id in their path, as blog photos already do.
    const text = JSON.stringify(page, (key, value) => (key === 'url' || key === 'thumbnailUrl' ? undefined : value));
    for (const secret of [publicTrip, owner.userId, 'Storyson', '@example.com']) expect(text).not.toContain(secret);
    expect(JSON.stringify(await row(listed))).not.toContain(listId);
    expect((await row(owner)).mine.find((story) => story.id === id).own).toMatchObject({ audience: 'followers', audienceListIds: [listId] });
    await remove(owner, id);
    await remove(owner, open.id);
  });

  it('stops showing a public Story once the blog is private or its author leaves the trip', async () => {
    const helper = await person('Hal');
    const { memberId } = await addTripMemberWithId(publicTrip, helper.userId);
    await db.createBlogFollow(blogFollower.userId, helper.userId);
    const { id } = await post(helper);
    expect(await seen(blogFollower)).toEqual([id]);
    await request(app).patch(`/api/trips/${publicTrip}/blog/publication/privacy`).set(auth(mate)).send({ optOut: true }).expect(200);
    expect(await seen(blogFollower)).toEqual([]);
    await request(app).patch(`/api/trips/${publicTrip}/blog/publication/privacy`).set(auth(mate)).send({ optOut: false }).expect(200);
    expect(await seen(blogFollower)).toEqual([id]);
    if (isFirebase()) await firestore().collection('group_members').doc(memberId).update({ removedAt: new Date().toISOString() });
    else await sql('UPDATE group_members SET removed_at = NOW() WHERE id = $1', [memberId]);
    expect(await seen(blogFollower)).toEqual([]);
    await remove(helper, id);
  });

  it('removes camera and location details, and the original file', async () => {
    const { id, photoIds } = await post(owner);
    expect(filesOf(photoIds)).toEqual(['primary.jpg', 'thumb.jpg']);
    for (const [key, data] of files) if (key.includes(photoIds[0])) { expect((await sharp(data).metadata()).exif).toBeUndefined(); expect(data.includes('SecretCam')).toBe(false); }
    expect((await sharp(jpeg).metadata()).exif?.includes('SecretCam')).toBe(true);
    await remove(owner, id);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-test-'));
    fs.writeFileSync(path.join(dir, 'in'), 'not a picture');
    await expect(renderPhoto(owner.userId, 'x', path.join(dir, 'in'), dir)).rejects.toThrow();
    fs.rmSync(dir, { recursive: true });
  });

  it('gives out photo links for an hour at most, and never past the end of the Story', async () => {
    const { id } = await post(owner);
    mockLinkEnds.length = 0;
    await row(mate);
    expect(mockLinkEnds.length).toBeGreaterThan(0);
    for (const end of mockLinkEnds) { expect(end).toBeLessThanOrEqual(Date.now() + HOUR); expect(end).toBeGreaterThan(Date.now() + HOUR - 60_000); }
    const soon = new Date(Date.now() + 10 * 60_000).toISOString();
    if (isFirebase()) await firestore().collection('stories').doc(id).update({ expiresAt: soon });
    else await sql('UPDATE stories SET expires_at = $2 WHERE id = $1', [id, soon]);
    mockLinkEnds.length = 0;
    await row(mate);
    expect(new Set(mockLinkEnds)).toEqual(new Set([Date.parse(soon)]));
    await remove(owner, id);
  });

  it('checks what is posted, and by whom', async () => {
    for (const [body, status] of [
      [{ audience: ['travelers'] }, 400], [{ audience: undefined }, 400], [{ localDate: day(5) }, 400], [{ localDate: 'soon' }, 400], [{ caption: 'x'.repeat(201) }, 400], [{ photos: [] }, 400],
      [{ photos: [{ mimeType: 'video/mp4', byteSize: 10 }] }, 400], [{ photos: [{ mimeType: 'image/jpeg', byteSize: 21 * 1024 * 1024 }] }, 400], [{ audience: 'followers', audienceListIds: [randomUUID()] }, 400],
    ] as Array<[Record<string, unknown>, number]>) await draft(owner, body).expect(status);
    await draft(listed).expect(403);
    await draft(stranger).expect(403);
    const { id, uploads } = (await draft(owner).expect(201)).body;
    expect(await seen(owner)).toEqual([]);
    await request(app).post(`/api/stories/${id}/publish`).set(auth(owner)).expect(409);
    await request(app).post(`/api/stories/${id}/publish`).set(auth(mate)).expect(404);
    files.set(uploads[0].uploadUrl.split('/put/')[1], Buffer.from('not a picture'));
    await request(app).post(`/api/stories/${id}/publish`).set(auth(owner)).expect(422);
    files.set(uploads[0].uploadUrl.split('/put/')[1], Buffer.concat([jpeg, Buffer.alloc(50_001)]));
    await request(app).post(`/api/stories/${id}/publish`).set(auth(owner)).expect(413);
    put(uploads);
    const first = await request(app).post(`/api/stories/${id}/publish`).set(auth(owner)).expect(200);
    expect(Date.parse(first.body.expiresAt) - Date.now()).toBeGreaterThan(23.9 * HOUR);
    expect((await request(app).post(`/api/stories/${id}/publish`).set(auth(owner)).expect(200)).body).toEqual(first.body);
    await request(app).delete(`/api/stories/${id}`).set(auth(mate)).expect(404);
    await db.setUserPostingSuspended(owner.userId, true);
    await draft(owner).expect(403);
    await db.setUserPostingSuspended(owner.userId, false);
    await remove(owner, id);
  });

  it('allows 20 photos a day, all of a Story or none of it', async () => {
    await clearLimits();
    const photos = (count: number) => ({ photos: Array.from({ length: count }, () => ({ mimeType: 'image/jpeg', byteSize: 1000 })) });
    await draft(mate, photos(11)).expect(400);
    await draft(mate, photos(10)).expect(201);
    await draft(mate, photos(8)).expect(201);
    expect((await draft(mate, photos(3)).expect(429)).body.code).toBe('STORY_LIMIT_REACHED');
    await draft(mate, photos(2)).expect(201);
    await clearLimits();
  });

  it('uses storage only while a Story is live, and cleans up an abandoned draft', async () => {
    const before = await storage(owner);
    await clearLimits();
    const abandoned = (await draft(owner).expect(201)).body;
    put(abandoned.uploads);
    expect(await storage(owner)).toEqual({ used: before.used, reserved: before.reserved + 50_000 });
    const { id, photoIds } = await post(owner);
    const size = [...files].filter(([key]) => key.includes(photoIds[0])).reduce((sum, [, data]) => sum + data.length, 0);
    expect(await storage(owner)).toEqual({ used: before.used + size, reserved: before.reserved + 50_000 });
    await expire(abandoned.id);
    await expire(id);
    expect(await seen(mate)).toEqual([]);
    expect(await seen(owner)).toEqual([]);
    // Two servers at once, then again.
    const counts = await Promise.all([runStoryExpiryJob(), runStoryExpiryJob()]);
    expect(counts[0] + counts[1]).toBe(2);
    expect(await runStoryExpiryJob()).toBe(0);
    expect(await storage(owner)).toEqual(before);
    expect(filesOf([...photoIds, abandoned.uploads[0].photoId])).toEqual([]);
    expect(await stored(id)).toBeUndefined();
  });

  it('tries again when a photo file could not be deleted', async () => {
    const before = await storage(owner);
    const { id, photoIds } = await post(owner);
    failing.add([...files.keys()].find((key) => key.includes(photoIds[0]) && key.endsWith('thumb.jpg'))!);
    await remove(owner, id);
    expect(await seen(mate)).toEqual([]);
    expect(await stored(id)).toBeDefined();
    expect((await storage(owner)).used).toBeGreaterThan(before.used);
    failing.clear();
    expect(await runStoryExpiryJob()).toBe(0);
    const past = new Date(Date.now() - 1000).toISOString();
    if (isFirebase()) await firestore().collection('stories').doc(id).update({ leaseUntil: past });
    else await sql('UPDATE stories SET lease_until = $2 WHERE id = $1', [id, past]);
    expect(await runStoryExpiryJob()).toBe(1);
    expect(filesOf(photoIds)).toEqual([]);
    expect(await storage(owner)).toEqual(before);
  });

  it('adds the photos to the day for the same people, and keeps them after the Story ends', async () => {
    const before = await storage(owner);
    const { id, photoIds } = await post(owner, { audience: 'followers', audienceListIds: [listId], caption: 'Sunset', photos: [{ mimeType: 'image/jpeg', byteSize: 50_000, altText: 'A red sky' }, { mimeType: 'image/jpeg', byteSize: 50_000 }] });
    const live = await storage(owner);
    await request(app).post(`/api/stories/${id}/keep`).set(auth(mate)).expect(404);
    await request(app).post(`/api/stories/${id}/keep`).set(auth(owner)).expect(200);
    await request(app).post(`/api/stories/${id}/keep`).set(auth(owner)).expect(200);
    const media = async (user: Account) => (await request(app).get(`/api/trips/${publicTrip}/blog/media`).set(auth(user)).expect(200)).body.media;
    expect(await media(owner)).toEqual(expect.arrayContaining([expect.objectContaining({ id: photoIds[0], dayDate: DAY2, caption: 'Sunset', altText: 'A red sky', state: 'ready' }), expect.objectContaining({ id: photoIds[1], caption: null })]));
    expect((await media(listed)).map((asset: any) => asset.id).sort()).toEqual([...photoIds].sort());
    expect(await media(unlisted)).toEqual([]);
    const feed = (await request(app).get('/api/feed').query({ refresh: '1' }).set(auth(listed)).expect(200)).body;
    expect(feed.days).toEqual([expect.objectContaining({ localDate: DAY2, photoCount: 2 })]);
    expect(await storage(owner)).toEqual(live);
    await expire(id);
    expect(await runStoryExpiryJob()).toBe(1);
    expect(filesOf(photoIds)).toEqual(['primary.jpg', 'primary.jpg', 'thumb.jpg', 'thumb.jpg']);
    expect(await storage(owner)).toEqual(live);
    expect(live.used).toBeGreaterThan(before.used);
    expect(await media(listed)).toHaveLength(2);
  });

  it('shows reactions to the author only, by name, without people they blocked', async () => {
    const { id } = await post(owner);
    await request(app).put(`/api/stories/${id}/reaction`).set(auth(mate)).send({ emoji: 'fire' }).expect(200);
    await request(app).put(`/api/stories/${id}/reaction`).set(auth(blogFollower)).send({ emoji: 'heart' }).expect(200);
    await request(app).put(`/api/stories/${id}/reaction`).set(auth(blogFollower)).send({ emoji: 'wow' }).expect(200);
    await request(app).put(`/api/stories/${id}/reaction`).set(auth(mate)).send({ emoji: 'nope' }).expect(400);
    await request(app).put(`/api/stories/${id}/reaction`).set(auth(owner)).send({ emoji: 'heart' }).expect(400);
    const reactions = async () => (await row(owner)).mine[0].own.reactions.sort((a: any, b: any) => a.name.localeCompare(b.name));
    expect(await reactions()).toEqual([{ emoji: 'wow', name: 'Bo S.' }, { emoji: 'fire', name: 'Mats S.' }]);
    expect((await row(mate)).people[0].stories[0]).toMatchObject({ myReaction: 'fire', own: null });
    await request(app).put(`/api/stories/${id}/reaction`).set(auth(mate)).send({ emoji: null }).expect(200);
    expect(await reactions()).toEqual([{ emoji: 'wow', name: 'Bo S.' }]);
    await request(app).post(`/api/stories/${id}/block`).set(auth(blogFollower)).expect(200);
    clearUserBlockCacheForTesting();
    expect(await seen(blogFollower)).toEqual([]);
    expect(await reactions()).toEqual([]);
    await db.deleteUserBlock(blogFollower.userId, owner.userId);
    await db.createBlogFollow(blogFollower.userId, owner.userId);
    clearUserBlockCacheForTesting();
    await remove(owner, id);
  });

  it('lets an admin hide a reported Story at once, with its blog copies', async () => {
    const { id, photoIds } = await post(owner);
    const report = (user: Account) => request(app).post('/api/safety/reports').set(auth(user)).send({ targetKind: 'story', targetId: id, reason: 'inappropriate' });
    await report(stranger).expect(404);
    await report(owner).expect(403);
    await report(blogFollower).expect(201);
    await request(app).post(`/api/stories/${id}/keep`).set(auth(owner)).expect(200);
    const entry = async () => (await listReportQueue('open')).find((item) => item.targetId === id);
    expect(await entry()).toMatchObject({ targetKind: 'story', tripId: publicTrip, targetUserId: owner.userId, preview: { status: 'visible', imageUrl: expect.stringContaining(photoIds[0]) } });
    await resolveReportedTarget({ userId: mate.userId }, { targetKind: 'story', targetId: id, action: 'hide', reason: 'test' });
    expect(await seen(mate)).toEqual([]);
    expect((await row(owner)).mine[0].own.hidden).toBe(true);
    const followerMedia = async () => (await request(app).get(`/api/trips/${publicTrip}/blog/media`).set(auth(unlisted)).expect(200)).body.media.map((asset: any) => asset.id);
    expect(await followerMedia()).not.toContain(photoIds[0]);
    await resolveReportedTarget({ userId: mate.userId }, { targetKind: 'story', targetId: id, action: 'restore', reason: 'test' });
    expect(await seen(mate)).toEqual([id]);
    expect(await followerMedia()).toContain(photoIds[0]);
    await expire(id);
    await runStoryExpiryJob();
    expect(await stored(id)).toBeFalsy();
    await resolveReportedTarget({ userId: mate.userId }, { targetKind: 'story', targetId: id, action: 'hide', reason: 'expired' });
    expect(await followerMedia()).not.toContain(photoIds[0]);
    await resolveReportedTarget({ userId: mate.userId }, { targetKind: 'story', targetId: id, action: 'restore', reason: 'expired' });
    expect(await followerMedia()).toContain(photoIds[0]);
  });

  it('cleans up after a deleted account', async () => {
    const leaving = await person('Lee');
    await addTripMemberWithId(publicTrip, leaving.userId);
    const { id, photoIds } = await post(leaving);
    const other = await post(owner);
    await request(app).put(`/api/stories/${other.id}/reaction`).set(auth(leaving)).send({ emoji: 'heart' }).expect(200);
    await db.deleteUserRecord(leaving.userId);
    expect(await seen(mate)).toEqual([other.id]);
    expect((await row(owner)).mine[0].own.reactions).toEqual([]);
    expect(await runStoryExpiryJob()).toBeGreaterThanOrEqual(1);
    expect(await stored(id)).toBeUndefined();
    expect(filesOf(photoIds)).toEqual([]);
    await remove(owner, other.id);
    if (isFirebase()) expect(await docs('story_reactions')).toHaveLength(0);
  });

  it('works without a storage service, for local development', async () => {
    const local = jest.spyOn(require('../src/env'), 'isLocalEnv').mockReturnValue(false);
    signUploads = false;
    try {
      await draft(owner).expect(503);
      local.mockReturnValue(true);
      await clearLimits();
      const { id, uploads } = (await draft(owner).expect(201)).body;
      expect(uploads[0].uploadUrl).toBeNull();
      await request(app).post(`/api/stories/${id}/publish`).set(auth(owner)).expect(200);
      expect((await row(owner)).mine[0].photos[0].url).toBeNull();
      await remove(owner, id);
    } finally { local.mockRestore(); }
  });

  it('is off unless switched on, and still cleans up while off', async () => {
    const { id } = await post(owner);
    await flag('trip_stories', false);
    await request(app).get('/api/stories').set(auth(owner)).expect(404);
    await draft(owner).expect(404);
    await request(app).post('/api/safety/reports').set(auth(mate)).send({ targetKind: 'story', targetId: id, reason: 'spam' }).expect(404);
    await expire(id);
    expect(await runStoryExpiryJob()).toBeGreaterThanOrEqual(1);
    await flag('trip_stories', true);
  });

  it('keeps when, where and how a photo was taken when it is added to the day, and never shows readers', async () => {
    const plain = jpeg;
    const trip = await createTrip(owner, 'Photo details');
    await blogRepository().updateBlogMeta(owner.userId, trip, { photoLocationEnabled: true });
    try {
      jpeg = await phonePhoto(`${DAY1}T09:30:00`);
      const { id, photoIds } = await post(owner, { tripId: trip, audience: 'followers' });
      expect(JSON.stringify(await row(owner))).not.toMatch(/captured|iPhone/);
      await request(app).post(`/api/stories/${id}/keep`).set(auth(owner)).expect(200);
      const kept = (await blogMediaRepository().listMedia(owner.userId, trip)).find((photo) => photo.id === photoIds[0])!;
      // It stays on the Story's day, whatever day the photo is from.
      expect(kept).toMatchObject({ dayDate: DAY2, capturedLat: 38.7, photoDetails: { cameraModel: 'iPhone 17', aperture: 1.78 } });
      expect(new Date(kept.capturedAt as any).toISOString().slice(0, 10)).toBe(DAY1);
      await remove(owner, id);
    } finally { jpeg = plain; }
  });
});
