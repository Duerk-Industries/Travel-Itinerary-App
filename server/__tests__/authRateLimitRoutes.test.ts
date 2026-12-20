/// <reference types="jest" />
/// <reference types="node" />
import request from 'supertest';
import { app } from '../src/app';
import { closePool, initDb, resetApiUsageCounters, resetDbAdapter } from '../src/db';
import { cleanupTestUsersByEmail, registerAndLoginWebUser } from './helpers';

const TS = Date.now();
const user = {
  firstName: 'Rate',
  lastName: 'Limited',
  email: `auth-rate-limit+${TS}@example.com`,
  password: 'TestPass1!',
};

describe('auth route rate limits', () => {
  let nowSpy: jest.SpyInstance<number, []>;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DB_PROVIDER = 'memory';
    process.env.USE_IN_MEMORY_DB = '1';
    process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'pg-mem://localhost/auth-rate-limit';
    delete process.env.E2E_MODE;
    delete process.env.FIRESTORE_EMULATOR_HOST;
    resetDbAdapter();
    await initDb();
  });

  beforeEach(async () => {
    // Keep both requests in each assertion in the same fixed rate-limit window.
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(TS);
    process.env.AUTH_LOGIN_RATE_LIMIT_MAX = '1';
    process.env.AUTH_LOGIN_RATE_LIMIT_WINDOW_MS = '60000';
    process.env.AUTH_PASSWORD_RATE_LIMIT_MAX = '1';
    process.env.AUTH_PASSWORD_RATE_LIMIT_WINDOW_MS = '60000';
    await resetApiUsageCounters();
  });

  afterEach(async () => {
    nowSpy.mockRestore();
    delete process.env.AUTH_LOGIN_RATE_LIMIT_MAX;
    delete process.env.AUTH_LOGIN_RATE_LIMIT_WINDOW_MS;
    delete process.env.AUTH_PASSWORD_RATE_LIMIT_MAX;
    delete process.env.AUTH_PASSWORD_RATE_LIMIT_WINDOW_MS;
    delete process.env.AUTH_REGISTER_RATE_LIMIT_MAX;
    delete process.env.AUTH_CONFIRMATION_RATE_LIMIT_MAX;
    delete process.env.AUTH_CONFIRMATION_COOLDOWN_MAX;
    delete process.env.AUTH_CONFIRMATION_COOLDOWN_MS;
  });

  afterAll(async () => {
    await cleanupTestUsersByEmail([user.email]);
    await closePool();
  });

  it('rate-limits /api/web-auth/login by identifier and IP', async () => {
    await request(app)
      .post('/api/web-auth/login')
      .send({ email: 'missing@example.com', password: 'WrongPass1!' })
      .expect(401);

    const blocked = await request(app)
      .post('/api/web-auth/login')
      .send({ email: 'missing@example.com', password: 'WrongPass1!' })
      .expect(429);

    expect(blocked.header['retry-after']).toBeTruthy();
    expect(blocked.body.error).toMatch(/too many requests/i);
  });

  it('rate-limits legacy /api/auth/login too', async () => {
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'legacy-missing@example.com', password: 'WrongPass1!' })
      .expect(401);

    await request(app)
      .post('/api/auth/login')
      .send({ email: 'legacy-missing@example.com', password: 'WrongPass1!' })
      .expect(429);
  });

  it('shares registration quotas across every alias and applies them before account creation', async () => {
    process.env.AUTH_REGISTER_RATE_LIMIT_MAX = '1';
    const body = { email: 'audit-register@example.com' }; // incomplete, so no email is sent
    await request(app).post('/api/web-auth/register').send(body).expect(400);
    await request(app).post('/api/auth/register').send(body).expect(429);
  });

  it('applies an IP quota even when registration recipients change', async () => {
    process.env.AUTH_REGISTER_RATE_LIMIT_MAX = '1';
    await request(app).post('/api/auth/register').send({ email: 'first@example.com' }).expect(400);
    const response = await request(app).post('/api/web-auth/register').send({ email: 'second@example.com' }).expect(429);
    expect(response.header['retry-after']).toBeTruthy();
  });

  it('normalizes registration recipients across IPs and ignores unrelated identifier fields', async () => {
    process.env.AUTH_REGISTER_RATE_LIMIT_MAX = '1';
    await request(app).post('/api/web-auth/register').set('X-Forwarded-For', '203.0.113.1')
      .send({ email: ' SAME@example.com ', identifier: 'ignored-first' }).expect(400);
    await request(app).post('/api/auth/register').set('X-Forwarded-For', '203.0.113.2')
      .send({ email: 'same@example.com', identifier: 'ignored-second' }).expect(429);
  });

  it('shares confirmation quotas across aliases', async () => {
    process.env.AUTH_CONFIRMATION_RATE_LIMIT_MAX = '1';
    await request(app).post('/api/auth/resend-confirmation').send({ email: 'unknown@example.com' }).expect(200);
    await request(app).post('/api/web-auth/resend-confirmation').send({ email: 'unknown@example.com' }).expect(429);
  });

  it('enforces a recipient cooldown independent of confirmation burst quota', async () => {
    process.env.AUTH_CONFIRMATION_RATE_LIMIT_MAX = '100';
    process.env.AUTH_CONFIRMATION_COOLDOWN_MAX = '1';
    process.env.AUTH_CONFIRMATION_COOLDOWN_MS = '60000';
    await request(app).post('/api/web-auth/resend-confirmation').send({ email: 'cooldown@example.com' }).expect(200);
    await request(app).post('/api/auth/resend-confirmation').send({ identifier: 'COOLDOWN@example.com' }).expect(429);
    nowSpy.mockReturnValue(TS + 60_001);
    await request(app).post('/api/auth/resend-confirmation').send({ email: 'cooldown@example.com' }).expect(200);
  });

  it('rate-limits password changes after authentication', async () => {
    const { token } = await registerAndLoginWebUser(user);
    await resetApiUsageCounters();

    await request(app)
      .patch('/api/account/password')
      .set('Authorization', `Bearer ${token}`)
      .send({
        currentPassword: 'WrongPass1!',
        newPassword: 'NewPass1!',
        newPasswordConfirm: 'NewPass1!',
      })
      .expect(401);

    await request(app)
      .patch('/api/account/password')
      .set('Authorization', `Bearer ${token}`)
      .send({
        currentPassword: 'WrongPass1!',
        newPassword: 'NewPass1!',
        newPasswordConfirm: 'NewPass1!',
      })
      .expect(429);
  });
});
