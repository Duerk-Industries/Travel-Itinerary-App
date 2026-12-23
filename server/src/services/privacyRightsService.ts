import { createHmac, randomUUID } from 'node:crypto';
import {
  archivePrivacyChoiceEvidence,
  delinkItineraryGenerationMetricsForUser,
  delinkProviderCostLedgerUser,
  deleteAnalyticsEventsForSubjects,
  deleteAnalyticsSubjectsForUser,
  listAnalyticsSubjectsForUser,
  getErasureJob,
  getErasureTombstone,
  listErasureJobs,
  rotateDiagnosticPseudonym,
  saveErasureJob,
  upsertErasureTombstone,
} from '../db';
import { getAuthSecret } from '../authConfig';
import { logError, logInfo } from '../logger';
import { incrementMetric } from '../metrics';
import type {
  ErasureScope,
  ErasureStepState,
  PrivacyErasureJob,
  PrivacyJurisdiction,
} from '../types';

/**
 * Data-subject rights handling (docs/implementation-plans/analytics-upgrade.md Phase 4).
 *
 * Erasure runs as a durable job: each registered step records its own result, a
 * failed step is retried by the retention tick, and the job keeps the raw user ID
 * only until it completes. A tombstone keyed by an HMAC of the account ID
 * (never the raw ID) lets later writers — queued analytics batches, async cost
 * settlements — recognise an erased subject and refuse to re-link data to it.
 *
 * Phase 2 stores (raw events, pseudonym map, daily facts) plug in through
 * registerErasureStep; nothing else in this module needs to change.
 */

export const ERASURE_DUE_DAYS = 30;
export const MAX_ERASURE_ATTEMPTS = 5;

/** Stable pseudonymous key for an account, usable after the account row is gone. */
export const subjectHash = (userId: string): string =>
  createHmac('sha256', getAuthSecret()).update(`privacy-subject:${userId}`).digest('hex');

export type ErasureStepResult = { affected?: number | null; note?: string; notApplicable?: boolean };
export type ErasureStep = {
  name: string;
  scopes: ErasureScope[];
  run: (userId: string, job: PrivacyErasureJob) => Promise<ErasureStepResult>;
};

const steps: ErasureStep[] = [];

/** Adds an erasure step; steps run in registration order. Re-registering a name replaces it. */
export const registerErasureStep = (step: ErasureStep): void => {
  const index = steps.findIndex((s) => s.name === step.name);
  if (index >= 0) steps[index] = step;
  else steps.push(step);
};

export const listErasureSteps = (scope: ErasureScope): ErasureStep[] => steps.filter((s) => s.scopes.includes(scope));

