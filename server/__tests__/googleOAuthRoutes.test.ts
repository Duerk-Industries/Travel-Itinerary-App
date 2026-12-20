import { createHash } from 'crypto';
import request from 'supertest';
import passport from 'passport';
import { app } from '../src/app';
import { createOAuthNonce, createOAuthState } from '../src/auth';
import { closePool, findOrCreateGoogleUser, initDb } from '../src/db';

const boundStateAndCookie = (params: { redirectUri?: string; challenge?: string } = {}) => {
  const nonce = createOAuthNonce();
  return {
    state: createOAuthState({ ...params, nonce }),
    cookie: `google_oauth_nonce=${encodeURIComponent(nonce)}`,
  };
};

describe('Google OAuth callback destinations', () => {
  let user: Awaited<ReturnType<typeof findOrCreateGoogleUser>>;
  let authenticate: jest.SpyInstance;

  beforeAll(async () => {
    await initDb();
    user = await findOrCreateGoogleUser({
      id: 'google-native-redirect-test',
      emails: [{ value: 'google-native-redirect@example.com' }],
      name: { givenName: 'Google', familyName: 'Traveler' },
      photos: [],
    });
  });

  beforeEach(() => {
    authenticate = jest.spyOn(passport, 'authenticate').mockImplementation(((_strategy: unknown, _options: unknown, callback: Function) =>
      (_req: unknown, _res: unknown, _next: unknown) => callback(null, user)) as typeof passport.authenticate);
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => { await closePool(); });

  it('returns to the native app with a single-use exchange code', async () => {
    const { state, cookie } = boundStateAndCookie({ redirectUri: 'travelitineraryplanner://login' });
    const response = await request(app)
      .get('/api/auth/google/callback')
      .set('Cookie', cookie)
      .query({ state })
      .expect(302);
    const destination = new URL(response.headers.location);
    expect(destination.protocol).toBe('travelitineraryplanner:');
    expect(destination.hostname).toBe('login');
    expect(destination.searchParams.has('token')).toBe(false);
    const code = destination.searchParams.get('auth_code');
    expect(code).toBeTruthy();
    await request(app).post('/api/auth/exchange').send({ code }).expect(200);
    await request(app).post('/api/auth/exchange').send({ code }).expect(400);
  });

  it('preserves an allowed web return destination', async () => {
    const { getBackendUrl } = await import('../src/env');
    const webUrl = getBackendUrl('https://wander-bunnies.com') || 'https://wander-bunnies.com';
    const redirectUri = new URL('/login', webUrl).toString();
    const { state, cookie } = boundStateAndCookie({ redirectUri });
    const response = await request(app)
      .get('/api/auth/google/callback')
      .set('Cookie', cookie)
      .query({ state })
      .expect(302);
    expect(new URL(response.headers.location).origin).toBe(new URL(redirectUri).origin);
    expect(new URL(response.headers.location).searchParams.has('auth_code')).toBe(true);
  });

  it('refuses a callback that no sign-in started', async () => {
    const response = await request(app).get('/api/auth/google/callback').expect(302);
    expect(response.headers.location).toContain('auth_error=google_callback_failed');
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('refuses a callback with a valid state when the browser nonce cookie is missing or mismatched', async () => {
    const { state } = boundStateAndCookie({ redirectUri: 'travelitineraryplanner://login' });
    const missingCookie = await request(app).get('/api/auth/google/callback').query({ state }).expect(302);
    expect(missingCookie.headers.location).toContain('auth_error=google_callback_failed');
    expect(authenticate).not.toHaveBeenCalled();

    const wrongCookie = await request(app)
      .get('/api/auth/google/callback')
      .set('Cookie', `google_oauth_nonce=${encodeURIComponent(createOAuthNonce())}`)
      .query({ state })
      .expect(302);
    expect(wrongCookie.headers.location).toContain('auth_error=google_callback_failed');
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('gives the session only to the app that started the sign-in', async () => {
    const verifier = 'the-secret-this-app-kept';
    const challenge = createHash('sha256').update(verifier).digest('hex');
    const finish = async (bound: boolean) => {
      const { state, cookie } = boundStateAndCookie({
        redirectUri: 'travelitineraryplanner://login',
        challenge: bound ? challenge : undefined,
      });
      const response = await request(app)
        .get('/api/auth/google/callback')
        .set('Cookie', cookie)
        .query({ state })
        .expect(302);
      return new URL(response.headers.location).searchParams.get('auth_code');
    };
    await request(app).post('/api/auth/exchange').send({ code: await finish(true) }).expect(400);
    await request(app).post('/api/auth/exchange').send({ code: await finish(true), verifier: 'another' }).expect(400);
    // Somebody else's code, started without a challenge, is useless to an app that has its own secret.
    await request(app).post('/api/auth/exchange').send({ code: await finish(false), verifier }).expect(400);
    await request(app).post('/api/auth/exchange').send({ code: await finish(true), verifier }).expect(200);
  });

  it('does not redirect to a destination outside the allowlist', async () => {
    const { state, cookie } = boundStateAndCookie({ redirectUri: 'https://attacker.example/login' });
    const response = await request(app)
      .get('/api/auth/google/callback')
      .set('Cookie', cookie)
      .query({ state })
      .expect(302);
    expect(response.headers.location).toMatch(/^\/login\?auth_code=/);
  });

  it('rejects tampered state before authenticating', async () => {
    const response = await request(app).get('/api/auth/google/callback').query({ state: 'invalid' }).expect(302);
    expect(response.headers.location).toContain('auth_error=google_callback_failed');
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('returns authentication failures to the app', async () => {
    authenticate.mockImplementation(((_strategy: unknown, _options: unknown, callback: Function) =>
      () => callback(new Error('denied'), null)) as typeof passport.authenticate);
    const { state, cookie } = boundStateAndCookie({ redirectUri: 'travelitineraryplanner://login' });
    const response = await request(app)
      .get('/api/auth/google/callback')
      .set('Cookie', cookie)
      .query({ state })
      .expect(302);
    expect(response.headers.location).toBe('travelitineraryplanner://login?auth_error=google_login_failed');
  });
});
