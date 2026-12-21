// The OAuth authorization server for outside assistants (implementation plan task 2.7), built on
// oidc-provider (Phase 0 decision 0.3, option A).
//
// - Authorization code with PKCE S256 only, exact redirect matching, public or confidential clients.
// - Dynamic Client Registration, and Client ID Metadata Documents fetched through the SSRF guard.
// - Opaque access tokens (1 hour) bound to the one MCP resource; refresh tokens rotate (30 days,
//   sliding); presenting a used refresh token revokes the whole family. The one exception is an
//   operator-registered client with a secret and rotate_refresh_token: false (Google's account
//   linking requires a stable token); its token keeps its value and its expiry slides instead.
// - Every authorization request shows the WanderBunnies consent screen. Approval happens in the web
//   app (consentService.ts), never on a page served by this module.
import { createHash, createHmac, createPrivateKey } from 'crypto';
import type { Configuration, KoaContextWithOIDC } from 'oidc-provider';
import type Provider from 'oidc-provider';
import * as db from '../../db';
import { getAuthSecret } from '../../authConfig';
import { logError, logInfo } from '../../logger';
import { assertAllowedUrl, guardedFetch, OutboundFetchError } from '../core/outboundFetchGuard';
import { getAgentConfig } from '../config';
import { ACTIVE_AGENT_SCOPES } from './scopes';
import { setRefreshReuseHandler, WanderBunniesOidcAdapter } from './oidcAdapter';
import { revokeAgentGrant } from './agentGrantService';

import { loadOidc, type OidcModule } from './oidcModule';

export { loadOidc };

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const AUTHORIZATION_CODE_TTL_SECONDS = 60;
const INTERACTION_TTL_SECONDS = 10 * 60;
const SESSION_TTL_SECONDS = 10 * 60;
const GRANT_TTL_SECONDS = 365 * 24 * 60 * 60;

const derive = (label: string): Buffer => createHmac('sha256', getAuthSecret()).update(`wanderbunnies-agent-oauth:${label}`).digest();

/** Ed25519 signing key derived from AUTH_SECRET, so every instance agrees without new secrets. */
const signingJwks = () => {
  const seed = derive('signing-key-v1');
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  const jwk = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }).export({ format: 'jwk' });
  const kid = createHash('sha256').update(String(jwk.x)).digest('base64url').slice(0, 16);
  return { keys: [{ ...jwk, kid, use: 'sig', alg: 'EdDSA' }] };
};

/** CIMD documents and any other client URL are fetched only through the outbound guard. */
const guardedProviderFetch = async (url: URL | string): Promise<Response> => {
  const href = String(url);
  try {
    const response = await guardedFetch(href, { maxBytes: 5 * 1024, timeoutMs: 2500, accept: 'application/json', cacheTtlMs: 0 });
    const headers = new Headers();
    if (response.contentType) headers.set('content-type', response.contentType);
    return new Response(new Uint8Array(response.body), { status: response.status, headers });
  } catch (err) {
    if (err instanceof OutboundFetchError && err.code === 'HTTP_STATUS') return new Response(null, { status: 502 });
    throw err;
  }
};

const isResumingFromConsent = (ctx: KoaContextWithOIDC): boolean => Boolean((ctx.oidc as unknown as { result?: { consent?: unknown } }).result?.consent);

const buildPolicy = (oidc: OidcModule) => {
  const { base, Check } = oidc.interactionPolicy;
  const policy = base();
  const askEveryTime = (name: string) =>
    new Check(`wb_${name}_every_time`, 'WanderBunnies asks the traveler every time', (ctx: KoaContextWithOIDC) =>
      isResumingFromConsent(ctx) ? Check.NO_NEED_TO_PROMPT : Check.REQUEST_PROMPT);
  policy.get('login')?.checks.add(askEveryTime('login'));
  policy.get('consent')?.checks.add(askEveryTime('consent'));
  return policy;
};

