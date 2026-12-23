import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import { initDb, setFeatureFlag } from '../src/db';
import { blogRepository, blogMediaRepository } from '../src/blog/repository';
import { resolveBlogMainPicture } from '../src/services/blogMainPictureService';
import { loadPublicBlogDocument } from '../src/routes/publicBlogRoutes';
import * as storage from '../src/services/blogStorageClient';
import { followTripAs, isFirebase, firestore, sql } from './providerRows';
import { cleanupTestUsersByEmail, confirmWebUser, futureDateString, loginWebUser, registerWebUser } from './helpers';

describe('blog main picture and photo updates', () => {
  const users = ['owner', 'follower', 'stranger'].map(tag => ({ firstName: 'Pictures', lastName: tag, email: `blog-pictures-${tag}@example.com`, password: 'Password123!' }));
  const tokens: string[] = [], ids: string[] = [];
  const day = futureDateString();
  let tripId: string;
  let sharedPhoto: string;
  let privatePhoto: string;
  let privateItem: { id: string; version: number };
  const audience = async (itemId: string) => {
    if (isFirebase()) await firestore().collection('blog_items').doc(itemId).set({ audience: 'travelers' }, { merge: true });
    else await sql("UPDATE blog_items SET audience = 'travelers' WHERE id = $1", [itemId]);
  };
  const auth = (index = 0) => `Bearer ${tokens[index]}`;
  const upload = async (tripCover = false, choice?: string) => {
    const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set('Authorization', auth()).set('Idempotency-Key', randomUUID())
      .send({ dayDate: tripCover ? null : day, tripCover, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 512, ...(choice ? { audience: choice } : {}) }).expect(201);
    await request(app).post(`/api/trips/${tripId}/blog/media/${init.body.asset.id}/complete`).set('Authorization', auth()).send({ physicalBytes: 512 }).expect(200);
    return init.body.asset.id as string;
  };
  beforeAll(async () => {
    jest.spyOn(storage, 'createBlogReadUrl').mockImplementation(async key => `https://cdn.test/${key}`);
    await initDb();
    for (const flag of ['trip_blog', 'trip_blog_photo_uploads', 'notifications_in_app']) await setFeatureFlag(flag, true, null);
    for (const user of users) {
      await registerWebUser(user); await confirmWebUser(user.email);
      const login = await loginWebUser(user); tokens.push(login.body.token); ids.push(login.body.user.id);
    }
    const trip = await request(app).post('/api/trips/wizard').set('Authorization', auth()).send({ name: 'Picture Trip', startDate: day, endDate: day, participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
    sharedPhoto = await upload(); privatePhoto = await upload();
    const blog = await request(app).get(`/api/trips/${tripId}/blog`).set('Authorization', auth()).expect(200);
    privateItem = blog.body.days.flatMap((d: any) => d.items).find((item: any) => item.assetId === privatePhoto);
    await audience(privateItem.id);
    await followTripAs(tripId, ids[1]);
  });
  afterAll(async () => cleanupTestUsersByEmail(users.map(user => user.email)));

  it('defaults to the itinerary picture, supports an explicit blog choice and resetting it', async () => {
    const itineraryPhoto = await upload(true);
    const read = () => request(app).get(`/api/trips/${tripId}/blog`).set('Authorization', auth()).expect(200);
    expect((await read()).body.cover).toMatchObject({ assetId: itineraryPhoto, source: 'itinerary' });
    await request(app).put(`/api/trips/${tripId}/blog/main-picture`).set('Authorization', auth()).send({ assetId: sharedPhoto }).expect(204);
    expect(await blogRepository().getMainPicture(tripId)).toBe(sharedPhoto);
    expect((await read()).body.cover).toMatchObject({ assetId: sharedPhoto, source: 'blog' });
    expect((await loadPublicBlogDocument(tripId)).cover.assetId).toBe(sharedPhoto);
    await request(app).put(`/api/trips/${tripId}/blog/main-picture`).set('Authorization', auth()).send({ assetId: privatePhoto }).expect(204);
    expect((await loadPublicBlogDocument(tripId)).cover.assetId).toBe(itineraryPhoto);
    // Public projection must fall back rather than expose a cover absent from its visible photos.
    expect((await resolveBlogMainPicture(tripId, [], [{ id: itineraryPhoto, primaryUrl: 'https://cdn.test/itinerary.jpg' }], privatePhoto)).cover).toMatchObject({ assetId: itineraryPhoto, source: 'itinerary' });
    await request(app).put(`/api/trips/${tripId}/blog/main-picture`).set('Authorization', auth()).send({ assetId: null }).expect(204);
    expect((await read()).body.cover.assetId).toBe(itineraryPhoto);
  });

  it('shows a trip picture only to the people it is shared with', async () => {
    const everyone = await upload(true, 'public');
    const followers = await upload(true, 'followers');
    const travelers = await upload(true, 'travelers');
    const coverFor = async (index: number) => (await request(app).get(`/api/trips/${tripId}/blog`).set('Authorization', auth(index)).expect(200)).body.cover.assetId;
    expect(await coverFor(0)).toBe(travelers);
    expect(await coverFor(1)).toBe(followers);
    const publicPage = await loadPublicBlogDocument(tripId);
    expect(publicPage.cover.assetId).toBe(everyone);
    for (const hidden of [followers, travelers]) expect(JSON.stringify(publicPage)).not.toContain(hidden);
  });

  it('rejects foreign photos and changes by followers', async () => {
    await request(app).put(`/api/trips/${tripId}/blog/main-picture`).set('Authorization', auth()).send({ assetId: randomUUID() }).expect(400);
    await request(app).put(`/api/trips/${tripId}/blog/main-picture`).set('Authorization', auth(1)).send({ assetId: sharedPhoto }).expect(403);
  });

  it('does not expose travelers-only media to followers, including the media endpoint', async () => {
    const photos = await blogMediaRepository().listMedia(ids[1], tripId);
    expect(photos.some(photo => photo.id === privatePhoto)).toBe(false);
    expect(photos.some(photo => photo.id === sharedPhoto)).toBe(true);
    const response = await request(app).get(`/api/trips/${tripId}/blog/media`).set('Authorization', auth(1)).expect(200);
    expect(response.body.media.some((photo: { id: string }) => photo.id === privatePhoto)).toBe(false);
  });

  it('sends one update per visible batch and resolves a link to a specific photo', async () => {
    const send = () => request(app).post(`/api/trips/${tripId}/blog/photo-updates`).set('Authorization', auth()).send({ assetIds: [sharedPhoto, privatePhoto] }).expect(200);
    expect((await send()).body.notified).toBe(1); await send();
    const inbox = await request(app).get('/api/notifications').set('Authorization', auth(1)).expect(200);
    const updates = inbox.body.notifications.filter((row: { category: string }) => row.category === 'blog_photos_added');
    expect(updates).toHaveLength(1);
    const open = await request(app).get(`/api/notifications/${updates[0].id}/open`).set('Authorization', auth(1)).expect(200);
    expect(open.body).toEqual({ tripId, page: 'blog', blogPhoto: { tripId, dayDate: day, assetId: sharedPhoto } });
    await request(app).get(`/api/notifications/${updates[0].id}/open`).set('Authorization', auth(2)).expect(404);
    const blog = await request(app).get(`/api/trips/${tripId}/blog`).set('Authorization', auth()).expect(200);
    const item = blog.body.days.flatMap((d: any) => d.items).find((candidate: any) => candidate.assetId === sharedPhoto);
    await audience(item.id);
    await request(app).get(`/api/notifications/${updates[0].id}/open`).set('Authorization', auth(1)).expect(404);
  });

  it('skips private batches and rejects recipients or assets outside the upload context', async () => {
    const endpoint = `/api/trips/${tripId}/blog/photo-updates`;
    expect((await request(app).post(endpoint).set('Authorization', auth()).send({ assetIds: [privatePhoto] }).expect(200)).body.notified).toBe(0);
    await request(app).post(endpoint).set('Authorization', auth(1)).send({ assetIds: [privatePhoto] }).expect(403);
    await request(app).post(endpoint).set('Authorization', auth()).send({ assetIds: [randomUUID()] }).expect(400);
  });
});
