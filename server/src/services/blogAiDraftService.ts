// AI Draft for the trip blog: one press writes a private draft entry for each day, for the travelers to
// check and post (docs/implementation_plans/ai-draft-trip-blog-plan.md).
//
// A press saves a run (which days are waiting) and returns. blogAiDraftWorker.ts works through it, so the
// run survives a closed tab, a restart or a deploy. Each day also has its own permanent record, and that
// record, not the run, is what stops a day being drafted or posted twice.
import { createHash, randomUUID } from 'crypto';
import { atomicIncrementApiUsageIfUnderLimit, ensureUserInTrip } from '../db';
import { AdvanceSpendError } from '../apis/providerBudgeting';
import { ApiLimitExceededError } from '../apis/usageLimiter';
import { blogRepository } from '../blog/repository';
import { loadBlogDraftContent } from '../blog/aiDraftContent';
import {
  changeDraft, changeDraftWithin, changeRun, deletePhotoLocationsOf, deleteRunsOf, forgetDraftPerson, getConsents, getDraft, getRun,
  listDrafts, listDraftsToPurge, listDraftsWithPhotosOf, pruneRuns, pruneUnconfirmedPhotoLocations, saveConsent,
} from '../blog/aiDraftStore';
import {
  AI_DRAFT_FLAG, AI_DRAFT_NOTICE_VERSION, EMPTY_DRAFT_CONTENTS,
  type AiDayDraft, type AiDraftConsent, type AiDraftDayStatus, type AiDraftRun, type AiDraftRunDay,
} from '../blog/aiDraftTypes';
import type { BlogAudience } from '../blog/types';
import { logError, logInfo } from '../logger';
import { candidateDates, dayObstacle, draftSetting, isCurrentConsent, isUsablePhoto, loadDraftItinerary, loadDraftPeople, prepareDay } from './blogAiDraftDay';
import { DraftRejectedError, isDraftProviderReady, writeDayDraft } from './blogAiDraftWriter';
import { isFeatureEnabled } from './entitlementService';
import { assertCanPost, getBlockedUserIds } from './userBlockService';

const DAY_MS = 86_400_000;
/** Longer than two attempts at the AI take. After this another worker may pick the day up. */
export const LEASE_MS = 3 * 60_000;
const DAYS_AT_ONCE_PER_TRIP = 2;
const MAX_TAKES_PER_DAY = 3;
const MAX_BODY = 20_000;
const MAX_HEADLINE = 200;

export class AiDraftError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details: Record<string, unknown> = {}) { super(message); this.name = 'AiDraftError'; }
}
const notFound = () => new AiDraftError('That draft was not found', 404, 'DRAFT_NOT_FOUND');
const changed = () => new AiDraftError('Someone changed this draft. Showing the latest version.', 409, 'VERSION_CONFLICT');

export const isAiDraftEnabled = async (userId: string): Promise<boolean> =>
  (await isFeatureEnabled('trip_blog')) && (await isFeatureEnabled(AI_DRAFT_FLAG, userId));

const requireTraveler = async (userId: string, tripId: string): Promise<void> => {
  if (!(await isAiDraftEnabled(userId))) throw new AiDraftError('AI Draft is not available', 404, 'NOT_ENABLED');
  if (!(await ensureUserInTrip(tripId, userId))) throw new AiDraftError('Not authorized on this trip', 403, 'TRIP_FORBIDDEN');
};

type ReadyDraft = AiDayDraft & { readonly ready?: true };
const ready = (draft: AiDayDraft | null): draft is ReadyDraft => draft !== null
  && (draft.state === 'draft' || (draft.state === 'writing' && draft.resumeState === 'draft'));
const heldNow = (draft: AiDayDraft | null, now: number): boolean => draft?.state === 'writing' && draft.leaseUntil > now;
/** Days a press of the button may draft. Everything else has a draft, or had one that must not come back. */
const openToBulk = (draft: AiDayDraft | null, now: number): boolean =>
  !draft || draft.state === 'failed' || (draft.state === 'writing' && !heldNow(draft, now) && draft.resumeState === 'failed');