const renderError: Configuration['renderError'] = async (ctx, out) => {
  ctx.type = 'html';
  const safe = (value: unknown) => String(value ?? '').replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  ctx.body = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Connection failed</title></head><body><h1>The assistant could not connect</h1><p>${safe(out.error)}: ${safe(out.error_description)}</p><p>Go back to the assistant and try again.</p></body></html>`;
};

/** True (rotate) for every client except an operator-registered confidential one that opted out. */
const shouldRotateRefreshToken = async (ctx: KoaContextWithOIDC): Promise<boolean> => {
  const clientId = ctx.oidc.client?.clientId;
  const keepsToken = getAgentConfig().staticClients.some((client) => client.client_id === clientId && client.client_secret && client.rotate_refresh_token === false);
  if (!keepsToken) return true;
  const token = ctx.oidc.entities.RefreshToken;
  if (token) {
    // Same token, full lifetime again. oidc-provider saves nothing itself when it does not rotate.
    token.exp = Math.floor(Date.now() / 1000) + REFRESH_TOKEN_TTL_SECONDS;
    await token.save();
  }
  return false;
};

const buildConfiguration = (oidc: OidcModule): Configuration => {
  const config = getAgentConfig();
  // One authorization server, two protected resources. A token is bound to the one it was issued for.
  const resourceServer = (audience: string) => ({
    scope: ACTIVE_AGENT_SCOPES.join(' '),
    audience,
    accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
    accessTokenFormat: 'opaque' as const,
  });
  const secureCookies = config.issuer.startsWith('https:');
  const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, secure: secureCookies, overwrite: true };
  return {
    adapter: WanderBunniesOidcAdapter as unknown as Configuration['adapter'],
    ...(config.staticClients.length ? { clients: config.staticClients.map(({ rotate_refresh_token: _ours, ...client }) => client) as unknown as Configuration['clients'] } : {}),
    jwks: signingJwks() as Configuration['jwks'],
    enabledJWA: { idTokenSigningAlgValues: ['EdDSA'] } as Configuration['enabledJWA'],
    findAccount: async (_ctx, sub) => {
      const user = await db.getUserById(sub).catch(() => null);
      if (!user) return undefined;
      return { accountId: sub, claims: async () => ({ sub }) };
    },
    claims: { openid: ['sub'] },
    scopes: ['openid', 'offline_access'],
    responseTypes: ['code'],
    pkce: { required: () => true },
    clientAuthMethods: ['none', 'client_secret_basic', 'client_secret_post'],
    clientDefaults: {
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      id_token_signed_response_alg: 'EdDSA',
    },
    cookies: {
      names: { session: 'wb_oauth_session', interaction: 'wb_oauth_interaction', resume: 'wb_oauth_resume' },
      long: cookieOptions,
      short: cookieOptions,
      keys: [derive('cookie-key-v1').toString('base64url')],
    },
    interactions: {
      policy: buildPolicy(oidc),
      url: async (_ctx, interaction) => `${config.consentUrl}?interaction=${encodeURIComponent(interaction.uid)}`,
    },
    features: {
      devInteractions: { enabled: false },
      registration: { enabled: true, initialAccessToken: false },
      revocation: { enabled: true },
      introspection: { enabled: false },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      resourceIndicators: {
        enabled: true,
        defaultResource: async () => config.mcpResource,
        useGrantedResource: async () => true,
        getResourceServerInfo: async (_ctx, resourceIndicator) => {
          if (resourceIndicator !== config.mcpResource && resourceIndicator !== config.a2aResource) throw new oidc.errors.InvalidTarget('unknown resource');
          return resourceServer(resourceIndicator);
        },
      },
      clientIdMetadataDocument: {
        enabled: true,
        ack: 'draft-03',
        allowFetch: async (_ctx, clientId) => {
          try {
            assertAllowedUrl(clientId);
          } catch {
            return false;
          }
          const url = new URL(clientId);
          return url.origin !== new URL(config.issuer).origin && url.origin !== new URL(config.mcpResource).origin;
        },
      },
    } as Configuration['features'],
    issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    rotateRefreshToken: shouldRotateRefreshToken,
    expiresWithSession: async () => false,
    ttl: {
      AccessToken: ACCESS_TOKEN_TTL_SECONDS,
      AuthorizationCode: AUTHORIZATION_CODE_TTL_SECONDS,
      RefreshToken: REFRESH_TOKEN_TTL_SECONDS,
      Interaction: INTERACTION_TTL_SECONDS,
      Session: SESSION_TTL_SECONDS,
      Grant: GRANT_TTL_SECONDS,
      IdToken: ACCESS_TOKEN_TTL_SECONDS,
    },
    clientBasedCORS: (_ctx, origin) => config.mcpAllowedOrigins.includes(origin),
    fetch: guardedProviderFetch as unknown as Configuration['fetch'],
    renderError,
  };
};

let providerInstance: Provider | null = null;

/** The configured provider; created on first use so tests can set the environment first. */
export const getOidcProvider = (): Provider => {
  if (providerInstance) return providerInstance;
  const oidc = loadOidc();
  const config = getAgentConfig();
  const provider = new oidc.default(config.issuer, buildConfiguration(oidc));
  provider.proxy = true;

  setRefreshReuseHandler(async (grantId) => {
    await revokeAgentGrant(grantId, 'refresh_reuse');
  });

  provider.on('grant.revoked', (ctx: KoaContextWithOIDC, grantId: string) => {
    const route = ctx?.oidc?.route;
    const reuse = route === 'token' && (ctx.oidc.params as { grant_type?: string } | undefined)?.grant_type === 'refresh_token';
    revokeAgentGrant(grantId, reuse ? 'refresh_reuse' : 'client').catch((err) => logError('[agents.oauth] grant revoke failed', err));
    if (reuse) logInfo('[agents.oauth] refresh token reuse detected; grant family revoked');
  });
  provider.on('server_error', (_ctx: unknown, err: Error) => {
    logError('[agents.oauth] server_error', err);
  });

  providerInstance = provider;
  return provider;
};

/** Tests rebuild the provider after changing the environment. */
export const resetOidcProviderForTesting = (): void => {
  providerInstance = null;
};
