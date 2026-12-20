import * as db from '../../db';
import { logError } from '../../logger';
import { assertCanUseFeature } from '../../services/entitlementService';
import { PlanningError } from '../../services/planningOperations';
import type { AuditAction, UserRole } from '../../types';
import { grantCoversTrip } from '../auth/agentGrantService';
import type { AgentGrant } from '../store/agentAuthStoreTypes';

// Direct apply (spec §2, §12.1): a model may apply its own drafts without a person only when ALL of
// these hold at the moment of the call. None of them implies another.
//   1. the `agent_direct_apply` flag is on,
//   2. the grant has the `itinerary:apply` scope (checked by the caller),
//   3. the trip's owner switch is on,
//   4. the CURRENT group owner approved THIS grant on THIS trip (an approval made by a previous
//      owner does not count, so transferring ownership resets every approval).

export const DIRECT_APPLY_FLAG = 'agent_direct_apply';

export const notFound = (): PlanningError => new PlanningError('TRIP_NOT_FOUND', 404, 'Trip not found.');
const forbidden = (message: string): PlanningError => new PlanningError('OWNER_ONLY', 403, message);

/** The trip's group and its current owner. Null when the trip does not exist. */
export const tripOwnership = async (tripId: string): Promise<{ groupId: string; ownerId: string | null } | null> => {
  const trip = await db.getTripById(tripId);
  if (!trip) return null;
  const ownerId = await db.itineraryDraftStore().runItineraryDraftTransaction((tx) => tx.groupOwnerId(trip.groupId));
  return { groupId: trip.groupId, ownerId };
};

/** A traveler's name for other travelers to read. Never an email address: falls back to a plain label. */
export const travelerName = async (groupId: string, userId: string): Promise<string> => {
  const members = await db.listGroupMembers(groupId, userId).catch(() => []);
  const row: any = (Array.isArray(members) ? members : []).find((m: any) => m?.userId === userId);
  return `${row?.firstName ?? ''} ${row?.lastName ?? ''}`.trim() || 'A traveler';
};

/** Resolves the trip for a signed-in person who must be an active member; the same answer for "no trip" and "not yours". */
export const requireMemberOf = async (userId: string, tripId: string): Promise<{ groupId: string; ownerId: string | null }> => {
  const [access, ownership] = await Promise.all([db.ensureUserInTrip(tripId, userId).catch(() => null), tripOwnership(tripId)]);
  if (!access || !ownership) throw notFound();
  return ownership;
};

const requireOwner = async (userId: string, tripId: string): Promise<{ groupId: string }> => {
  const ownership = await requireMemberOf(userId, tripId);
  if (ownership.ownerId !== userId) throw forbidden('Only the group owner can do this.');
  return { groupId: ownership.groupId };
};

const audit = (actorUserId: string, action: AuditAction, afterState: Record<string, unknown>): void => {
  void db.writeAuditLog({ actorUserId, targetUserId: actorUserId, action, afterState })
    .catch((error) => logError('[agents.delegation] audit write failed', error));
};

export interface ConnectionView {
  grantId: string;
  clientName: string | null;
  clientVerified: boolean;
  redirectHost: string | null;
  /** The traveler who connected it. */
  person: string;
  approved: boolean;
  approvedAt: string | null;
}

export interface DirectApplyOverview {
  isOwner: boolean;
  allowDirectApply: boolean;
  /** Whether the feature is switched on for this deployment. */
  featureOn: boolean;
  connections: ConnectionView[];
  /** Every assistant travelers connected to this trip. Shown to all of them, because it reads the whole group's plans. */
  assistants: Array<Pick<ConnectionView, 'clientName' | 'clientVerified' | 'redirectHost' | 'person'>>;
}

const featureOn = async (userId: string, role: UserRole): Promise<boolean> =>
  Promise.all([
    assertCanUseFeature(userId, 'agent_mcp_server', role),
    assertCanUseFeature(userId, DIRECT_APPLY_FLAG, role),
  ]).then(() => true).catch(() => false);

/** Live grants of active travelers that cover this trip. */
const tripGrants = async (tripId: string, groupId: string, ownerId: string): Promise<AgentGrant[]> => {
  const members = await db.listGroupMembers(groupId, ownerId).catch(() => []);
  const userIds = [...new Set((Array.isArray(members) ? members : []).filter((m: any) => m?.userId && !m?.removedAt).map((m: any) => String(m.userId)))];
  const out: AgentGrant[] = [];
  for (const userId of userIds) {
    if (!(await db.ensureUserInTrip(tripId, userId).catch(() => null))) continue;
    for (const grant of await db.agentAuthStore().listAgentGrantsForUser(userId)) {
      if (!grant.revokedAt && grantCoversTrip(grant, tripId)) out.push(grant);
    }
  }
  return out;
};

