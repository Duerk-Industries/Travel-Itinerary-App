/// <reference types="jest" />
/// <reference types="node" />
import request from 'supertest';
import { app } from '../src/app';
import { closePool, initDb, insertActivity } from '../src/db';
import { registerAndLoginWebUser, seedTiersForTest, setUserTierInDb } from './helpers';
import { templateImageFor } from '../src/services/activityImageService';
import { loadSeedTemplates } from '../src/services/tripTemplateService';
import * as storage from '../src/services/activityPhotoStorage';

jest.mock('../src/services/activityPhotoStorage', () => ({
  ...jest.requireActual('../src/services/activityPhotoStorage'),
  putActivityPhotoObject: jest.fn().mockResolvedValue(undefined),
  createActivityPhotoReadUrl: jest.fn(async (key: string) => `https://storage.test/${key}?signed`),
  removeActivityPhotoObject: jest.fn().mockResolvedValue(undefined),
}));

const put = storage.putActivityPhotoObject as jest.Mock;
const remove = storage.removeActivityPhotoObject as jest.Mock;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

// A stop the trip templates carry a photo for, so the suggested picture is there without a search.
const SUGGESTED_NAME = loadSeedTemplates().flatMap((template) => template.activities.map((activity) => activity.name)).find((name) => templateImageFor(name)) as string;

describe('travelers choose an activity photo', () => {
  const uniq = `${Date.now()}`;
  let token = '';
  let tripId = '';
  let activityId = '';
  let outsiderToken = '';
  const auth = (t = token) => ({ Authorization: `Bearer ${t}` });
  const listed = async () => (await request(app).get(`/api/activities?tripId=${tripId}`).set(auth()).expect(200)).body.find((item: any) => item.id === activityId);

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await initDb();
    await seedTiersForTest();
    const user = await registerAndLoginWebUser({ email: `act-photo+${uniq}@example.com`, firstName: 'Photo', lastName: 'Owner', password: 'testtest' });
    await setUserTierInDb(user.userId, 'premium');
    token = user.token;
    outsiderToken = (await registerAndLoginWebUser({ email: `act-photo-out+${uniq}@example.com`, firstName: 'Photo', lastName: 'Outsider', password: 'testtest' })).token;
    const groups = await request(app).get('/api/groups').set(auth()).expect(200);
    tripId = (await request(app).post('/api/trips').set(auth()).send({ name: `Photo trip ${uniq}`, groupId: groups.body[0].id }).expect(201)).body.id;
    await insertActivity({ userId: user.userId, tripId, status: 'Proposed', activityType: 'Tour', date: '2027-04-07', name: SUGGESTED_NAME, startLocation: '', startTime: '', duration: '', cost: 0, freeCancelBy: null, bookedOn: '', reference: '', notes: '', paidBy: [], travelerIds: [] } as any);
    activityId = (await request(app).get(`/api/activities?tripId=${tripId}`).set(auth()).expect(200)).body.find((item: any) => item.name === SUGGESTED_NAME).id;
  });

  beforeEach(() => { put.mockClear(); remove.mockClear(); });
  afterAll(async () => { await closePool(); });

  it('shows the suggested photo until a traveler changes it', async () => {
    expect(templateImageFor(SUGGESTED_NAME)).not.toBeNull();
    const activity = await listed();
    expect(activity.image).toEqual(templateImageFor(SUGGESTED_NAME));
    expect(activity.photoSource).toBe('suggested');
  });

  it('replaces the photo with the traveler\'s own, and removes the one it replaced', async () => {
    const first = await request(app).put(`/api/activities/${activityId}/photo`).set(auth()).attach('image', PNG, { filename: 'a.png', contentType: 'image/png' }).expect(200);
    expect(first.body.photoSource).toBe('custom');
    const firstKey = put.mock.calls[0][0] as string;
    expect(firstKey).toMatch(new RegExp(`^activity-photos/${tripId}/${activityId}/.+\\.png$`));
    expect(await listed()).toEqual(expect.objectContaining({ photoSource: 'custom', image: { url: `https://storage.test/${firstKey}?signed`, credit: '', pageUrl: '' } }));

    await request(app).put(`/api/activities/${activityId}/photo`).set(auth()).attach('image', PNG, { filename: 'b.png', contentType: 'image/png' }).expect(200);
    expect(remove).toHaveBeenCalledWith(firstKey);
  });

  it('removes the photo so none shows, then brings back the suggested one', async () => {
    expect((await request(app).delete(`/api/activities/${activityId}/photo`).set(auth()).expect(200)).body).toEqual({ photoSource: 'removed', image: null });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await listed()).toEqual(expect.objectContaining({ image: null, photoSource: 'removed' }));

    expect((await request(app).post(`/api/activities/${activityId}/photo/suggested`).set(auth()).expect(200)).body).toEqual({ photoSource: 'suggested', image: templateImageFor(SUGGESTED_NAME) });
    expect(await listed()).toEqual(expect.objectContaining({ image: templateImageFor(SUGGESTED_NAME), photoSource: 'suggested' }));
  });

  it('accepts only real JPEG, PNG or WebP images', async () => {
    await request(app).put(`/api/activities/${activityId}/photo`).set(auth()).attach('image', Buffer.from('not an image'), { filename: 'a.png', contentType: 'image/png' }).expect(400);
    await request(app).put(`/api/activities/${activityId}/photo`).set(auth()).attach('image', PNG, { filename: 'a.gif', contentType: 'image/gif' }).expect(400);
    await request(app).put(`/api/activities/${activityId}/photo`).set(auth()).expect(400);
    expect(put).not.toHaveBeenCalled();
  });

  it('refuses people who are not on the trip', async () => {
    await request(app).put(`/api/activities/${activityId}/photo`).set(auth(outsiderToken)).attach('image', PNG, { filename: 'a.png', contentType: 'image/png' }).expect(403);
    await request(app).delete(`/api/activities/${activityId}/photo`).set(auth(outsiderToken)).expect(403);
    await request(app).post(`/api/activities/${activityId}/photo/suggested`).set(auth(outsiderToken)).expect(403);
    expect(put).not.toHaveBeenCalled();
  });
});
