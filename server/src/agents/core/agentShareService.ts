import { randomUUID } from 'crypto';
import * as db from '../../db';
import { logError } from '../../logger';
import { assertCanUseFeature } from '../../services/entitlementService';
import { canonicalOperationHash, PlanningError } from '../../services/planningOperations';
import type { AuditAction, UserRole } from '../../types';
import type { AgentShareRequest, ShareRecipient } from '../store/agentAuthStoreTypes';
import { requireMemberOf } from './agentDelegationService';
import { loadLiveItinerary } from './tripContextService';

// Share requests (spec §7.1, §12.1). An assistant may ASK to share a trip: with a follow-code link,
// or with member/follower email invites. Nothing is published or sent until the CURRENT group owner
// approves the exact request in the app. Approval is bound to the recipients, the trip's planning
// revision and an expiry, and runs the existing owner-only sharing functions once.

export const SHARE_REQUEST_TTL_MS = 7 * 24 * 3_600_000;
export const MAX_RECIPIENTS = 10;
export const MAX_PENDING_PER_TRIP = 5;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const now = (): string => new Date().toISOString();
/** How long an approval may take before another one may finish it. */
const APPROVAL_RUNNING_MS = 5 * 60_000;

export interface StageInput {
  mode: 'follow_link' | 'invites';
  recipients?: Array<{ email: string; role: 'member' | 'follower' }>;
}

export interface StagingActor {
  userId: string;
  grantId: string;
  clientId: string;
  clientName: string | null;
  clientVerified?: boolean;
  redirectHost?: string | null;
}

const audit = (actorUserId: string, action: AuditAction, afterState: Record<string, unknown>): void => {
  void db.writeAuditLog({ actorUserId, targetUserId: actorUserId, action, afterState })
    .catch((error) => logError('[agents.share] audit write failed', error));
};

const normalizeRecipients = (input: StageInput): ShareRecipient[] => {
  if (input.mode === 'follow_link') {
    if (input.recipients?.length) throw new PlanningError('INVALID_SHARE', 422, 'A follow link has no recipients.');
    return [];
  }
  const seen = new Map<string, ShareRecipient>();
  for (const recipient of input.recipients ?? []) {
    const email = String(recipient.email ?? '').trim().toLowerCase();
    if (!EMAIL.test(email)) throw new PlanningError('INVALID_SHARE', 422, `"${email.slice(0, 80)}" is not a valid email address.`);
    seen.set(email, { email, role: recipient.role === 'member' ? 'member' : 'follower' });
  }
  const recipients = [...seen.values()].sort((a, b) => a.email.localeCompare(b.email));
  if (!recipients.length) throw new PlanningError('INVALID_SHARE', 422, 'Give at least one email address.');
  if (recipients.length > MAX_RECIPIENTS) throw new PlanningError('INVALID_SHARE', 422, `At most ${MAX_RECIPIENTS} people per request.`);
  return recipients;
};

/** Stages (or finds the identical open) request. The caller has checked the trip is in the grant and the person is a member. */
export const stageShareRequest = async (actor: StagingActor, tripId: string, input: StageInput): Promise<{ request: AgentShareRequest; created: boolean }> => {
  const { groupId } = await requireMemberOf(actor.userId, tripId);
  const recipients = normalizeRecipients(input);
  const requestHash = canonicalOperationHash({ share: tripId, mode: input.mode, recipients });
  const store = db.agentAuthStore();
  const open = await store.findOpenShareRequest(tripId, requestHash, now());
  if (open) return { request: open, created: false };
  const pending = (await store.listShareRequestsForTrip(tripId, 50)).filter((r) => r.status === 'pending' && r.expiresAt > now());
  if (pending.length >= MAX_PENDING_PER_TRIP) {
    throw new PlanningError('TOO_MANY_REQUESTS', 429, 'This trip has too many share requests waiting. The group owner should approve or reject some first.');
  }
  const request: AgentShareRequest = {
    id: randomUUID(), tripId, groupId, grantId: actor.grantId, clientId: actor.clientId, clientName: actor.clientName?.slice(0, 100) ?? null,
    clientVerified: Boolean(actor.clientVerified), redirectHost: actor.redirectHost ?? null,
    requestedBy: actor.userId, mode: input.mode, recipients,
    planningRevision: (await loadLiveItinerary(tripId)).basePlanningRevision ?? '',
    requestHash, status: 'pending', createdAt: now(), expiresAt: new Date(Date.now() + SHARE_REQUEST_TTL_MS).toISOString(),
    decidedBy: null, decidedAt: null, receipt: null,
  };
  await store.createShareRequest(request);
  audit(actor.userId, 'AGENT_SHARE_REQUESTED', { tripId, grantId: actor.grantId, clientId: actor.clientId, requestId: request.id, mode: input.mode, recipientCount: recipients.length });
  return { request, created: true };
};

