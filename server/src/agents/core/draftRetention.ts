import { randomUUID } from 'crypto';
import * as db from '../../db';
import { logError, logInfo } from '../../logger';
import { claimJobLease, completeJobLease } from '../../services/scheduledJobLease';

// Draft retention (Phase 0 record §0.6): discarded or superseded drafts are deleted after 90 days,
// dispatched outbox events after 30. One instance runs each daily window (scheduledJobLease).
// Revisions are capped per draft when a revision is written (itineraryDraftService).

const DAY_MS = 86_400_000;
export const DRAFT_RETENTION = { closedDraftDays: 90, dispatchedEventDays: 30 } as const;

export const runDraftRetention = async (now = new Date()): Promise<{ drafts: number; events: number }> => {
  const store = db.itineraryDraftStore();
  let drafts = 0; let events = 0;
  for (let removed = -1; removed !== 0 && drafts < 5000;) {
    removed = await store.pruneItineraryDrafts(new Date(now.getTime() - DRAFT_RETENTION.closedDraftDays * DAY_MS), 100);
    drafts += removed;
  }
  for (let removed = -1; removed !== 0 && events < 20000;) {
    removed = await store.pruneDomainEvents(new Date(now.getTime() - DRAFT_RETENTION.dispatchedEventDays * DAY_MS), 400);
    events += removed;
  }
  return { drafts, events };
};

let timer: NodeJS.Timeout | null = null;
export const startDraftRetentionJob = (intervalMs = 60 * 60 * 1000): void => {
  if (timer) return;
  const owner = `draft-retention-${randomUUID()}`;
  const tick = async () => {
    const windowStart = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    if (!(await claimJobLease('itinerary_draft_retention', windowStart, owner))) return;
    try {
      const result = await runDraftRetention();
      logInfo(`[draft-retention] removed ${result.drafts} draft(s) and ${result.events} event(s)`);
    } finally {
      await completeJobLease('itinerary_draft_retention', windowStart);
    }
  };
  timer = setInterval(() => { void tick().catch((error) => logError('[draft-retention] failed', error)); }, intervalMs);
  timer.unref?.();
};
