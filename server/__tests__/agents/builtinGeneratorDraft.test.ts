import request from 'supertest';
import { app } from '../../src/app';
import * as db from '../../src/db';
import { __testing, enqueueAsyncItineraryJob } from '../../src/services/itineraryAsyncService';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { previewDraft } from '../../src/agents/core/itineraryDraftService';
import { makeAdminUser, seedTiersForTest } from '../helpers';
import { docs, isFirebase, sql } from '../providerRows';

// Plan task 1.31: with itinerary_drafts on, the built-in generator writes a private draft and
// leaves the live itinerary and every booking collection alone.

jest.mock('../../src/services/itineraryPromptPlanService', () => {
  const actual = jest.requireActual('../../src/services/itineraryPromptPlanService');
  return {
    ...actual,
    generateItineraryViaPromptPlan: jest.fn(async () => ({
      planMarkdown: '## Lisbon\nTwo easy days.',
      details: [
        { day: 1, time: null, activity: 'Belém Tower', cost: null, kind: 'activity' },
        { day: 1, time: null, activity: 'Pastéis de Belém stop', cost: null, kind: 'activity' },
        { day: 2, time: null, activity: 'Pack light', cost: null, kind: 'note', noteBody: 'Hills everywhere.' },
      ],
      generatedItems: {
        transfers: [{ status: 'Proposed', transferType: 'Flight', departureDate: '2027-05-01', arrivalDate: '2027-05-01', departureLocation: 'JFK', arrivalLocation: 'LIS', departureTime: '08:00', arrivalTime: '20:00', carrier: 'TAP', flightNumber: 'TP202', bookingReference: '' }],
        lodgings: [{ status: 'Proposed', name: 'Alfama Guesthouse', checkInDate: '2027-05-01', checkOutDate: '2027-05-03', rooms: '1', totalCost: '300', costPerNight: '150', address: 'Alfama' }],
        activities: [
          { status: 'Proposed', activityType: 'Ticketed Attraction', date: '2027-05-01', name: 'Belém Tower', startLocation: 'Belém', startTime: '10:00', duration: '2h', cost: '10', freeCancelBy: '', bookedOn: '', reference: '', notes: '' },
          { status: 'Proposed', activityType: 'Walking Tour', date: '2027-05-02', name: 'Alfama walk', startLocation: 'Alfama', startTime: '9:30', duration: '3 hours', cost: '', freeCancelBy: '', bookedOn: '', reference: '', notes: 'Wear good shoes' },
        ],
        carRentals: [],
      },
      annotations: { days: [] },
    })),
  };
});

const count = async (collection: string, tripId: string): Promise<number> => isFirebase()
  ? (await docs(collection, [['tripId', tripId]])).length
  : Number((await sql(`SELECT COUNT(*)::int AS n FROM ${collection} WHERE trip_id = $1`, [tripId])).rows[0].n);

describe('built-in generator with itinerary drafts', () => {
  let userId: string; let token: string;

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    ({ userId, token } = await makeAdminUser({ firstName: 'Gen', lastName: 'Draft', email: `gen-draft-${Date.now()}@example.com`, password: 'secret123' }));
  });
  afterAll(async () => {
    await db.setFeatureFlag('itinerary_drafts', false, null);
    clearFeatureFlagCacheForTesting();
  });

  const newTrip = async () => {
    const group = await request(app).post('/api/groups').set('Authorization', `Bearer ${token}`).send({ name: 'Gen group' }).expect(201);
    const trip = await request(app).post('/api/trips').set('Authorization', `Bearer ${token}`)
      .send({ groupId: group.body.id, name: 'Lisbon', destination: 'Lisbon', startDate: '2027-05-01', endDate: '2027-05-02', currency: 'EUR' }).expect(201);
    return trip.body.id as string;
  };
  const generate = async (tripId: string) => {
    const job = enqueueAsyncItineraryJob({
      userId, tripId, destinationSummary: 'Lisbon', locations: ['Lisbon'], days: 2, budgetMin: 0, budgetMax: 1000, groupTraits: [],
      tripStartDate: '2027-05-01', tripEndDate: '2027-05-02',
    });
    return __testing.waitForJob(job.id, 20000);
  };

  it('writes a private draft with suggestions and leaves the live trip unchanged', async () => {
    await db.setFeatureFlag('itinerary_drafts', true, null);
    clearFeatureFlagCacheForTesting();
    const tripId = await newTrip();
    const job = await generate(tripId);
    expect(job?.status).toBe('completed');
    const draftId = job?.result?.draftId;
    expect(draftId).toBeTruthy();
    for (const collection of ['itineraries', 'tours', 'lodgings', 'flights', 'car_rentals', 'expenses']) {
      expect(await count(collection, tripId)).toBe(0);
    }
    const view = await previewDraft({ userId, kind: 'human' }, tripId, draftId!);
    expect(view.draft.visibility).toBe('private');
    expect(view.draft.source.kind).toBe('builtin');
    expect(view.revision.suggestions.map((s) => s.kind).sort()).toEqual(['lodging', 'transfer']);
    // Suggestions are never operations; the duplicate "Belém Tower" text line is gone.
    const titles = view.diff.operations.map((op) => op.title);
    expect(titles.filter((t) => t === 'Belém Tower')).toHaveLength(1);
    expect(titles).toEqual(expect.arrayContaining(['Alfama walk', 'Pastéis de Belém stop', 'Pack light', 'Trip guide']));
    expect(titles).not.toContain('Alfama Guesthouse');
    const belem = view.diff.operations.find((op) => op.title === 'Belém Tower')!;
    expect(belem.changes).toEqual(expect.arrayContaining([{ field: 'estimatedCost', from: null, to: 10 }]));
  });

  it('keeps the existing path when the flag is off', async () => {
    await db.setFeatureFlag('itinerary_drafts', false, null);
    clearFeatureFlagCacheForTesting();
    const tripId = await newTrip();
    const job = await generate(tripId);
    expect(job?.status).toBe('completed');
    expect(job?.result?.draftId).toBeUndefined();
    expect(await count('tours', tripId)).toBe(2);
    expect(await count('itineraries', tripId)).toBe(1);
  });
});
