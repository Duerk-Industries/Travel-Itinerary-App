import request from 'supertest';
import { app } from '../src/app';
import { getTripById, initDb } from '../src/db';
import { cleanupTestUsersByEmail, confirmWebUser, loginWebUser, registerWebUser } from './helpers';

// Run on Firestore too (npm run test:firestore): the two adapters once disagreed here, and a
// month-only trip given real dates stayed month-only.
describe('switching a trip between exact dates and a month', () => {
  const owner = { firstName: 'Date', lastName: 'Mode', email: 'trip-date-mode@example.com', password: 'Password123!' };
  let token = '';
  let tripId = '';
  const patch = (body: object) => request(app).patch(`/api/trips/${tripId}`).set({ Authorization: `Bearer ${token}` }).send(body).expect(200);
  const iso = (value: unknown) => (value ? (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10) : null);
  const dates = async () => {
    const trip: any = await getTripById(tripId);
    return { start: iso(trip.startDate), end: iso(trip.endDate), month: trip.startMonth ?? null, year: trip.startYear ?? null, days: trip.durationDays ?? null };
  };
  const exact = { start: '2027-10-02', end: '2027-10-08', month: null, year: null, days: null };
  const monthOnly = { start: null, end: null, month: 10, year: 2027, days: 7 };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await initDb();
    await registerWebUser(owner);
    await confirmWebUser(owner.email);
    token = (await loginWebUser(owner)).body.token;
    const trip = await request(app).post('/api/trips/wizard').set({ Authorization: `Bearer ${token}` })
      .send({ name: 'Mode trip', startDate: '2027-05-01', endDate: '2027-05-05', participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
  });
  afterAll(async () => { await cleanupTestUsersByEmail([owner.email]); });

  it('keeps only the date fields of the chosen mode', async () => {
    await patch({ dateMode: 'month', startMonth: 10, startYear: 2027, durationDays: 7 });
    expect(await dates()).toEqual(monthOnly);
    await patch({ notes: 'Pack a coat' }); // saving something else leaves the dates alone
    expect(await dates()).toEqual(monthOnly);
    await patch({ dateMode: 'range', startDate: '2027-10-02', endDate: '2027-10-08' });
    expect(await dates()).toEqual(exact);
    await patch({ description: 'Autumn' });
    expect(await dates()).toEqual(exact);
  });

  it('stores no month for a trip that has only a length', async () => {
    await patch({ dateMode: 'month', startMonth: null, startYear: null, durationDays: 5 });
    expect(await dates()).toEqual({ start: null, end: null, month: null, year: null, days: 5 });
  });
});