/** A request as people see it. Recipient emails only go to the group owner and the person who connected the assistant. */
export const shareRequestDto = (request: AgentShareRequest) => ({
  id: request.id,
  tripId: request.tripId,
  mode: request.mode,
  recipients: request.recipients,
  status: request.status === 'pending' && request.expiresAt <= now() ? 'expired' : request.status,
  clientName: request.clientName,
  clientVerified: Boolean(request.clientVerified),
  redirectHost: request.redirectHost ?? null,
  planningRevision: request.planningRevision,
  createdAt: request.createdAt,
  expiresAt: request.expiresAt,
  decidedAt: request.decidedAt,
  receipt: request.receipt && request.receipt.kind === 'invites' ? { kind: 'invites', results: request.receipt.results } : request.receipt,
});

/** The request for a person allowed to see it: the group owner, or the person who staged it. */
export const loadShareRequestFor = async (userId: string, requestId: string): Promise<{ request: AgentShareRequest; isOwner: boolean }> => {
  const request = await db.agentAuthStore().getShareRequest(requestId);
  const notFound = new PlanningError('REQUEST_NOT_FOUND', 404, 'Request not found.');
  if (!request) throw notFound;
  const ownership = await requireMemberOf(userId, request.tripId).catch(() => null);
  if (!ownership) throw notFound;
  const isOwner = ownership.ownerId === userId;
  if (!isOwner && request.requestedBy !== userId) throw notFound;
  return { request, isOwner };
};

export const listShareRequestsFor = async (userId: string, tripId: string): Promise<{ requests: ReturnType<typeof shareRequestDto>[]; isOwner: boolean }> => {
  const ownership = await requireMemberOf(userId, tripId);
  const isOwner = ownership.ownerId === userId;
  const all = await db.agentAuthStore().listShareRequestsForTrip(tripId, 50);
  return { isOwner, requests: all.filter((r) => isOwner || r.requestedBy === userId).map(shareRequestDto) };
};

export interface ApprovalResult {
  request: ReturnType<typeof shareRequestDto>;
  /** For a follow link only: shown to the owner, never stored and never given to the assistant. */
  followCode?: string;
}

const fail = (code: string, status: number, message: string): PlanningError => new PlanningError(code, status, message);

