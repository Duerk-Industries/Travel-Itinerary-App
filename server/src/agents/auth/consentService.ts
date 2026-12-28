// The consent step of an outside assistant's authorization request (implementation plan 2.9–2.10).
//
// oidc-provider sends the browser to the web app's /oauth/consent?interaction=<uid>. The web app,
// signed in with the normal session, reads the request through GET /api/agents/consent/:uid and
// approves or denies it through POST. Approval creates the grant and stores the interaction result,
// and the browser is sent back to the issuer's resume URL.
//
// Binding: the resume URL carries a one-time approval code that only the approving browser
// receives (in the POST response), and the issuer only resumes with oidc-provider's resume
// cookie, which only the browser that started the request holds. Both must be present, so a
// person cannot be tricked into approving a request someone else started.
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import * as db from '../../db';
import type { AgentGrant, AgentScope } from '../store/agentAuthStoreTypes';
import { getAgentConfig } from '../config';
import { AGENT_SCOPE_DESCRIPTIONS, isA2aScope, offeredAgentScopes, parseScopeString } from './scopes';
import { verifiedClientName } from './knownClients';
import { getOidcProvider } from './provider';
import { revokeAgentGrant, revokeReplacedGrants } from './agentGrantService';
import { logError } from '../../logger';
import { sendAssistantConnectedEmailBestEffort } from '../../mailer';

export class ConsentError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'ConsentError';
  }
}

const hashApproval = (code: string): string => createHash('sha256').update(`wb-consent:${code}`).digest('hex');

type InteractionLike = {
  uid: string;
  exp: number;
  params: Record<string, unknown>;
  prompt: { name: string };
  result?: Record<string, unknown>;
  save(ttl: number): Promise<string>;
};

const loadInteraction = async (uid: string): Promise<InteractionLike> => {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(uid)) throw new ConsentError(404, 'INTERACTION_NOT_FOUND', 'This sign-in request has expired. Start again from the assistant.');
  const interaction = (await getOidcProvider().Interaction.find(uid)) as unknown as InteractionLike | undefined;
  if (!interaction || interaction.exp * 1000 <= Date.now()) {
    throw new ConsentError(404, 'INTERACTION_NOT_FOUND', 'This sign-in request has expired. Start again from the assistant.');
  }
  if (interaction.result) throw new ConsentError(409, 'INTERACTION_DECIDED', 'This request was already answered. Start again from the assistant.');
  return interaction;
};

const hostOf = (value: unknown): string | null => {
  try {
    return typeof value === 'string' ? new URL(value).host : null;
  } catch {
    return null;
  }
};

export interface ConsentDetails {
  interaction: string;
  client: {
    id: string;
    name: string | null;
    /** True only when WanderBunnies can vouch for the client (knownClients.ts). `name` is then our name for it, not the client's. */
    verified: boolean;
    clientUriHost: string | null;
    redirectHost: string | null;
    /** Set when the client identified itself with a metadata document URL. */
    metadataDocumentHost: string | null;
  };
  scopes: Array<{ scope: AgentScope; description: string }>;
  trips: Array<{ id: string; name: string; startDate: string | null; endDate: string | null }>;
}

const consentResource = (interaction: InteractionLike): string => {
  const config = getAgentConfig();
  const asked = ([] as unknown[]).concat(interaction.params.resource ?? []).map(String);
  return asked.includes(config.a2aResource) && !asked.includes(config.mcpResource) ? config.a2aResource : config.mcpResource;
};

const requestedScopes = async (interaction: InteractionLike): Promise<AgentScope[]> => {
  const isMcp = consentResource(interaction) === getAgentConfig().mcpResource;
  const offered = (await offeredAgentScopes()).filter(scope => isMcp || isA2aScope(scope));
  const requested = parseScopeString(String(interaction.params.scope ?? '')).filter((scope) => offered.includes(scope));
  return requested.length ? requested : ['trips:read'];
};

export const getConsentDetails = async (uid: string, userId: string): Promise<ConsentDetails> => {
  const interaction = await loadInteraction(uid);
  const clientId = String(interaction.params.client_id ?? '');
  const client = await getOidcProvider().Client.find(clientId);
  if (!client) throw new ConsentError(404, 'CLIENT_NOT_FOUND', 'The assistant is not registered. Start again from the assistant.');
  const metadata = client.metadata() as Record<string, unknown>;
  const trips = await db.listTrips(userId);
  const knownAs = verifiedClientName(clientId, interaction.params.redirect_uri);
  return {
    interaction: interaction.uid,
    client: {
      id: clientId,
      name: knownAs ?? (typeof metadata.client_name === 'string' ? metadata.client_name.slice(0, 100) : null),
      verified: knownAs !== null,
      clientUriHost: hostOf(metadata.client_uri),
      redirectHost: hostOf(interaction.params.redirect_uri),
      metadataDocumentHost: /^https:\/\//.test(clientId) ? hostOf(clientId) : null,
    },
    scopes: (await requestedScopes(interaction)).map((scope) => ({ scope, description: AGENT_SCOPE_DESCRIPTIONS[scope] })),
    trips: trips.map((trip) => ({
      id: trip.id,
      name: trip.name,
      startDate: trip.startDate ? String(trip.startDate).slice(0, 10) : null,
      endDate: trip.endDate ? String(trip.endDate).slice(0, 10) : null,
    })),
  };
};

