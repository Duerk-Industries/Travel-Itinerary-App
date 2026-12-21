import request from 'supertest';
import { app } from '../src/app';
import * as db from '../src/db';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from './helpers';
import { randomUUID } from 'crypto';
import { addTripMemberWithId, firestore, isFirebase, sql } from './providerRows';

/** Writes payer and traveler ids straight into storage, as older data may hold them. */
const storePeople = async (table: 'tours' | 'car_rentals' | 'lodgings', id: string, paidBy: string[], travelerIds: string[]) => {
  if (!isFirebase()) {
    await sql(`UPDATE ${table} SET paid_by = $2::jsonb, traveler_ids = $3::jsonb WHERE id = $1`, [id, JSON.stringify(paidBy), JSON.stringify(travelerIds)]);
    return;
  }
  const fields = table === 'lodgings' ? { paid_by: paidBy, traveler_ids: travelerIds } : { paidBy, travelerIds };
  await firestore().collection(table).doc(id).update(fields);
};

// Activities, car rentals and lodgings check who paid and who traveled the way flights and expenses do.
describe('payers and travelers on bookings', () => {
  const api = (token: string) => ({ Authorization: `Bearer ${token}` });
  const person = (label: string) => ({ firstName: 'Pay', lastName: label, email: `booking-people-${label}-${Date.now()}@example.com`, password: 'SecretPass123!' });
  let owner: { token: string; userId: string };
  let tripId: string;
  let groupId: string;
  let ownerMemberId: string;
  let traveler: { userId: string; memberId: string };
  let stranger: { userId: string };

  const kinds = [
    { name: 'activity', path: '/api/activities', table: 'tours', create: { name: 'Museum', date: '2099-04-12', cost: 30 }, edit: { name: 'Museum tour' } },
    { name: 'car rental', path: '/api/car-rentals', table: 'car_rentals', create: { pickupLocation: 'Airport', pickupDate: '2099-04-12', cost: 90 }, edit: { notes: 'Bigger car' } },
    { name: 'lodging', path: '/api/lodgings', table: 'lodgings', create: { name: 'Hotel', checkInDate: '2099-04-12', checkOutDate: '2099-04-14', totalCost: 300 }, edit: { notes: 'Late check-in' } },
  ] as const;

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    owner = await makeAdminUser(person('owner'));
    groupId = (await request(app).post('/api/groups').set(api(owner.token)).send({ name: 'Booking people' }).expect(201)).body.id;
    tripId = (await request(app).post('/api/trips').set(api(owner.token)).send({ groupId, name: 'Booking trip', destination: 'Rome', startDate: '2099-04-12', endDate: '2099-04-14' }).expect(201)).body.id;
    const travelerUser = await registerAndLoginWebUser(person('traveler'));
    traveler = { userId: travelerUser.userId, memberId: (await addTripMemberWithId(tripId, travelerUser.userId, owner.userId)).memberId };
    stranger = { userId: (await registerAndLoginWebUser(person('stranger'))).userId };
    const members = (await request(app).get(`/api/account/trips/${tripId}/members`).set(api(owner.token)).expect(200)).body as any[];
    ownerMemberId = String(members.find((m) => String(m.userId) === owner.userId).id);
  });

  describe.each(kinds)('$name', ({ path, table, create, edit }) => {
    it('refuses a payer or traveler who is not in the trip', async () => {
      const payer = await request(app).post(path).set(api(owner.token)).send({ ...create, tripId, paidBy: [stranger.userId], travelerIds: [ownerMemberId] });
      expect(payer.status).toBe(400);
      expect(payer.body.error).toBe('Payers must be trip members');
      const travelers = await request(app).post(path).set(api(owner.token)).send({ ...create, tripId, paidBy: [ownerMemberId], travelerIds: [ownerMemberId, stranger.userId] });
      expect(travelers.status).toBe(400);
      expect(travelers.body.error).toBe('Travelers must be trip members');

      const created = await request(app).post(path).set(api(owner.token)).send({ ...create, tripId, paidBy: [ownerMemberId], travelerIds: [ownerMemberId] }).expect(201);
      const changed = await request(app).patch(`${path}/${created.body.id}`).set(api(owner.token)).send({ ...edit, paidBy: [stranger.userId] });
      expect(changed.status).toBe(400);
      expect(changed.body.error).toBe('Payers must be trip members');
    });

    it('stores a member’s user id as their member id, as flights do', async () => {
      const created = await request(app).post(path).set(api(owner.token)).send({ ...create, tripId, paidBy: [traveler.userId], travelerIds: [owner.userId, ownerMemberId] }).expect(201);
      const stored = (await request(app).get(`${path}?tripId=${tripId}`).set(api(owner.token)).expect(200)).body.find((item: any) => item.id === created.body.id);
      expect(stored.paidBy).toEqual([traveler.memberId]);
      expect(stored.travelerIds).toEqual([ownerMemberId]);
    });

    it('takes a member who leaves off the booking, and refuses adding them back', async () => {
      const leaver = await registerAndLoginWebUser(person(`leaver-${path.slice(5)}`));
      const { memberId } = await addTripMemberWithId(tripId, leaver.userId, owner.userId);
      const created = await request(app).post(path).set(api(owner.token)).send({ ...create, tripId, paidBy: [memberId], travelerIds: [ownerMemberId, memberId] }).expect(201);
      await request(app).delete(`/api/groups/${groupId}/members/${memberId}`).set(api(owner.token)).expect(204);

      const stored = (await request(app).get(`${path}?tripId=${tripId}`).set(api(owner.token)).expect(200)).body.find((item: any) => item.id === created.body.id);
      expect(stored.paidBy).toEqual([ownerMemberId]);
      expect(stored.travelerIds).toEqual([ownerMemberId]);
      const readded = await request(app).patch(`${path}/${created.body.id}`).set(api(owner.token)).send({ ...edit, paidBy: [memberId] });
      expect(readded.status).toBe(400);
    });

    it('keeps an id already saved on the booking when it is sent back unchanged', async () => {
      const created = await request(app).post(path).set(api(owner.token)).send({ ...create, tripId, paidBy: [ownerMemberId], travelerIds: [ownerMemberId] }).expect(201);
      // Older bookings can still name someone who is no longer in the group.
      const formerId = randomUUID();
      await storePeople(table, created.body.id, [formerId], [ownerMemberId, formerId]);
      const edited = await request(app).patch(`${path}/${created.body.id}`).set(api(owner.token)).send({ ...edit, paidBy: [formerId], travelerIds: [ownerMemberId, formerId] });
      expect(edited.status).toBe(200);
      expect(edited.body.paidBy).toEqual([formerId]);
    });
  });
});