const purgeTime = (now: number) => now + draftSetting('draftRetentionDays', 90) * DAY_MS;
const released = { leaseToken: null, leaseUntil: 0 };

// --- Permission -------------------------------------------------------------------------------------------

export type ConsentChoice = { allowed: boolean; useSavedLocations?: boolean; keepLocations?: boolean; lookupPlaces?: boolean; noticeVersion?: number };
const presentConsent = (consent: AiDraftConsent | undefined | null) => ({
  noticeVersion: AI_DRAFT_NOTICE_VERSION, allowed: isCurrentConsent(consent), allowedAt: isCurrentConsent(consent) ? consent.allowedAt : null,
  useSavedLocations: isCurrentConsent(consent) && consent.useSavedLocations, keepLocations: isCurrentConsent(consent) && consent.keepLocations,
  lookupPlaces: isCurrentConsent(consent) && consent.lookupPlaces,
});

export const getAiDraftConsent = async (userId: string) => presentConsent((await getConsents([userId])).get(userId));

/** Erases a draft's text and photo list but keeps the day marked, so the next press doesn't write it again. */
const expireDraft = (tripId: string, localDate: string, when: (draft: AiDayDraft) => boolean): Promise<AiDayDraft | null> =>
  changeDraft(tripId, localDate, (draft) => (!draft || draft.purgeAt === null || !when(draft) ? undefined : { ...draft, ...EMPTY_DRAFT_CONTENTS, ...released,
    state: 'expired', resumeState: 'expired', errorCode: null, purgeAt: null, version: draft.version + 1, updatedAt: new Date().toISOString() }));

const expireDraftsUsing = async (userId: string, locationsOnly: boolean): Promise<number> => {
  const uses = (draft: AiDayDraft) => (locationsOnly ? draft.locationUploaderIds : [...draft.uploaderIds, ...draft.locationUploaderIds]).includes(userId);
  const drafts = (await listDraftsWithPhotosOf(userId)).filter(uses);
  for (const draft of drafts) await expireDraft(draft.tripId, draft.localDate, uses);
  return drafts.length;
};

export const setAiDraftConsent = async (userId: string, choice: ConsentChoice) => {
  if (choice.allowed && choice.noticeVersion !== AI_DRAFT_NOTICE_VERSION) throw new AiDraftError('Please read the current message first', 409, 'NOTICE_CHANGED');
  const before = presentConsent((await getConsents([userId])).get(userId));
  const next: AiDraftConsent | null = choice.allowed ? { allowedAt: before.allowedAt ?? new Date().toISOString(), noticeVersion: AI_DRAFT_NOTICE_VERSION,
    useSavedLocations: choice.useSavedLocations === true, keepLocations: choice.keepLocations === true, lookupPlaces: choice.lookupPlaces === true } : null;
  // Saved first, so a draft being written now fails its last check instead of using what was withdrawn.
  await saveConsent(userId, next);
  if (!next?.keepLocations) await deletePhotoLocationsOf(userId);
  if (!next) await expireDraftsUsing(userId, false);
  else if ((before.useSavedLocations && !next.useSavedLocations) || (before.keepLocations && !next.keepLocations) || (before.lookupPlaces && !next.lookupPlaces)) await expireDraftsUsing(userId, true);
  return presentConsent(next);
};

// --- Reading ----------------------------------------------------------------------------------------------

export const presentRun = (run: AiDraftRun | null) => run && ({
  runId: run.runId, state: run.state,
  days: Object.entries(run.days).map(([date, { status, reason }]) => ({ date, status, reason })).sort((a, b) => a.date.localeCompare(b.date)),
});

const presentDraft = (draft: AiDayDraft, newPhotoCount: number) => ({
  date: draft.localDate, version: draft.version, state: ready(draft) ? 'draft' : draft.state, isRewriting: draft.state === 'writing' && draft.resumeState === 'draft',
  headline: draft.headline, body: draft.body, sources: draft.sources, needsCheck: draft.needsCheck, errorCode: draft.errorCode, itemId: draft.itemId,
  editedByPerson: draft.editedBy !== null, canRedraft: draft.redrafts < draftSetting('redraftsPerTripDay', 3), newPhotoCount,
});

