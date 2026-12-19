jest.mock('../../src/apis/openaiCallers', () => ({ generateDailyTripReview: jest.fn() }));
jest.mock('../../src/services/notificationService', () => ({
  ...jest.requireActual('../../src/services/notificationService'), notify: jest.fn(),
}));
import request from 'supertest';
import { randomUUID } from 'crypto';
import { app } from '../../src/app';
import * as db from '../../src/db';
import { makeAdminUser, seedTiersForTest } from '../helpers';
import { getTripReview, runTripReviews, setTripReview } from '../../src/services/tripReviewService';
import { generateDailyTripReview } from '../../src/apis/openaiCallers';
import { previewDraft } from '../../src/agents/core/itineraryDraftService';
import { notify } from '../../src/services/notificationService';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';

describe('daily trip reviews', () => {
  let owner: string; let token: string;
  const now = Date.parse('2027-04-12T10:00:00Z');
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const trip = async () => {
    const group = await request(app).post('/api/groups').set(auth()).send({ name: randomUUID() }).expect(201);
    const created = await request(app).post('/api/trips').set(auth()).send({ groupId: group.body.id, name: 'Paris', destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' }).expect(201);
    return created.body.id as string;
  };
  beforeAll(async () => {
    await db.initDb(); await seedTiersForTest();
    await db.setFeatureFlag('itinerary_drafts', true, null);
    await db.setFeatureFlag('ai_itinerary_generation', true, null);
    clearFeatureFlagCacheForTesting();
    ({ userId: owner, token } = await makeAdminUser({ firstName: 'Daily', lastName: 'Reviewer', email: `daily-${Date.now()}@example.com`, password: 'secret123' }));
  });
  beforeEach(() => { (generateDailyTripReview as jest.Mock).mockReset(); });

  it('validates settings and protects the schedule API with membership', async () => {
    const tripId = await trip();
    const url = `/api/trips/${tripId}/itinerary-drafts/daily-review`;
    await request(app).put(url).set(auth()).send({ enabled: true, time: '25:00', timezone: 'Europe/Paris' }).expect(422);
    await request(app).put(url).set(auth()).send({ enabled: true, time: '07:00', timezone: 'Invalid/Zone' }).expect(422);
    await request(app).put(url).set(auth()).send({ enabled: true, time: '07:00', timezone: 'Europe/Paris' }).expect(200);
    const saved = await request(app).get(url).set(auth()).expect(200);
    expect(saved.body.schedule).toMatchObject({ userId: owner, tripId, enabled: true, time: '07:00' });
    await request(app).get(`/api/trips/${randomUUID()}/itinerary-drafts/daily-review`).set(auth()).expect(404);
    await request(app).get(url).expect(401);
    await setTripReview(tripId, owner, { enabled: false, timezone: 'Europe/Paris', time: '07:00' });
  });

  it('creates private proposed items only, filters out-of-window suggestions, and runs once under overlap', async () => {
    const tripId = await trip();
    const schedule = await setTripReview(tripId, owner, { enabled: true, time: '07:00', timezone: 'Europe/Paris' });
    await db.saveTripReviewSchedule({ ...schedule, nextRunAt: now - 1 });
    (generateDailyTripReview as jest.Mock).mockResolvedValue({ text: JSON.stringify({ summary: 'Leave room for a garden walk.', suggestions: [
      { date: '2027-04-12', title: 'Luxembourg Gardens', time: '16:00', reason: 'A quiet afternoon near the hotel; verify opening hours.' },
      { date: '2027-04-18', title: 'Outside the trip', reason: 'Invalid day' },
    ] }) });
    const results = await Promise.all([runTripReviews(now), runTripReviews(now)]);
    expect(results.reduce((sum, result) => sum + result.reviewed, 0)).toBe(1);
    expect(generateDailyTripReview).toHaveBeenCalledTimes(1);
    const saved = (await getTripReview(tripId, owner))!;
    expect(saved.nextRunAt).toBe(Date.parse('2027-04-13T05:00:00Z'));
    const view = await previewDraft({ userId: owner, kind: 'human' }, tripId, saved.lastDraftId!);
    expect(view.draft.visibility).toBe('private');
    expect(view.revision.payload.days).toHaveLength(1);
    expect(view.revision.payload.days[0].items[0]).toMatchObject({ title: 'Luxembourg Gardens', status: 'Proposed', source: { kind: 'ai' } });
    expect(await db.listActivities(owner, tripId)).toHaveLength(0);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ userIds: [owner], dedupeKey: `daily-review:${saved.lastDraftId}` }));
    // Even a forced retry of the same local day reuses its deterministic draft.
    await db.saveTripReviewSchedule({ ...saved, nextRunAt: now });
    await runTripReviews(now);
    expect(generateDailyTripReview).toHaveBeenCalledTimes(1);
  });

  it('fences stale completions when a traveler disables a claimed schedule', async () => {
    const tripId = await trip();
    const schedule = await setTripReview(tripId, owner, { enabled: true, time: '07:00', timezone: 'Europe/Paris' });
    await db.saveTripReviewSchedule({ ...schedule, nextRunAt: now });
    expect(await db.claimTripReviewSchedule(schedule.id, now, 'lease')).toBe(true);
    await setTripReview(tripId, owner, { enabled: false, time: '07:00', timezone: 'Europe/Paris' });
    expect(await db.finishTripReviewSchedule(schedule, 'lease')).toBe(false);
    expect((await getTripReview(tripId, owner))?.enabled).toBe(false);
  });

  it('records invalid AI output without applying items, and automatically ends after the trip', async () => {
    const tripId = await trip();
    const schedule = await setTripReview(tripId, owner, { enabled: true, time: '07:00', timezone: 'Europe/Paris' });
    await db.saveTripReviewSchedule({ ...schedule, nextRunAt: now });
    (generateDailyTripReview as jest.Mock).mockResolvedValue({ text: '{"suggestions":[{"status":"Booked"}]}' });
    expect((await runTripReviews(now)).failed).toBe(1);
    const failed = (await getTripReview(tripId, owner))!;
    expect(failed.lastError).toContain('Review could not finish');
    expect(failed.lastDraftId).toBeNull();
    await runTripReviews(Date.parse('2027-04-15T10:00:00Z'));
    expect((await getTripReview(tripId, owner))?.enabled).toBe(false);
    expect(generateDailyTripReview).toHaveBeenCalledTimes(1);
  });
});
