import fs from 'fs';
import path from 'path';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient, toolNames } from './agentToolHarness';

// What the Claude, ChatGPT and Google app directories check, and what keeps the listing honest.

const ALL_SCOPES = 'trips:read costs:read trips:create itinerary:draft feedback:read itinerary:apply share:manage';

describe('directory readiness', () => {
  let h: Harness; let user: { token: string; userId: string };
  const account = { firstName: 'Rae', lastName: 'Viewer', email: `reviewer-${Date.now()}@example.com`, password: 'secret123' };
  const setFlag = async (name: string, on: boolean) => { await db.setFeatureFlag(name, on, null); clearFeatureFlagCacheForTesting(); };
  const withEnv = async (values: Record<string, string>, run: () => Promise<void> | void) => {
    const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
    Object.assign(process.env, values);
    try { await run(); } finally {
      for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  };

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    user = await registerAndLoginWebUser(account);
    await setFlag('agent_mcp_server', true);
    await setFlag('itinerary_drafts', true);
    await setFlag('agent_direct_apply', false);
    await setFlag('agent_share_requests', false);
  });
  afterAll(async () => { await h.close(); });

  it('serves the domain proofs exactly, even while assistants are off, and 404s when unset', async () => {
    const openai = `${h.origin}/.well-known/openai-apps-challenge`;
    const google = `${h.origin}/.well-known/google-connected-apps`;
    expect((await fetch(openai)).status).toBe(404);
    expect((await fetch(google)).status).toBe(404);
    await setFlag('agent_mcp_server', false);
    try {
      await withEnv({ OPENAI_APPS_CHALLENGE_TOKEN: 'tok-123', GOOGLE_CONNECTED_APPS_VERIFICATION_JSON: '{"token":"g-1"}' }, async () => {
        const a = await fetch(openai, { redirect: 'manual' });
        expect([a.status, a.headers.get('content-type'), await a.text()]).toEqual([200, expect.stringContaining('text/plain'), 'tok-123']);
        const b = await fetch(google, { redirect: 'manual' });
        expect([b.status, await b.json()]).toEqual([200, { token: 'g-1' }]);
      });
    } finally { await setFlag('agent_mcp_server', true); }
  });

  it('routes the domain proofs to the server in Hosting, ahead of the web app', () => {
    const { rewrites } = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../firebase.json'), 'utf8')).hosting;
    const sources = rewrites.map((rule: { source: string }) => rule.source);
    for (const source of ['/.well-known/openai-apps-challenge', '/.well-known/google-connected-apps']) {
      expect(sources).toContain(source);
      expect(sources.indexOf(source)).toBeLessThan(sources.indexOf('**'));
      // The deploy scripts write their own Hosting config, so the rule must be there too.
      for (const script of ['deploy-common.sh', 'deploy-common.ps1']) {
        expect(fs.readFileSync(path.join(__dirname, '../../../scripts/lib', script), 'utf8')).toContain(`'${source}'`);
      }
    }
  });

  it('sends the same security headers from the deploy scripts as from firebase.json', () => {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../firebase.json'), 'utf8'));
    const wanted = ['/sw.js', '/oauth/**', 'X-Content-Type-Options', 'nosniff', 'strict-origin-when-cross-origin', 'no-referrer', 'no-store, max-age=0', "object-src 'none'", 'upgrade-insecure-requests'];
    for (const text of wanted) expect(JSON.stringify(config.hosting.headers)).toContain(text);
    for (const script of ['deploy-common.sh', 'deploy-common.ps1']) {
      const source = fs.readFileSync(path.join(__dirname, '../../../scripts/lib', script), 'utf8');
      for (const text of wanted) expect(source).toContain(text);
    }
  });

  it('labels every tool, and marks the ones that replace or cannot undo something', async () => {
    await setFlag('agent_direct_apply', true);
    await setFlag('agent_share_requests', true);
    const connected = await connectAssistant(h, user.token, { scope: ALL_SCOPES, allTrips: true });
    const client = await mcpClient(h, connected.accessToken);
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.title ?? tool.annotations?.title).toBeTruthy();
      expect(tool.name.length).toBeLessThanOrEqual(64);
      for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint'] as const) expect(typeof tool.annotations?.[hint]).toBe('boolean');
      expect(tool.annotations?.readOnlyHint && tool.annotations?.destructiveHint).toBe(false);
      expect(`${tool.description} ${JSON.stringify(tool.inputSchema)}`).not.toMatch(/gmail|from google maps|accountId/i);
    }
    expect(tools.filter((tool) => tool.annotations?.destructiveHint).map((tool) => tool.name).sort())
      .toEqual(['apply_draft', 'propose_itinerary', 'propose_trip_changes', 'revise_itinerary']);

    // Switching sharing off stops a connection that already has the permission.
    await setFlag('agent_share_requests', false);
    await setFlag('agent_direct_apply', false);
    const refused = await callTool(client, 'share_itinerary', { tripId: 'any', mode: 'follow_link' });
    expect(refused).toMatchObject({ isError: true, body: { error: { code: 'FEATURE_OFF' } } });
    await client.close();
  });

  it('does not grant a permission whose feature is off, and still finishes connecting', async () => {
    const connected = await connectAssistant(h, user.token, { scope: ALL_SCOPES, allTrips: true });
    expect(connected.tokenResponse.scope).not.toMatch(/itinerary:apply|share:manage/);
    const client = await mcpClient(h, connected.accessToken);
    const names = await toolNames(client);
    expect(names).toContain('propose_itinerary');
    expect(names).not.toContain('apply_draft');
    expect(names).not.toContain('share_itinerary');
    await client.close();
  });

  it('vouches for a client only by where it is served and where it returns, never by its name', () => {
    const { verifiedClientName } = require('../../src/agents/auth/knownClients');
    const back = 'https://claude.ai/api/mcp/auth_callback';
    expect(verifiedClientName('https://claude.ai/oauth/client.json', back)).toBe('Claude');
    expect(verifiedClientName('https://chatgpt.com/oauth/client.json', 'https://chatgpt.com/connector_platform_oauth_redirect')).toBe('ChatGPT');
    for (const [id, redirect] of [
      ['random-registered-id', back],
      ['https://evil.example/claude.ai/client.json', back],
      ['https://claude.ai.evil.example/client.json', back],
      ['https://files.claude.ai/client.json', back],
      ['http://claude.ai/client.json', back],
      ['https://claude.ai/oauth/client.json', 'https://evil.example/cb'],
      ['https://claude.ai/oauth/client.json', 'http://127.0.0.1:9/cb'],
      ['https://claude.ai/oauth/client.json', 'https://chatgpt.com/cb'],
    ]) expect(verifiedClientName(id, redirect)).toBeNull();
  });

  it('reads the caller behind a load balancer only when told to', async () => {
    const { callerIp } = require('../../src/agents/mount');
    const req = { ip: '203.0.113.9', headers: { 'x-forwarded-for': 'spoofed, 198.51.100.7, 203.0.113.9' }, socket: {} };
    expect(callerIp(req)).toBe('203.0.113.9');
    await withEnv({ AGENT_PROXY_HOPS: '2' }, () => { expect(callerIp(req)).toBe('198.51.100.7'); });
  });

  it('switches an assistant to its listing only for the vendor\'s own https page', async () => {
    const { listAssistants } = require('../../src/agents/assistants');
    const byId = (id: string) => listAssistants().find((item: { id: string }) => item.id === id);
    expect(byId('claude').listingUrl).toBeNull();
    await withEnv({ ASSISTANT_LISTING_URLS_JSON: JSON.stringify({ claude: 'https://claude.ai/directory/wb', chatgpt: 'https://evil.example/x' }) }, () => {
      expect(byId('claude')).toMatchObject({ listingUrl: 'https://claude.ai/directory/wb', note: null });
      expect(byId('chatgpt').listingUrl).toBeNull();
    });
    await withEnv({ ASSISTANT_LISTING_URLS_JSON: 'not json' }, () => { expect(byId('claude').listingUrl).toBeNull(); });
  });

  it('drops a mailbox id instead of storing or refusing it', () => {
    const { sourceEvidenceSchema } = require('../../src/agents/core/itinerarySchema');
    expect(sourceEvidenceSchema.parse({ kind: 'email', messageId: 'm1', accountId: 'box' })).toEqual({ kind: 'email', messageId: 'm1' });
    expect(sourceEvidenceSchema.safeParse({ kind: 'email', other: 1 }).success).toBe(false);
  });

  it('fills a reviewer account through the public API, once', async () => {
    const { seedReviewerTrip } = require('../../../scripts/seed-reviewer-trip');
    const first = await seedReviewerTrip(h.origin, account.email, account.password);
    expect(first.created).toBe(true);
    expect(await db.listActivities(user.userId, first.tripId)).toHaveLength(3);
    expect(await seedReviewerTrip(h.origin, account.email, account.password)).toEqual({ tripId: first.tripId, created: false });
  });
});