// Order matters for account erasure: consent evidence is archived before the
// account cascade deletes privacy_choice_events.
registerErasureStep({
  name: 'consent_evidence_archive',
  scopes: ['account'],
  run: async (userId, job) => ({
    affected: await archivePrivacyChoiceEvidence(userId, job.subjectHash),
    note: 'Minimal consent evidence kept under a pseudonymous key for 3 years after deletion.',
  }),
});
registerErasureStep({
  name: 'ingestion_data',
  scopes: ['account'],
  run: async (userId) => {
    // Persist this step's failure before removing the account. Retries must work
    // after the identity row is gone, including partially deleted collections.
    const { deleteUserIngestionData } = await import('../ingestion/shared/repository');
    await deleteUserIngestionData(userId);
    return { note: 'Imports, ingestion sources and provider connection records deleted.' };
  },
});
registerErasureStep({
  name: 'itinerary_generation_metrics',
  scopes: ['analytics', 'account'],
  run: async (userId) => ({
    affected: await delinkItineraryGenerationMetricsForUser(userId),
    note: 'User and trip identifiers removed, including inside stored metrics JSON.',
  }),
});
registerErasureStep({
  name: 'diagnostic_pseudonym',
  scopes: ['analytics'],
  run: async (userId) => ({
    affected: await rotateDiagnosticPseudonym(userId),
    note: 'Detailed-diagnostics pseudonym rotated; earlier Sentry data cannot be joined to later data and expires within 30 days.',
  }),
});
registerErasureStep({
  name: 'cost_ledger',
  scopes: ['account'],
  run: async (userId) => ({
    affected: await delinkProviderCostLedgerUser(userId),
    note: 'Provider spend kept for budgets and invoices; link to the account removed.',
  }),
});
registerErasureStep({
  // Firestore has no cascade, and deleteDevice only disables a device, so encrypted
  // push tokens would otherwise outlive the account.
  name: 'push_tokens',
  scopes: ['account'],
  run: async (userId) => {
    // Loaded lazily: notificationRepository pulls in db.postgres, whose import graph leads
    // back to providerBudgeting (which imports this module) and would form a cycle.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { notificationRepository } = require('./notificationRepository') as typeof import('./notificationRepository');
    return { affected: await notificationRepository().purgeDevicesForUser(userId) };
  },
});
registerErasureStep({
  // Phase 0 record §0.6: private drafts go; shared drafts stay with authorship removed.
  name: 'itinerary_drafts',
  scopes: ['account'],
  run: async (userId) => {
    // Lazy for the same import-cycle reason as push_tokens above.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { itineraryDraftStore } = require('../db') as typeof import('../db');
    return { affected: await itineraryDraftStore().eraseDraftAuthor(userId), note: 'Private drafts deleted; authorship removed from shared drafts and feedback.' };
  },
});
registerErasureStep({
  // Outside assistants: tokens are revoked first, so none outlives the account, then the grants go.
  name: 'agent_grants',
  scopes: ['account'],
  run: async (userId) => {
    // Lazy for the same import-cycle reason as push_tokens above.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { revokeAllAgentGrantsForUser } = require('../agents/auth/agentGrantService') as typeof import('../agents/auth/agentGrantService');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { agentAuthStore } = require('../db') as typeof import('../db');
    await revokeAllAgentGrantsForUser(userId, 'account_deleted');
    const shareRequests = (await agentAuthStore().deleteShareRequestsForUser(userId)) + (await agentAuthStore().deleteA2aTasksForUser(userId));
    const { deletePhotoSuggestionsForUser } = await import('./agentPhotoService');
    const photos = await deletePhotoSuggestionsForUser(userId);
    return { affected: (await agentAuthStore().deleteAgentGrantsForUser(userId)) + shareRequests + photos,
      note: 'Connected assistants disconnected and their tokens revoked. Grant records, share requests, A2A tasks, and photo suggestions deleted.' };
  },
});
registerErasureStep({
  // Before the account goes: Firestore doesn't cascade, and drafts written from their photos belong to the trip.
  name: 'blog_ai_drafts',
  scopes: ['account'],
  run: async (userId) => {
    const { eraseAiDraftPerson } = await import('./blogAiDraftService');
    return { affected: await eraseAiDraftPerson(userId), note: 'Photo locations kept for AI Draft deleted, and unposted drafts written from their photos cleared.' };
  },
});
registerErasureStep({
  name: 'ai_captures',
  scopes: ['analytics', 'account'],
  run: async () => ({
    notApplicable: true,
    note: 'AI captures carry only a salted hash, are not indexed by account, and are deleted by the 30-day storage lifecycle rule.',
  }),
});
registerErasureStep({
  // Events first, then the pseudonym mapping, so a retry still finds the events.
  name: 'product_analytics_events',
  scopes: ['analytics', 'account'],
  run: async (userId) => {
    const subjects = await listAnalyticsSubjectsForUser(userId);
    const events = await deleteAnalyticsEventsForSubjects(subjects);
    await deleteAnalyticsSubjectsForUser(userId);
    return { affected: events, note: 'Product analytics events and their pseudonyms deleted.' };
  },
});
registerErasureStep({
  // Firestore does not cascade-delete subcollections when users/{userId} is removed.
  name: 'plaid_data',
  scopes: ['account'],
  run: async (userId) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getCurrentDbProvider } = require('../db') as typeof import('../db');
    if (getCurrentDbProvider() !== 'firebase') {
      return { notApplicable: true, note: 'Plaid subcollections only exist on the Firebase database provider.' };
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getDb } = require('../db.firebase') as typeof import('../db.firebase');
    const db = getDb();
    let deleted = 0;
    for (const subcollection of ['plaidTransactions', 'plaidItems']) {
      for (;;) {
        const snap = await db.collection('users').doc(userId).collection(subcollection).limit(400).get();
        if (snap.empty) break;
        const batch = db.batch();
        for (const docSnap of snap.docs) batch.delete(docSnap.ref);
        await batch.commit();
        deleted += snap.size;
        if (snap.size < 400) break;
      }
    }
    return { affected: deleted, note: 'Plaid transaction candidates and linked bank item records deleted.' };
  },
});

