import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { app } from '../src/app';
import { initDb, setFeatureFlag } from '../src/db';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { addTripMember, reactionRows } from './providerRows';
import { cleanupTestUsersByEmail, confirmWebUser, futureDateString, loginWebUser, registerWebUser } from './helpers';

describe('trip blog photo galleries', () => {
  const owner = { firstName: 'Gallery', lastName: 'Poster', email: 'blog-gallery@example.com', password: 'Password123!' };
  let token = '';
  let tripId = '';
  const day = futureDateString();
  const nextDay = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

  const uploadPhoto = async (idempotencyKey: string, galleryItemId?: string) => {
    const init = await request(app)
      .post(`/api/trips/${tripId}/blog/media/upload-init`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, ...(galleryItemId ? { galleryItemId } : {}) });
    if (init.status !== 201) return init;
    await request(app).post(`/api/trips/${tripId}/blog/media/${init.body.asset.id}/complete`).set('Authorization', `Bearer ${token}`).send({ physicalBytes: 1024 }).expect(200);
    return init;
  };

  const send = (method: 'put' | 'post', url: string, body: object, as = token) =>
    request(app)[method](`/api/trips/${tripId}/blog${url}`).set('Authorization', `Bearer ${as}`).send(body);
  const makeGallery = (body: object = {}, key = randomUUID()) =>
    send('post', '/items', { kindKey: 'core.gallery', dayDate: day, ...body }).set('Idempotency-Key', key);
  const findItem = async (id: string) => (await getDay()).items.find((item: any) => item.id === id);

  const getDay = async (localDate = day) => {
    const blog = await request(app).get(`/api/trips/${tripId}/blog`).set('Authorization', `Bearer ${token}`).expect(200);
    return blog.body.days.find((candidate: any) => candidate.localDate === localDate);
  };

  beforeAll(async () => {
    await initDb();
    await setFeatureFlag('trip_blog', true, null);
    await setFeatureFlag('trip_blog_photo_uploads', true, null);
    await setFeatureFlag('trip_blog_galleries', true, null);
    await setFeatureFlag('trip_blog_social_layer', true, null);
    await setFeatureFlag('trip_blog_reactions', true, null);
    await registerWebUser(owner);
    await confirmWebUser(owner.email);
    token = (await loginWebUser(owner)).body.token;
    const trip = await request(app).post('/api/trips/wizard').set('Authorization', `Bearer ${token}`).send({ name: 'Gallery Trip', startDate: day, endDate: nextDay, participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
  });
  afterAll(async () => { await cleanupTestUsersByEmail([owner.email]); });

  it('organizes selected photos together, keeps their asset IDs, and releases storage when deleted', async () => {
    const headline = 'An evening in Kyoto';
    const dayVersion = (await getDay()).updateVersion;
    await request(app).patch(`/api/trips/${tripId}/blog/days/${day}`).set('Authorization', `Bearer ${token}`)
      .send({ headline, updateVersion: dayVersion }).expect(200);
    expect((await makeGallery().expect(201)).body.caption).toBe(headline);
    const photos = [];
    for (const key of ['batch-first', 'batch-second']) {
      const uploaded = await uploadPhoto(key);
      expect(uploaded.status).toBe(201);
      photos.push({ id: uploaded.body.asset.id, itemId: uploaded.body.asset.blogItemId });
    }
    const group = { action: 'move', sourceDate: day, date: day, destination: 'new_mosaic', photos };
    await send('post', '/media/organize', group).expect(204);
    await send('post', '/media/organize', group).expect(409);
    const ids = photos.map(({ id }) => id);
    const mosaic = (await getDay()).items.find((item: any) => item.assets?.some((asset: any) => asset.id === ids[0]));
    expect(mosaic.assets.map((asset: any) => asset.id)).toEqual(ids);
    expect(mosaic.caption).toBe(headline);

    const galleryPhotos = ids.map((id) => ({ id, itemId: mosaic.id }));
    await send('post', '/media/organize', { action: 'move', sourceDate: day, date: nextDay, destination: 'day', photos: galleryPhotos }).expect(204);
    expect(await findItem(mosaic.id)).toBeUndefined();
    const moved = (await getDay(nextDay)).items.filter((item: any) => ids.includes(item.assetId));
    expect(moved).toHaveLength(2);
    expect(moved.every((item: any) => item.audience === mosaic.audience && item.kindKey === 'media.photo')).toBe(true);

    const newMosaic = (await makeGallery({ dayDate: nextDay }).expect(201)).body;
    expect(newMosaic.caption).toBe(nextDay);
    const destination = newMosaic.id;
    await send('post', '/media/organize', { action: 'move', sourceDate: nextDay, date: nextDay, destination: 'mosaic',
      mosaicId: destination, photos: moved.map((item: any) => ({ id: item.assetId, itemId: item.id })) }).expect(204);
    const storage = async () => (await request(app).get('/api/account/blog-storage').set('Authorization', `Bearer ${token}`).expect(200)).body;
    const before = (await storage()).visibleCommittedBytes;
    await send('post', '/media/organize', { action: 'delete', sourceDate: nextDay,
      photos: [{ id: ids[0], itemId: destination }, { id: randomUUID(), itemId: destination }] }).expect(409);
    expect((await getDay(nextDay)).items.find((item: any) => item.id === destination).assets).toHaveLength(2);
    await send('post', '/media/organize', { action: 'delete', sourceDate: nextDay,
      photos: ids.map((id) => ({ id, itemId: destination })) }).expect(204);
    expect((await getDay(nextDay)).items.find((item: any) => item.id === destination)).toBeUndefined();
    expect((await storage()).visibleCommittedBytes).toBe(before - 2048);
  });

  it('rejects creating a gallery item while the flag is disabled', async () => {
    await setFeatureFlag('trip_blog_galleries', false, null);
    clearFeatureFlagCacheForTesting();
    await request(app).post(`/api/trips/${tripId}/blog/items`).set('Authorization', `Bearer ${token}`).send({ kindKey: 'core.gallery', dayDate: day }).expect(404);
    await setFeatureFlag('trip_blog_galleries', true, null);
    clearFeatureFlagCacheForTesting();
  });

  it('creates a gallery item and groups uploaded photos under it, ordered by position', async () => {
    const created = await request(app).post(`/api/trips/${tripId}/blog/items`).set('Authorization', `Bearer ${token}`).send({ kindKey: 'core.gallery', dayDate: day }).expect(201);
    expect(created.body.kindKey).toBe('core.gallery');
    const galleryId = created.body.id;

    await uploadPhoto('gallery-photo-1', galleryId);
    await uploadPhoto('gallery-photo-2', galleryId);
    await uploadPhoto('gallery-photo-3', galleryId);

    const dayResult = await getDay();
    const galleryItem = dayResult.items.find((item: any) => item.id === galleryId);
    expect(galleryItem).toBeDefined();
    expect(galleryItem.kindKey).toBe('core.gallery');
    expect(galleryItem.assets).toHaveLength(3);
    expect(galleryItem.assets.map((a: any) => a.position)).toEqual([0, 1, 2]);
    // Each asset inside the gallery keeps its own media kindKey so BlogMediaPreview renders it
    // unmodified, distinct from the parent gallery item's kindKey.
    expect(galleryItem.assets.every((a: any) => a.kindKey === 'media.photo')).toBe(true);
  });

  it('still creates a standalone item for an upload with no galleryItemId (regression)', async () => {
    await uploadPhoto('standalone-photo-1');
    const dayResult = await getDay();
    const standalone = dayResult.items.find((item: any) => item.assetId && item.kindKey === 'media.photo' && !item.assets);
    expect(standalone).toBeDefined();
  });

  it('rejects joining a nonexistent or foreign gallery item', async () => {
    await uploadPhoto('bad-gallery-1', '00000000-0000-0000-0000-000000000000').then((res) => expect(res.status).toBe(400));

    const otherOwner = { firstName: 'Other', lastName: 'Owner', email: 'blog-gallery-other@example.com', password: 'Password123!' };
    await registerWebUser(otherOwner);
    await confirmWebUser(otherOwner.email);
    const otherToken = (await loginWebUser(otherOwner)).body.token;
    const otherTrip = await request(app).post('/api/trips/wizard').set('Authorization', `Bearer ${otherToken}`).send({ name: 'Other Trip', startDate: day, endDate: day, participants: [] }).expect(201);
    const otherTripId = otherTrip.body.trip?.id ?? otherTrip.body.id;
    const otherGallery = await request(app).post(`/api/trips/${otherTripId}/blog/items`).set('Authorization', `Bearer ${otherToken}`).send({ kindKey: 'core.gallery', dayDate: day }).expect(201);

    await uploadPhoto('bad-gallery-2', otherGallery.body.id).then((res) => expect(res.status).toBe(400));
    await cleanupTestUsersByEmail([otherOwner.email]);
  });

  it('enforces maxAssetsPerGallery', async () => {
    const galleryId = (await makeGallery()).body.id;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-limit-test-'));
    const configPath = path.join(tempDir, 'api-limits.yaml');
    fs.writeFileSync(configPath, 'caching:\n  tripBlog:\n    maxAssetsPerGallery: 1\n');
    const originalConfigPath = process.env.API_LIMITS_CONFIG_PATH;
    process.env.API_LIMITS_CONFIG_PATH = configPath;
    try {
      await uploadPhoto('limit-photo-1', galleryId).then((res) => expect(res.status).toBe(201));
      await uploadPhoto('limit-photo-2', galleryId).then((res) => expect(res.status).toBe(400));
    } finally {
      if (originalConfigPath === undefined) delete process.env.API_LIMITS_CONFIG_PATH;
      else process.env.API_LIMITS_CONFIG_PATH = originalConfigPath;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('removes a single gallery photo, keeping the rest; removing the last photo removes the gallery', async () => {
    const created = await request(app).post(`/api/trips/${tripId}/blog/items`).set('Authorization', `Bearer ${token}`).send({ kindKey: 'core.gallery', dayDate: day }).expect(201);
    const galleryId = created.body.id;
    const first = await uploadPhoto('remove-photo-1', galleryId);
    const second = await uploadPhoto('remove-photo-2', galleryId);

    let dayResult = await getDay();
    let galleryItem = dayResult.items.find((item: any) => item.id === galleryId);
    expect(galleryItem.assets).toHaveLength(2);
    const firstAssetId = first.body.asset.id;
    const secondAssetId = second.body.asset.id;
    for (const assetId of [firstAssetId, secondAssetId]) {
      await request(app).put(`/api/trips/${tripId}/blog/asset/${assetId}/reactions`)
        .set('Authorization', `Bearer ${token}`).send({ emoji: 'heart' }).expect(200);
    }
    await request(app).put(`/api/trips/${tripId}/blog/item/${galleryId}/reactions`)
      .set('Authorization', `Bearer ${token}`).send({ emoji: 'clap' }).expect(200);

    await request(app).delete(`/api/trips/${tripId}/blog/media/${firstAssetId}`).set('Authorization', `Bearer ${token}`).expect(204);
    dayResult = await getDay();
    galleryItem = dayResult.items.find((item: any) => item.id === galleryId);
    expect(galleryItem.assets).toHaveLength(1);
    const afterFirst = (await reactionRows([firstAssetId, secondAssetId])).filter((row) => row.targetKind === 'asset');
    expect(afterFirst.map((row) => row.targetId)).toEqual([secondAssetId]);
    expect((await reactionRows([galleryId])).filter((row) => row.targetKind === 'item')).toHaveLength(1);

    const remainingAssetId = galleryItem.assets[0].assetId;
    await request(app).delete(`/api/trips/${tripId}/blog/media/${remainingAssetId}`).set('Authorization', `Bearer ${token}`).expect(204);
    dayResult = await getDay();
    expect(dayResult.items.find((item: any) => item.id === galleryId)).toBeUndefined();
    expect(await reactionRows([galleryId, secondAssetId])).toHaveLength(0);
  });

  it('rejects removing a single asset from a standalone (non-gallery) item', async () => {
    const standalone = await uploadPhoto('standalone-for-reject');
    await request(app).delete(`/api/trips/${tripId}/blog/media/${standalone.body.asset.id}`).set('Authorization', `Bearer ${token}`).expect(400);
  });

  it('whole-gallery delete via DELETE /blog/items/:itemId hides all member assets at once', async () => {
    const created = await request(app).post(`/api/trips/${tripId}/blog/items`).set('Authorization', `Bearer ${token}`).send({ kindKey: 'core.gallery', dayDate: day }).expect(201);
    const galleryId = created.body.id;
    await uploadPhoto('whole-delete-1', galleryId);
    await uploadPhoto('whole-delete-2', galleryId);

    const dayResult = await getDay();
    const galleryItem = dayResult.items.find((item: any) => item.id === galleryId);
    expect(galleryItem.assets).toHaveLength(2);

    await request(app).delete(`/api/trips/${tripId}/blog/items/${galleryId}`).set('Authorization', `Bearer ${token}`).send({ version: galleryItem.version }).expect(204);

    const afterDelete = await getDay();
    expect(afterDelete.items.find((item: any) => item.id === galleryId)).toBeUndefined();
    const mediaList = await request(app).get(`/api/trips/${tripId}/blog/media`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(mediaList.body.media.some((asset: any) => asset.blogItemId === galleryId)).toBe(false);
  });

  it('keeps several mosaics on one day, each with its own caption and reactions', async () => {
    const [beach, market] = await Promise.all([makeGallery({ caption: ' The beach ' }), makeGallery({ caption: 'The market' })]);
    const photo = await uploadPhoto('several-beach', beach.body.id);
    await uploadPhoto('several-market', market.body.id);
    await send('put', `/item/${beach.body.id}/reactions`, { emoji: 'heart' }).expect(200);
    await send('put', `/asset/${photo.body.asset.id}/reactions`, { emoji: 'clap' }).expect(200);

    const [first, second] = [await findItem(beach.body.id), await findItem(market.body.id)];
    expect([first.caption, second.caption]).toEqual(['The beach', 'The market']);
    expect(first.engagement).toMatchObject({ reactionTotal: 1, userReaction: 'heart' });
    expect(first.assets[0].engagement).toMatchObject({ reactionTotal: 1, userReaction: 'clap' });
    expect(second.engagement).toMatchObject({ reactionTotal: 0, userReaction: null });
  });

  it('makes one mosaic when the same request is sent twice', async () => {
    const key = randomUUID();
    const [first, again] = [await makeGallery({ caption: 'Once' }, key), await makeGallery({ caption: 'Once' }, key)];
    expect(first.status).toBe(201);
    expect(again.body).toMatchObject({ id: first.body.id, caption: 'Once' });
  });

  it('edits, clears and protects a mosaic caption', async () => {
    const { body: { id } } = await makeGallery();
    await uploadPhoto('caption-photo', id);
    const url = `/items/${id}/caption`;
    await send('put', url, { version: 1, caption: 'Sunset' }).expect(200).expect(({ body }) => expect(body).toMatchObject({ version: 2, caption: 'Sunset' }));
    const conflict = await send('put', url, { version: 1, caption: 'Too late' }).expect(409);
    expect(conflict.body.latest).toMatchObject({ version: 2, caption: 'Sunset' });
    expect((await findItem(id)).caption).toBe('Sunset');
    await send('put', url, { version: 2, caption: '  ' }).expect(200);
    expect((await findItem(id)).caption).toBeNull();
    await send('put', url, { version: 3, caption: 'x'.repeat(2001) }).expect(400);
    await send('put', `/items/${randomUUID()}/caption`, { version: 1, caption: 'Nothing here' }).expect(404);
  });

  it('moves a photo into a mosaic only when that changes nobody\'s access', async () => {
    const mosaic = (await makeGallery({ caption: 'Moved', audience: 'public' })).body;
    const privateMosaic = (await makeGallery({ audience: 'travelers' })).body;
    const init = await uploadPhoto('move-me');
    const assetId = init.body.asset.id;
    await send('put', `/asset/${assetId}/reactions`, { emoji: 'heart' }).expect(200);
    const source = (await getDay()).items.find((item: any) => item.assetId === assetId);

    await send('put', `/media/${assetId}/gallery`, { galleryItemId: privateMosaic.id }).expect(409);
    await send('put', `/media/${assetId}/gallery`, { galleryItemId: mosaic.id }).expect(204);
    await send('put', `/media/${assetId}/gallery`, { galleryItemId: mosaic.id }).expect(204);

    const moved = await findItem(mosaic.id);
    expect(moved.assets).toHaveLength(1);
    expect(moved.assets[0]).toMatchObject({ assetId, engagement: { reactionTotal: 1 } });
    expect(await findItem(source.id)).toBeUndefined();

    const next = (await makeGallery({ audience: 'public' })).body;
    await send('put', `/media/${assetId}/gallery`, { galleryItemId: next.id }).expect(204);
    expect(await findItem(mosaic.id)).toBeUndefined();
    expect((await findItem(next.id)).assets[0].assetId).toBe(assetId);
    await send('put', `/media/${assetId}/gallery`, { galleryItemId: randomUUID() }).expect(404);
  });

  it('keeps other travelers from adding to, or moving photos into, someone else\'s mosaic', async () => {
    const friend = { firstName: 'Second', lastName: 'Traveler', email: 'blog-gallery-friend@example.com', password: 'Password123!' };
    await registerWebUser(friend);
    await confirmWebUser(friend.email);
    const login = (await loginWebUser(friend)).body, friendToken = login.token;
    try {
      const mosaic = (await makeGallery()).body;
      const mine = await uploadPhoto('friend-target', mosaic.id);
      // Not on the trip at all.
      await send('put', `/items/${mosaic.id}/caption`, { version: 1, caption: 'Hi' }, friendToken).expect(403);
      await send('put', `/media/${mine.body.asset.id}/gallery`, { galleryItemId: mosaic.id }, friendToken).expect(403);
      await addTripMember(tripId, login.user.id);
      const join = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set('Authorization', `Bearer ${friendToken}`).set('Idempotency-Key', 'friend-join')
        .send({ dayDate: day, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024, galleryItemId: mosaic.id });
      expect(join.status).toBe(403);
      await send('put', `/media/${mine.body.asset.id}/gallery`, { galleryItemId: mosaic.id }, friendToken).expect(403);
    } finally { await cleanupTestUsersByEmail([friend.email]); }
  });
});
