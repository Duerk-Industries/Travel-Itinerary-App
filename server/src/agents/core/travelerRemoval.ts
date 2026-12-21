// What outside assistants and drafts need when a traveler leaves a group (implementation plan 2.12).
// Access is already re-checked on every MCP call, so this is cleanup: the person's grants forget the
// group's trips, and their private drafts there are discarded.
import * as db from '../../db';
import { disconnectUser } from '../../socket';
import { logError } from '../../logger';
import { discardPrivateDraftsForRemovedTraveler } from './itineraryDraftService';

export const handleTravelerRemoved = async (userId: string, groupId: string): Promise<void> => {
  const grants = await db.agentAuthStore().listAgentGrantsForUser(userId);
  const checked = new Map<string, string | null>();
  for (const grant of grants) {
    for (const tripId of grant.tripIds) {
      if (!checked.has(tripId)) checked.set(tripId, await db.getTripGroupId(tripId).catch(() => null));
      if (checked.get(tripId) === groupId) {
        await db.agentAuthStore().removeTripFromUserGrants(userId, tripId);
        // The owner's approval of this person's connection on that trip goes with them.
        await db.agentAuthStore().revokeDirectApplyApproval(tripId, grant.id, new Date().toISOString());
      }
    }
  }
  await discardPrivateDraftsForRemovedTraveler(userId, groupId);
};

/** Runs a removal and, when it succeeds, the cleanup for the person removed. Cleanup failures are logged, never thrown. */
export const removeGroupMemberWithCleanup = async (requesterId: string, groupId: string, memberId: string): Promise<void> => {
  const members = await db.listGroupMembers(groupId, requesterId).catch(() => []);
  const removedUserId = members.find((m) => m.id === memberId)?.userId ?? null;
  await db.removeGroupMember(requesterId, groupId, memberId);
  if (removedUserId) disconnectUser(removedUserId);
  if (removedUserId) await handleTravelerRemoved(removedUserId, groupId).catch((err) => logError('[agents] traveler removal cleanup failed', err));
};