/** A block made after a draft was written hides it from the two people it is between. */
const visibleTo = (draft: AiDayDraft, blockedIds: ReadonlySet<string>): boolean => ![...draft.uploaderIds, ...draft.locationUploaderIds].some((id) => blockedIds.has(id));

export const getAiDraftOverview = async (userId: string, tripId: string) => {
  await requireTraveler(userId, tripId);
  const [drafts, run, consent, blockedIds, available] = await Promise.all([listDrafts(tripId), getRun(tripId), getAiDraftConsent(userId), getBlockedUserIds(userId, true), isDraftProviderReady()]);
  const shown = drafts.filter((draft) => visibleTo(draft, blockedIds));
  const waiting = shown.filter((draft) => draft.state === 'draft');
  const people = waiting.length ? await loadDraftPeople(tripId) : null;
  const newPhotos = new Map<string, number>();
  if (people) await Promise.all(waiting.map(async (draft) => {
    const seen = new Set(draft.photoIds);
    newPhotos.set(draft.localDate, (await loadBlogDraftContent(tripId, draft.localDate)).photos.filter((photo) => isUsablePhoto(photo, people) && !seen.has(photo.id)).length);
  }));
  return { available, consent, run: presentRun(run), drafts: shown.map((draft) => presentDraft(draft, newPhotos.get(draft.localDate) ?? 0)) };
};

export const getAiDraftRun = async (userId: string, tripId: string, runId: string) => {
  await requireTraveler(userId, tripId);
  const run = await getRun(tripId);
  if (!run || run.runId !== runId) throw new AiDraftError('That run has ended', 404, 'RUN_NOT_FOUND');
  return run;
};

// --- Starting and stopping --------------------------------------------------------------------------------

const queuedDay = (userId: string, explicit: boolean, expectedVersion: number | null): AiDraftRunDay =>
  ({ status: 'queued', reason: null, requestedBy: userId, explicit, expectedVersion, attempts: 0, takenUntil: 0 });

const isLive = (day: AiDraftRunDay | undefined, now: number): boolean => day?.status === 'queued' || (day?.status === 'writing' && day.takenUntil > now);

const addToRun = async (userId: string, tripId: string, days: Record<string, AiDraftRunDay>): Promise<AiDraftRun> => {
  const now = Date.now();
  const run = await changeRun(tripId, (current) => {
    const continues = current?.state === 'active';
    const kept = continues ? current.days : Object.fromEntries(Object.entries(current?.days ?? {}).filter(([, day]) => day.status === 'writing' && day.takenUntil > now));
    // A day already waiting or being written keeps its place.
    const added = Object.fromEntries(Object.entries(days).filter(([date]) => !isLive(kept[date], now)));
    return { tripId, runId: continues ? current.runId : randomUUID(), state: 'active', days: { ...kept, ...added },
      requesterIds: [...new Set([...(continues ? current.requesterIds : []), ...Object.values(kept).map((day) => day.requestedBy), userId])],
      createdAt: continues ? current.createdAt : now, updatedAt: now };
  });
  return run!;
};

const requireReadyToWrite = async (userId: string): Promise<void> => {
  await assertCanPost(userId);
  if (!(await isDraftProviderReady())) throw new AiDraftError('AI Draft is not set up on this server', 503, 'NOT_CONFIGURED');
  if (!(await getAiDraftConsent(userId)).allowed) throw new AiDraftError('AI Draft needs your permission first', 409, 'CONSENT_REQUIRED');
};

