import { emitToAuthorizedTripRoom } from '../../socket/tripRoomAccess';
import { randomUUID } from 'crypto';
import { SERVER_EVENTS } from '../../socket/messaging';
import * as db from '../../db';
import { triggerBlogSyncForTrip } from '../../blog/triggerSync';
import { logError, logInfo } from '../../logger';
import { notify } from '../../services/notificationService';
import { getIo } from '../../socket';
import { travelerName } from './agentDelegationService';
import type { DomainEvent, ItineraryDraft, NotificationCategory } from '../../types';
import { draftReviewPath } from './draftLinks';

// Delivers domain events written by itineraryDraftService in the same transaction as the change
// (plan task 1.20). Repeat-safe: each event is leased to one dispatcher at a time, notifications
// carry a per-event dedupe key (one inbox row per recipient however often an event is retried),
// and recipients are resolved against membership and draft visibility *now*, not at write time.

const LEASE_SECONDS = 60;
const BATCH = 25;
const MAX_BACKOFF_MS = 60 * 60 * 1000;

const activeMemberUserIds = async (tripId: string, actorUserId: string | null): Promise<string[]> => {
  const trip = await db.getTripById(tripId);
  if (!trip) return [];
  const members = await db.listGroupMembers(trip.groupId, actorUserId ?? '').catch(() => []);
  const userIds = [...new Set((Array.isArray(members) ? members : [])
    .filter((m: any) => m?.userId && !m?.removedAt && String(m?.status || 'active') !== 'removed')
    .map((m: any) => String(m.userId)))];
  // Membership can change between the write and delivery; check each recipient again.
  const checks = await Promise.all(userIds.map(async (userId) => ((await db.ensureUserInTrip(tripId, userId)) ? userId : null)));
  return checks.filter((userId): userId is string => Boolean(userId) && userId !== actorUserId);
};

interface Message {
  category: NotificationCategory;
  title: string;
  body: string;
  deepLink: string;
  payload: Record<string, unknown>;
}

const messageFor = (event: DomainEvent, draft: ItineraryDraft | null, actorName: string): Message | null => {
  const draftId = String(event.payload.draftId ?? '');
  switch (event.kind) {
    case 'itinerary_draft_shared':
      if (!draft || draft.visibility !== 'group' || draft.status === 'discarded') return null;
      return {
        category: 'itinerary_draft_shared', title: 'New itinerary draft to review', body: `"${draft.title}" was shared with the group.`,
        deepLink: draftReviewPath({ tripId: event.tripId, draftId }), payload: { tripId: event.tripId, draftId },
      };
    case 'itinerary_draft_revised':
      if (!draft || draft.visibility !== 'group' || draft.status === 'discarded') return null;
      return {
        category: 'itinerary_draft_revised', title: 'Itinerary draft updated', body: `"${draft.title}" has a new revision.`,
        deepLink: draftReviewPath({ tripId: event.tripId, draftId, revision: Number(event.payload.revision) || null }),
        payload: { tripId: event.tripId, draftId, revision: event.payload.revision ?? null },
      };
    case 'itinerary_draft_applied': {
      const changes = Number(event.payload.changes) || 0;
      // No draft content: the draft may be private to its author.
      return {
        category: 'itinerary_draft_applied', title: 'Itinerary updated', body: typeof event.payload.viaConnection === 'string'
          ? `${changes} change${changes === 1 ? ' was' : 's were'} applied to the trip itinerary by ${event.payload.viaConnection} for ${actorName}.`
          : `${changes} change${changes === 1 ? ' was' : 's were'} applied to the trip itinerary.`,
        deepLink: `/app/trips/${encodeURIComponent(event.tripId)}`, payload: { tripId: event.tripId },
      };
    }
    default:
      return null;
  }
};

/** Delivers one event. Throws to have it retried. */
export const deliverDraftEvent = async (event: DomainEvent): Promise<void> => {
  const draftId = typeof event.payload.draftId === 'string' ? event.payload.draftId : null;
  const draft = draftId ? await db.itineraryDraftStore().getItineraryDraft(draftId) : null;
  const actorName = typeof event.payload.viaConnection === 'string' && event.actorUserId ? await db.getTripById(event.tripId).then((trip) => (trip ? travelerName(trip.groupId, event.actorUserId as string) : 'a traveler')).catch(() => 'a traveler') : '';
  const message = messageFor(event, draft, actorName);
  if (message) {
    const canary = event.actorUserId ? await db.isInternalCanaryAccount(event.actorUserId).catch(() => false) : false;
    if (canary) {
      logInfo(`[draft-outbox] canary safe mode: skipped notifications for event ${event.id}`);
    } else {
      const userIds = await activeMemberUserIds(event.tripId, event.actorUserId);
      await notify({
        userIds, category: message.category, tripId: event.tripId, actorUserId: event.actorUserId,
        title: message.title, body: message.body, deepLink: message.deepLink, payload: message.payload,
        dedupeKey: `domain_event:${event.id}`, requireDurable: true,
      });
    }
  }
  if (event.kind === 'itinerary_draft_applied' || event.kind === 'itinerary_draft_application_undone') {
    triggerBlogSyncForTrip(event.tripId, event.actorUserId ?? '');
  }
  const io = getIo();
  if (io) await emitToAuthorizedTripRoom(io, event.tripId, SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED, { tripId: event.tripId });
};

let running: Promise<number> | null = null;

/** Claims and delivers due events. Safe to call from many places and instances at once. */
export const dispatchDraftEvents = async (options: { leaseOwner?: string; limit?: number } = {}): Promise<number> => {
  if (running) return running;
  const leaseOwner = options.leaseOwner ?? `draft-outbox-${randomUUID()}`;
  running = (async () => {
    const store = db.itineraryDraftStore();
    const events = await store.claimDomainEvents(leaseOwner, options.limit ?? BATCH, LEASE_SECONDS);
    let delivered = 0;
    for (const event of events) {
      try {
        await deliverDraftEvent(event);
        await store.completeDomainEvent(event.id, leaseOwner);
        delivered += 1;
      } catch (error) {
        const backoff = Math.min(MAX_BACKOFF_MS, 30_000 * 2 ** Math.max(0, event.attempts - 1));
        logError(`[draft-outbox] delivery failed for event ${event.id} (attempt ${event.attempts})`, error);
        await store.failDomainEvent(event.id, leaseOwner, error instanceof Error ? error.message : 'delivery failed', new Date(Date.now() + backoff))
          .catch((err) => logError('[draft-outbox] could not record failure', err));
      }
    }
    return delivered;
  })();
  try {
    return await running;
  } finally {
    running = null;
  }
};

/** Fire-and-forget kick after a commit; the scheduled sweep covers crashes. */
export const kickDraftOutbox = (): void => {
  void dispatchDraftEvents().catch((error) => logError('[draft-outbox] dispatch failed', error));
};

let timer: NodeJS.Timeout | null = null;
/** Periodic sweep for events a crash left behind. */
export const startDraftOutboxSweep = (intervalMs = 60_000): void => {
  if (timer) return;
  timer = setInterval(kickDraftOutbox, intervalMs);
  timer.unref?.();
};
export const stopDraftOutboxSweep = (): void => {
  if (timer) clearInterval(timer);
  timer = null;
};
