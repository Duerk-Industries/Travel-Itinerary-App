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
import { EntitlementError } from '../../errors';
import { logError } from '../../logger';
import { setRequestContextUserId } from '../../requestContext';
import { assertCanUseFeature } from '../../services/entitlementService';
import { isAgeGateEnforced, isAgeVerificationRequired } from '../../services/ageVerificationService';
import type { UserRole } from '../../types';
import type { AgentScope } from '../store/agentAuthStoreTypes';
import { getAgentConfig, mcpProtectedResourceMetadataUrl } from '../config';
import { getOidcProvider } from './provider';
import { parseScopeString } from './scopes';

export interface AgentAuth {
  userId: string;
  role: UserRole;
  grantId: string;
  clientId: string;
  clientName: string | null;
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
): void => {
  const parts = [`resource_metadata="${quote(mcpProtectedResourceMetadataUrl())}"`];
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

export const authenticateAgent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const token = bearerToken(req);
    if (token === null) return sendAgentChallenge(res, 401);
    if (!token || looksLikeJwt(token)) return sendAgentChallenge(res, 401, 'invalid_token', 'Use an access token issued for this server.');

    const provider = getOidcProvider();
    const accessToken = await provider.AccessToken.find(token);
    if (!accessToken || !accessToken.accountId || !accessToken.grantId) {
      return sendAgentChallenge(res, 401, 'invalid_token', 'The access token is invalid or expired.');
    }
    const config = getAgentConfig();
    const audience = accessToken.aud;
    const audiences = Array.isArray(audience) ? audience : [audience];
    if (!audiences.includes(config.mcpResource)) {
      return sendAgentChallenge(res, 401, 'invalid_token', 'The access token was issued for another resource.');
    }

    const [oidcGrant, grant] = await Promise.all([
      provider.Grant.find(accessToken.grantId),
      db.agentAuthStore().getAgentGrant(accessToken.grantId),
    ]);
    if (!oidcGrant || !grant || grant.revokedAt || grant.userId !== accessToken.accountId || grant.resource !== config.mcpResource) {
      return sendAgentChallenge(res, 401, 'invalid_token', 'Access was revoked. Connect the assistant again.');
    }

    const user = await db.getUserById(grant.userId);
    if (!user) return sendAgentChallenge(res, 401, 'invalid_token', 'The account no longer exists.');

    if (await db.isPasswordSetupRequired(user.id)) {
      res.status(403).json({ error: 'Finish setting up your WanderBunnies password before connecting assistants.', code: 'PASSWORD_SETUP_REQUIRED' });
      return;
    }
    if ((await isAgeGateEnforced()) && (await isAgeVerificationRequired(user.id))) {
      res.status(403).json({ error: 'Add your date of birth in WanderBunnies before connecting assistants.', code: 'AGE_VERIFICATION_REQUIRED' });
      return;
    }

    try {
      await assertCanUseFeature(user.id, AGENT_FEATURE_FLAG, user.role);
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

    // Scopes come from the token, never widened past what the grant row allows.
    const tokenScopes = parseScopeString(accessToken.scope);
    const scopes = tokenScopes.filter((scope) => grant.scopes.includes(scope));

    setRequestContextUserId(user.id);
    res.locals.canarySafeMode = await db.isInternalCanaryAccount(user.id);
    res.locals.agentAuth = {
      userId: user.id,
      role: user.role,
      grantId: grant.id,
      clientId: grant.clientId,
      clientName: grant.clientName,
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
