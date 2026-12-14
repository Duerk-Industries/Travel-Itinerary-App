import request from 'supertest';
import { app } from '../src/app';
import { initDb, setFeatureFlag } from '../src/db';
import { cleanupTestUsersByEmail, confirmWebUser, loginWebUser, registerWebUser } from './helpers';

describe('trip blog days follow the trip dates', () => {
  const owner = { firstName: 'Blog', lastName: 'Dates', email: 'blog-days-follow-dates@example.com', password: 'Password123!' };
  let token = '';
  let tripId = '';
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const blogDates = async (): Promise<string[]> => {
    const read = await request(app).get(`/api/trips/${tripId}/blog`).set(auth()).expect(200);
    return read.body.days.map((day: { localDate: string }) => day.localDate);
  };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await initDb();
    await setFeatureFlag('trip_blog', true, null);
    await registerWebUser(owner);
    await confirmWebUser(owner.email);
    token = (await loginWebUser(owner)).body.token;
    const trip = await request(app).post('/api/trips/wizard').set(auth())
      .send({ name: 'Dates Trip', startDate: '2027-05-01', endDate: '2027-05-05', participants: [] }).expect(201);
    tripId = trip.body.trip?.id ?? trip.body.id;
  });

  afterAll(async () => {
    await cleanupTestUsersByEmail([owner.email]);
  });

  it('removes empty days that fall outside new trip dates, and keeps days that have posts', async () => {
    expect(await blogDates()).toEqual(['2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05']);
    await request(app).post(`/api/trips/${tripId}/blog/items`).set(auth())
      .send({ dayDate: '2027-05-05', body: 'Last night dinner' }).expect(201);

    await request(app).patch(`/api/trips/${tripId}`).set(auth())
      .send({ dateMode: 'range', startDate: '2027-05-02', endDate: '2027-05-03' }).expect(200);

    // 05-01 and 05-04 were empty, so they go; 05-05 keeps its post.
    expect(await blogDates()).toEqual(['2027-05-02', '2027-05-03', '2027-05-05']);
  });

  it('adds days when the trip gets longer', async () => {
    await request(app).patch(`/api/trips/${tripId}`).set(auth())
      .send({ dateMode: 'range', startDate: '2027-05-02', endDate: '2027-05-06' }).expect(200);
    expect(await blogDates()).toEqual(['2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05', '2027-05-06']);
  });
});
