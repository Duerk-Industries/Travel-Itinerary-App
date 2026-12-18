import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../src/app';
import { initDb, listMarketingSignups } from '../src/db';
import { csvCell } from '../src/routes/adminMarketingRoutes';
import { makeAdminUser, registerAndLoginWebUser } from './helpers';

const uniqueEmail = (label: string) => `${label}-${randomUUID().slice(0, 8)}@example.com`;
// Each request gets its own address so the per-IP signup limit never decides a test.
let ipCounter = 1;
const fromNewIp = () => `10.20.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
const signup = (body: Record<string, unknown>) => request(app).post('/api/marketing/signups').set('X-Forwarded-For', fromNewIp()).send(body);

describe('Homepage email signups', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('stores a new signup, lowercased, with the consent text it was given under', async () => {
    const email = uniqueEmail('Tips.Reader');
    const res = await signup({ email: `  ${email.toUpperCase()} ` });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const stored = (await listMarketingSignups()).find((row) => row.email === email.toLowerCase());
    expect(stored).toBeTruthy();
    expect(stored!.source).toBe('homepage');
    expect(stored!.consentText).toMatch(/Unsubscribe any time/);
    expect(stored!.unsubscribedAt).toBeNull();
  });

  it('answers the same way for an address that is already on the list, and keeps one row', async () => {
    const email = uniqueEmail('twice');
    expect((await signup({ email })).body).toEqual({ ok: true });
    expect((await signup({ email })).body).toEqual({ ok: true });
    expect((await listMarketingSignups()).filter((row) => row.email === email)).toHaveLength(1);
  });

  it('rejects an invalid email', async () => {
    const res = await signup({ email: 'not-an-email' });
    expect(res.status).toBe(400);
  });

  it('quietly drops a submission that filled the hidden field', async () => {
    const email = uniqueEmail('bot');
    const res = await signup({ email, website: 'https://spam.example' });
    expect(res.status).toBe(200);
    expect((await listMarketingSignups()).some((row) => row.email === email)).toBe(false);
  });

  it('limits how many signups one address can send', async () => {
    const ip = '10.99.99.99';
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      statuses.push((await request(app).post('/api/marketing/signups').set('X-Forwarded-For', ip).send({ email: uniqueEmail('burst') })).status);
    }
    expect(statuses.slice(0, 5).every((status) => status === 200)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('unsubscribes through the emailed link, and signing up again re-subscribes', async () => {
    const email = uniqueEmail('leaver');
    await signup({ email });
    const token = (await listMarketingSignups()).find((row) => row.email === email)!.unsubscribeToken;

    const res = await request(app).get(`/api/marketing/unsubscribe?token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/You are unsubscribed/);
    expect((await listMarketingSignups()).find((row) => row.email === email)!.unsubscribedAt).toBeTruthy();

    expect((await request(app).get('/api/marketing/unsubscribe?token=nope')).status).toBe(404);

    await signup({ email });
    expect((await listMarketingSignups()).find((row) => row.email === email)!.unsubscribedAt).toBeNull();
  });

  it('lets only admins list and export signups, without unsubscribe tokens', async () => {
    const email = uniqueEmail('exported');
    await signup({ email });
    const gone = uniqueEmail('gone');
    await signup({ email: gone });
    const goneToken = (await listMarketingSignups()).find((row) => row.email === gone)!.unsubscribeToken;
    await request(app).get(`/api/marketing/unsubscribe?token=${goneToken}`);

    const user = await registerAndLoginWebUser({ firstName: 'Plain', lastName: 'User', email: uniqueEmail('plain'), password: 'secret123' });
    expect((await request(app).get('/api/admin/marketing/signups').set('Authorization', `Bearer ${user.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/marketing/signups')).status).toBe(401);

    const admin = await makeAdminUser({ firstName: 'Ada', lastName: 'Admin', email: uniqueEmail('admin'), password: 'secret123' });
    const auth = { Authorization: `Bearer ${admin.token}` };
    const list = await request(app).get('/api/admin/marketing/signups').set(auth).expect(200);
    const row = list.body.signups.find((entry: any) => entry.email === email);
    expect(row).toBeTruthy();
    expect(row.unsubscribeToken).toBeUndefined();
    expect(list.body.subscribed).toBeLessThan(list.body.total);

    const csv = await request(app).get('/api/admin/marketing/signups.csv').set(auth).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\n')[0]).toBe('email,source,signed_up_at');
    expect(csv.text).toContain(`"${email}"`);
    expect(csv.text).not.toContain(gone);
  });

  it('lets an admin delete an address completely, with a reason, logging only a hash of it', async () => {
    const email = uniqueEmail('forget-me');
    await signup({ email });
    const admin = await makeAdminUser({ firstName: 'Del', lastName: 'Admin', email: uniqueEmail('deladmin'), password: 'secret123' });
    const auth = { Authorization: `Bearer ${admin.token}` };

    expect((await request(app).delete('/api/admin/marketing/signups').set(auth).send({ email })).status).toBe(400);
    await request(app).delete('/api/admin/marketing/signups').set(auth).send({ email: email.toUpperCase(), reason: 'Privacy request' }).expect(200);
    expect((await listMarketingSignups()).some((row) => row.email === email)).toBe(false);
    expect((await request(app).delete('/api/admin/marketing/signups').set(auth).send({ email, reason: 'Privacy request' })).status).toBe(404);

    const log = await request(app).get('/api/admin/audit-log?action=MARKETING_SIGNUP_DELETED').set(auth).expect(200);
    expect(JSON.stringify(log.body)).not.toContain(email);
    expect(log.body.entries.length).toBeGreaterThan(0);
  });

  it('keeps exported cells from being read as spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('plain@example.com')).toBe('"plain@example.com"');
  });
});
