/// <reference types="jest" />
/// <reference types="node" />
import request from 'supertest';
import { app } from '../src/app';
import { findUserByEmail, getCurrentDbProvider, initDb } from '../src/db';
import { planMemberRemoval } from '../src/utils/memberRemoval';
import { registerAndLoginWebUser, seedTiersForTest, setUserTierInDb } from './helpers';

const run = Date.now();
const person = (name: string) => ({ email: `leaving-${name}-${run}@example.com`, firstName: name, lastName: 'Test', password: 'testtest' });
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('planMemberRemoval', () => {
  it('leaves an item alone when the person was never on it, even if its lists are empty', () => {
    const everyRule = { deleteWithoutPeople: true, deleteWithoutPayers: true, fallbackPayerId: 'z' };
    expect(planMemberRemoval({ people: [], payers: [] }, 'a', everyRule)).toEqual({ action: 'keep' });
    expect(planMemberRemoval({ people: undefined, payers: null }, 'a', everyRule)).toEqual({ action: 'keep' });
    expect(planMemberRemoval({ people: ['b'], payers: [] }, 'a', everyRule)).toEqual({ action: 'keep' });
  });

  it('does not delete an item with no travelers because its payer left', () => {
    expect(planMemberRemoval({ people: [], payers: ['a'] }, 'a', { deleteWithoutPeople: true, fallbackPayerId: 'z' }))
      .toEqual({ action: 'update', people: [], payers: ['z'] });
  });

  it('gives the payment to the fallback only when the person was the last payer', () => {
    expect(planMemberRemoval({ people: ['a', 'b'], payers: [] }, 'a', { fallbackPayerId: 'z' })).toEqual({ action: 'update', people: ['b'], payers: [] });
    expect(planMemberRemoval({ people: ['a', 'b'], payers: ['a', 'b'] }, 'a', { fallbackPayerId: 'z' })).toEqual({ action: 'update', people: ['b'], payers: ['b'] });
    expect(planMemberRemoval({ people: ['a'], payers: ['a'] }, 'a', { deleteWithoutPeople: true })).toEqual({ action: 'delete' });
  });
});