/** The button. Starts a run, or adds newly ready days to the one in progress. */
export const startAiDraftRun = async (userId: string, tripId: string): Promise<{ run: AiDraftRun | null; nothingToDraft: 'ALL_DONE' | 'NOTHING_TO_USE' | null }> => {
  await requireTraveler(userId, tripId);
  await requireReadyToWrite(userId);
  const [people, content, itinerary, drafts] = await Promise.all([loadDraftPeople(tripId), loadBlogDraftContent(tripId), loadDraftItinerary(tripId, userId), listDrafts(tripId)]);
  if (!people) throw notFound();
  const now = Date.now(), byDate = new Map(drafts.map((draft) => [draft.localDate, draft]));
  const usable = candidateDates(content, itinerary).filter((date) => dayObstacle(date, { people, content, itinerary, explicit: true }) === null);
  const days = usable.filter((date) => openToBulk(byDate.get(date) ?? null, now) && !content.writtenDates.has(date));
  if (!days.length) {
    const current = await getRun(tripId);
    if (current?.state === 'active') return { run: current, nothingToDraft: null };
    return { run: null, nothingToDraft: usable.length ? 'ALL_DONE' : 'NOTHING_TO_USE' };
  }
  return { run: await addToRun(userId, tripId, Object.fromEntries(days.map((date) => [date, queuedDay(userId, false, null)]))), nothingToDraft: null };
};

const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const requireDate = (value: string): void => { let ok = false; try { ok = isDate(value); } catch { ok = false; } if (!ok) throw new AiDraftError('That is not a date', 400, 'BAD_DATE'); };

/** One day, asked for by name: try again, replace a draft, or draft a day that already has text. */
export const requestAiDraftDay = async (userId: string, tripId: string, localDate: string, version: number | null): Promise<AiDraftRun> => {
  requireDate(localDate);
  await requireTraveler(userId, tripId);
  await requireReadyToWrite(userId);
  const draft = await getDraft(tripId, localDate);
  if (draft?.state === 'posted') throw new AiDraftError('This day already has a posted AI entry. You can edit that entry.', 409, 'ALREADY_POSTED');
  if (ready(draft) && draft.version !== version) throw changed();
  if (draft && draft.state !== 'failed' && !heldNow(draft, Date.now()) && draft.redrafts >= draftSetting('redraftsPerTripDay', 3)) throw new AiDraftError('This day has been redrafted as often as allowed. You can still edit it.', 429, 'REDRAFT_LIMIT');
  const [people, content, itinerary] = await Promise.all([loadDraftPeople(tripId), loadBlogDraftContent(tripId, localDate), loadDraftItinerary(tripId, userId)]);
  if (!people) throw notFound();
  const obstacle = dayObstacle(localDate, { people, content, itinerary, explicit: true });
  if (obstacle) throw new AiDraftError(obstacle === 'NOTHING_TO_USE' ? 'Add photos or mark activities as Completed first' : obstacle === 'NOT_OVER' ? 'This day isn’t over yet. Add a photo to draft it now.' : 'That day is outside the trip', 409, obstacle);
  return addToRun(userId, tripId, { [localDate]: queuedDay(userId, true, ready(draft) ? draft.version : null) });
};

/** Days already being written finish; the rest wait for the next press. */
export const stopAiDraftRun = async (userId: string, tripId: string, runId: string): Promise<AiDraftRun> => {
  await requireTraveler(userId, tripId);
  const run = await changeRun(tripId, (current) => (current?.runId === runId && current.state === 'active' ? { ...current, state: 'stopped', updatedAt: Date.now() } : undefined));
  if (!run || run.runId !== runId) throw new AiDraftError('That run has ended', 404, 'RUN_NOT_FOUND');
  return run;
};

// --- Working through a run --------------------------------------------------------------------------------

export type TakenDay = { runId: string; localDate: string; day: AiDraftRunDay };

const waitingDay = (run: AiDraftRun, now: number): string | undefined => {
  const days = Object.entries(run.days).sort(([a], [b]) => a.localeCompare(b));
  if (days.filter(([, day]) => day.status === 'writing' && day.takenUntil > now).length >= DAYS_AT_ONCE_PER_TRIP) return undefined;
  return days.find(([, day]) => day.status === 'queued' || (day.status === 'writing' && day.takenUntil <= now))?.[0];
};

