// Canonical URLs and origins for the outside-assistant protocols (implementation plan task 2.4).
//
// Every URL a client sees (issuer, resource, metadata) comes from here, never from the request's
// Host header: a forged Host must not change which issuer or resource a token is bound to.
//
// AGENT_ISSUER_URL is the OAuth authorization server. Its browser endpoints (/oauth/auth and the
// resume step after consent) set oidc-provider's own cookies, and Firebase Hosting forwards only
// the `__session` cookie to Cloud Run, so the issuer must be an origin served by Cloud Run
// directly (the run.app URL or an API custom domain), not the Hosting origin. MCP_RESOURCE_URL
// needs no cookies and may sit behind Hosting (https://wander-bunnies.com/mcp).
import { z } from 'zod';
import { getBackendUrl, getEnvValue, isLocalEnv } from '../env';

const DEFAULT_PUBLIC_ORIGIN = 'https://wander-bunnies.com';

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/, '');

const parseUrl = (key: string, raw: string | undefined): URL | null => {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.search || url.hash) throw new Error('no query or fragment');
    return url;
  } catch {
    throw new Error(`${key} must be an absolute URL without a query or fragment`);
  }
};

const requireHttpsOutsideLocal = (key: string, url: URL): void => {
  if (url.protocol === 'https:') return;
  if (process.env.NODE_ENV === 'test' || isLocalEnv()) return;
  throw new Error(`${key} must use https`);
};

const publicOrigin = (): string => {
  const raw = getBackendUrl(DEFAULT_PUBLIC_ORIGIN) || DEFAULT_PUBLIC_ORIGIN;
  try {
    return new URL(raw).origin;
  } catch {
    return DEFAULT_PUBLIC_ORIGIN;
  }
};

export interface StaticAgentClient {
  client_id: string;
  client_secret?: string;
  client_name?: string;
  client_uri?: string;
  redirect_uris: string[];
  token_endpoint_auth_method: 'none' | 'client_secret_basic' | 'client_secret_post';
  grant_types: Array<'authorization_code' | 'refresh_token'>;
  response_types: Array<'code'>;
  /** False: refresh returns the same token with a new expiry (Google account linking needs this). Needs a client secret. */
  rotate_refresh_token?: boolean;
}

const staticClientEntrySchema = z.strictObject({
  client_id: z.string().trim().min(3).max(200),
  client_secret: z.string().min(16).max(500).optional(),
  client_name: z.string().trim().min(1).max(100).optional(),
  client_uri: z.string().trim().min(1).max(500).optional(),
  redirect_uris: z.array(z.string().trim().min(1).max(1000)).min(1).max(20),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_basic', 'client_secret_post']).optional(),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).min(1).max(2).optional(),
  response_types: z.array(z.literal('code')).length(1).optional(),
  rotate_refresh_token: z.boolean().optional(),
});

const parseStaticClients = (raw: string | undefined): StaticAgentClient[] => {
  if (!raw || !raw.trim()) return [];
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new Error('AGENT_STATIC_CLIENTS_JSON must be valid JSON');
  }
  const result = z.array(staticClientEntrySchema).max(50).safeParse(parsedJson);
  if (!result.success) {
    throw new Error(`AGENT_STATIC_CLIENTS_JSON is invalid: ${result.error.issues[0]?.message ?? 'check format'}`);
  }
  const seenIds = new Set<string>();
  return result.data.map((entry) => {
    if (/^https?:\/\//i.test(entry.client_id)) {
      throw new Error(`AGENT_STATIC_CLIENTS_JSON: client_id "${entry.client_id}" must not be a URL (use CIMD for URL client ids)`);
    }
    if (seenIds.has(entry.client_id)) {
      throw new Error(`AGENT_STATIC_CLIENTS_JSON: duplicate client_id "${entry.client_id}"`);
    }
    seenIds.add(entry.client_id);

    const authMethod = entry.token_endpoint_auth_method ?? (entry.client_secret ? 'client_secret_basic' : 'none');
    if (authMethod !== 'none' && !entry.client_secret) {
      throw new Error(`AGENT_STATIC_CLIENTS_JSON: client "${entry.client_id}" requires client_secret for ${authMethod}`);
    }
    if (authMethod === 'none' && entry.client_secret) {
      throw new Error(`AGENT_STATIC_CLIENTS_JSON: client "${entry.client_id}" must not set client_secret when token_endpoint_auth_method is "none"`);
    }

    if (entry.rotate_refresh_token === false && authMethod === 'none') {
      throw new Error(`AGENT_STATIC_CLIENTS_JSON: client "${entry.client_id}" needs a client_secret to keep one refresh token`);
    }

    const grantTypes = entry.grant_types ? [...new Set(entry.grant_types)] : ['authorization_code', 'refresh_token'] as Array<'authorization_code' | 'refresh_token'>;
    if (!grantTypes.includes('authorization_code')) {
      throw new Error(`AGENT_STATIC_CLIENTS_JSON: client "${entry.client_id}" must allow authorization_code grant`);
    }

    const redirectUris = entry.redirect_uris.map((uri) => {
      let url: URL;
      try {
        url = new URL(uri);
      } catch {
        throw new Error(`AGENT_STATIC_CLIENTS_JSON: client "${entry.client_id}" has invalid redirect_uri`);
      }
      if (url.hash) throw new Error(`AGENT_STATIC_CLIENTS_JSON: client "${entry.client_id}" redirect_uri must not contain a fragment`);
      requireHttpsOutsideLocal('AGENT_STATIC_CLIENTS_JSON redirect_uri', url);
      return url.href;
    });

    let clientUri: string | undefined;
    if (entry.client_uri) {
      let url: URL;
      try {
        url = new URL(entry.client_uri);
      } catch {
        throw new Error(`AGENT_STATIC_CLIENTS_JSON: client "${entry.client_id}" has invalid client_uri`);
      }
      requireHttpsOutsideLocal('AGENT_STATIC_CLIENTS_JSON client_uri', url);
      clientUri = url.href;
    }

    return {
      client_id: entry.client_id,
      ...(entry.client_secret ? { client_secret: entry.client_secret } : {}),
      ...(entry.client_name ? { client_name: entry.client_name } : {}),
      ...(clientUri ? { client_uri: clientUri } : {}),
      redirect_uris: [...new Set(redirectUris)],
      token_endpoint_auth_method: authMethod,
      grant_types: grantTypes,
      response_types: entry.response_types ?? ['code'],
      ...(entry.rotate_refresh_token === false ? { rotate_refresh_token: false } : {}),
    };
  });
};

