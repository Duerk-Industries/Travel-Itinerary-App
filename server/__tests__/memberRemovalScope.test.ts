/// <reference types="jest" />
/// <reference types="node" />
import request from 'supertest';
import { app } from '../src/app';
import { initDb } from '../src/db';
import { registerAndLoginDeviceUser, cleanupTestUsersByEmail } from './helpers';

// Removing a traveler is limited to your own trip, and nobody can remove the trip's owner.
describe('Member removal stays inside the trip', () => {
  const owner = { email: 'scope-owner@example.com', firstName: 'Scope', lastName: 'Owner', password: 'testtest' };
  const traveler = { email: 'scope-traveler@example.com', firstName: 'Scope', lastName: 'Traveler', password: 'testtest' };
  const stranger = { email: 'scope-stranger@example.com', firstName: 'Scope', lastName: 'Stranger', password: 'testtest' };
  let ownerToken: string;
  let travelerToken: string;
  let strangerToken: string;
  let tripId: string;
  let strangerTripId: string;
  let ownerMemberId: string;
  let guestMemberId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const memberIds = async () => {
    const res = await request(app).get(`/api/account/trips/${tripId}/members`).set(auth(ownerToken)).expect(200);
    return (res.body as Array<{ id: string }>).map((m) => m.id);
  };

  beforeAll(async () => {
    await initDb();
    await cleanupTestUsersByEmail([owner.email, traveler.email, stranger.email]);
    ownerToken = (await registerAndLoginDeviceUser(owner)).token;
    travelerToken = (await registerAndLoginDeviceUser(traveler)).token;
    strangerToken = (await registerAndLoginDeviceUser(stranger)).token;

    const group = await request(app).post('/api/groups').set(auth(ownerToken)).send({ name: 'Scope Group', members: [] }).expect(201);
    tripId = (await request(app).post('/api/trips').set(auth(ownerToken)).send({ name: 'Scope Trip', groupId: group.body.id }).expect(201)).body.id;
    await request(app).post(`/api/account/trips/${tripId}/members`).set(auth(ownerToken)).send({ guestName: 'Scope Guest' }).expect(201);
    await request(app).post(`/api/account/trips/${tripId}/members`).set(auth(ownerToken)).send({ email: traveler.email }).expect(201);
    const invites = await request(app).get('/api/groups/invites').set(auth(travelerToken)).expect(200);
    const invite = (invites.body as Array<{ id: string; groupId?: string }>).find((i) => i.groupId === group.body.id) ?? invites.body[0];
    await request(app).post(`/api/groups/invites/${invite.id}/accept`).set(auth(travelerToken)).expect((res) => {
      if (res.status >= 300) throw new Error(`accept failed: ${res.status} ${JSON.stringify(res.body)}`);
    });

    const members = (await request(app).get(`/api/account/trips/${tripId}/members`).set(auth(ownerToken)).expect(200)).body as any[];
    ownerMemberId = members.find((m) => (m.email ?? m.userEmail) === owner.email)?.id;
    guestMemberId = members.find((m) => m.guestName === 'Scope Guest')?.id;
    if (!ownerMemberId || !guestMemberId) throw new Error(`member ids not found: ${JSON.stringify(members)}`);

    const strangerGroup = await request(app).post('/api/groups').set(auth(strangerToken)).send({ name: 'Other Group', members: [] }).expect(201);
    strangerTripId = (await request(app).post('/api/trips').set(auth(strangerToken)).send({ name: 'Other Trip', groupId: strangerGroup.body.id }).expect(201)).body.id;
  });

  afterAll(async () => {
    await cleanupTestUsersByEmail([owner.email, traveler.email, stranger.email]);
  });

  it('does not let a member of another trip remove someone by their member id', async () => {
    await request(app).delete(`/api/account/trips/${strangerTripId}/members/${guestMemberId}`).set(auth(strangerToken));
    await request(app).delete(`/api/account/trips/${strangerTripId}/members/${ownerMemberId}`).set(auth(strangerToken));
    expect(await memberIds()).toEqual(expect.arrayContaining([ownerMemberId, guestMemberId]));
  });

  it('does not let a traveler remove the trip owner', async () => {
    const res = await request(app).delete(`/api/account/trips/${tripId}/members/${ownerMemberId}`).set(auth(travelerToken));
    expect(res.status).toBe(400);
    expect(await memberIds()).toContain(ownerMemberId);
  });

  it('still lets a traveler on the trip remove another traveler', async () => {
    await request(app).delete(`/api/account/trips/${tripId}/members/${guestMemberId}`).set(auth(travelerToken)).expect(204);
    expect(await memberIds()).not.toContain(guestMemberId);
  });
});