/** Takes the next waiting day, or one whose worker stopped. Null when nothing can be taken now. */
export const takeNextDay = async (tripId: string): Promise<TakenDay | null> => {
  let taken: TakenDay | null = null;
  await changeRun(tripId, (run) => {
    taken = null;
    if (run?.state !== 'active') return undefined;
    const now = Date.now(), days = { ...run.days };
    for (;;) {
      const localDate = waitingDay({ ...run, days }, now);
      if (!localDate) break;
      const day = days[localDate];
      if (day.attempts >= MAX_TAKES_PER_DAY) { days[localDate] = { ...day, status: 'failed', reason: 'INTERRUPTED', takenUntil: 0 }; continue; }
      days[localDate] = { ...day, status: 'writing', attempts: day.attempts + 1, takenUntil: now + LEASE_MS };
      taken = { runId: run.runId, localDate, day: days[localDate] };
      break;
    }
    const open = Object.values(days).some((day) => day.status === 'queued' || day.status === 'writing');
    if (!taken && open && Object.entries(days).every(([date, day]) => run.days[date] === day)) return undefined;
    return { ...run, days, updatedAt: now, state: open ? 'active' : 'done' };
  });
  return taken;
};

type Outcome = { status: Exclude<AiDraftDayStatus, 'queued' | 'writing'>; reason: string | null };

export const finishDay = async (tripId: string, taken: TakenDay, outcome: Outcome): Promise<void> => {
  await changeRun(tripId, (run) => {
    const day = run?.days[taken.localDate];
    // A slow worker must not report on a day another one has since taken.
    if (!run || run.runId !== taken.runId || day?.status !== 'writing' || day.attempts !== taken.day.attempts) return undefined;
    const days = { ...run.days, [taken.localDate]: { ...day, ...outcome, takenUntil: 0 } };
    const open = Object.values(days).some((item) => item.status === 'queued' || item.status === 'writing');
    return { ...run, days, updatedAt: Date.now(), state: run.state === 'active' && !open ? 'done' : run.state };
  });
};

const counterKey = (userId: string): string => createHash('sha256').update(userId).digest('hex').slice(0, 24);
/** Counts a draft against the person who asked for it. Returns the limit reached, if any. */
const useAllowance = async (userId: string): Promise<'DAILY_LIMIT' | 'MONTHLY_LIMIT' | null> => {
  const today = new Date().toISOString().slice(0, 10), caller = counterKey(userId);
  const count = (windowKey: string, limit: number) => atomicIncrementApiUsageIfUnderLimit({ provider: 'BLOG_AI_DRAFT_USER', caller, scope: 'caller', windowKey, limit });
  if (!(await count(`day:${today}`, draftSetting('draftsPerDayPerUser', 30))).allowed) return 'DAILY_LIMIT';
  return (await count(`month:${today.slice(0, 7)}`, draftSetting('draftsPerMonthPerUser', 100))).allowed ? null : 'MONTHLY_LIMIT';
};

const skipped = (reason: string): Outcome => ({ status: 'skipped', reason });

/** Holds the day while it is written. Returns why not when someone else has it or it must stay as it is. */
const claimDay = async (tripId: string, localDate: string, day: AiDraftRunDay, token: string): Promise<string | null> => {
  let refusal: string | null = null;
  await changeDraft(tripId, localDate, (draft) => {
    const now = Date.now(), at = new Date(now).toISOString();
    refusal = null;
    if (heldNow(draft, now)) { refusal = 'BUSY'; return undefined; }
    if (draft?.state === 'posted') { refusal = 'ALREADY_POSTED'; return undefined; }
    if (!day.explicit && !openToBulk(draft, now)) { refusal = 'ALREADY_DRAFTED'; return undefined; }
    if (ready(draft) && draft.version !== day.expectedVersion) { refusal = 'CHANGED'; return undefined; }
    const resumeState = !draft ? 'failed' : draft.state === 'writing' ? draft.resumeState : draft.state;
    if (resumeState !== 'failed' && draft!.redrafts >= draftSetting('redraftsPerTripDay', 3)) { refusal = 'REDRAFT_LIMIT'; return undefined; }
    return { ...(draft ?? { ...EMPTY_DRAFT_CONTENTS, tripId, localDate, editedBy: null, itemId: null, version: 1, redrafts: 0, purgeAt: null, createdAt: at }),
      state: 'writing', resumeState, requestedBy: day.requestedBy, leaseToken: token, leaseUntil: now + LEASE_MS, errorCode: null, updatedAt: at };
  });
  return refusal;
};

