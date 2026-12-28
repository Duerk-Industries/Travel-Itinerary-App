import { randomUUID } from 'crypto';
import fs from 'fs';
import sharp from 'sharp';

const files = new Map<string, Buffer>();
jest.mock('../../src/services/blogStorageClient', () => ({
  ...jest.requireActual('../../src/services/blogStorageClient'),
  createBlogUploadUrl: async (key: string) => `https://storage.test/put/${key}`,
  createBlogReadUrl: async (key: string) => `https://storage.test/get/${key}`,
  objectExists: async (key: string) => files.has(key),
  downloadBlogObject: async (key: string, to: string) => { fs.writeFileSync(to, files.get(key)!); },
  uploadBlogObject: async (key: string, from: string) => { files.set(key, fs.readFileSync(from)); },
  deleteBlogObject: async (key: string) => { files.delete(key); },
}));
const mockDownload = jest.fn();
jest.mock('../../src/agents/core/outboundFetchGuard', () => ({ ...jest.requireActual('../../src/agents/core/outboundFetchGuard'), guardedFetch: (...args: unknown[]) => mockDownload(...args) }));

import * as db from '../../src/db';
import { blogMediaRepository, blogRepository } from '../../src/blog/repository';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { phonePhoto } from '../photoFixture';
import { addTripMember, followTripAs } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient, toolNames } from './agentToolHarness';

type Person = { userId: string; token: string };
const UPLOAD_TOOLS = ['add_trip_blog_photo', 'start_trip_blog_photo_upload', 'finish_trip_blog_photo_upload'];

