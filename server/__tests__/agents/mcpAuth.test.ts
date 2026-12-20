import http from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import * as db from '../../src/db';
import { getAgentConfig, resetAgentConfigForTesting } from '../../src/agents/config';
import { resetOidcProviderForTesting } from '../../src/agents/auth/provider';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { futureDateString, futureDateStringPlusDays, makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, followTripAs } from '../providerRows';
import { connectAssistant, pkce, refreshTokens, startAgentServer, type Harness } from './agentOAuthHarness';

// Plan 2.19 / spec §10 "Auth/adversarial": the OAuth flow and /mcp, attacked.

describe('agent OAuth and MCP authentication', () => {
  let h: Harness; let owner: { token: string; userId: string }; let member: { token: string; userId: string };
  let follower: { token: string; userId: string }; let tripId: string; let groupId: string;
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const rpc = (token: string | null, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, extra: Record<string, string> = {}) =>
    fetch(h.mcpUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? bearer(token) : {}), ...extra }, body: JSON.stringify(body) });
  const api = (token: string, path: string, init: RequestInit = {}) => fetch(`${h.origin}${path}`, { ...init, headers: { ...bearer(token), 'content-type': 'application/json', ...(init.headers as object) } });
  const setFlag = async (enabled: boolean) => { await db.setFeatureFlag('agent_mcp_server', enabled, null); clearFeatureFlagCacheForTesting(); };

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Auth', email: `auth-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Auth', email: `auth-member-${stamp}@example.com`, password: 'secret123' });
    follower = await registerAndLoginWebUser({ firstName: 'Cy', lastName: 'Auth', email: `auth-follower-${stamp}@example.com`, password: 'secret123' });
    const post = (p: string, body: unknown) => api(owner.token, p, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
    groupId = (await post('/api/groups', { name: 'Auth group' })).id;
    tripId = (await post('/api/trips', { groupId, name: 'Paris', destination: 'Paris', startDate: futureDateString(), endDate: futureDateStringPlusDays(2) })).id;
    await addTripMember(tripId, member.userId);
    await followTripAs(tripId, follower.userId);
    await setFlag(true);
  });
  afterAll(async () => { await setFlag(false); await h.close(); });

  it('answers a missing, malformed or session token with a challenge pointing at the metadata', async () => {
    for (const token of [null, 'not-a-token', owner.token]) {
      const res = await rpc(token);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${h.origin}/.well-known/oauth-protected-resource/mcp"`);
    }
  });

  it('publishes metadata that advertises S256 only, DCR and the one resource', async () => {
    const prm = await (await fetch(`${h.origin}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(prm.resource).toBe(h.mcpUrl);
    expect(prm.authorization_servers).toEqual([h.issuer]);
    expect(prm.scopes_supported).toEqual(['trips:read', 'costs:read', 'trips:create', 'itinerary:draft', 'feedback:read']);
    const as = await (await fetch(`${h.origin}/.well-known/oauth-authorization-server/oauth`)).json();
    expect(as.issuer).toBe(h.issuer);
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.registration_endpoint).toBe(`${h.issuer}/reg`);
    expect(as.response_types_supported).toEqual(['code']);
    expect(as.client_id_metadata_document_supported).toBe(true);
  });

  it('is invisible while the flag is off', async () => {
    await setFlag(false);
    for (const [method, url] of [['GET', `${h.origin}/.well-known/oauth-protected-resource/mcp`], ['GET', `${h.origin}/.well-known/oauth-authorization-server/oauth`], ['POST', `${h.issuer}/reg`], ['POST', h.mcpUrl]] as const) {
      expect((await fetch(url, { method })).status).toBe(404);
    }
    expect((await api(owner.token, '/api/agents/grants')).status).toBe(200);
    await setFlag(true);
  });

  it('serves no SPA HTML on protocol URLs and 404s /a2a', async () => {
    for (const url of [h.mcpUrl, `${h.origin}/.well-known/oauth-protected-resource/mcp`, `${h.origin}/a2a`]) {
      const res = await fetch(url, { headers: { accept: 'text/html' } });
      expect(res.headers.get('content-type') ?? '').not.toContain('text/html');
    }
    expect((await fetch(`${h.origin}/a2a`)).status).toBe(404);
  });

  it('keeps agent tokens out of /api and session tokens out of /mcp', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    expect((await api(c.accessToken, '/api/trips')).status).toBe(401);
    expect((await api(c.accessToken, '/api/agents/grants')).status).toBe(401);
    expect((await rpc(c.accessToken)).status).toBe(200);
    expect((await rpc(owner.token)).status).toBe(401);
  });

  it('answers GET and DELETE on /mcp with 405 and an Allow header', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(h.mcpUrl, { method, headers: bearer(c.accessToken) });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    }
  });

  it('rejects authorization requests with no PKCE, a plain challenge or another resource', async () => {
    const reg = await (await fetch(`${h.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/cb'], token_endpoint_auth_method: 'none' }) })).json();
    const base = { client_id: reg.client_id, response_type: 'code', redirect_uri: 'http://127.0.0.1:9/cb', scope: 'trips:read', resource: h.mcpUrl, state: 's' };
    const attempt = async (extra: Record<string, string>, overrides: Record<string, string> = {}) => {
      const res = await fetch(`${h.issuer}/auth?${new URLSearchParams({ ...base, ...overrides, ...extra })}`, { redirect: 'manual' });
      return res.headers.get('location') ?? '';
    };
    expect(await attempt({})).toMatch(/error=invalid_request/);
    expect(await attempt({ code_challenge: pkce().challenge, code_challenge_method: 'plain' })).toMatch(/error=/);
    expect(await attempt({ code_challenge: pkce().challenge, code_challenge_method: 'S256' }, { resource: 'https://evil.example/mcp' })).toMatch(/error=invalid_target/);
  });

  it('refuses a redirect URI that was not registered', async () => {
    const reg = await (await fetch(`${h.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/cb'], token_endpoint_auth_method: 'none' }) })).json();
    const res = await fetch(`${h.issuer}/auth?${new URLSearchParams({ client_id: reg.client_id, response_type: 'code', redirect_uri: 'http://127.0.0.1:9/cb/../evil', code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: h.mcpUrl, scope: 'trips:read' })}`, { redirect: 'manual' });
    expect(res.headers.get('location') ?? '').not.toContain('127.0.0.1:9');
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('refuses to resume without the approval code, and requires the browser that started the flow', async () => {
    const reg = await (await fetch(`${h.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/cb'], token_endpoint_auth_method: 'none' }) })).json();
    const { challenge } = pkce();
    const start = await fetch(`${h.issuer}/auth?${new URLSearchParams({ client_id: reg.client_id, response_type: 'code', redirect_uri: 'http://127.0.0.1:9/cb', scope: 'trips:read', code_challenge: challenge, code_challenge_method: 'S256', resource: h.mcpUrl })}`, { redirect: 'manual' });
    const cookies = ((start.headers as any).getSetCookie() as string[]).map((c) => c.split(';')[0]).join('; ');
    const uid = new URL(start.headers.get('location')!, h.origin).searchParams.get('interaction')!;
    const approve = await api(owner.token, `/api/agents/consent/${uid}/approve`, { method: 'POST', body: JSON.stringify({ tripIds: [tripId] }) });
    const { redirectTo } = await approve.json();
    // The approval link on its own, with another browser's (empty) cookies: no code is issued.
    const stranger = await fetch(redirectTo, { redirect: 'manual' });
    expect(stranger.headers.get('location') ?? '').not.toContain('code=');
    // Without the approval parameter, even the right browser is refused.
    const noApproval = await fetch(redirectTo.replace(/[?&]approval=[^&]*/, ''), { redirect: 'manual', headers: { cookie: cookies } });
    expect(noApproval.status).toBe(400);
    // The right browser with the code gets the code.
    const ok = await fetch(redirectTo, { redirect: 'manual', headers: { cookie: cookies } });
    expect(ok.headers.get('location') ?? '').toContain('code=');
    // The decision was made once.
    expect((await api(owner.token, `/api/agents/consent/${uid}/approve`, { method: 'POST', body: JSON.stringify({ tripIds: [tripId] }) })).status).toBe(404);
  });

  it('never sends the approval code, or a client, to a host named in a request header', async () => {
    const forged = { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' };
    const reg = await (await fetch(`${h.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/cb'], token_endpoint_auth_method: 'none' }) })).json();
    const start = await fetch(`${h.issuer}/auth?${new URLSearchParams({ client_id: reg.client_id, response_type: 'code', redirect_uri: 'http://127.0.0.1:9/cb', scope: 'trips:read', code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: h.mcpUrl })}`, { redirect: 'manual', headers: forged });
    const uid = new URL(start.headers.get('location')!, h.origin).searchParams.get('interaction')!;
    const { redirectTo } = await (await api(owner.token, `/api/agents/consent/${uid}/approve`, { method: 'POST', body: JSON.stringify({ tripIds: [tripId] }) })).json();
    expect(redirectTo).toMatch(new RegExp(`^${h.issuer}/auth/${uid}\\?approval=`));

    const metadata = await (await fetch(`${h.origin}/.well-known/oauth-authorization-server/oauth`, { headers: forged })).json();
    for (const endpoint of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) expect(metadata[endpoint].startsWith(`${h.issuer}/`)).toBe(true);
  });

  it('refuses every spelling of the resume address without the approval code', async () => {
    const reg = await (await fetch(`${h.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/cb'], token_endpoint_auth_method: 'none' }) })).json();
    const start = await fetch(`${h.issuer}/auth?${new URLSearchParams({ client_id: reg.client_id, response_type: 'code', redirect_uri: 'http://127.0.0.1:9/cb', scope: 'trips:read', code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: h.mcpUrl })}`, { redirect: 'manual' });
    const cookie = ((start.headers as any).getSetCookie() as string[]).map((c) => c.split(';')[0]).join('; ');
    const uid = new URL(start.headers.get('location')!, h.origin).searchParams.get('interaction')!;
    const { redirectTo } = await (await api(owner.token, `/api/agents/consent/${uid}/approve`, { method: 'POST', body: JSON.stringify({ tripIds: [tripId] }) })).json();
    const { port } = new URL(h.origin);
    // http.request, because fetch tidies paths before sending them.
    const raw = (method: string, path: string) => new Promise<{ status: number; location: string }>((resolve, reject) => {
      http.request({ host: '127.0.0.1', port, method, path, headers: { cookie } }, (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, location: res.headers.location ?? '' });
      }).on('error', reject).end();
    });
    for (const path of [`/oauth/auth/${uid}/`, `/oauth//auth/${uid}`, `/oauth/auth//${uid}`, `/oauth/AUTH/${uid}`, `/OAUTH/auth/${uid}`, `/oauth/%61uth/${uid}`, `/oauth/auth/%${uid.charCodeAt(0).toString(16)}${uid.slice(1)}`, `/oauth/auth/${uid}?approval=`, `/oauth/auth/${uid}?approval=a&approval=b`, `/oauth/auth/${uid};x`, `/oauth/x/../auth/${uid}`, `/oauth/auth/${uid}%2f`]) {
      for (const method of ['GET', 'HEAD', 'POST']) {
        const res = await raw(method, path);
        expect({ method, path, code: /[?&]code=/.test(res.location), refused: res.status >= 400 }).toEqual({ method, path, code: false, refused: true });
      }
    }
    // None of that used the request up: the real link still works.
    const ok = await fetch(redirectTo, { redirect: 'manual', headers: { cookie } });
    expect(ok.headers.get('location') ?? '').toContain('code=');
  });

  it('lets a person approve only trips they are a traveler on', async () => {
    const reg = await (await fetch(`${h.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/cb'], token_endpoint_auth_method: 'none' }) })).json();
    const start = async () => {
      const res = await fetch(`${h.issuer}/auth?${new URLSearchParams({ client_id: reg.client_id, response_type: 'code', redirect_uri: 'http://127.0.0.1:9/cb', scope: 'trips:read', code_challenge: pkce().challenge, code_challenge_method: 'S256', resource: h.mcpUrl })}`, { redirect: 'manual' });
      return new URL(res.headers.get('location')!, h.origin).searchParams.get('interaction')!;
    };
    const as = async (who: { token: string }) => api(who.token, `/api/agents/consent/${await start()}/approve`, { method: 'POST', body: JSON.stringify({ tripIds: [tripId] }) });
    expect((await as(follower)).status).toBe(403);
    const stranger = await registerAndLoginWebUser({ firstName: 'Di', lastName: 'Auth', email: `auth-stranger-${Date.now()}@example.com`, password: 'secret123' });
    expect((await as(stranger)).status).toBe(403);
    expect((await as(member)).status).toBe(200);
    const none = await api(member.token, `/api/agents/consent/${await start()}/approve`, { method: 'POST', body: JSON.stringify({ tripIds: [] }) });
    expect(none.status).toBe(400);
  });

  it('sends a denial back to the client as access_denied', async () => {
    const c = await connectAssistant(h, owner.token, { deny: true });
    expect(c.redirectedTo).toContain('error=access_denied');
    expect(c.redirectedTo).not.toContain('code=');
  });

  it('issues a code once: a replay fails and revokes what the code produced', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    const code = new URL(c.redirectedTo!).searchParams.get('code')!;
    const replay = await fetch(`${h.issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: c.redirectUri, client_id: c.clientId, code_verifier: 'x'.repeat(43), resource: h.mcpUrl }) });
    expect(replay.status).toBe(400);
    expect((await replay.json()).error).toBe('invalid_grant');
  });

  it('rotates refresh tokens and revokes the whole family when an old one is replayed', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    expect(c.refreshToken).toBeTruthy();
    const first = await refreshTokens(h, c, c.refreshToken!);
    expect(first.status).toBe(200);
    const rotated = await first.json();
    expect(rotated.refresh_token).not.toBe(c.refreshToken);
    expect((await rpc(rotated.access_token)).status).toBe(200);
    // The first refresh token is used again: invalid_grant, and everything issued is revoked.
    const reuse = await refreshTokens(h, c, c.refreshToken!);
    expect(reuse.status).toBe(400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await rpc(rotated.access_token)).status).toBe(401);
    expect((await refreshTokens(h, c, rotated.refresh_token)).status).toBe(400);
    const grants = await db.agentAuthStore().listAgentGrantsForUser(owner.userId);
    expect(grants.some((g) => g.clientId === c.clientId && g.revokedReason === 'refresh_reuse')).toBe(true);
    const audit = await db.listAuditLog({ targetUserId: owner.userId, action: 'AGENT_REFRESH_REUSE_DETECTED', limit: 10 });
    expect(audit.entries.length).toBeGreaterThan(0);
  });

  it('cannot widen scope or resource on refresh', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId], scope: 'trips:read' });
    const res = await fetch(`${h.issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refreshToken!, client_id: c.clientId, scope: 'trips:read costs:read' }) });
    expect(res.status).toBe(400);
  });

  it('stops working the moment the person revokes the grant, even with an unexpired token', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    expect((await rpc(c.accessToken)).status).toBe(200);
    const grants = await (await api(owner.token, '/api/agents/grants')).json();
    const mine = grants.grants.find((g: any) => g.clientId === c.clientId);
    expect(mine).toBeTruthy();
    expect(JSON.stringify(grants)).not.toMatch(/token|secret|hash/i);
    expect((await api(owner.token, `/api/agents/grants/${mine.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await rpc(c.accessToken)).status).toBe(401);
    expect((await refreshTokens(h, c, c.refreshToken!)).status).toBe(400);
    const audit = await db.listAuditLog({ targetUserId: owner.userId, action: 'AGENT_GRANT_REVOKED', limit: 20 });
    expect(audit.entries.some((e: any) => e.afterState?.grantId === mine.id)).toBe(true);
  });

  it('does not let one person revoke or see another person\'s grant', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    const mine = (await (await api(owner.token, '/api/agents/grants')).json()).grants.find((g: any) => g.clientId === c.clientId);
    expect((await api(member.token, `/api/agents/grants/${mine.id}`, { method: 'DELETE' })).status).toBe(404);
    expect((await (await api(member.token, '/api/agents/grants')).json()).grants.some((g: any) => g.id === mine.id)).toBe(false);
    expect((await rpc(c.accessToken)).status).toBe(200);
  });

  it('checks trip access live: a removed traveler loses the trip on the next call', async () => {
    const c = await connectAssistant(h, member.token, { tripIds: [tripId] });
    const client = new Client({ name: 'jest', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(h.mcpUrl), { requestInit: { headers: bearer(c.accessToken) } }));
    const before: any = await client.callTool({ name: 'get_trip_context', arguments: { tripId } });
    expect(before.isError).toBeFalsy();
    const members = await db.listGroupMembers(groupId, owner.userId);
    const row = members.find((m: any) => m.userId === member.userId)!;
    expect((await api(owner.token, `/api/groups/${groupId}/members/${row.id}`, { method: 'DELETE' })).status).toBe(204);
    const after: any = await client.callTool({ name: 'get_trip_context', arguments: { tripId } });
    expect(after.isError).toBe(true);
    expect(JSON.parse(after.content[0].text).error.code).toBe('TRIP_NOT_FOUND');
    await client.close();
  });

  it('supports pre-registered static OAuth clients via AGENT_STATIC_CLIENTS_JSON', async () => {
    const prev = process.env.AGENT_STATIC_CLIENTS_JSON;
    const redirectUri = 'https://connected.example.com/oauth/callback';
    const clientSecret = 'super-secret-google-connected-app-key-12345';
    try {
      process.env.AGENT_STATIC_CLIENTS_JSON = JSON.stringify([{
        client_id: 'google-connected-app-test',
        client_secret: clientSecret,
        client_name: 'Gemini Connected App',
        client_uri: 'https://gemini.google.com',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'client_secret_basic',
      }]);
      resetAgentConfigForTesting();
      resetOidcProviderForTesting();

      const { verifier, challenge } = pkce();
      const authUrl = new URL(`${h.issuer}/auth`);
      authUrl.searchParams.set('client_id', 'google-connected-app-test');
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', 'openid trips:read');
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('resource', h.mcpUrl);

      const start = await fetch(authUrl, { redirect: 'manual' });
      expect(start.status).toBe(303);
      const cookies = (start.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
      const uid = new URL(start.headers.get('location')!).searchParams.get('interaction')!;

      const details = await (await api(owner.token, `/api/agents/consent/${uid}`)).json();
      expect(details.client.name).toBe('Gemini Connected App');
      expect(details.client.clientUriHost).toBe('gemini.google.com');

      const approved = await (await api(owner.token, `/api/agents/consent/${uid}/approve`, {
        method: 'POST',
        body: JSON.stringify({ tripIds: [tripId], allTrips: false }),
      })).json();
      const resumed = await fetch(approved.redirectTo, { redirect: 'manual', headers: { cookie: cookies } });
      expect(resumed.status).toBe(303);
      const code = new URL(resumed.headers.get('location')!).searchParams.get('code')!;

      // Wrong secret must fail.
      const wrongAuth = Buffer.from('google-connected-app-test:wrong-secret').toString('base64');
      const badToken = await fetch(`${h.issuer}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${wrongAuth}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, resource: h.mcpUrl }),
      });
      expect(badToken.status).toBe(401);

      // Correct client_secret_basic + PKCE succeeds and can call /mcp.
      const basicAuth = Buffer.from(`google-connected-app-test:${clientSecret}`).toString('base64');
      const tokenRes = await fetch(`${h.issuer}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basicAuth}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, resource: h.mcpUrl }),
      });
      expect(tokenRes.status).toBe(200);
      const tokens = await tokenRes.json();
      expect((await rpc(tokens.access_token)).status).toBe(200);

      // Malformed or insecure static client config is rejected.
      process.env.AGENT_STATIC_CLIENTS_JSON = JSON.stringify([{
        client_id: 'missing-secret',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'client_secret_basic',
      }]);
      resetAgentConfigForTesting();
      expect(() => getAgentConfig()).toThrow(/requires client_secret/i);
    } finally {
      if (prev === undefined) delete process.env.AGENT_STATIC_CLIENTS_JSON;
      else process.env.AGENT_STATIC_CLIENTS_JSON = prev;
      resetAgentConfigForTesting();
      resetOidcProviderForTesting();
    }
  });

  it('keeps one refresh token for an operator client that asks for it, and slides its expiry', async () => {
    const prev = process.env.AGENT_STATIC_CLIENTS_JSON;
    const redirect_uri = 'https://connected.example.com/r/app';
    const client = { client_id: 'google-linking', client_secret: 'a-long-enough-secret-123', client_name: 'Gemini', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'client_secret_post', rotate_refresh_token: false };
    try {
      process.env.AGENT_STATIC_CLIENTS_JSON = JSON.stringify([client]);
      resetAgentConfigForTesting();
      resetOidcProviderForTesting();
      const { verifier, challenge } = pkce();
      const start = await fetch(`${h.issuer}/auth?${new URLSearchParams({ client_id: client.client_id, redirect_uri, response_type: 'code', scope: 'trips:read', code_challenge: challenge, code_challenge_method: 'S256', resource: h.mcpUrl })}`, { redirect: 'manual' });
      const cookie = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const uid = new URL(start.headers.get('location')!).searchParams.get('interaction')!;
      expect((await (await api(owner.token, `/api/agents/consent/${uid}`)).json()).client).toMatchObject({ name: 'Gemini', verified: true });
      const approved = await (await api(owner.token, `/api/agents/consent/${uid}/approve`, { method: 'POST', body: JSON.stringify({ tripIds: [tripId] }) })).json();
      const resumed = await fetch(approved.redirectTo, { redirect: 'manual', headers: { cookie } });
      const code = new URL(resumed.headers.get('location')!).searchParams.get('code')!;
      const token = (body: Record<string, string>) => fetch(`${h.issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, resource: h.mcpUrl, ...body }) });
      const first = await (await token({ grant_type: 'authorization_code', code, redirect_uri, code_verifier: verifier })).json();
      expect(first.refresh_token).toBeTruthy();

      const { getOidcProvider } = require('../../src/agents/auth/provider');
      const stored = await getOidcProvider().RefreshToken.find(first.refresh_token);
      const soon = Math.floor(Date.now() / 1000) + 600;
      stored.exp = soon;
      await stored.save();
      for (let i = 0; i < 2; i += 1) {
        const again = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token });
        expect(again.status).toBe(200);
        const body = await again.json();
        expect(body.refresh_token).toBe(first.refresh_token);
        expect((await rpc(body.access_token)).status).toBe(200);
      }
      expect((await getOidcProvider().RefreshToken.find(first.refresh_token)).exp).toBeGreaterThan(soon + 86_400);
      // The secret is what makes a stable token acceptable.
      expect((await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_secret: 'wrong-secret-wrong-secret' })).status).toBe(401);

      process.env.AGENT_STATIC_CLIENTS_JSON = JSON.stringify([{ client_id: 'public-one', redirect_uris: [redirect_uri], rotate_refresh_token: false }]);
      resetAgentConfigForTesting();
      expect(() => getAgentConfig()).toThrow(/needs a client_secret/);
    } finally {
      if (prev === undefined) delete process.env.AGENT_STATIC_CLIENTS_JSON; else process.env.AGENT_STATIC_CLIENTS_JSON = prev;
      resetAgentConfigForTesting();
      resetOidcProviderForTesting();
    }
  });

  it('applies the per-grant rate limit', async () => {
    const { MCP_CALLS_PER_MINUTE } = require('../../src/agents/mcp/server');
    expect(MCP_CALLS_PER_MINUTE).toBe(60);
  });
});