/** Puts the day back as it was before this attempt. */
const giveUp = (tripId: string, localDate: string, token: string, errorCode: string | null): Promise<unknown> =>
  changeDraft(tripId, localDate, (draft) => (draft?.leaseToken !== token ? undefined : { ...draft, ...released, state: draft.resumeState, errorCode, updatedAt: new Date().toISOString() }));

const outcomeOf = (error: unknown): Outcome => {
  if (error instanceof AiDraftError && error.code === 'PHOTOS_CHANGED') return { status: 'failed', reason: error.code };
  if (error instanceof AiDraftError && error.code === 'CHANGED') return skipped(error.code);
  if (error instanceof AiDraftError && error.code === 'HAS_TEXT') return skipped(error.code);
  if (error instanceof AdvanceSpendError || (error as { code?: unknown } | null)?.code === 'API_BUDGET_EXCEEDED') return { status: 'limited', reason: 'BUDGET' };
  if (error instanceof ApiLimitExceededError) return { status: 'limited', reason: 'BUSY' };
  return { status: 'failed', reason: error instanceof DraftRejectedError && !error.unreadable ? 'CHECKS_FAILED' : 'AI_UNAVAILABLE' };
};

/** Writes one day. Every rule is checked again here, because the press may have been hours ago. */
export const draftDay = async (tripId: string, localDate: string, day: AiDraftRunDay): Promise<Outcome> => {
  const userId = day.requestedBy;
  if (!(await isAiDraftEnabled(userId)) || !(await ensureUserInTrip(tripId, userId))) return skipped('NOT_ALLOWED');
  const load = () => Promise.all([loadDraftPeople(tripId), loadBlogDraftContent(tripId, localDate)]);
  const [[people, content], itinerary] = await Promise.all([load(), loadDraftItinerary(tripId, userId)]);
  if (!people || !people.consents.has(userId)) return skipped('NOT_ALLOWED');
  const obstacle = dayObstacle(localDate, { people, content, itinerary, explicit: day.explicit });
  if (obstacle) return skipped(obstacle);

  const token = randomUUID();
  const refusal = await claimDay(tripId, localDate, day, token);
  if (refusal) return refusal === 'REDRAFT_LIMIT' ? { status: 'limited', reason: refusal } : skipped(refusal);
  try {
    const limit = await useAllowance(userId);
    if (limit) { await giveUp(tripId, localDate, token, limit); return { status: 'limited', reason: limit }; }
    // Facts can come from a photo's location even if its image wasn't selected or couldn't be read.
    // Recheck all contributing assets before every provider attempt and before committing the result.
    const checkInputs = async (photoIds: string[]) => {
      const [[peopleNow, contentNow], currentDraft] = await Promise.all([load(), getDraft(tripId, localDate)]);
      if (currentDraft?.leaseToken !== token || currentDraft.leaseUntil <= Date.now()) {
        throw new AiDraftError('The draft changed while writing', 409, 'CHANGED');
      }
      const stillUsable = new Set(peopleNow ? contentNow.photos.filter((photo) => isUsablePhoto(photo, peopleNow)).map((photo) => photo.id) : []);
      const narrowed = content.photos.filter((photo) => photoIds.includes(photo.id)).some(({ uploaderUserId: id }) => {
        const was = people.consents.get(id), current = peopleNow?.consents.get(id);
        return !current || Boolean(was && ((was.useSavedLocations && !current.useSavedLocations)
          || (was.keepLocations && !current.keepLocations) || (was.lookupPlaces && !current.lookupPlaces)));
      });
      if (!peopleNow?.consents.has(userId) || narrowed || photoIds.some((id) => !stillUsable.has(id))) {
        throw new AiDraftError('The photos changed while drafting', 409, 'PHOTOS_CHANGED');
      }
      if (!day.explicit && contentNow.writtenDates.has(localDate)) throw new AiDraftError('There is already text on this day', 409, 'HAS_TEXT');
    };
    const prepared = await prepareDay(localDate, { people, content, itinerary, readerId: userId, beforeLookup: checkInputs });
    const { evidence } = prepared;
    if (!evidence.photos.length && !evidence.activities.some((activity) => activity.status === 'Completed')) {
      // There were photos, but none could be read from storage.
      await giveUp(tripId, localDate, token, 'PHOTOS_UNAVAILABLE');
      return { status: 'failed', reason: 'PHOTOS_UNAVAILABLE' };
    }
    const written = await writeDayDraft({ userId, evidence, pictures: prepared.pictures, privateNames: prepared.privateNames,
      monthlyBudgetUsd: draftSetting('monthlyBudgetUsd', 10), beforeDispatch: () => checkInputs(prepared.usedPhotoIds) });
    await checkInputs(prepared.usedPhotoIds);

    let saved = false;
    await changeDraft(tripId, localDate, (draft) => {
      saved = draft?.leaseToken === token;
      if (!saved) return undefined;
      const now = Date.now();
      return { ...draft!, ...released, state: 'draft', resumeState: 'draft', errorCode: null, headline: written.headline, body: written.body, sources: written.sources,
        needsCheck: written.needsCheck || prepared.hasConflict, photoIds: prepared.photoIds, usedPhotoIds: prepared.usedPhotoIds, uploaderIds: prepared.uploaderIds,
        // Any stop's grouping comes from a location, named or not.
        locationUploaderIds: [...new Set([...prepared.stopUploaderIds.values()].flat())],
        // Only a replacement that was written counts; a failed attempt doesn't use one up.
        redrafts: draft!.redrafts + (draft!.resumeState === 'failed' ? 0 : 1), editedBy: null, version: draft!.version + 1, purgeAt: purgeTime(now), updatedAt: new Date(now).toISOString() };
    });
    return saved ? { status: 'ready', reason: null } : skipped('CHANGED');
  } catch (error) {
    const outcome = outcomeOf(error);
    logError(`[blog-ai-draft] a day was not drafted (${outcome.reason})`, error instanceof Error ? error.message : 'unknown');
    await giveUp(tripId, localDate, token, outcome.reason);
    return outcome;
  }
};