const addDays = (iso: string, days: number): string => new Date(new Date(iso).getTime() + days * 86_400_000).toISOString();

const summarize = (job: PrivacyErasureJob): PrivacyErasureJob => {
  const states = Object.values(job.steps);
  const failed = states.some((s) => s.status === 'failed' || s.status === 'pending');
  return failed ? { ...job, status: 'failed' } : { ...job, status: 'completed', completedAt: new Date().toISOString(), userId: null };
};

/** Runs every not-yet-done step of a job and persists the outcome. Safe to call repeatedly. */
export const runErasureJob = async (job: PrivacyErasureJob): Promise<PrivacyErasureJob> => {
  if (job.status === 'completed' || !job.userId) return job;
  const userId = job.userId;
  const next: PrivacyErasureJob = { ...job, steps: { ...job.steps }, attempts: job.attempts + 1, lastError: null };
  for (const step of listErasureSteps(job.scope)) {
    const current = next.steps[step.name];
    if (current?.status === 'done' || current?.status === 'not_applicable') continue;
    try {
      const result = await step.run(userId, next);
      next.steps[step.name] = {
        status: result.notApplicable ? 'not_applicable' : 'done',
        affected: result.affected ?? null,
        ...(result.note ? { note: result.note } : {}),
      } satisfies ErasureStepState;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      next.steps[step.name] = { status: 'failed', error: message.slice(0, 300) };
      next.lastError = `${step.name}: ${message}`.slice(0, 500);
      logError(`[privacy] erasure step ${step.name} failed`, { jobId: job.id, error: message });
    }
  }
  const finished = summarize(next);
  await saveErasureJob(finished);
  incrementMetric('privacy.erasure_job_run', { scope: job.scope, status: finished.status });
  return finished;
};

/**
 * Records the tombstone and a durable job, then runs the job immediately. A step
 * that fails is retried by processPendingErasureJobs; the caller gets the job state.
 */
export const requestErasure = async (
  userId: string,
  scope: ErasureScope,
  requestedBy: PrivacyErasureJob['requestedBy'],
): Promise<PrivacyErasureJob> => {
  const now = new Date().toISOString();
  const hash = subjectHash(userId);
  await upsertErasureTombstone({ subjectHash: hash, scope, erasedAt: now });
  invalidateErasureCache(userId);
  const job: PrivacyErasureJob = {
    id: randomUUID(),
    subjectHash: hash,
    userId,
    scope,
    status: 'pending',
    steps: Object.fromEntries(listErasureSteps(scope).map((s) => [s.name, { status: 'pending' } as ErasureStepState])),
    attempts: 0,
    lastError: null,
    requestedBy,
    requestedAt: now,
    dueAt: addDays(now, ERASURE_DUE_DAYS),
    completedAt: null,
  };
  await saveErasureJob(job);
  logInfo(`[privacy] erasure requested scope=${scope} job=${job.id}`);
  return runErasureJob(job);
};

