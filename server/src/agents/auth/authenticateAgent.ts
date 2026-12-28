// Bearer authentication for /mcp (implementation plan task 2.8). Only for the agent protocol
// endpoints: /api/* keeps the session JWT (an agent token is not a JWT and fails there), and a
// session JWT is refused here.
//
// Every request checks: the token exists and is unexpired (oidc-provider), it was issued for this
// resource, its grant is live in both oidc-provider and agent_grants, the person still exists and
// passes the same password-setup and age-gate checks as the app, and the agent_mcp_server flag
// and entitlement allow it.
import type { NextFunction, Request, Response } from 'express';
import * as db from '../../db';
import { isCanaryRequestUser } from '../../middleware/canarySafeMode';
import { EntitlementError } from '../../errors';
import { logError } from '../../logger';
import { setRequestContextUserId } from '../../requestContext';
import { assertCanUseFeature } from '../../services/entitlementService';
import { isAgeGateEnforced, isAgeVerificationRequired } from '../../services/ageVerificationService';
import type { UserRole } from '../../types';
import type { AgentScope } from '../store/agentAuthStoreTypes';
import { a2aProtectedResourceMetadataUrl, getAgentConfig, mcpProtectedResourceMetadataUrl } from '../config';
import { getOidcProvider } from './provider';
import { parseScopeString, SWITCHABLE_SCOPES } from './scopes';

export interface AgentAuth {
  userId: string;
  role: UserRole;
  grantId: string;
  clientId: string;
  clientName: string | null;
  clientVerified?: boolean;
  redirectHost?: string | null;
  scopes: AgentScope[];
  tripIds: string[];
  allTrips: boolean;
  resource: string;
}

export const AGENT_FEATURE_FLAG = 'agent_mcp_server';

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

const quote = (value: string) => value.replace(/["\\]/g, '');

export const sendAgentChallenge = (
  res: Response,
  status: 401 | 403,
  error?: 'invalid_token' | 'insufficient_scope' | 'invalid_request',
  description?: string,
  scope?: string,
  metadataUrl: string = mcpProtectedResourceMetadataUrl(),
): void => {
  const parts = [`resource_metadata="${quote(metadataUrl)}"`];
  if (error) parts.unshift(`error="${error}"`);
  if (description) parts.push(`error_description="${quote(description)}"`);
  if (scope) parts.push(`scope="${quote(scope)}"`);
  res.setHeader('WWW-Authenticate', `Bearer ${parts.join(', ')}`);
  res.status(status).json({ error: error ?? 'unauthorized', ...(description ? { error_description: description } : {}) });
};

const bearerToken = (req: Request): string | null => {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)\s*$/i.exec(header);
  return match ? match[1] : '';
};

const looksLikeJwt = (token: string) => token.split('.').length === 3;

export const getAgentAuth = (res: Response): AgentAuth => {
  const auth = res.locals.agentAuth as AgentAuth | undefined;
  if (!auth) throw new Error('authenticateAgent did not run');
  return auth;
};

/** Which protected resource an endpoint serves: tokens are bound to exactly one. */
export interface AgentResource {
  /** The canonical resource URL the token's audience and the grant must match. */
  resource: () => string;
  metadataUrl: () => string;
  /** Feature keys the person's plan must allow, besides the agent_mcp_server flag that gates the OAuth server. */
  features: string[];
}

export const MCP_RESOURCE: AgentResource = { resource: () => getAgentConfig().mcpResource, metadataUrl: mcpProtectedResourceMetadataUrl, features: [AGENT_FEATURE_FLAG] };
export const A2A_RESOURCE: AgentResource = { resource: () => getAgentConfig().a2aResource, metadataUrl: a2aProtectedResourceMetadataUrl, features: [AGENT_FEATURE_FLAG, 'agent_a2a_server'] };

export const authenticateAgentFor = (target: AgentResource) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const challenge = (status: 401 | 403, error?: 'invalid_token' | 'insufficient_scope' | 'invalid_request', description?: string) =>
    sendAgentChallenge(res, status, error, description, undefined, target.metadataUrl());
  try {
    const token = bearerToken(req);
    if (token === null) return challenge(401);
    if (!token || looksLikeJwt(token)) return challenge(401, 'invalid_token', 'Use an access token issued for this server.');

    const provider = getOidcProvider();
    const accessToken = await provider.AccessToken.find(token);
    if (!accessToken || !accessToken.accountId || !accessToken.grantId) {
      return challenge(401, 'invalid_token', 'The access token is invalid or expired.');
    }
    const audience = accessToken.aud;
    const audiences = Array.isArray(audience) ? audience : [audience];
    if (!audiences.includes(target.resource())) {
      return challenge(401, 'invalid_token', 'The access token was issued for another resource.');
    }

    const [oidcGrant, grant] = await Promise.all([
      provider.Grant.find(accessToken.grantId),
      db.agentAuthStore().getAgentGrant(accessToken.grantId),
    ]);
    if (!oidcGrant || !grant || grant.revokedAt || grant.userId !== accessToken.accountId || grant.resource !== target.resource()) {
      return challenge(401, 'invalid_token', 'Access was revoked. Connect the assistant again.');
    }

    const user = await db.getUserById(grant.userId);
    if (!user) return challenge(401, 'invalid_token', 'The account no longer exists.');

    if (await db.isPasswordSetupRequired(user.id)) {
      res.status(403).json({ error: 'Finish setting up your WanderBunnies password before connecting assistants.', code: 'PASSWORD_SETUP_REQUIRED' });
      return;
    }
    if ((await isAgeGateEnforced()) && (await isAgeVerificationRequired(user.id))) {
      res.status(403).json({ error: 'Add your date of birth in WanderBunnies before connecting assistants.', code: 'AGE_VERIFICATION_REQUIRED' });
      return;
    }

    try {
      for (const feature of target.features) await assertCanUseFeature(user.id, feature, user.role);
    } catch (error) {
      if (error instanceof EntitlementError && error.code === 'FEATURE_DISABLED') {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      if (error instanceof EntitlementError) {
        res.status(402).json({ error: error.message, code: error.code });
        return;
      }
      throw error;
    }

    // Scopes come from the token, never past what the grant row allows. The exception is the few the traveler switches
    // on and off in the app: for those the grant row decides alone.
    const tokenScopes = parseScopeString(accessToken.scope);
    const scopes = grant.scopes.filter((scope) => tokenScopes.includes(scope) || SWITCHABLE_SCOPES.includes(scope));

    setRequestContextUserId(user.id);
    res.locals.canarySafeMode = await isCanaryRequestUser(user.id);
    res.locals.agentAuth = {
      userId: user.id,
      role: user.role,
      grantId: grant.id,
      clientId: grant.clientId,
      clientName: grant.clientName,
      clientVerified: Boolean(grant.clientVerified),
      redirectHost: grant.redirectHost ?? null,
      scopes,
      tripIds: [...grant.tripIds],
      allTrips: grant.allTrips,
      resource: grant.resource,
    } satisfies AgentAuth;

    const lastUsed = grant.lastUsedAt ? Date.parse(grant.lastUsedAt) : 0;
    if (Date.now() - lastUsed > TOUCH_INTERVAL_MS) {
      db.agentAuthStore().touchAgentGrant(grant.id, new Date().toISOString()).catch((err) => logError('[agents.auth] touch failed', err));
    }
    next();
  } catch (err) {
    logError('[agents.auth] authentication failed', err);
    res.status(500).json({ error: 'Authentication failed' });
  }
};

/** Bearer authentication for /mcp. */
export const authenticateAgent = authenticateAgentFor(MCP_RESOURCE);