// --- Changing and posting ---------------------------------------------------------------------------------

export const editAiDraft = async (userId: string, tripId: string, localDate: string, input: { version: number; headline?: string; body?: string }) => {
  requireDate(localDate);
  await requireTraveler(userId, tripId);
  if ((input.headline?.length ?? 0) > MAX_HEADLINE || (input.body?.length ?? 0) > MAX_BODY) throw new AiDraftError('That text is too long', 400, 'TOO_LONG');
  const blockedIds = await getBlockedUserIds(userId, true);
  const saved = await changeDraft(tripId, localDate, (draft) => {
    if (!ready(draft) || !visibleTo(draft, blockedIds)) throw notFound();
    if (draft.version !== input.version) throw changed();
    // Letting go of the lease discards a replacement that is still being written.
    return { ...draft, ...released, state: 'draft', headline: input.headline?.trim() ?? draft.headline, body: input.body ?? draft.body, editedBy: userId, version: draft.version + 1,
      errorCode: null, purgeAt: purgeTime(Date.now()), updatedAt: new Date().toISOString() };
  });
  return presentDraft(saved!, 0);
};

export const deleteAiDraft = async (userId: string, tripId: string, localDate: string, version?: number): Promise<void> => {
  requireDate(localDate);
  await requireTraveler(userId, tripId);
  const blockedIds = await getBlockedUserIds(userId, true);
  await changeDraft(tripId, localDate, (draft) => {
    if (!draft || !visibleTo(draft, blockedIds)) throw notFound();
    if (draft.state === 'posted') throw new AiDraftError('This draft has been posted. Remove the entry from the blog instead.', 409, 'ALREADY_POSTED');
    if (version !== undefined && draft.version !== version) throw changed();
    return draft.state === 'deleted' ? undefined : { ...draft, ...EMPTY_DRAFT_CONTENTS, ...released, state: 'deleted', resumeState: 'deleted', errorCode: null, purgeAt: null, version: draft.version + 1, updatedAt: new Date().toISOString() };
  });
};