const finish = async (uid: string, interaction: InteractionLike, result: Record<string, unknown>): Promise<string> => {
  const approval = randomBytes(24).toString('base64url');
  interaction.result = { ...result, wb: { approvalHash: hashApproval(approval) } };
  const ttl = Math.max(1, interaction.exp - Math.floor(Date.now() / 1000));
  await interaction.save(ttl);
  // Never the stored returnTo: it was built from the host of the request that started the sign-in.
  const resume = new URL(`${getAgentConfig().issuer}/auth/${encodeURIComponent(uid)}`);
  resume.searchParams.set('approval', approval);
  return resume.toString();
};

export const approveConsent = async (
  uid: string,
  userId: string,
  selection: { tripIds: string[]; allTrips: boolean },
): Promise<{ redirectTo: string; grant: AgentGrant }> => {
  const interaction = await loadInteraction(uid);
  const provider = getOidcProvider();
  const clientId = String(interaction.params.client_id ?? '');
  const client = await provider.Client.find(clientId);
  if (!client) throw new ConsentError(404, 'CLIENT_NOT_FOUND', 'The assistant is not registered. Start again from the assistant.');

  const tripIds = [...new Set(selection.tripIds.map(String))].slice(0, 200);
  if (!selection.allTrips && !tripIds.length) throw new ConsentError(400, 'NO_TRIPS', 'Choose at least one trip, or allow all trips.');
  for (const tripId of tripIds) {
    // Members only: a follower cannot hand a trip to an assistant.
    if (!(await db.ensureUserInTrip(tripId, userId))) throw new ConsentError(403, 'TRIP_NOT_ALLOWED', 'You can only share trips you are a traveler on.');
  }

  const scopes = await requestedScopes(interaction);
  const grant = new provider.Grant({ accountId: userId, clientId });
  grant.addOIDCScope('openid');
  // The grant is for the one resource the client asked for: tokens for /mcp and /a2a are not interchangeable.
  const resource = consentResource(interaction);
  grant.addResourceScope(resource, scopes.join(' '));
  // Asked for but not offered: recorded as refused, or the authorization server would ask for consent again forever.
  const refused = parseScopeString(String(interaction.params.scope ?? '')).filter((scope) => !scopes.includes(scope));
  if (refused.length) grant.rejectResourceScope(resource, refused.join(' '));
  const grantId = await grant.save();

  const metadata = client.metadata() as Record<string, unknown>;
  const knownAs = verifiedClientName(clientId, interaction.params.redirect_uri);
  const agentGrant: AgentGrant = {
    id: grantId,
    userId,
    clientId,
    clientName: knownAs ?? (typeof metadata.client_name === 'string' ? metadata.client_name.slice(0, 100) : null),
    clientVerified: knownAs !== null,
    redirectHost: hostOf(interaction.params.redirect_uri),
    resource,
    scopes,
    tripIds: selection.allTrips ? [] : tripIds,
    allTrips: selection.allTrips,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
    revokedReason: null,
  };
  try {
    await db.agentAuthStore().putAgentGrant(agentGrant);
    await revokeReplacedGrants(agentGrant);
  } catch (error) {
    // No interaction result (and therefore no authorization code) is issued on failure.
    // A retry enumerates all earlier records again, including partly revoked token families.
    await revokeAgentGrant(grantId, 'replaced', { actorUserId: userId })
      .catch(err => logError('[agents.consent] unfinished grant cleanup failed', err));
    logError('[agents.consent] replacing earlier grants failed', error);
    throw new ConsentError(503, 'CONSENT_REPLACEMENT_FAILED', 'Access could not be updated. Retry connecting the assistant. You can disconnect earlier connections in Account → Preferences.');
  }
  await db.writeAuditLog({
    actorUserId: userId,
    targetUserId: userId,
    action: 'AGENT_GRANT_CREATED',
    afterState: { grantId, clientId, scopes, tripCount: agentGrant.tripIds.length, allTrips: agentGrant.allTrips, outcome: 'created' },
  }).catch((err) => logError('[agents.consent] audit write failed', err));

  const redirectTo = await finish(uid, interaction, { login: { accountId: userId }, consent: { grantId } });
  const owner = await db.getUserById(userId).catch(() => null);
  if (owner?.email) {
    await sendAssistantConnectedEmailBestEffort(owner.email, { name: agentGrant.clientName, verified: Boolean(agentGrant.clientVerified), host: agentGrant.redirectHost ?? null })
      .catch((err) => logError('[agents.consent] connection email failed', err));
  }
  return { redirectTo, grant: agentGrant };
};

export const denyConsent = async (uid: string): Promise<{ redirectTo: string }> => {
  const interaction = await loadInteraction(uid);
  const redirectTo = await finish(uid, interaction, { error: 'access_denied', error_description: 'The traveler declined the request.' });
  return { redirectTo };
};

/**
 * Checks the one-time approval code on the issuer's resume URL. Returns false when it is missing or
 * wrong, so the resume is refused before oidc-provider issues a code.
 */
export const checkResumeApproval = async (uid: string, approval: unknown): Promise<boolean> => {
  if (typeof approval !== 'string' || !approval) return false;
  const interaction = (await getOidcProvider().Interaction.find(uid).catch(() => undefined)) as unknown as InteractionLike | undefined;
  const stored = (interaction?.result?.wb as { approvalHash?: unknown } | undefined)?.approvalHash;
  if (typeof stored !== 'string') return false;
  const a = Buffer.from(stored, 'hex');
  const b = Buffer.from(hashApproval(approval), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
};
