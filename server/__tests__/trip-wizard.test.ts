/// <reference types="jest" />
/// <reference types="node" />
import request from 'supertest';
import { app } from '../src/app';
import { closePool, initDb } from '../src/db';
import { registerAndLoginWebUser, cleanupTestUsersByEmail, futureDateString, futureDateStringPlusDays } from './helpers';

describe('Trip wizard flow', () => {
  let token: string;
  let creatorId: string;
  const owner = { email: 'wizard-owner@example.com', firstName: 'Wizard', lastName: 'Owner', password: 'testtest' };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await initDb();
    await cleanupTestUsersByEmail([owner.email]);

    const login = await registerAndLoginWebUser(owner);
    token = login.token;
    creatorId = login.userId;
  });

  afterAll(async () => {
    await cleanupTestUsersByEmail([owner.email]);
    await closePool();
  });

  it('creates a trip, group, invites, and fellow travelers', async () => {
    const create = await request(app)
      .post('/api/trips/wizard')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Test Trip',
        description: 'A **bold** trip',
        locationIds: ['paris-abc123', 'london-def456'],
        mustSeeAttractions: ['Eiffel Tower', 'Louvre Museum'],
        startDate: futureDateString(),
        endDate: futureDateStringPlusDays(4),
        participants: [
          { firstName: 'Casey', lastName: 'Guest' },
          { firstName: 'Pat', lastName: 'Invite', email: 'pat-invite@example.com' },
        ],
      })
      .expect(201);

    expect(create.body.trip).toBeTruthy();
    expect(create.body.trip.createdBy).toBe(creatorId);
    const listed = await request(app).get('/api/trips').set('Authorization', `Bearer ${token}`).expect(200);
    expect(listed.body.find((trip: { id: string }) => trip.id === create.body.trip.id).createdBy).toBe(creatorId);
    expect(create.body.trip.locationIds).toEqual(['paris-abc123', 'london-def456']);
    expect(create.body.trip.mustSeeAttractions).toEqual(['Eiffel Tower', 'Louvre Museum']);
    expect(create.body.invites.length).toBe(1);
    expect(create.body.invites[0].email).toBe('pat-invite@example.com');

    const fellow = await request(app)
      .get('/api/account/fellow-travelers')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const hasGuest = fellow.body.some((t: any) => t.firstName === 'Casey' && t.lastName === 'Guest');
    expect(hasGuest).toBe(true);

    const search = await request(app)
      .get('/api/trips/participants/search?q=casey')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const hasSearch = search.body.some((t: any) => t.firstName === 'Casey' && t.lastName === 'Guest');
    expect(hasSearch).toBe(true);
  });

  it('requires a trip name', async () => {
    await request(app)
      .post('/api/trips/wizard')
      .set('Authorization', `Bearer ${token}`)
      .send({ participants: [{ firstName: 'Sam', lastName: 'Name' }] })
      .expect(400);
  });

  it('creates and reloads an unscheduled trip with a duration and no invented dates', async () => {
    const created = await request(app).post('/api/trips/wizard').set('Authorization', `Bearer ${token}`)
      .send({ name: 'Someday Trip', durationDays: 7, participants: [] }).expect(201);
    const trip = created.body.trip;
    expect(trip.durationDays).toBe(7);
    expect(trip.startDate).toBeNull();
    expect(trip.endDate).toBeNull();
    expect(trip.startMonth).toBeNull();
    expect(trip.startYear).toBeNull();
    const loaded = await request(app).get(`/api/trips/${trip.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(loaded.body.durationDays).toBe(7);
    expect(loaded.body.startDate).toBeNull();
  });

  it.each([0, -2, 1.5, 'invalid'])('rejects an invalid unscheduled trip length: %s', async (durationDays) => {
    await request(app).post('/api/trips/wizard').set('Authorization', `Bearer ${token}`)
      .send({ name: 'Invalid length', durationDays }).expect(400);
  });

  it('requires participant names', async () => {
    await request(app)
      .post('/api/trips/wizard')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'No Names Trip', participants: [{ firstName: 'Sam', lastName: '' }] })
      .expect(400);
  });

  it('rejects duplicate participant emails', async () => {
    await request(app)
      .post('/api/trips/wizard')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Dup Email Trip',
        participants: [
          { firstName: 'Sam', lastName: 'Dup', email: 'dup@example.com' },
          { firstName: 'Alex', lastName: 'Dup', email: 'dup@example.com' },
        ],
      })
      .expect(400);
  });
});
