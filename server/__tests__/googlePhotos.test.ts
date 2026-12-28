import { randomUUID } from 'crypto';
import request from 'supertest';
import { app } from '../src/app';
import * as db from '../src/db';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';
import { registerAndLoginWebUser } from './helpers';
import { phonePhoto } from './photoFixture';

type Account = { token: string; userId: string };
const SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
const PICKER = 'https://photos.google.com/picker/abc';

const before = { RUN_LOCAL: process.env.RUN_LOCAL, BACKEND_URL: process.env.BACKEND_URL, GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET };

describe('choosing photos from Google Photos', () => {
  const realFetch = global.fetch;
  let owner: Account, other: Account, jpeg: Buffer;
  let google: Record<string, () => Response>;
  const asked: Array<{ url: string; init?: any }> = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const flag = async (on: boolean) => { await db.setFeatureFlag('google_photos_picker', on, null); clearFeatureFlagCacheForTesting(); };
  const call = (user: Account, path: string, body: object = {}) => request(app).post(`/api/photos/google${path}`).set('Authorization', `Bearer ${user.token}`).send(body);
  const state = async (user: Account) => {
    const { body } = await call(user, '/connect', { redirectUri: 'http://localhost:19006/app' }).expect(200);
    return new URL(body.authUrl);
  };
  const start = async (user = owner) => (await call(user, '/start', { code: 'one-time', state: (await state(user)).searchParams.get('state') }).expect(201)).body;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID = 'client'; process.env.GOOGLE_CLIENT_SECRET = 'secret';
    process.env.RUN_LOCAL = '1'; process.env.BACKEND_URL = 'http://localhost:19006';
    await db.initDb();
    const person = () => registerAndLoginWebUser({ firstName: 'Goo', lastName: 'Gle', email: `gp-${randomUUID()}@example.com`, password: 'secret123' });
    [owner, other] = [await person(), await person()];
    jpeg = await phonePhoto('2027-05-10T09:30:00');
  });
  beforeEach(async () => {
    await flag(true);
    asked.length = 0;
    google = {
      'oauth2.googleapis.com/token': () => json({ access_token: 'secret-token', expires_in: 3599, scope: SCOPE }),
      '/v1/sessions/': () => json({ id: 's1', pickerUri: PICKER, mediaItemsSet: true }),
      '/v1/sessions': () => json({ id: 's1', pickerUri: PICKER, pollingConfig: { pollInterval: '3.5s' } }),
      '/v1/mediaItems': () => json({ mediaItems: [] }),
    };
    global.fetch = jest.fn(async (url: any, init: any) => {
      asked.push({ url: String(url), init });
      const route = Object.keys(google).find((part) => String(url).includes(part));
      if (!route) throw new Error(`unexpected request ${url}`);
      return google[route]();
    }) as any;
  });
  afterAll(() => { global.fetch = realFetch; for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });

  it('is off until switched on', async () => {
    const available = async () => (await request(app).get('/api/photos/google').set('Authorization', `Bearer ${owner.token}`).expect(200)).body.available;
    expect(await available()).toBe(true);
    await flag(false);
    expect(await available()).toBe(false);
    await call(owner, '/connect', { redirectUri: 'http://localhost:19006/app' }).expect(404);
    await request(app).get('/api/photos/google').expect(401);
  });

  it('asks only for the picker, and hands the answer back in the fragment', async () => {
    const url = await state(owner);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ scope: SCOPE, access_type: 'online', response_type: 'code' });
    await call(owner, '/connect', { redirectUri: 'https://evil.example.com/' }).expect(400);
    const back = async (query: object) => new URL((await request(app).get('/api/photos/google/callback').query(query).expect(302)).headers.location);
    const returned = await back({ code: 'one-time', state: url.searchParams.get('state') });
    expect(returned.origin + returned.pathname + returned.search).toBe('http://localhost:19006/app');
    expect(new URLSearchParams(returned.hash.slice(1)).get('google_photos_code')).toBe('one-time');
    expect((await back({ error: 'access_denied', state: url.searchParams.get('state') })).hash).toBe('#google_photos_error=not_connected');
    expect((await back({ code: 'x', state: 'forged' })).hash).toBe('#google_photos_error=not_connected');
  });

  it('opens a picker only for the person who started, and never shows the access token', async () => {
    const started = await start();
    expect(started).toEqual({ session: expect.any(String), pickerUri: PICKER, pollSeconds: 3.5, maxPhotos: 30 });
    expect(JSON.stringify(started) + Buffer.from(started.session, 'base64url').toString('latin1')).not.toContain('secret-token');
    expect(JSON.parse(asked.find(({ url }) => url.endsWith('/v1/sessions'))!.init.body)).toEqual({ pickingConfig: { maxItemCount: '30' } });
    asked.length = 0;
    const theirs = (await state(other)).searchParams.get('state');
    expect((await call(owner, '/start', { code: 'x', state: theirs }).expect(403)).body.code).toBe('GOOGLE_PHOTOS_OTHER_ACCOUNT');
    await call(other, '/check', { session: started.session }).expect(410);
    await call(owner, '/check', { session: `${started.session.slice(0, -4)}AAAA` }).expect(410);
    expect(asked).toEqual([]);
  });

  it('says so when access was not allowed or the account has no Google Photos', async () => {
    google['oauth2.googleapis.com/token'] = () => json({ access_token: 'secret-token', scope: 'openid' });
    expect((await call(owner, '/start', { code: 'x', state: (await state(owner)).searchParams.get('state') }).expect(403)).body.code).toBe('GOOGLE_PHOTOS_NOT_ALLOWED');
    google['oauth2.googleapis.com/token'] = () => json({ access_token: 'secret-token', scope: SCOPE });
    google['/v1/sessions'] = () => json({ error: { status: 'FAILED_PRECONDITION' } }, 400);
    expect((await call(owner, '/start', { code: 'x', state: (await state(owner)).searchParams.get('state') }).expect(409)).body.code).toBe('NO_GOOGLE_PHOTOS');
  });

  it('brings in the chosen photos with their date and camera details', async () => {
    const { session } = await start();
    google['/v1/sessions/'] = () => json({ id: 's1', pickingConfig: {}, pollingConfig: { pollInterval: '4s' } });
    expect((await call(owner, '/check', { session }).expect(200)).body).toEqual({ done: false, pollSeconds: 4 });

    const item = (id: string, mimeType: string, filename: string, type = 'PHOTO') => ({ id, type, createTime: '2027-05-12T20:00:00Z', mediaFile: {
      baseUrl: `https://lh3.googleusercontent.com/${id}`, mimeType, filename, mediaFileMetadata: { cameraMake: 'Google', cameraModel: 'Pixel 11', photoMetadata: { isoEquivalent: 50, exposureTime: '0.01s' } } } });
    google['/v1/sessions/'] = () => json({ id: 's1', mediaItemsSet: true });
    google['/v1/mediaItems'] = () => json({ mediaItems: [item('jpg', 'image/jpeg', 'beach.jpg'), item('clip', 'video/mp4', 'clip.mp4', 'VIDEO'), item('heic', 'image/heic', 'IMG_1.HEIC'), { ...item('bad', 'image/jpeg', 'bad.jpg'), mediaFile: { baseUrl: 'https://evil.example.com/x', mimeType: 'image/jpeg' } }] });
    const chosen = (await call(owner, '/check', { session }).expect(200)).body;
    expect(chosen).toMatchObject({ done: true, skippedVideos: 1 });
    expect(chosen.photos).toHaveLength(3);

    google['googleusercontent.com/jpg=d'] = () => new Response(new Uint8Array(jpeg));
    const photo = await call(owner, '/photo', { session, photo: chosen.photos[0] }).expect(200);
    expect(photo.headers['content-type']).toBe('image/jpeg');
    expect(photo.headers['access-control-expose-headers']).toContain('X-Photo-Metadata');
    expect(Buffer.compare(photo.body, jpeg)).toBe(0);
    // The file's own local time wins over Google's UTC one.
    expect(JSON.parse(decodeURIComponent(photo.headers['x-photo-metadata']))).toMatchObject({ name: 'beach.jpg', capturedAt: '2027-05-10T09:30:00', photoDetails: { cameraModel: 'iPhone 17', iso: 64 } });
    expect(asked.at(-1)!.init.headers).toEqual({ Authorization: 'Bearer secret-token' });

    google['googleusercontent.com/heic=d'] = () => new Response(new Uint8Array(Buffer.from('0000001cftypheic0000', 'latin1')));
    google['googleusercontent.com/heic=w4096-h4096'] = () => new Response(new Uint8Array(jpeg));
    const converted = await call(owner, '/photo', { session, photo: chosen.photos[1] }).expect(200);
    expect(JSON.parse(decodeURIComponent(converted.headers['x-photo-metadata']))).toEqual({ name: 'IMG_1.jpg', capturedAt: '2027-05-12T20:00:00', photoDetails: { cameraMake: 'Google', cameraModel: 'Pixel 11', iso: 50, exposureSeconds: 0.01 } });

    // Never sends the token anywhere but Google.
    await call(owner, '/photo', { session, photo: chosen.photos[2] }).expect(502);
    expect(asked.some(({ url }) => url.includes('evil'))).toBe(false);
    await call(other, '/photo', { session, photo: chosen.photos[0] }).expect(410);
    await call(owner, '/close', { session }).expect(204);
    expect(asked.at(-1)).toMatchObject({ url: expect.stringContaining('/v1/sessions/s1'), init: { method: 'DELETE' } });
  });
});
