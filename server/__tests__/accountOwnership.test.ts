import request from 'supertest';
import { app } from '../src/app';
import * as db from '../src/db';
import { registerAndLoginWebUser, seedTiersForTest } from './helpers';

// Who may get into an account: only a confirmed address proves ownership, and only its owner may reset it.

const dateOfBirth = '1990-01-01';
const google = (email: string, extra: Record<string, unknown> = {}) => db.findOrCreateGoogleUser({
  id: `google-${email}`, emails: [{ value: email }], name: { givenName: 'Real', familyName: 'Owner' }, photos: [], ...extra,
});
const register = (email: string, password: string) => request(app).post('/api/web-auth/register')
  .send({ firstName: 'First', lastName: 'Last', email, password, passwordConfirm: password, dateOfBirth });
const login = (identifier: string, password: string) => request(app).post('/api/web-auth/login').send({ identifier, password });
const person = (email: string) => registerAndLoginWebUser({ firstName: 'Pat', lastName: 'Person', email, password: 'secret123' });
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const forgot = async (identifier: string) =>
  (await request(app).post('/api/web-auth/password-reset/request').send({ identifier }).expect(200)).body;
const reset = (token: string, newPassword: string) => request(app).post('/api/web-auth/password-reset/confirm')
  .send({ token, newPassword, newPasswordConfirm: newPassword });

beforeAll(async () => {
  await db.initDb();
  await seedTiersForTest();
});
afterAll(async () => { await db.closePool(); });

describe('linking a Google or Apple sign-in', () => {
  it.each(['google', 'apple'] as const)('drops a password a stranger set before the address was confirmed (%s)', async (provider) => {
    const email = `planted-${provider}@example.com`;
    await register(email, 'stranger123').expect(201);
    const owner = provider === 'google'
      ? await google(email)
      : await db.findOrCreateAppleUser({ appleId: `apple-${email}`, email, emailVerified: true });
    expect((await db.getUserById(owner.id))?.emailVerified).toBe(true);
    await login(email, 'stranger123').expect(401);
    // The age a stranger declared does not count for the owner either.
    expect(await db.isUserAgeVerified(owner.id)).toBe(false);
  });

  it('keeps the password of an account that confirmed its address', async () => {
    const { userId } = await person('confirmed-link@example.com');
    expect((await google('confirmed-link@example.com')).id).toBe(userId);
    await login('confirmed-link@example.com', 'secret123').expect(200);
  });

  it('never uses an address another account only listed', async () => {
    const stranger = await person('lister@example.com');
    await request(app).post('/api/account/emails').set(bearer(stranger.token)).send({ email: 'listed@example.com' }).expect(201);
    expect(await db.findUserByEmail('listed@example.com')).toBeNull();
    const owner = await google('listed@example.com');
    expect(owner.id).not.toBe(stranger.userId);
    expect((await db.listUserEmails(stranger.userId)).map((entry) => entry.email)).toEqual(['lister@example.com']);
    expect((await db.findUserByEmail('listed@example.com'))?.id).toBe(owner.id);
  });

  it('lets the owner register or add an address another account only listed, and voids the old link', async () => {
    const stranger = await person('lister2@example.com');
    const added = await request(app).post('/api/account/emails').set(bearer(stranger.token)).send({ email: 'mine@example.com' }).expect(201);
    await register('mine@example.com', 'owner12345').expect(201);
    await request(app).get('/api/web-auth/confirm-email').query({ token: added.body.verificationToken }).expect(400);

    await request(app).post('/api/account/emails').set(bearer(stranger.token)).send({ email: 'mine2@example.com' }).expect(201);
    const owner = await person('owner2@example.com');
    await request(app).post('/api/account/emails').set(bearer(owner.token)).send({ email: 'mine2@example.com' }).expect(201);
    expect((await db.listUserEmails(stranger.userId)).map((entry) => entry.email)).toEqual(['lister2@example.com']);
  });

  it('refuses an address Google has not confirmed', async () => {
    await expect(google('unconfirmed-google@example.com', { emails: [{ value: 'unconfirmed-google@example.com', verified: false }] })).rejects.toThrow(/not verified/);
  });

  it('does not take a confirmed address from another account when a Google address changes', async () => {
    const other = await person('held@example.com');
    const mine = await google('before-change@example.com');
    await db.findOrCreateGoogleUser({ id: 'google-before-change@example.com', emails: [{ value: 'held@example.com' }], name: {}, photos: [] });
    expect((await db.findUserByEmail('held@example.com'))?.id).toBe(other.userId);
    expect((await db.getUserById(mine.id))?.email).toBe('before-change@example.com');
  });

  it('does not let a registration set a password on an existing account', async () => {
    await google('google-only@example.com');
    await register('google-only@example.com', 'stranger123').expect(409);
    await login('google-only@example.com', 'stranger123').expect(401);
  });
});