/** Connections the owner could approve to apply changes. */
const canAskToApply = (grant: AgentGrant): boolean => grant.scopes.includes('itinerary:apply');

export const getDirectApplyOverview = async (userId: string, role: UserRole, tripId: string): Promise<DirectApplyOverview> => {
  const ownership = await requireMemberOf(userId, tripId);
  const store = db.agentAuthStore();
  const settings = await store.getTripAgentSettings(tripId);
  const base = { isOwner: ownership.ownerId === userId, allowDirectApply: Boolean(settings?.allowDirectApply), featureOn: await featureOn(userId, role) };
  const grants = await tripGrants(tripId, ownership.groupId, userId);
  const people = new Map<string, string>();
  for (const { userId: id } of grants) if (!people.has(id)) people.set(id, await travelerName(ownership.groupId, id));
  const describe = (grant: AgentGrant) => ({
    clientName: grant.clientName,
    clientVerified: Boolean(grant.clientVerified),
    redirectHost: grant.redirectHost ?? null,
    person: people.get(grant.userId) ?? 'A traveler',
  });
  const assistants = grants.map(describe);
  if (!base.isOwner || !ownership.ownerId) return { ...base, connections: [], assistants };
  const approvals = new Map((await store.listDirectApplyApprovals(tripId)).filter((a) => !a.revokedAt && a.approvedBy === ownership.ownerId).map((a) => [a.grantId, a]));
  const connections = grants.filter(canAskToApply).map((grant): ConnectionView => {
    const approval = approvals.get(grant.id);
    return { grantId: grant.id, ...describe(grant), approved: Boolean(approval), approvedAt: approval?.approvedAt ?? null };
  });
  return { ...base, connections, assistants };
};

export const setDirectApplyEnabled = async (ownerId: string, role: UserRole, tripId: string, allow: boolean): Promise<void> => {
  await requireOwner(ownerId, tripId);
  if (allow) await assertCanUseFeature(ownerId, DIRECT_APPLY_FLAG, role); // turning it off is always possible
  await db.agentAuthStore().setTripAgentSettings({ tripId, allowDirectApply: allow, updatedBy: ownerId, updatedAt: new Date().toISOString() });
  audit(ownerId, 'AGENT_DIRECT_APPLY_CHANGED', { tripId, allowDirectApply: allow, outcome: 'setting' });
};

export const approveConnection = async (ownerId: string, role: UserRole, tripId: string, grantId: string): Promise<void> => {
  const { groupId } = await requireOwner(ownerId, tripId);
  await assertCanUseFeature(ownerId, DIRECT_APPLY_FLAG, role);
  const candidate = (await tripGrants(tripId, groupId, ownerId)).find((grant) => grant.id === grantId && canAskToApply(grant));
  // The same answer for a grant that does not exist, is revoked, lacks the scope or is not on this trip.
  if (!candidate) throw new PlanningError('CONNECTION_NOT_FOUND', 404, 'Connection not found.');
  await db.agentAuthStore().putDirectApplyApproval({ tripId, grantId, approvedBy: ownerId, approvedAt: new Date().toISOString(), revokedAt: null });
  audit(ownerId, 'AGENT_DIRECT_APPLY_CHANGED', { tripId, grantId, clientId: candidate.clientId, outcome: 'approved' });
};

export const revokeConnection = async (ownerId: string, tripId: string, grantId: string): Promise<void> => {
  await requireOwner(ownerId, tripId);
  const revoked = await db.agentAuthStore().revokeDirectApplyApproval(tripId, grantId, new Date().toISOString());
  if (revoked) audit(ownerId, 'AGENT_DIRECT_APPLY_CHANGED', { tripId, grantId, outcome: 'revoked' });
};

export type DirectApplyDenial = 'FEATURE_OFF' | 'TRIP_SWITCH_OFF' | 'NOT_APPROVED' | 'OWNER_CHANGED';

/** The conditions above, read fresh at the moment of the call. */
export const checkDirectApply = async (auth: { userId: string; role: UserRole; grantId: string }, tripId: string): Promise<{ ok: true } | { ok: false; reason: DirectApplyDenial }> => {
  if (!(await featureOn(auth.userId, auth.role))) return { ok: false, reason: 'FEATURE_OFF' };
  const store = db.agentAuthStore();
  if (!(await store.getTripAgentSettings(tripId))?.allowDirectApply) return { ok: false, reason: 'TRIP_SWITCH_OFF' };
  const approval = await store.getDirectApplyApproval(tripId, auth.grantId);
  if (!approval || approval.revokedAt) return { ok: false, reason: 'NOT_APPROVED' };
  const ownership = await tripOwnership(tripId);
  if (!ownership?.ownerId || approval.approvedBy !== ownership.ownerId) return { ok: false, reason: 'OWNER_CHANGED' };
  return { ok: true };
};
