/// <reference types="jest" />
/// <reference types="node" />
import request from 'supertest';
import { app } from '../src/app';
import { initDb, closePool } from '../src/db';
import { registerAndLoginWebUser, seedTiersForTest, setUserTierInDb } from './helpers';

describe('Expenses API', () => {
  const uniq = Date.now();
  const user = { email: `expense+${uniq}@example.com`, firstName: 'Expense', lastName: 'Tester', password: 'testtest' };
  let token: string;
  let tripId: string;
  let groupId: string;
  let memberId: string;
  let userId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await initDb();
    await seedTiersForTest();

    const login = await registerAndLoginWebUser(user);
    token = login.token;
    userId = login.userId;

    const groups = await request(app).get('/api/groups').set('Authorization', `Bearer ${token}`).expect(200);
    groupId = groups.body[0]?.id as string;
    expect(groupId).toBeTruthy();

    const trip = await request(app)
      .post('/api/trips')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Expense Trip ${uniq}`, groupId, currency: 'USD' })
      .expect(201);
    tripId = trip.body.id as string;

    const members = await request(app).get(`/api/groups/${groupId}/members`).set('Authorization', `Bearer ${token}`).expect(200);
    memberId = members.body.find((m: any) => (m.email ?? m.userEmail) === user.email)?.id;
    expect(memberId).toBeTruthy();
  });

  afterAll(async () => {
    await closePool();
  });

  it('lets Free users create, update, list, and delete manual expenses', async () => {
    const account = await request(app)
      .get('/api/account')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(account.body.entitlements).toEqual(expect.objectContaining({
      costTracking: true,
      receiptScanning: false,
    }));

    const created = await request(app)
      .post('/api/expenses')
      .set('Authorization', `Bearer ${token}`)
      .send({
        tripId,
        expenseDate: '2025-02-01',
        category: 'Breakfast',
        amount: 12.5,
        currency: 'USD',
        amountInTripCurrency: 12.5,
        exchangeRateToTripCurrency: 1,
        exchangeRateDate: '2025-02-01',
        payerIds: [memberId],
        forIds: [memberId],
        vendor: 'Flour Bakery',
        notes: 'Receipt reviewed',
      })
      .expect(201);
    expect(created.body.amountInTripCurrency).toBe(12.5);
    expect(created.body.exchangeRateToTripCurrency).toBe(1);
    expect(created.body.exchangeRateDate).toBe('2025-02-01');
    expect(created.body.vendor).toBe('Flour Bakery');
    expect(created.body.notes).toBe('Receipt reviewed');

    const updated = await request(app)
      .put(`/api/expenses/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        tripId,
        expenseDate: '2025-02-02',
        category: 'Lunch',
        amount: 18.75,
        currency: 'USD',
        amountInTripCurrency: 18.75,
        exchangeRateToTripCurrency: 1,
        exchangeRateDate: '2025-02-02',
        payerIds: [memberId],
        forIds: [memberId],
        vendor: 'Updated description',
      })
      .expect(200);
    expect(updated.body.id).toBe(created.body.id);
    expect(updated.body.expenseDate).toBe('2025-02-02');
    expect(updated.body.category).toBe('Lunch');
    expect(updated.body.amount).toBe(18.75);
    expect(updated.body.vendor).toBe('Updated description');
    expect(updated.body.notes).toBeNull();

    const list = await request(app)
      .get(`/api/expenses?tripId=${tripId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(Array.isArray(list.body)).toBe(true);
    expect(list.body.length).toBeGreaterThan(0);
    expect(list.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: created.body.id,
          vendor: 'Updated description',
          notes: null,
        }),
      ])
    );

    await request(app)
      .delete(`/api/expenses/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
  });

  it('returns structured DTO validation errors for invalid expense requests', async () => {
    const invalidCreate = await request(app)
      .post('/api/expenses')
      .set('Authorization', `Bearer ${token}`)
      .send({
        tripId,
        expenseDate: '2025-02-01',
        category: 'Breakfast',
        payerIds: memberId,
        forIds: [memberId],
      })
      .expect(400);

    expect(invalidCreate.body).toEqual({
      error: 'Request validation failed',
      details: expect.arrayContaining([
        expect.objectContaining({ path: 'payerIds', message: 'Expected an array of ids.' }),
      ]),
    });

    const invalidList = await request(app)
      .get('/api/expenses')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    expect(invalidList.body).toEqual({
      error: 'Request validation failed',
      details: expect.arrayContaining([expect.objectContaining({ path: 'tripId' })]),
    });
  });

  it('ignores fabricated conversion values and remembers the original currency per traveler and trip', async () => {
    const created = await request(app).post('/api/expenses').set('Authorization', `Bearer ${token}`)
      .send({ tripId, expenseDate: '2025-02-01', category: 'Lunch', amount: 60, currency: 'EUR',
        amountInTripCurrency: 60, exchangeRateToTripCurrency: 1, payerIds: [memberId], forIds: [memberId] }).expect(201);
    expect(created.body).toMatchObject({ amount: 60, currency: 'EUR', amountInTripCurrency: null, conversionCurrency: 'USD', conversionStatus: 'unresolved' });
    const preferences = await request(app).get(`/api/expenses/preferences?tripId=${tripId}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(preferences.body.currency).toBe('EUR');
    const otherTrip = await request(app).post('/api/trips').set('Authorization', `Bearer ${token}`).send({ name: 'Preference scope', groupId }).expect(201);
    const otherPreferences = await request(app).get(`/api/expenses/preferences?tripId=${otherTrip.body.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(otherPreferences.body.currency).toBeNull();
    await request(app).delete(`/api/expenses/${created.body.id}`).set('Authorization', `Bearer ${token}`).expect(204);
  });

  it('reserves receipt scanning for Premium and Pro users', async () => {
    const res = await request(app)
      .post('/api/expenses/receipt/parse')
      .set('Authorization', `Bearer ${token}`)
      .field('tripId', tripId)
      .attach('image', Buffer.from('not an image'), {
        filename: 'receipt.png',
        contentType: 'image/png',
      })
      .expect(402);

    expect(res.body).toEqual(expect.objectContaining({ code: 'FEATURE_NOT_ENTITLED' }));
  });

  it('allows Premium users to reach receipt validation', async () => {
    await setUserTierInDb(userId, 'premium');
    const res = await request(app)
      .post('/api/expenses/receipt/parse')
      .set('Authorization', `Bearer ${token}`)
      .field('tripId', tripId)
      .attach('image', Buffer.from('not an image'), {
        filename: 'receipt.txt',
        contentType: 'text/plain',
      })
      .expect(400);

    expect(res.body).toEqual({ error: 'Unsupported receipt image type' });
  });

  it('rejects non-image receipt payloads even with a spoofed image content type', async () => {
    await setUserTierInDb(userId, 'premium');
    const res = await request(app)
      .post('/api/expenses/receipt/parse')
      .set('Authorization', `Bearer ${token}`)
      .field('tripId', tripId)
      .attach('image', Buffer.from('not really a jpeg'), {
        filename: 'receipt.jpg',
        contentType: 'image/jpeg',
      })
      .expect(400);

    expect(res.body).toEqual({ error: 'Unsupported receipt image type' });
  });
});