/** Retention-tick step: retries failed or interrupted jobs (bounded attempts). */
export const processPendingErasureJobs = async (): Promise<{ retried: number; completed: number; exhausted: number }> => {
  const candidates = [
    ...(await listErasureJobs({ status: 'failed', maxAttemptsExclusive: MAX_ERASURE_ATTEMPTS, oldestFirst: true, limit: 100 })),
    ...(await listErasureJobs({ status: 'pending', maxAttemptsExclusive: MAX_ERASURE_ATTEMPTS, oldestFirst: true, limit: 100 })),
  ];
  let completed = 0;
  const exhausted = (await listErasureJobs({ status: 'failed', minAttempts: MAX_ERASURE_ATTEMPTS, limit: 100 })).length;
  let retried = 0;
  for (const job of candidates) {
    retried += 1;
    try {
      const result = await runErasureJob(job);
      if (result.status === 'completed') completed += 1;
    } catch (err) {
      // A storage outage for one subject must not stop the rest of the batch.
      logError('[privacy] erasure retry failed', { jobId: job.id, error: err });
    }
  }
  if (exhausted) incrementMetric('privacy.erasure_job_exhausted', undefined, exhausted);
  return { retried, completed, exhausted };
};

export const getErasureJobForUser = async (userId: string, jobId: string): Promise<PrivacyErasureJob | null> => {
  const job = await getErasureJob(jobId);
  return job && job.subjectHash === subjectHash(userId) ? job : null;
};

export const listErasureJobsForUser = async (userId: string): Promise<PrivacyErasureJob[]> =>
  listErasureJobs({ subjectHash: subjectHash(userId), limit: 50 });

// ── Tombstone checks for late writers ────────────────────────────────────────

const ERASURE_CACHE_TTL_MS = 5 * 60 * 1000;
const erasureCache = new Map<string, { erasedAt: string | null; expiresAt: number }>();

const invalidateErasureCache = (userId: string): void => {
  erasureCache.delete(`account:${userId}`);
  erasureCache.delete(`analytics:${userId}`);
};

/** When the subject was erased for `scope`, or null. Cached briefly so hot paths add no DB read. */
export const getErasedAt = async (userId: string, scope: ErasureScope): Promise<string | null> => {
  const key = `${scope}:${userId}`;
  const cached = erasureCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.erasedAt;
  const tombstone = await getErasureTombstone(subjectHash(userId), scope);
  const erasedAt = tombstone?.erasedAt ?? null;
  if (erasureCache.size > 10_000) erasureCache.clear();
  erasureCache.set(key, { erasedAt, expiresAt: Date.now() + ERASURE_CACHE_TTL_MS });
  return erasedAt;
};

export const isAccountErased = async (userId: string): Promise<boolean> => Boolean(await getErasedAt(userId, 'account'));

export const clearErasureCacheForTesting = (): void => {
  erasureCache.clear();
};

// ── Statutory deadlines for manually received requests ───────────────────────

/** Adds calendar months, clamping to the last day of the target month (Jan 31 + 1 month = Feb 28/29). */
const addCalendarMonths = (iso: string, months: number): string => {
  const date = new Date(iso);
  const day = date.getUTCDate();
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1,
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString();
};

/**
 * Response deadline for a rights request. GDPR/UK GDPR: one month, extendable by two
 * further months (Art. 12(3)). CCPA and other US state laws: 45 days, extendable once
 * by 45 days. Anything else: 30 days (+30). Counsel should confirm per launch market.
 */
export const computeRightsDueDate = (jurisdiction: PrivacyJurisdiction, receivedAtIso: string, extended: boolean): string => {
  switch (jurisdiction) {
    case 'GDPR':
    case 'UK_GDPR':
      return addCalendarMonths(receivedAtIso, extended ? 3 : 1);
    case 'CCPA':
    case 'US_STATE':
      return addDays(receivedAtIso, extended ? 90 : 45);
    default:
      return addDays(receivedAtIso, extended ? 60 : 30);
  }
};