describe('changing an address', () => {
  it('accepts only an address this account confirmed as its main one', async () => {
    const me = await person('profile-me@example.com');
    await person('profile-other@example.com');
    const save = (email: string) => request(app).patch('/api/account/profile').set(bearer(me.token)).send({ email, firstName: 'New' });
    await save('profile-other@example.com').expect(409);
    await save('profile-nobody@example.com').expect(400);
    expect((await save('profile-me@example.com').expect(200)).body.user).toMatchObject({ email: 'profile-me@example.com', firstName: 'New' });
  });

  it('does not let a relative edit a family profile once its person has signed in', async () => {
    const me = await person('family-me@example.com');
    await person('family-taken@example.com');
    const created = await request(app).post('/api/account/family').set(bearer(me.token))
      .send({ givenName: 'Rel', familyName: 'Ative', email: 'relative@example.com', relationship: 'Sibling' }).expect(201);
    const relation = (Array.isArray(created.body) ? created.body : await db.listFamilyRelationships(me.userId))[0];
    const edit = (body: Record<string, unknown>) => request(app).patch(`/api/account/family/${relation.id}/profile`).set(bearer(me.token)).send(body);
    await edit({ email: 'family-taken@example.com' }).expect(409);
    await edit({ givenName: 'Renamed', email: 'relative-new@example.com' }).expect(200);
    const relative = await google('relative-new@example.com');
    expect(relative.id).toBe(relation.relative.id);
    await edit({ email: 'mallory@example.com' }).expect(400);
    expect((await db.getUserById(relative.id))?.email).toBe('relative-new@example.com');
  });
});

describe('confirmation links', () => {
  it('never deletes a confirmed account with an expired old link', async () => {
    const { userId } = await person('old-link@example.com');
    const { token } = await db.createEmailVerification(userId, -1);
    for (const path of ['/api/web-auth/confirm', '/api/auth/confirm']) {
      const response = await request(app).get(path).query({ token });
      expect([200, 400]).toContain(response.status);
    }
    await login('old-link@example.com', 'secret123').expect(200);
  });

  it('still removes a registration nobody confirmed', async () => {
    await register('never-confirmed@example.com', 'secret123').expect(201);
    const user = await db.findUserByEmail('never-confirmed@example.com');
    const { token } = await db.createEmailVerification(user!.id, -1);
    await request(app).get('/api/web-auth/confirm').query({ token }).expect(410);
    expect(await db.getUserById(user!.id)).toBeNull();
    await register('never-confirmed@example.com', 'secret123').expect(201);
  });
});