export const approveShareRequest = async (ownerId: string, role: UserRole, requestId: string, expectedRevision: string | undefined): Promise<ApprovalResult> => {
  const store = db.agentAuthStore();
  const { request, isOwner } = await loadShareRequestFor(ownerId, requestId);
  if (!isOwner) throw fail('OWNER_ONLY', 403, 'Only the group owner can approve sharing.');
  // A retry of an approval that already ran returns its receipt and shares nothing again.
  if (request.status === 'executed') return { request: shareRequestDto(request) };
  if (request.status !== 'pending' && request.status !== 'executing') throw fail('REQUEST_CLOSED', 409, 'This request is no longer open.');
  if (request.expiresAt <= now()) {
    await store.updateShareRequestIf(request.id, ['pending'], { status: 'expired' });
    throw fail('REQUEST_EXPIRED', 410, 'This request expired. Ask the assistant to make it again.');
  }
  // An approval that stopped halfway may be run again, but not while it may still be running.
  if (request.status === 'executing' && Date.now() - Date.parse(request.decidedAt ?? '') < APPROVAL_RUNNING_MS) {
    throw fail('REQUEST_BUSY', 409, 'This request is being approved right now. Try again in a few minutes.');
  }
  await assertCanUseFeature(ownerId, 'trip_sharing', role);
  // The person who connected the assistant must still be on the trip and the connection still live.
  const grant = await store.getAgentGrant(request.grantId);
  if (!grant || grant.revokedAt || !(await db.ensureUserInTrip(request.tripId, request.requestedBy).catch(() => null))) {
    await store.updateShareRequestIf(request.id, ['pending', 'executing'], { status: 'rejected', decidedBy: ownerId, decidedAt: now() });
    throw fail('REQUEST_CLOSED', 409, 'The connection that asked for this is no longer active.');
  }
  const live = (await loadLiveItinerary(request.tripId)).basePlanningRevision ?? '';
  if (live !== request.planningRevision || (expectedRevision !== undefined && expectedRevision !== request.planningRevision)) {
    throw fail('STALE_REQUEST', 409, 'The trip changed after this was requested. Ask the assistant to make the request again.');
  }
  // Claim it: only one approval runs, even if two arrive together.
  const claimed = request.status === 'executing' ? request : await store.updateShareRequestIf(request.id, ['pending'], { status: 'executing', decidedBy: ownerId, decidedAt: now() });
  if (!claimed) throw fail('REQUEST_CLOSED', 409, 'This request was just decided.');

  let receipt: AgentShareRequest['receipt'];
  let followCode: string | undefined;
  if (request.mode === 'follow_link') {
    followCode = (await db.getTripFollowCode(ownerId, request.tripId)).code;
    receipt = { kind: 'follow_link', revealed: true };
  } else {
    const results: NonNullable<Extract<AgentShareRequest['receipt'], { kind: 'invites' }>>['results'] = [];
    for (const recipient of request.recipients) {
      try {
        const created = await db.createTripShareInvite(ownerId, request.tripId, recipient.email, recipient.role);
        results.push({ email: recipient.email, role: recipient.role, inviteId: created.invite.id, error: null });
      } catch (error) {
        results.push({ email: recipient.email, role: recipient.role, inviteId: null, error: (error as Error).message.slice(0, 200) });
      }
    }
    receipt = { kind: 'invites', results };
  }
  const done = await store.updateShareRequestIf(request.id, ['executing'], { status: 'executed', receipt, decidedAt: now() });
  audit(ownerId, 'AGENT_SHARE_DECIDED', { tripId: request.tripId, requestId: request.id, mode: request.mode, outcome: 'approved', recipientCount: request.recipients.length });
  return { request: shareRequestDto(done ?? { ...request, status: 'executed', receipt }), ...(followCode ? { followCode } : {}) };
};

/** The owner rejects, or the person who connected the assistant withdraws its request. */
export const rejectShareRequest = async (userId: string, requestId: string): Promise<ReturnType<typeof shareRequestDto>> => {
  const { request } = await loadShareRequestFor(userId, requestId);
  const updated = await db.agentAuthStore().updateShareRequestIf(request.id, ['pending'], { status: 'rejected', decidedBy: userId, decidedAt: now() });
  if (!updated) throw fail('REQUEST_CLOSED', 409, 'This request is no longer open.');
  audit(userId, 'AGENT_SHARE_DECIDED', { tripId: request.tripId, requestId: request.id, outcome: 'rejected' });
  return shareRequestDto(updated);
};

export const shareReviewUrlPath = (tripId: string, requestId: string): string =>
  `/app/trips/${encodeURIComponent(tripId)}/share-requests/${encodeURIComponent(requestId)}`;
