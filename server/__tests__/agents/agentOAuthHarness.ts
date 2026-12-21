// Test harness: a real HTTP listener, the real OAuth flow, and tokens for the MCP endpoint.
import http from 'http';
import { createHash, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';

export const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const probe = http.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

export interface Harness { origin: string; mcpUrl: string; a2aUrl: string; issuer: string; app: any; server: http.Server; close: () => Promise<void> }

/** Sets the environment for a given port, loads the app fresh and starts listening. */
export const startAgentServer = async (): Promise<Harness> => {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  process.env.AGENT_ISSUER_URL = `${origin}/oauth`;
  process.env.MCP_RESOURCE_URL = `${origin}/mcp`;
  process.env.A2A_RESOURCE_URL = `${origin}/a2a`;
  process.env.WEB_URL = origin;
  process.env.BACKEND_URL = origin;
  process.env.NODE_ENV = 'test';
  process.env.MCP_CALLS_PER_MINUTE_LIMIT = process.env.MCP_CALLS_PER_MINUTE_LIMIT ?? '5000';
  const { resetAgentConfigForTesting } = require('../../src/agents/config');
  resetAgentConfigForTesting();
  const { resetOidcProviderForTesting } = require('../../src/agents/auth/provider');
  resetOidcProviderForTesting();
  // One module registry per test file: the app loads after the environment is set, and shares the
  // test's database instance.
  const app = require('../../src/app').app;
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { origin, mcpUrl: `${origin}/mcp`, a2aUrl: `${origin}/a2a`, issuer: `${origin}/oauth`, app, server, close: () => new Promise((resolve) => server.close(() => resolve())) };
};

class Jar {
  private cookies = new Map<string, string>();
  absorb(res: Response) {
    for (const line of (res.headers as any).getSetCookie?.() ?? []) {
      const [pair] = String(line).split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (!value || /expires=Thu, 01 Jan 1970/i.test(line)) this.cookies.delete(name); else this.cookies.set(name, value);
    }
  }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
}

export const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

export interface Connected { clientId: string; accessToken: string; refreshToken?: string; grantId?: string; redirectUri: string; scope: string }

/** Registers a client, runs authorize, consent (as the signed-in person) and the token exchange. */
export const connectAssistant = async (h: Harness, sessionToken: string, options: {
  clientId?: string; scope?: string; tripIds?: string[]; allTrips?: boolean; clientName?: string; deny?: boolean; redirectUri?: string; resource?: string;
} = {}): Promise<Connected & { redirectedTo?: string; tokenResponse?: any }> => {
  const redirectUri = options.redirectUri ?? 'http://127.0.0.1:9/callback';
  const scope = options.scope ?? 'trips:read';
  let clientId = options.clientId;
  if (!clientId) {
    const reg = await fetch(`${h.issuer}/reg`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', client_name: options.clientName ?? 'Test Assistant', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
    });
    if (reg.status !== 201) throw new Error(`register failed ${reg.status} ${await reg.text()}`);
    clientId = (await reg.json()).client_id as string;
  }
  const { verifier, challenge } = pkce();
  const jar = new Jar();
  const authUrl = `${h.issuer}/auth?${new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, scope: `${scope} offline_access`, code_challenge: challenge, code_challenge_method: 'S256', resource: options.resource ?? h.mcpUrl, state: 'st-1' })}`;
  const authRes = await fetch(authUrl, { redirect: 'manual' });
  jar.absorb(authRes);
  const consentLocation = authRes.headers.get('location') ?? '';
  const uid = new URL(consentLocation, h.origin).searchParams.get('interaction');
  if (!uid) throw new Error(`no interaction: ${authRes.status} ${consentLocation} ${await authRes.text()}`);
  const api = (path: string, body?: unknown) => fetch(`${h.origin}/api/agents${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${sessionToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const decision = await api(`/consent/${uid}/${options.deny ? 'deny' : 'approve'}`, { tripIds: options.tripIds ?? [], allTrips: options.allTrips ?? false });
  if (decision.status !== 200) throw new Error(`consent failed ${decision.status} ${await decision.text()}`);
  const { redirectTo } = await decision.json();
  const resume = await fetch(redirectTo, { redirect: 'manual', headers: { cookie: jar.header() } });
  jar.absorb(resume);
  const location = resume.headers.get('location') ?? '';
  if (!location.startsWith(redirectUri)) throw new Error(`resume went to ${resume.status} ${location} ${await resume.text()}`);
  const callback = new URL(location);
  if (options.deny) return { clientId, accessToken: '', redirectUri, scope, redirectedTo: location };
  const code = callback.searchParams.get('code');
  if (!code) throw new Error(`no code in ${location}`);
  const tokens = await fetch(`${h.issuer}/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource: options.resource ?? h.mcpUrl }),
  });
  const tokenResponse = await tokens.json();
  if (tokens.status !== 200) throw new Error(`token failed ${tokens.status} ${JSON.stringify(tokenResponse)}`);
  return { clientId, accessToken: tokenResponse.access_token, refreshToken: tokenResponse.refresh_token, redirectUri, scope, redirectedTo: location, tokenResponse };
};

export const refreshTokens = (h: Harness, c: Connected, refreshToken: string) => fetch(`${h.issuer}/token`, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: c.clientId, resource: h.mcpUrl }),
});
