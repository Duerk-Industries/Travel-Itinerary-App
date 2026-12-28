// Agent grants: what a person allowed one outside assistant to do (implementation plan 2.10–2.13).
//
// A grant row is created when the person approves the consent screen and is checked on every MCP
// call. Revoking it deletes the oidc-provider grant and its token family, so the next call fails
// even if the client still holds an unexpired access token.
import * as db from '../../db';
import { logError } from '../../logger';
import type { AgentGrant, AgentScope } from '../store/agentAuthStoreTypes';
import { getAgentConfig } from '../config';
import { offeredAgentScopes, SWITCHABLE_SCOPES } from './scopes';
import { WanderBunniesOidcAdapter } from './oidcAdapter';

export type RevokeReason = NonNullable<AgentGrant['revokedReason']>;

/** Deletes the oidc-provider grant record and every code and token issued under it. */
export const revokeTokenFamily = async (grantId: string): Promise<void> => {
  await new WanderBunniesOidcAdapter('Grant').revokeByGrantId(grantId);
};

export const revokeAgentGrant = async (
  grantId: string,
  reason: RevokeReason,
  options: { actorUserId?: string | null } = {},
): Promise<AgentGrant | null> => {
  const before = await db.agentAuthStore().getAgentGrant(grantId);
  const after = await db.agentAuthStore().revokeAgentGrant(grantId, new Date().toISOString(), reason);
  await revokeTokenFamily(grantId);
  if (after && before && !before.revokedAt) {
    await db.writeAuditLog({
      actorUserId: options.actorUserId ?? null,
      targetUserId: after.userId,
      action: reason === 'refresh_reuse' ? 'AGENT_REFRESH_REUSE_DETECTED' : 'AGENT_GRANT_REVOKED',
      afterState: { grantId, clientId: after.clientId, reason, outcome: 'revoked' },
    }).catch((err) => logError('[agents.grants] audit write failed', err));
  }
  return after;
};

/** Account deletion: every grant of the person is revoked with its tokens. */
export const revokeAllAgentGrantsForUser = async (userId: string, reason: RevokeReason): Promise<number> => {
  const grants = await db.agentAuthStore().listAgentGrantsForUser(userId);
  let revoked = 0;
  for (const grant of grants) {
    await revokeTokenFamily(grant.id);
    if (!grant.revokedAt) {
      await db.agentAuthStore().revokeAgentGrant(grant.id, new Date().toISOString(), reason);
      revoked += 1;
    }
  }
  return revoked;
};

/** Revokes the person's earlier live grants for the same client and resource (re-consent replaces them). */
export const revokeReplacedGrants = async (grant: AgentGrant): Promise<void> => {
  const grants = await db.agentAuthStore().listAgentGrantsForUser(grant.userId);
  for (const old of grants) {
    if (old.id === grant.id || old.clientId !== grant.clientId || old.resource !== grant.resource) continue;
    await revokeAgentGrant(old.id, 'replaced', { actorUserId: grant.userId });
  }
};

/** What Connected apps and the data export show: no credentials, no hashes. */
export interface AgentGrantSummary {
  id: string;
  clientId: string;
  clientName: string | null;
  clientVerified: boolean;
  redirectHost: string | null;
  scopes: string[];
  tripIds: string[];
  allTrips: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
}

export const summarizeGrant = (grant: AgentGrant): AgentGrantSummary => ({
  id: grant.id,
  clientId: grant.clientId,
  clientName: grant.clientName,
  clientVerified: Boolean(grant.clientVerified),
  redirectHost: grant.redirectHost ?? null,
  scopes: [...grant.scopes],
  tripIds: grant.allTrips ? [] : [...grant.tripIds],
  allTrips: grant.allTrips,
  createdAt: grant.createdAt,
  lastUsedAt: grant.lastUsedAt,
  revokedAt: grant.revokedAt,
  revokedReason: grant.revokedReason,
});

/** The permissions a traveler can switch for a connection now: those offered, and any it already holds. */
export const switchableScopes = async (grant: { resource: string; scopes: AgentScope[] }): Promise<Array<{ scope: AgentScope; on: boolean }>> => {
  if (grant.resource !== getAgentConfig().mcpResource) return [];
  const offered = await offeredAgentScopes();
  return SWITCHABLE_SCOPES.filter((scope) => offered.includes(scope) || grant.scopes.includes(scope)).map((scope) => ({ scope, on: grant.scopes.includes(scope) }));
};

/** Null when the connection is not this person's, is gone, or the permission cannot be switched that way. */
export const setGrantScope = async (userId: string, grantId: string, scope: AgentScope, allowed: boolean): Promise<AgentGrant | null> => {
  const grant = await db.agentAuthStore().getAgentGrant(grantId);
  if (!grant || grant.userId !== userId || grant.revokedAt || !(await switchableScopes(grant)).some((option) => option.scope === scope)) return null;
  if (allowed && !(await offeredAgentScopes()).includes(scope)) return null;
  const after = await db.agentAuthStore().setAgentGrantScope(grantId, scope, allowed);
  if (after) await db.writeAuditLog({
    actorUserId: userId, targetUserId: userId, action: 'AGENT_GRANT_CHANGED',
    beforeState: { grantId, scopes: grant.scopes }, afterState: { grantId, clientId: after.clientId, scopes: after.scopes },
  }).catch((err) => logError('[agents.grants] audit write failed', err));
  return after;
};

export const listAgentGrantSummaries = async (userId: string): Promise<AgentGrantSummary[]> =>
  (await db.agentAuthStore().listAgentGrantsForUser(userId)).map(summarizeGrant);

/** A grant's trips: the selection, or every trip the person can access when allTrips is set. */
export const grantCoversTrip = (grant: AgentGrant, tripId: string): boolean => grant.allTrips || grant.tripIds.includes(tripId);