describe('assistants adding trip blog photos', () => {
  let h: Harness, owner: Person, mate: Person, reader: Person, tripId = '', outside = '';
  const days = ['2027-05-10', '2027-05-11', '2027-05-12'];
  const api = (person: Person, path: string, data?: unknown, method = data ? 'POST' : 'GET') => fetch(h.origin + path, {
    method, headers: { Authorization: `Bearer ${person.token}`, 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const flag = async (key: string, on: boolean) => { await db.setFeatureFlag(key, on, null); clearFeatureFlagCacheForTesting(); };
  const connect = async (scope: string) => mcpClient(h, (await connectAssistant(h, owner.token, { scope, tripIds: [tripId] })).accessToken);
  const mine = async (id: string) => (await blogMediaRepository().listMedia(owner.userId, tripId)).find((photo) => photo.id === id)!;
  const base64 = async (day: string) => (await phonePhoto(`${day}T09:30:00`)).toString('base64');

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    for (const key of ['agent_mcp_server', 'agent_blog_photos', 'agent_blog_photo_uploads', 'trip_blog', 'trip_blog_photo_uploads']) await flag(key, true);
    const person = (firstName: string) => registerAndLoginWebUser({ firstName, lastName: 'Uploads', email: `${randomUUID()}@example.com`, password: 'secret123' });
    [owner, mate, reader] = [await person('Owner'), await person('Mate'), await person('Reader')];
    const makeTrip = async (name: string) => {
      const body = await (await api(owner, '/api/trips/wizard', { name, startDate: days[0], endDate: days[2], participants: [] })).json();
      return String(body.trip?.id ?? body.id);
    };
    tripId = await makeTrip('Lisbon'); outside = await makeTrip('Not connected');
    await addTripMember(tripId, mate.userId);
    await followTripAs(tripId, reader.userId);
  });
  afterAll(async () => { await h?.close(); });

  it('reports what each day has, and nothing about the content', async () => {
    const add = async (person: Person, dayDate: string) => {
      const { asset } = await blogMediaRepository().initUpload(person.userId, { tripId, dayDate, mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 10, idempotencyKey: randomUUID(), caption: 'Secret caption', audience: 'travelers' });
      await blogMediaRepository().completeUpload(person.userId, asset.id, 10);
    };
    await add(owner, days[0]);
    await add(mate, days[0]);
    await blogRepository().createBlogTextItem(owner.userId, tripId, { dayDate: days[1], body: 'Private words' });
    const agent = await connect('trips:read blog:photos');
    try {
      expect(await toolNames(agent)).toEqual(expect.arrayContaining(['get_trip_blog_coverage']));
      expect((await toolNames(agent)).filter((name) => UPLOAD_TOOLS.includes(name))).toEqual([]);
      const { body } = await callTool(agent, 'get_trip_blog_coverage', { tripId });
      expect(body).toEqual({
        days: [
          { date: days[0], dayNumber: 1, hasText: false, photos: 2, yourPhotos: 1, videos: 0, voiceNotes: 0 },
          { date: days[1], dayNumber: 2, hasText: true, photos: 0, yourPhotos: 0, videos: 0, voiceNotes: 0 },
          { date: days[2], dayNumber: 3, hasText: false, photos: 0, yourPhotos: 0, videos: 0, voiceNotes: 0 },
        ],
        photosWithoutADay: 0, daysWithoutPhotosOrVideos: [days[1], days[2]], daysWithoutText: [days[0], days[2]],
        addPhotosUrl: `${h.origin}/app/trips/${tripId}/photos`, addPhotosFrom: expect.stringContaining('their device'),
      });
      expect((await callTool(agent, 'get_trip_blog_coverage', { tripId: outside })).body.error.code).toBe('TRIP_NOT_FOUND');
    } finally { await agent.close(); }
  }, 60_000);

  it('adds a photo to the day it was taken with its details, for travelers only, once per key', async () => {
    await blogRepository().updateBlogMeta(owner.userId, tripId, { photoLocationEnabled: true } as any);
    const agent = await connect('trips:read blog:upload');
    try {
      expect(await toolNames(agent)).toEqual(expect.arrayContaining(['get_trip_blog_coverage', ...UPLOAD_TOOLS]));
      expect(await toolNames(agent)).not.toContain('get_trip_blog_photos');
      const input = { tripId, operationKey: randomUUID(), imageBase64: await base64(days[1]), caption: 'Tram 28', tags: ['Trams'] };
      const first = await callTool(agent, 'add_trip_blog_photo', input);
      expect(first.body).toMatchObject({ added: true, date: days[1], audience: 'travelers' });
      expect((await callTool(agent, 'add_trip_blog_photo', input)).body.assetId).toBe(first.body.assetId);
      const photo = await mine(first.body.assetId);
      expect(photo).toMatchObject({
        state: 'ready', dayDate: days[1], caption: 'Tram 28', audience: 'travelers', capturedLat: 38.7, capturedLng: expect.closeTo(-9.14, 3),
        photoDetails: { cameraMake: 'Apple', cameraModel: 'iPhone 17', aperture: 1.78, iso: 64, utcOffset: '+01:00' },
      });
      expect(new Date(photo.capturedAt as any).toISOString().slice(0, 10)).toBe(days[1]);
      // The stored pictures carry none of it, and the original is gone.
      const kept = [...files.keys()].filter((key) => key.includes(photo.id));
      expect(kept.map((key) => key.split('/').pop()).sort()).toEqual(['primary.jpg', 'thumb.jpg']);
      for (const key of kept) expect((await sharp(files.get(key)!).metadata()).exif).toBeUndefined();

      // Another traveler sees the photo but not where or how it was taken; a follower doesn't see it at all.
      const seenBy = async (person: Person) => (await (await api(person, `/api/trips/${tripId}/blog`)).json()).days.flatMap((day: any) => day.items).filter((item: any) => item.assetId === photo.id);
      const [forMate] = await seenBy(mate), [forOwner] = await seenBy(owner);
      expect(forMate.caption).toBe('Tram 28');
      expect(JSON.stringify(forMate)).not.toMatch(/capturedLat|capturedLng|photoDetails/);
      expect(forOwner.photoDetails.cameraModel).toBe('iPhone 17');
      expect(await seenBy(reader)).toEqual([]);
    } finally { await agent.close(); }
  }, 60_000);

  it('takes a file the app passed, and large files through an upload address', async () => {
    const agent = await connect('trips:read blog:upload');
    try {
      const tool = (await agent.listTools()).tools.find(({ name }) => name === 'add_trip_blog_photo') as any;
      expect(tool._meta).toEqual({ 'openai/fileParams': ['photo'] });
      expect(tool.inputSchema.properties.photo).toMatchObject({ type: 'object', required: ['download_url', 'file_id'], additionalProperties: false });
      mockDownload.mockResolvedValueOnce({ status: 200, contentType: 'image/webp', body: await phonePhoto(`${days[2]}T18:00:00`, 'webp') });
      const linked = await callTool(agent, 'add_trip_blog_photo', { tripId, operationKey: randomUUID(), photo: { download_url: 'https://files.example.com/a', file_id: 'file_1', mime_type: 'image/webp' } });
      expect(linked.body).toMatchObject({ added: true, date: days[2] });
      expect((await mine(linked.body.assetId)).photoDetails).toMatchObject({ cameraModel: 'iPhone 17' });
      expect(mockDownload).toHaveBeenCalledWith('https://files.example.com/a', expect.objectContaining({ maxBytes: 20 * 1024 * 1024 }));

      const bytes = await phonePhoto(`${days[0]}T08:00:00`);
      const started = (await callTool(agent, 'start_trip_blog_photo_upload', { tripId, operationKey: randomUUID(), mimeType: 'image/jpeg', byteSize: bytes.length, date: days[1] })).body;
      expect(started.upload).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'image/jpeg' } });
      expect((await callTool(agent, 'finish_trip_blog_photo_upload', { tripId, uploadId: started.uploadId })).body.error.code).toBe('UPLOAD_INCOMPLETE');
      files.set(started.upload.url.split('/put/')[1], bytes);
      // The day the traveler named wins over the day in the file.
      expect((await callTool(agent, 'finish_trip_blog_photo_upload', { tripId, uploadId: started.uploadId })).body).toMatchObject({ added: true, date: days[1] });
      expect((await mine(started.uploadId)).photoDetails).toMatchObject({ cameraMake: 'Apple' });
    } finally { await agent.close(); }
  }, 60_000);

  it('asks for a day it can\'t work out, and refuses what is not a photo or not allowed', async () => {
    const agent = await connect('trips:read blog:upload');
    const send = (extra: Record<string, unknown>) => callTool(agent, 'add_trip_blog_photo', { tripId, operationKey: randomUUID(), ...extra });
    try {
      const before = (await blogMediaRepository().listMedia(owner.userId, tripId)).length;
      const plain = (await sharp({ create: { width: 9, height: 9, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64');
      expect((await send({ imageBase64: plain })).body.error.code).toBe('DATE_NEEDED');
      expect((await send({ imageBase64: await base64('2020-01-01') })).body.error).toMatchObject({ code: 'DATE_NEEDED', message: expect.stringContaining('2020-01-01') });
      expect((await send({ imageBase64: plain, date: '2020-01-01' })).body.error.code).toBe('DATE_OUTSIDE_TRIP');
      expect((await send({ imageBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>').toString('base64'), date: days[0] })).body.error.code).toBe('PHOTO_UNREADABLE');
      expect((await send({ imageBase64: Buffer.from('not a picture').toString('base64'), date: days[0] })).body.error.code).toBe('PHOTO_UNREADABLE');
      expect((await send({ date: days[0] })).body.error.code).toBe('INVALID_INPUT');
      expect((await send({ tripId: outside, imageBase64: plain, date: days[0] })).body.error.code).toBe('TRIP_NOT_FOUND');
      const others = await blogMediaRepository().initUpload(mate.userId, { tripId, dayDate: days[0], mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 10, idempotencyKey: randomUUID(), audience: 'travelers' });
      expect((await callTool(agent, 'finish_trip_blog_photo_upload', { tripId, uploadId: others.asset.id })).body.error.code).toBe('UPLOAD_NOT_FOUND');
      // A photo of a few megabytes fits in the call.
      const large = await sharp(require('crypto').randomBytes(1200 * 1200 * 3), { raw: { width: 1200, height: 1200, channels: 3 } }).png().toBuffer();
      expect(large.length).toBeGreaterThan(4_000_000);
      expect((await send({ imageBase64: large.toString('base64'), date: days[0] })).body.added).toBe(true);
      expect((await blogMediaRepository().listMedia(owner.userId, tripId)).length).toBe(before + 2);
      await flag('agent_blog_photo_uploads', false);
      expect((await send({ imageBase64: plain, date: days[0] })).body.error.code).toBe('FEATURE_DISABLED');
      expect((await callTool(agent, 'get_trip_blog_coverage', { tripId })).body.error.code).toBe('FEATURE_DISABLED');
    } finally { await flag('agent_blog_photo_uploads', true); await agent.close(); }
  }, 60_000);

  it('lets a traveler switch photos on for an assistant that connected before, without reconnecting', async () => {
    const connected = await connectAssistant(h, owner.token, { scope: 'trips:read', tripIds: [tripId] });
    const session = async <T,>(use: (agent: Awaited<ReturnType<typeof mcpClient>>) => Promise<T>) => { const agent = await mcpClient(h, connected.accessToken); try { return await use(agent); } finally { await agent.close(); } };
    const mineApp = async () => (await (await api(owner, '/api/agents/grants')).json()).grants.find((grant: any) => grant.clientId === connected.clientId);
    const grant = await mineApp();
    const change = (person: Person, body: object) => api(person, `/api/agents/grants/${grant.id}/permissions`, body, 'PATCH');
    expect(grant.permissions.map(({ scope, on }: any) => [scope, on])).toEqual([['blog:photos', false], ['blog:upload', false]]);

    // Before: only the day list is there, and it says what to do.
    await session(async (agent) => {
      expect(agent.getInstructions()).toContain('Connected apps and agents');
      expect((await toolNames(agent)).filter((name) => UPLOAD_TOOLS.includes(name))).toEqual([]);
      const { error } = (await callTool(agent, 'get_trip_blog_coverage', { tripId })).body;
      expect(error).toMatchObject({ code: 'INSUFFICIENT_SCOPE', guidance: expect.stringContaining(`/app/trips/${tripId}/photos`) });
    });
    expect((await change(mate, { scope: 'blog:upload', allowed: true })).status).toBe(404);
    expect((await change(owner, { scope: 'itinerary:apply', allowed: true })).status).toBe(400);
    expect((await change(owner, { scope: 'blog:upload', allowed: true })).status).toBe(200);
    // The same token now adds photos, and nothing else changed.
    await session(async (agent) => {
      expect(agent.getInstructions()).not.toContain('may not add trip blog photos yet');
      expect(await toolNames(agent)).toEqual(expect.arrayContaining(UPLOAD_TOOLS));
      expect(await toolNames(agent)).not.toContain('get_trip_blog_photos');
      expect((await callTool(agent, 'add_trip_blog_photo', { tripId, operationKey: randomUUID(), imageBase64: await base64(days[0]) })).body.added).toBe(true);
    });
    expect((await mineApp()).scopes.sort()).toEqual(['blog:upload', 'trips:read']);
    expect((await change(owner, { scope: 'blog:upload', allowed: false })).status).toBe(200);
    await session(async (agent) => { expect((await toolNames(agent)).filter((name) => UPLOAD_TOOLS.includes(name))).toEqual([]); });
    // With the feature off nothing is offered or mentioned.
    await flag('agent_blog_photo_uploads', false);
    try {
      expect((await change(owner, { scope: 'blog:upload', allowed: true })).status).toBe(404);
      await session(async (agent) => { expect(await toolNames(agent)).not.toContain('get_trip_blog_coverage'); });
    } finally { await flag('agent_blog_photo_uploads', true); }
    await api(owner, `/api/agents/grants/${grant.id}`, undefined, 'DELETE');
    expect((await change(owner, { scope: 'blog:upload', allowed: true })).status).toBe(404);
  }, 60_000);

  it('describes its tools only with input rules every assistant has been seen to accept', async () => {
    const agent = await connect('trips:read trips:create costs:read itinerary:draft itinerary:apply feedback:read share:manage blog:photos blog:upload');
    try {
      const { tools } = await agent.listTools();
      expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(['get_trip_blog_photos', 'propose_itinerary', ...UPLOAD_TOOLS]));
      // Add a rule here only after checking a real Gemini and ChatGPT chat still lists the WanderBunnies tools.
      const known = new Set(['$schema', 'additionalProperties', 'anyOf', 'const', 'description', 'enum', 'format', 'items', 'maxItems', 'maxLength', 'maximum', 'minItems', 'minLength', 'minimum', 'oneOf', 'pattern', 'properties', 'propertyNames', 'required', 'type']);
      const strange: string[] = [];
      const check = (tool: string, schema: any): void => {
        if (!schema || typeof schema !== 'object') return;
        if (Array.isArray(schema)) { schema.forEach((part) => check(tool, part)); return; }
        for (const [rule, value] of Object.entries<any>(schema)) {
          if (!known.has(rule) || (rule === 'format' && !['date-time', 'uuid'].includes(value))) strange.push(`${tool}: ${rule}=${JSON.stringify(value)}`);
          if (rule === 'properties') Object.values(value).forEach((part) => check(tool, part));
          else if (!['const', 'enum', 'required'].includes(rule)) check(tool, value);
        }
      };
      tools.forEach((tool) => check(tool.name, tool.inputSchema));
      expect(strange).toEqual([]);
    } finally { await agent.close(); }
  }, 60_000);

  it('keeps the location only while the trip keeps photo locations', async () => {
    await blogRepository().updateBlogMeta(owner.userId, tripId, { photoLocationEnabled: false } as any);
    const agent = await connect('trips:read blog:upload');
    try {
      const { body } = await callTool(agent, 'add_trip_blog_photo', { tripId, operationKey: randomUUID(), imageBase64: await base64(days[0]) });
      expect(await mine(body.assetId)).toMatchObject({ capturedLat: null, capturedLng: null, photoDetails: { cameraMake: 'Apple' } });
      expect((await blogMediaRepository().listOwnPhotoMetadata(owner.userId)).find((photo) => photo.assetId === body.assetId)).toMatchObject({ tripId, details: { cameraMake: 'Apple' } });
      expect(await blogMediaRepository().listOwnPhotoMetadata(reader.userId)).toEqual([]);
    } finally { await agent.close(); }
  }, 60_000);
});
