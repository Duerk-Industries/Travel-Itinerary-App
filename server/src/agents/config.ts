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

export interface AgentConfig {
  /** OAuth issuer including its path, e.g. https://api.wander-bunnies.com/oauth (no trailing slash). */
  issuer: string;
  /** The one resource MCP tokens are bound to, e.g. https://wander-bunnies.com/mcp. */
  mcpResource: string;
  /** The resource A2A tokens will be bound to (Phase 5). */
  a2aResource: string;
  /** Browser origins allowed to call /mcp with CORS. Empty means no browser origin. */
  mcpAllowedOrigins: string[];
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
  cached = {
    issuer: stripTrailingSlash(issuerUrl.href),
    mcpResource: stripTrailingSlash(mcpUrl.href),
    a2aResource: stripTrailingSlash(a2aUrl.href),
    mcpAllowedOrigins: [...new Set(origins)],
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
