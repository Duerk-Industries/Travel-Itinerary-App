import { createHash, randomUUID } from 'crypto';
import { z } from 'zod';
import * as db from '../db';
import type { ItineraryDraft, TripReviewSchedule, WbItinerary } from '../types';
import { PlanningError } from './planningOperations';
import { assertCanUseFeature, failGenerationUsage, finalizeGenerationUsage, reserveGenerationUsage } from './entitlementService';
import { digestDueAt, validTimezone } from './notificationTiming';
import { buildTripContext } from '../agents/core/tripContextService';
import { localClock } from '../agents/core/tripClock';
import { assertDraftCapacity, createDraft, previewDraft } from '../agents/core/itineraryDraftService';
import { dismissedTitles } from '../agents/core/proposalDecisions';
import { normalizeName } from '../agents/core/liveProjection';
import { generateDailyTripReview } from '../apis/openaiCallers';
import { isIsoDate } from '../agents/core/itinerarySchema';
import { logError } from '../logger';
import { notify } from './notificationService';
import { draftReviewPath } from '../agents/core/draftLinks';

const scheduleId = (tripId: string, userId: string) => createHash('sha256').update(`${tripId}:${userId}`).digest('hex');
const requireAccess = async (tripId: string, userId: string) => {
  const access = await db.itineraryDraftStore().runItineraryDraftTransaction(tx => tx.memberAccess(tripId, userId));
  if (!access) throw new PlanningError('TRIP_FORBIDDEN', 404, 'Trip not found.');
};
export const getTripReview = async (tripId: string, userId: string): Promise<TripReviewSchedule | null> => {
  await requireAccess(tripId, userId);
  return db.getTripReviewSchedule(scheduleId(tripId, userId));
};
export const setTripReview = async (tripId: string, userId: string, input: { enabled: boolean; timezone: string; time: string }): Promise<TripReviewSchedule> => {
  await requireAccess(tripId, userId);
  if (!validTimezone(input.timezone) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new PlanningError('INVALID_SCHEDULE', 422, 'Choose a valid timezone and 24-hour time.');
  const user = await db.getUserById(userId);
  if (input.enabled) await assertCanUseFeature(userId, 'ai_itinerary_generation', user?.role ?? 'user');
  const previous = await db.getTripReviewSchedule(scheduleId(tripId, userId));
  const schedule: TripReviewSchedule = { id: scheduleId(tripId, userId), tripId, userId,
    lastRunAt: previous?.lastRunAt ?? null, lastDraftId: previous?.lastDraftId ?? null, lastError: null,
    ...input, nextRunAt: digestDueAt(input, Date.now() + 60_000) };
  await db.saveTripReviewSchedule(schedule);
  return schedule;
};

const REVIEW_AGENT_NAME = 'WanderBunnies daily review';
/** An earlier review nobody shared or edited. Today's review takes its place, so they never pile up to the draft cap. */
const isStaleReview = (draft: ItineraryDraft): boolean => draft.source.kind === 'builtin' && draft.source.agentName === REVIEW_AGENT_NAME
  && draft.visibility === 'private' && draft.latestRevision === 1;

const reviewSchema = z.object({ summary: z.string().max(1000), suggestions: z.array(z.object({
  date: z.string().refine(isIsoDate), title: z.string().trim().min(1).max(300),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  location: z.string().max(300).optional(), reason: z.string().min(1).max(500),
})).max(6) });

export const reviewTrip = async (schedule: TripReviewSchedule, now: number): Promise<string | null> => {
  await requireAccess(schedule.tripId, schedule.userId);
  const user = await db.getUserById(schedule.userId);
  if (!user) throw new PlanningError('TRIP_FORBIDDEN', 404, 'Account unavailable.');
  await assertCanUseFeature(user.id, 'itinerary_drafts', user.role);
  await assertCanUseFeature(user.id, 'ai_itinerary_generation', user.role);
  const context = await buildTripContext(user.id, schedule.tripId, { includeCosts: false, includeTravelerNames: false, now: new Date(now), timezone: schedule.timezone });
  if (context.trip.mode !== 'dated' || context.trip.tripPhase === 'past') return null;
  const day = localClock(new Date(now), schedule.timezone).date;
  const hash = createHash('sha256').update(`daily-review:${schedule.id}:${day}`).digest('hex');
  const draftId = `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-a${hash.slice(17,20)}-${hash.slice(20,32)}`;
  const windowKey = new Date(now).toISOString().slice(0,7);
  const idempotencyKey = `daily-review:${hash}`;
  // A crash after draft creation but before usage completion must reuse the same draft.
  try {
    const existing = await previewDraft({ userId: user.id, kind: 'agent' }, schedule.tripId, draftId);
    const usage = await db.getGenerationIdempotency(idempotencyKey);
    if (usage?.status === 'pending') await finalizeGenerationUsage({ userId: user.id, windowKey, idempotencyKey, responseBody: { draftId } });
    return existing.draft.id;
  }
  catch (error) { if (!(error instanceof PlanningError) || error.code !== 'DRAFT_NOT_FOUND') throw error; }
  await assertDraftCapacity({ userId: user.id, kind: 'agent' }, schedule.tripId, isStaleReview); // before paying for the AI call
  const reservation = await reserveGenerationUsage({ userId: user.id, tripId: schedule.tripId, role: user.role, windowKey, idempotencyKey });
  if (reservation.status === 'completed') return typeof reservation.responseBody?.draftId === 'string' ? reservation.responseBody.draftId : null;
  if (reservation.status === 'pending') throw new PlanningError('REVIEW_PENDING', 409, 'A review is already running.');
  try {
    const dismissed = await dismissedTitles(schedule.tripId, user.id);
    const result = await generateDailyTripReview(user.id, { ...context, dismissedIdeas: dismissed });
    const parsed = reviewSchema.parse(JSON.parse((result.text ?? '').replace(/^```(?:json)?\s*|\s*```$/g, '')));
    const first = context.trip.today > (context.trip.startDate ?? '') ? context.trip.today : context.trip.startDate!;
    const last = new Date(Date.parse(`${first}T00:00:00Z`) + 2 * 86400_000).toISOString().slice(0,10);
    const existing = new Set(context.itinerary.days.flatMap(day => day.items.map(item => `${day.date}:${normalizeName(item.title)}`)));
    const refused = new Set(dismissed.map(normalizeName));
    const suggestions = parsed.suggestions.filter(item => {
      const identity = `${item.date}:${normalizeName(item.title)}`;
      if (refused.has(normalizeName(item.title)) || item.date < first || item.date > last || (context.trip.endDate && item.date > context.trip.endDate) ||
        (item.date === context.trip.today && item.time && item.time <= context.trip.localTime) || existing.has(identity)) return false;
      existing.add(identity);
      return true;
    });
    let createdId: string | null = null;
    if (suggestions.length) {
      const payload: WbItinerary = { schema: 'wb-itinerary/v1', tripId: schedule.tripId, basedOnRevision: null, summary: parsed.summary,
        days: [...new Set(suggestions.map(item => item.date))].map(date => ({ date, items: suggestions.filter(item => item.date === date).map((item,index) => ({
          kind: 'activity', ref: `review-${date}-${index}`, title: item.title, time: item.time, status: 'Proposed',
          location: item.location ? { name: item.location } : undefined,
          source: { kind: 'ai', reason: item.reason, evidence: 'suggestion' },
        })) })) };
      createdId = (await createDraft({ userId: user.id, kind: 'agent' }, schedule.tripId, { payload, draftId,
        title: `Daily review · ${day}`, source: { kind: 'builtin', agentName: REVIEW_AGENT_NAME }, replaces: isStaleReview })).draft.id;
    }
    await finalizeGenerationUsage({ userId: user.id, windowKey, idempotencyKey, responseBody: { draftId: createdId } });
    return createdId;
  } catch (error) { await failGenerationUsage(idempotencyKey, 'Daily review failed'); throw error; }
};

/** Called by an authenticated external scheduler; works when Cloud Run scales to zero. */
export const runTripReviews = async (now = Date.now()) => {
  let reviewed = 0; let failed = 0;
  for (const candidate of await db.dueTripReviewSchedules(now)) {
    const token = randomUUID();
    if (!await db.claimTripReviewSchedule(candidate.id, now, token)) continue;
    const schedule = await db.getTripReviewSchedule(candidate.id);
    if (!schedule?.enabled) continue;
    let next = { ...schedule, nextRunAt: digestDueAt(schedule, now + 60_000) };
    try {
      const draftId = await reviewTrip(schedule, now);
      if (draftId) await notify({ userIds: [schedule.userId], category: 'ai_finished', tripId: schedule.tripId,
        title: 'Your daily trip review is ready', body: 'Review the suggestions and choose what to add to your trip.',
        deepLink: draftReviewPath({ tripId: schedule.tripId, draftId }), dedupeKey: `daily-review:${draftId}`, requireDurable: true });
      const trip = await db.getTripById(schedule.tripId);
      const rawEnd: unknown = trip?.endDate;
      const end = rawEnd ? (rawEnd instanceof Date ? rawEnd.toISOString() : String(rawEnd)).slice(0,10) : null;
      next = { ...next, lastRunAt: now, lastDraftId: draftId, lastError: null,
        enabled: Boolean(trip) && (!end || localClock(new Date(now), schedule.timezone).date <= end) };
      reviewed++;
    } catch (error) {
      failed++;
      const full = error instanceof PlanningError && error.code === 'DRAFT_LIMIT_REACHED';
      const forbidden = error instanceof PlanningError && error.code === 'TRIP_FORBIDDEN';
      next = { ...next, enabled: forbidden ? false : next.enabled,
        lastError: forbidden ? 'Trip access ended. Review paused.' : full ? 'This trip has too many open drafts. Apply or discard one and the next daily run will try again.' : 'Review could not finish. Check your AI limits. The next daily run will try again.' };
      logError('[trip-review] scheduled review failed', error);
    }
    await db.finishTripReviewSchedule(next, token);
  }
  return { reviewed, failed };
};