describe('sessions and passwords', () => {
  it('signs out every other device without a password', async () => {
    const { token } = await person('devices@example.com');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const revoked = await request(app).post('/api/account/sessions/revoke').set(bearer(token)).expect(200);
    await request(app).get('/api/account/emails').set(bearer(token)).expect(401);
    await request(app).get('/api/account/emails').set(bearer(revoked.body.token)).expect(200);
  });

  it('resets a forgotten password once, and signs out old sessions', async () => {
    const { token: oldSession } = await person('forgot@example.com');
    const first = (await forgot('forgot@example.com')).resetToken;
    const { resetToken } = await forgot('forgot@example.com');
    await reset(first, 'new-password').expect(400);
    await reset(resetToken, 'short').expect(400);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await reset(resetToken, 'new-password').expect(200);
    await reset(resetToken, 'other-password').expect(400);
    await login('forgot@example.com', 'secret123').expect(401);
    await login('forgot@example.com', 'new-password').expect(200);
    await request(app).get('/api/account/emails').set(bearer(oldSession)).expect(401);
  });

  it('says the same for an unknown address, and never sends to one that was only listed', async () => {
    const stranger = await person('reset-lister@example.com');
    await request(app).post('/api/account/emails').set(bearer(stranger.token)).send({ email: 'reset-listed@example.com' }).expect(201);
    const known = await forgot('reset-lister@example.com');
    for (const identifier of ['reset-listed@example.com', 'nobody-here@example.com']) {
      const answer = await forgot(identifier);
      expect(answer.message).toBe(known.message);
      expect(answer.resetToken).toBeUndefined();
    }
  });

  it('refuses an expired link', async () => {
    const { userId } = await person('reset-expired@example.com');
    const { token } = await db.createPasswordReset(userId, 'reset-expired@example.com', -1);
    await reset(token, 'new-password').expect(400);
    await login('reset-expired@example.com', 'secret123').expect(200);
  });

  it('gives an unconfirmed registration to the person who follows the reset link', async () => {
    await register('reset-planted@example.com', 'stranger123').expect(201);
    await reset((await forgot('reset-planted@example.com')).resetToken, 'owner-password').expect(200);
    await login('reset-planted@example.com', 'stranger123').expect(401);
    const signedIn = await login('reset-planted@example.com', 'owner-password').expect(200);
    expect(await db.isUserAgeVerified(signedIn.body.user.id)).toBe(false);
  });

  it('sets a password on a Google-only account through its mailbox', async () => {
    const owner = await google('google-reset@example.com');
    await reset((await forgot('google-reset@example.com')).resetToken, 'owner-password').expect(200);
    expect((await login('google-reset@example.com', 'owner-password').expect(200)).body.user.id).toBe(owner.id);
  });

  it('asks for eight characters in a new password', async () => {
    await register('short@example.com', 'seven77').expect(400);
  });
});

describe('moving a lodging', () => {
  it('needs access to the trip it is in, not only the one it goes to', async () => {
    const owner = await person('lodging-owner@example.com');
    const stranger = await person('lodging-stranger@example.com');
    const makeTrip = async (token: string) => {
      const group = await request(app).post('/api/groups').set(bearer(token)).send({ name: 'Group', members: [] }).expect(201);
      return (await request(app).post('/api/trips').set(bearer(token)).send({ name: 'Trip', groupId: group.body.id }).expect(201)).body.id as string;
    };
    const [ownerTrip, strangerTrip] = [await makeTrip(owner.token), await makeTrip(stranger.token)];
    const lodging = (await request(app).post('/api/lodgings').set(bearer(owner.token)).send({
      tripId: ownerTrip, name: 'Private house', checkInDate: '2027-05-01', checkOutDate: '2027-05-03', rooms: '1',
      totalCost: '100', costPerNight: '50', address: '1 Main St', notes: 'door code 4471',
    }).expect(201)).body;
    const stolen = await db.updateLodging(lodging.id, stranger.userId, { trip_id: strangerTrip } as any);
    expect(stolen).toBeNull();
    const response = await request(app).patch(`/api/lodgings/${lodging.id}`).set(bearer(stranger.token)).send({ tripId: strangerTrip });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(response.body)).not.toContain('4471');
    const kept = await request(app).get('/api/lodgings').query({ tripId: ownerTrip }).set(bearer(owner.token)).expect(200);
    expect(JSON.stringify(kept.body)).toContain(lodging.id);
  });
});
