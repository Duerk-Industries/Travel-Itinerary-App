process.env.USE_IN_MEMORY_DB = '1';

import { randomUUID } from 'crypto';
import request from 'supertest';
import { app } from '../src/app';
import { initDb, insertLodging, writeActivity } from '../src/db';
import { cleanupTestUsersByEmail, confirmWebUser, loginWebUser, registerWebUser } from './helpers';
import { followTripAs } from './providerRows';

describe('Follower trip, activity, and static map privacy boundaries', () => {
  const suffix = randomUUID().slice(0, 8);
  const ownerEmail = `follower-priv-owner-${suffix}@example.com`;
  const followerEmail = `follower-priv-viewer-${suffix}@example.com`;
  let ownerToken = '';
  let ownerId = '';
  let followerToken = '';
  let followerId = '';
  let tripId = '';
  let lodgingId = '';

  beforeAll(async () => {
    await initDb();
    const ownerCreds = { firstName: 'Owner', lastName: 'Privacy', email: ownerEmail, password: 'Password123!' };
    await registerWebUser(ownerCreds);
    await confirmWebUser(ownerEmail);
    const ownerLogin = await loginWebUser(ownerCreds);
    ownerToken = ownerLogin.body.token;
    ownerId = ownerLogin.body.user.id;

    const followerCreds = { firstName: 'Follower', lastName: 'Privacy', email: followerEmail, password: 'Password123!' };
    await registerWebUser(followerCreds);
    await confirmWebUser(followerEmail);
    const followerLogin = await loginWebUser(followerCreds);
    followerToken = followerLogin.body.token;
    followerId = followerLogin.body.user.id;

    const tripRes = await request(app)
      .post('/api/trips/wizard')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Follower Privacy Trip',
        destination: 'Lisbon',
        startDate: '2027-07-01',
        endDate: '2027-07-05',
        participants: [],
      })
      .expect(201);
    tripId = tripRes.body.trip?.id ?? tripRes.body.id;

    // Persist private trip notes and expense coverage map on the trip.
    await request(app)
      .patch(`/api/trips/${tripId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        notes: 'Door code 4471 and private budget notes',
        coveredBy: { member_a: 'member_b' },
      })
      .expect(200);

    const lodging = await insertLodging({
      userId: ownerId,
      tripId,
      status: 'Booked',
      name: 'Secret Hotel Lisbon',
      checkInDate: '2027-07-01',
      checkOutDate: '2027-07-05',
      rooms: '1',
      refundBy: '2027-06-20',
      totalCost: '800',
      costPerNight: '200',
      address: '123 Private Hotel Lane, Lisbon',
      lat: 38.7223,
      lng: -9.1393,
      notes: 'Safe code 9912',
      paidBy: [],
      travelerIds: [],
    });
    lodgingId = lodging.id;

    await writeActivity(tripId, ownerId, 'ITINERARY_DRAFT_SHARED', 'Itinerary draft shared', '"Private AI Draft" was shared for review', {
      draftId: 'draft-secret-1',
      connection: 'My Private Claude',
    });
    await writeActivity(tripId, ownerId, 'FLIGHT_ADDED', 'Flight added', 'UA123 JFK-LIS', {});
    await writeActivity(tripId, ownerId, 'LODGING_ADDED', 'Lodging added', 'Secret Hotel Lisbon', {});
    await writeActivity(tripId, ownerId, 'TOUR_ADDED', 'Activity added', 'Alfama Walking Tour', {});

    await followTripAs(tripId, followerId);
  });

  afterAll(async () => {
    await cleanupTestUsersByEmail([ownerEmail, followerEmail]);
  });

  it('denies followers access to exact lodging and trip-day static maps', async () => {
    process.env.GOOGLE_STATIC_MAPS_API_KEY = 'test-server-key';
    const provider = jest.spyOn(globalThis, 'fetch');

    await request(app)
      .get(`/api/maps/static?lodgingId=${lodgingId}`)
      .set('Authorization', `Bearer ${followerToken}`)
      .expect(403);

    await request(app)
      .get(`/api/maps/trip-day?tripId=${tripId}&dayDate=2027-07-01`)
      .set('Authorization', `Bearer ${followerToken}`)
      .expect(403);

    expect(provider).not.toHaveBeenCalled();
    provider.mockRestore();
  });

  it('redacts private trip notes and coveredBy expense maps for followers while preserving them for members', async () => {
    const memberRes = await request(app)
      .get(`/api/trips/${tripId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(memberRes.body.notes).toBe('Door code 4471 and private budget notes');

    const followerRes = await request(app)
      .get(`/api/trips/${tripId}`)
      .set('Authorization', `Bearer ${followerToken}`)
      .expect(200);
    expect(followerRes.body.access).toBe('follower');
    expect(followerRes.body.notes).toBeNull();
    expect(followerRes.body.coveredBy).toEqual({});
  });

  it('filters member-only draft and booking events out of the activity feed for followers', async () => {
    const memberRes = await request(app)
      .get(`/api/trips/${tripId}/activity?group=false`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    const memberTypes = (memberRes.body.events as Array<{ type: string }>).map((e) => e.type);
    expect(memberTypes).toEqual(expect.arrayContaining(['ITINERARY_DRAFT_SHARED', 'FLIGHT_ADDED', 'LODGING_ADDED', 'TOUR_ADDED']));

    const followerRes = await request(app)
      .get(`/api/trips/${tripId}/activity?group=false`)
      .set('Authorization', `Bearer ${followerToken}`)
      .expect(200);
    const followerTypes = (followerRes.body.events as Array<{ type: string }>).map((e) => e.type);
    expect(followerTypes).not.toContain('ITINERARY_DRAFT_SHARED');
    expect(followerTypes).not.toContain('FLIGHT_ADDED');
    expect(followerTypes).not.toContain('LODGING_ADDED');
    expect(followerTypes).toContain('TOUR_ADDED');
    expect(JSON.stringify(followerRes.body)).not.toContain('My Private Claude');
    expect(JSON.stringify(followerRes.body)).not.toContain('Secret Hotel Lisbon');
  });
});
