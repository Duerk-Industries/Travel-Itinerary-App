import request from 'supertest';
import axios from 'axios';
import { app } from '../src/app';
import { initDb, setFeatureFlag } from '../src/db';
import { cleanupTestUsersByEmail, confirmWebUser, loginWebUser, registerWebUser, seedTiersForTest, setUserTierInDb } from './helpers';
import { clearFeatureFlagCacheForTesting } from '../src/services/entitlementService';

jest.mock('axios');
jest.mock('../src/services/blogStorageClient', () => {
  const uploadedAudio = new Set<string>();
  return {
    ...jest.requireActual('../src/services/blogStorageClient'),
    createBlogUploadUrl: async (key: string, mimeType: string) => {
      if (!mimeType.startsWith('audio/')) return null;
      uploadedAudio.add(key);
      return 'https://signed.test/upload';
    },
    createBlogReadUrl: async () => 'https://signed.test/read',
    objectExists: async (key: string) => uploadedAudio.has(key),
  };
});
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('trip blog voice captions', () => {
  const traveler = { firstName: 'Voice', lastName: 'Traveler', email: 'blog-voice-traveler@example.com', password: 'Password123!' };
  const validM4aBytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00]);
  const originalOpenAiApiKey = process.env.OPENAI_API_KEY;
  let token = '';
  let userId = '';
  let tripId = '';
  let assetId = '';

  beforeAll(async () => {
    // The route validates its OpenAI credential before invoking the mocked HTTP
    // client. Supply a fixture value so this test does not depend on .env or CI
    // secrets; axios remains fully mocked below.
    process.env.OPENAI_API_KEY = 'test-openai-api-key';
    await initDb();
    await seedTiersForTest();
    for (const key of ['trip_blog', 'trip_blog_photo_uploads', 'trip_blog_audio', 'trip_blog_audio_transcription']) await setFeatureFlag(key, true, null);
    clearFeatureFlagCacheForTesting();
    await registerWebUser(traveler);
    await confirmWebUser(traveler.email);
    const login = await loginWebUser(traveler);
    token = login.body.token;
    userId = login.body.user?.id ?? login.body.userId;
    const trip = await request(app).post('/api/trips/wizard').set('Authorization', `Bearer ${token}`)
      .send({ name: 'Voice Caption Trip', startDate: '2027-08-01', endDate: '2027-08-01', participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
    const init = await request(app).post(`/api/trips/${tripId}/blog/media/upload-init`).set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'voice-photo-1').send({ dayDate: '2027-08-01', mediaKind: 'photo', mimeType: 'image/jpeg', byteSize: 1024 }).expect(201);
    assetId = init.body.asset.id;
    await request(app).post(`/api/trips/${tripId}/blog/media/${assetId}/complete`).set('Authorization', `Bearer ${token}`).send({ physicalBytes: 1024 }).expect(200);
  });

  afterEach(() => { jest.clearAllMocks(); });
  afterAll(async () => {
    try {
      await cleanupTestUsersByEmail([traveler.email]);
    } finally {
      if (originalOpenAiApiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = originalOpenAiApiKey;
    }
  });

  it('keeps voice captions behind the Premium/Pro entitlement', async () => {
    const res = await request(app)
      .post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`)
      .set('Authorization', `Bearer ${token}`)
      .attach('audio', validM4aBytes, { filename: 'caption.m4a', contentType: 'audio/m4a' })
      .expect(402);
    expect(res.body).toEqual(expect.objectContaining({ code: 'VOICE_CAPTION_QUOTA_OR_TIER' }));
    expect(mockedAxios.post).not.toHaveBeenCalled();

    // pg-mem's uuid_generate_v4() isn't properly random in this test environment (repeated calls
    // can collide on the same value), so the rest of this suite upgrades the traveler to Premium
    // exactly once here rather than re-calling setUserTierInDb per test.
    await setUserTierInDb(userId, 'premium');
  });

  it('rejects an unsupported audio format', async () => {
    const res = await request(app)
      .post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`)
      .set('Authorization', `Bearer ${token}`)
      .attach('audio', Buffer.from('not audio'), { filename: 'caption.txt', contentType: 'text/plain' })
      .expect(400);
    expect(res.body).toEqual({ error: 'Unsupported audio format' });
  });

  it('rejects spoofed audio MIME types whose file bytes are not audio', async () => {
    const res = await request(app)
      .post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`)
      .set('Authorization', `Bearer ${token}`)
      .attach('audio', Buffer.from('<html>not real audio</html>'), { filename: 'caption.m4a', contentType: 'audio/m4a' })
      .expect(400);
    expect(res.body).toEqual({ error: 'Unsupported audio format' });
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  it('rejects a request with no recording attached', async () => {
    const res = await request(app)
      .post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(res.body).toEqual({ error: 'An audio recording is required' });
  });

  it('rejects a recording over the size limit', async () => {
    const oversized = Buffer.alloc(11 * 1024 * 1024, 1);
    const res = await request(app)
      .post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`)
      .set('Authorization', `Bearer ${token}`)
      .attach('audio', oversized, { filename: 'caption.m4a', contentType: 'audio/m4a' })
      .expect(400);
    expect(res.body).toEqual({ error: 'Recording is too large' });
  });

  it('transcribes a recording and cleans it up into a caption for a Premium traveler', async () => {
    mockedAxios.post.mockImplementation((url: string) => {
      if (String(url).includes('/audio/transcriptions')) {
        return Promise.resolve({ data: { text: 'um so this is, uh, the lake we saw today' } });
      }
      if (String(url).includes('/chat/completions')) {
        return Promise.resolve({ data: { choices: [{ message: { content: 'The lake we saw today.' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } });
      }
      return Promise.reject(new Error(`Unexpected URL in test: ${url}`));
    });

    const res = await request(app)
      .post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`)
      .set('Authorization', `Bearer ${token}`)
      .attach('audio', validM4aBytes, { filename: 'caption.m4a', contentType: 'audio/m4a' });

    expect(res.body).toEqual({ caption: 'The lake we saw today.' });
    expect(res.status).toBe(200);
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'https://api.openai.com/v1/audio/transcriptions',
      expect.anything(),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: expect.stringContaining('Bearer') }) })
    );
  });

  it('404s when the feature flag is disabled', async () => {
    await setFeatureFlag('trip_blog_audio_transcription', false, null);
    clearFeatureFlagCacheForTesting();
    try {
      const res = await request(app)
        .post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`)
        .set('Authorization', `Bearer ${token}`)
        .attach('audio', validM4aBytes, { filename: 'caption.m4a', contentType: 'audio/m4a' })
        .expect(404);
      expect(res.body).toEqual({ error: 'Voice captions are not enabled' });
    } finally {
      await setFeatureFlag('trip_blog_audio_transcription', true, null);
      clearFeatureFlagCacheForTesting();
    }
  });

  it('returns complete text from a WebM story recording and gives the provider a WebM filename', async () => {
    const text = 'We visited the market. Then we walked to the harbour.';
    mockedAxios.post.mockResolvedValueOnce({ data: { text } });
    await request(app).post(`/api/trips/${tripId}/blog/transcribe`).set('Authorization', `Bearer ${token}`)
      .attach('audio', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), { filename: 'recording.webm', contentType: 'audio/webm' })
      .expect(200, { text });
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    const form = mockedAxios.post.mock.calls[0][1] as FormData;
    expect(form.get('file')).toMatchObject({ name: 'recording.webm', type: 'audio/webm' });
  });

  it('returns the transcribed caption when the cleanup provider fails', async () => {
    const caption = 'The lake was quiet this morning.';
    mockedAxios.post.mockResolvedValueOnce({ data: { text: caption } }).mockRejectedValueOnce(new Error('Cleanup unavailable'));
    await request(app).post(`/api/trips/${tripId}/blog/media/${assetId}/transcribe-caption`).set('Authorization', `Bearer ${token}`)
      .attach('audio', validM4aBytes, { filename: 'caption.m4a', contentType: 'audio/m4a' })
      .expect(200, { caption });
  });

  it('saves the complete voice-note transcript without the photo-caption length limit', async () => {
    const base = `/api/trips/${tripId}/blog`;
    const auth = `Bearer ${token}`;
    const init = await request(app).post(`${base}/media/upload-init`).set('Authorization', auth)
      .set('Idempotency-Key', 'voice-note-transcript-1')
      .send({ dayDate: '2027-08-01', mediaKind: 'audio', mimeType: 'audio/mp4', byteSize: 1024 }).expect(201);
    const id = init.body.asset.id;
    await request(app).post(`${base}/media/${id}/complete`).set('Authorization', auth).send({ physicalBytes: 1024 }).expect(200);
    const transcript = 'We returned to the harbour after sunset. '.repeat(20).trim();
    mockedAxios.post.mockResolvedValueOnce({ data: { text: transcript } });
    await request(app).post(`${base}/media/${id}/transcribe`).set('Authorization', auth)
      .attach('audio', validM4aBytes, { filename: 'recording.m4a', contentType: 'audio/mp4' })
      .expect(200, { caption: transcript });
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    const blog = await request(app).get(base).set('Authorization', auth).expect(200);
    expect(blog.body.days[0].items).toEqual(expect.arrayContaining([expect.objectContaining({ assetId: id, caption: transcript })]));
  });
});