describe('Taking a person off a trip', () => {
  let owner: { token: string; userId: string };
  let guest: { token: string; userId: string };
  const guestPerson = person('Guest');
  let groupId: string;
  let tripId: string;
  let ownerMemberId: string;

  const get = async (token: string, path: string) => (await request(app).get(path).set(as(token)).expect(200)).body as any[];
  const post = (token: string, path: string, body: object = {}) => request(app).post(path).set(as(token)).send(body);
  const members = () => get(owner.token, `/api/account/trips/${tripId}/members`);
  const names = async (path: string) => (await get(owner.token, `${path}?tripId=${tripId}`)).map((item) => item.name ?? item.vendor);
  const invite = async () => {
    await post(owner.token, `/api/account/trips/${tripId}/members`, { email: guestPerson.email }).expect(201);
    return (await get(guest.token, '/api/groups/invites')).find((item) => item.groupId === groupId).id as string;
  };

  beforeAll(async () => {
    await initDb();
    await seedTiersForTest();
    owner = await registerAndLoginWebUser(person('Owner'));
    guest = await registerAndLoginWebUser(guestPerson);
    await setUserTierInDb(owner.userId, 'premium');
  });

  beforeEach(async () => {
    groupId = (await post(owner.token, '/api/groups', { name: 'Leaving', members: [] }).expect(201)).body.id;
    tripId = (await post(owner.token, '/api/trips', { name: 'Leaving Trip', groupId }).expect(201)).body.id;
    ownerMemberId = (await members())[0].id;
    // The way templates, imports and the assistant save them: nobody has paid yet.
    await post(owner.token, '/api/activities', {
      tripId, date: '2027-06-02', name: 'Unpaid museum', startLocation: 'Here', startTime: '09:00', duration: '2h', cost: '0', status: 'Proposed', paidBy: [], travelerIds: [],
    }).expect(201);
    await post(owner.token, '/api/car-rentals', {
      tripId, vendor: 'Unpaid car', pickupLocation: 'A', pickupDate: '2027-06-01', dropoffLocation: 'B', dropoffDate: '2027-06-03', cost: '0', status: 'Proposed', paidBy: [], travelerIds: [],
    }).expect(201);
  });

  const expectPlanIntact = async () => {
    expect(await names('/api/activities')).toEqual(['Unpaid museum']);
    expect(await names('/api/car-rentals')).toEqual(['Unpaid car']);
    expect((await get(owner.token, `/api/activities?tripId=${tripId}`))[0].paidBy ?? []).toEqual([]);
    expect((await get(owner.token, `/api/car-rentals?tripId=${tripId}`))[0].paidBy ?? []).toEqual([]);
  };

  it('keeps everyone else’s unpaid plans when an invite is declined', async () => {
    const id = await invite();
    await post(guest.token, `/api/groups/invites/${id}/reject`).expect(204);
    await expectPlanIntact();
  });

  it('keeps everyone else’s unpaid plans when a traveler leaves', async () => {
    const id = await invite();
    expect((await post(guest.token, `/api/groups/invites/${id}/accept`)).status).toBeLessThan(300);
    await request(app).delete(`/api/trips/${tripId}`).set(as(guest.token)).expect(204);
    await expectPlanIntact();
  });

  it('keeps an activity and clears its payer when its only payer leaves', async () => {
    const id = await invite();
    expect((await post(guest.token, `/api/groups/invites/${id}/accept`)).status).toBeLessThan(300);
    const memberId = (await members()).find((member) => member.id !== ownerMemberId).id;
    await post(owner.token, '/api/activities', {
      tripId, date: '2027-06-03', name: 'Paid tour', startLocation: 'Here', startTime: '09:00', duration: '2h', cost: '50', status: 'Booked', paidBy: [memberId], travelerIds: [ownerMemberId, memberId],
    }).expect(201);
    await request(app).delete(`/api/trips/${tripId}`).set(as(guest.token)).expect(204);
    const kept = (await get(owner.token, `/api/activities?tripId=${tripId}`)).find((item) => item.name === 'Paid tour');
    expect(kept.paidBy).toEqual([]);
    expect(kept.travelerIds).toEqual([ownerMemberId]);
    expect(Number(kept.cost)).toBe(50);
  });

  it('does not make the remover pay for unpaid plans when a traveler is removed', async () => {
    const id = await invite();
    expect((await post(guest.token, `/api/groups/invites/${id}/accept`)).status).toBeLessThan(300);
    const memberId = (await members()).find((member) => member.id !== ownerMemberId).id;
    await request(app).delete(`/api/account/trips/${tripId}/members/${memberId}`).set(as(owner.token)).expect(204);
    await expectPlanIntact();
  });

  it('does not let a removed traveler use their old invite to come back', async () => {
    const id = await invite();
    expect((await post(guest.token, `/api/groups/invites/${id}/accept`)).status).toBeLessThan(300);
    const memberId = (await members()).find((member) => member.id !== ownerMemberId).id;
    await request(app).delete(`/api/account/trips/${tripId}/members/${memberId}`).set(as(owner.token)).expect(204);
    expect((await post(guest.token, `/api/groups/invites/${id}/accept`)).status).toBeGreaterThanOrEqual(400);
    expect((await members()).map((member) => member.id)).toEqual([ownerMemberId]);
    await request(app).get(`/api/activities?tripId=${tripId}`).set(as(guest.token)).expect((res) => {
      if (res.status === 200 && res.body.length) throw new Error('removed traveler can still read the trip');
    });
  });

  it('ends access to a group that has no trips yet', async () => {
    const emptyGroup = (await post(owner.token, '/api/groups', { name: 'No trips', members: [] }).expect(201)).body.id;
    await post(owner.token, `/api/groups/${emptyGroup}/members`, { email: guestPerson.email }).expect(201);
    const id = (await get(guest.token, '/api/groups/invites')).find((item) => item.groupId === emptyGroup).id;
    expect((await post(guest.token, `/api/groups/invites/${id}/accept`)).status).toBeLessThan(300);
    const list = await get(owner.token, `/api/groups/${emptyGroup}/members`);
    const memberId = list.find((member) => member.userId === guest.userId).id;
    await request(app).delete(`/api/groups/${emptyGroup}/members/${memberId}`).set(as(owner.token)).expect(204);
    const read = await request(app).get(`/api/groups/${emptyGroup}/members`).set(as(guest.token));
    expect(read.status).toBeGreaterThanOrEqual(400);
  });

  it('shares a transfer only for its owner, and never creates an account for the address', async () => {
    const flight = await post(owner.token, '/api/transfers', {
      tripId, passengerIds: [ownerMemberId], departureDate: '2027-06-01', departureTime: '08:00', arrivalTime: '10:00', carrier: 'AA', flightNumber: '1', bookingReference: 'SECRET', cost: 1, paidBy: [ownerMemberId],
    }).expect(201);
    const address = `nobody-${run}@example.com`;
    const denied = await post(guest.token, `/api/transfers/${flight.body.id}/share`, { email: address });
    expect(denied.status).toBe(400);
    expect(denied.body.error).toBe('Flight not found');
    await post(owner.token, `/api/transfers/${flight.body.id}/share`, { email: address });
    expect(await findUserByEmail(address)).toBeNull();
    await post(owner.token, `/api/transfers/${flight.body.id}/share`, { email: 'not an address' }).expect(400);
  });
});

describe('Family links', () => {
  it('shows an accepted link to both people, and ending it ends it for both', async () => {
    const other = person('Relative');
    const a = await registerAndLoginWebUser(person('Asker'));
    const b = await registerAndLoginWebUser(other);
    const list = async (token: string) => (await request(app).get('/api/account/family').set(as(token)).expect(200)).body as any[];
    const ask = () => request(app).post('/api/account/family').set(as(a.token))
      .send({ givenName: 'R', familyName: 'T', email: other.email, relationship: 'Sibling' }).expect(201);

    await ask();
    await request(app).patch(`/api/account/family/${(await list(b.token))[0].id}/reject`).set(as(b.token)).expect(200);
    expect(await list(a.token)).toEqual([]);

    await ask();
    await ask();
    const inbound = await list(b.token);
    expect(inbound).toHaveLength(1);
    await request(app).patch(`/api/account/family/${inbound[0].id}/accept`).set(as(b.token)).expect(200);
    await request(app).patch(`/api/account/family/${inbound[0].id}/accept`).set(as(b.token)).expect(400);
    expect((await list(a.token)).map((link) => link.status)).toEqual(['accepted']);
    const accepted = await list(b.token);
    expect(accepted.map((link) => link.status)).toEqual(['accepted']);

    await request(app).delete(`/api/account/family/${accepted[0].id}`).set(as(b.token)).expect(200);
    expect(await list(a.token)).toEqual([]);
    expect(await list(b.token)).toEqual([]);
  });
});

it('runs against a real adapter', () => {
  expect(getCurrentDbProvider()).toBeTruthy();
});