const entryId = (tripId: string, localDate: string): string => {
  const hex = createHash('sha256').update(`blog-ai-draft:${tripId}:${localDate}`).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Turns the draft into an ordinary entry by whoever posts it. The entry and the day's record are saved
 * together, and the entry's id comes from the trip and day, so posting twice always gives the one entry.
 */
export const postAiDraft = async (userId: string, tripId: string, localDate: string, input: { version: number; audience: BlogAudience; audienceListIds: string[]; acceptChangedPhotos: boolean }): Promise<{ itemId: string; alreadyPosted: boolean }> => {
  requireDate(localDate);
  await requireTraveler(userId, tripId);
  await assertCanPost(userId);
  const [draft, blockedIds] = await Promise.all([getDraft(tripId, localDate), getBlockedUserIds(userId, true)]);
  const itemId = entryId(tripId, localDate);
  if (draft?.state === 'posted') return { itemId: draft.itemId ?? itemId, alreadyPosted: true };
  if (!ready(draft) || !visibleTo(draft, blockedIds)) throw notFound();
  if (draft.version !== input.version) throw changed();
  if (!input.acceptChangedPhotos && draft.usedPhotoIds.length) {
    const [people, content] = await Promise.all([loadDraftPeople(tripId), loadBlogDraftContent(tripId, localDate)]);
    const usable = new Set(people ? content.photos.filter((photo) => isUsablePhoto(photo, people)).map((photo) => photo.id) : []);
    if (draft.usedPhotoIds.some((id) => !usable.has(id))) throw new AiDraftError('A photo this draft was written from has since been removed or hidden. Check the text before posting.', 409, 'PHOTOS_CHANGED');
  }
  let postedHere = false;
  const headline = draft.headline?.trim();
  const item = await blogRepository().createBlogTextItem(userId, tripId, {
    dayDate: localDate, body: `${headline ? `<p><strong>${escapeHtml(headline)}</strong></p>` : ''}${draft.body ?? ''}`, audience: input.audience, audienceListIds: input.audienceListIds, sourceType: 'ai_draft',
  }, {
    itemId,
    before: (transaction) => changeDraftWithin(transaction, tripId, localDate, (current) => {
      if (!ready(current) || current.version !== input.version) throw changed();
      postedHere = true;
      return { ...current, ...EMPTY_DRAFT_CONTENTS, ...released, state: 'posted', resumeState: 'posted', errorCode: null, itemId, purgeAt: null, version: current.version + 1, updatedAt: new Date().toISOString() };
    }),
  });
  return { itemId: item.id, alreadyPosted: !postedHere };
};

// --- Clean-up ---------------------------------------------------------------------------------------------

/** Erases drafts nobody touched for 90 days, old progress records, and locations of uploads that never finished. */
export const pruneAiDrafts = async (now = Date.now()): Promise<number> => {
  let expired = 0;
  // Bounded per run; later runs continue any backlog.
  for (let batch = 0; batch < 10; batch += 1) {
    const old = await listDraftsToPurge(now, 100);
    for (const draft of old) await expireDraft(draft.tripId, draft.localDate, (current) => current.purgeAt! <= now);
    expired += old.length;
    if (old.length < 100) break;
  }
  await pruneRuns(now - 30 * DAY_MS);
  await pruneUnconfirmedPhotoLocations(now - 2 * DAY_MS);
  if (expired) logInfo(`[blog-ai-draft] cleared ${expired} drafts nobody used`);
  return expired;
};

/** Part of deleting an account: their photos' locations, drafts written from their photos, and their name on the rest. */
export const eraseAiDraftPerson = async (userId: string): Promise<number> => {
  await saveConsent(userId, null).catch(() => undefined);
  const drafts = await expireDraftsUsing(userId, false);
  return drafts + (await deletePhotoLocationsOf(userId)) + (await deleteRunsOf(userId)) + (await forgetDraftPerson(userId));
};