export interface AgentConfig {
  /** OAuth issuer including its path, e.g. https://api.wander-bunnies.com/oauth (no trailing slash). */
  issuer: string;
  /** The one resource MCP tokens are bound to, e.g. https://wander-bunnies.com/mcp. */
  mcpResource: string;
  /** The resource A2A tokens will be bound to (Phase 5). */
  a2aResource: string;
  /** Browser origins allowed to call /mcp with CORS. Empty means no browser origin. */
  mcpAllowedOrigins: string[];
  /** Pre-registered static OAuth clients (for platforms/directories that do not use DCR or CIMD). */
  staticClients: StaticAgentClient[];
  /** Where the consent screen lives (the web app). */
  consentUrl: string;
  /** Web app origin, for redirects back into the app. */
  webOrigin: string;
}

let cached: AgentConfig | null = null;

export const getAgentConfig = (): AgentConfig => {
  if (cached) return cached;
  const web = publicOrigin();
  const issuerUrl = parseUrl('AGENT_ISSUER_URL', getEnvValue('AGENT_ISSUER_URL')) ?? new URL('/oauth', web);
  if (issuerUrl.pathname === '/' || issuerUrl.pathname === '') throw new Error('AGENT_ISSUER_URL must include a path, e.g. https://api.example.com/oauth');
  const mcpUrl = parseUrl('MCP_RESOURCE_URL', getEnvValue('MCP_RESOURCE_URL')) ?? new URL('/mcp', web);
  const a2aUrl = parseUrl('A2A_RESOURCE_URL', getEnvValue('A2A_RESOURCE_URL')) ?? new URL('/a2a', web);
  requireHttpsOutsideLocal('AGENT_ISSUER_URL', issuerUrl);
  requireHttpsOutsideLocal('MCP_RESOURCE_URL', mcpUrl);
  requireHttpsOutsideLocal('A2A_RESOURCE_URL', a2aUrl);
  const origins = (getEnvValue('MCP_ALLOWED_ORIGINS') ?? '')
    .split(/[;,\s]+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      try {
        return new URL(value).origin;
      } catch {
        throw new Error('MCP_ALLOWED_ORIGINS must list absolute origins');
      }
    });
  const staticClients = parseStaticClients(getEnvValue('AGENT_STATIC_CLIENTS_JSON'));
  cached = {
    issuer: stripTrailingSlash(issuerUrl.href),
    mcpResource: stripTrailingSlash(mcpUrl.href),
    a2aResource: stripTrailingSlash(a2aUrl.href),
    mcpAllowedOrigins: [...new Set(origins)],
    staticClients,
    consentUrl: `${web}/oauth/consent`,
    webOrigin: web,
  };
  return cached;
};

/** Tests change the environment between suites. */
export const resetAgentConfigForTesting = (): void => {
  cached = null;
};

/** Path the authorization server is mounted at (normally /oauth). */
export const issuerPath = (): string => new URL(getAgentConfig().issuer).pathname.replace(/\/+$/, '');

/** Path part of the MCP resource, where the MCP endpoint is mounted (normally /mcp). */
export const mcpPath = (): string => new URL(getAgentConfig().mcpResource).pathname || '/mcp';

/** Path part of the A2A resource, where the A2A endpoint is mounted (normally /a2a). */
export const a2aPath = (): string => new URL(getAgentConfig().a2aResource).pathname || '/a2a';

export const a2aProtectedResourceMetadataPath = (): string => `/.well-known/oauth-protected-resource${a2aPath()}`;

export const a2aProtectedResourceMetadataUrl = (): string =>
  `${new URL(getAgentConfig().a2aResource).origin}${a2aProtectedResourceMetadataPath()}`;

/** Path of the RFC 9728 metadata document for the MCP resource. */
export const mcpProtectedResourceMetadataPath = (): string => `/.well-known/oauth-protected-resource${mcpPath()}`;

export const mcpProtectedResourceMetadataUrl = (): string =>
  `${new URL(getAgentConfig().mcpResource).origin}${mcpProtectedResourceMetadataPath()}`;
