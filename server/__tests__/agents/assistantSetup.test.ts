import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { startAgentServer, type Harness } from './agentOAuthHarness';

// The setup help behind "Ask your assistant" and the profile setting: /api/agents/assistants.

describe('assistant setup', () => {
  let h: Harness; let a: { token: string; userId: string }; let b: { token: string; userId: string };
  const api = (token: string, p: string, init: RequestInit = {}) =>
    fetch(`${h.origin}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
  const setFlag = async (on: boolean) => { await db.setFeatureFlag('agent_mcp_server', on, null); clearFeatureFlagCacheForTesting(); };

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    a = await registerAndLoginWebUser({ firstName: 'Ana', lastName: 'Setup', email: `setup-a-${stamp}@example.com`, password: 'secret123' });
    b = await registerAndLoginWebUser({ firstName: 'Bo', lastName: 'Setup', email: `setup-b-${stamp}@example.com`, password: 'secret123' });
    await setFlag(true);
  });
  afterAll(async () => { await h.close(); });

  it('lists the assistants with the connector address and no choice yet', async () => {
    const res = await api(a.token, '/api/agents/assistants');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connectorUrl).toBe(h.mcpUrl);
    expect(body.preferred).toBeNull();
    expect(body.assistants.map((x: any) => x.id)).toEqual(['claude', 'chatgpt', 'gemini', 'other']);
    for (const assistant of body.assistants) {
      expect(assistant.steps.length).toBeGreaterThan(0);
      expect(assistant.openUrl === '' || assistant.openUrl.startsWith('https://')).toBe(true);
    }
  });

  it('saves the choice per person, lets them clear it, and refuses an unknown assistant', async () => {
    expect((await api(a.token, '/api/agents/assistants/preferred', { method: 'PUT', body: JSON.stringify({ assistantId: 'claude' }) })).status).toBe(200);
    expect((await (await api(a.token, '/api/agents/assistants')).json()).preferred).toBe('claude');
    expect((await (await api(b.token, '/api/agents/assistants')).json()).preferred).toBeNull();

    expect((await api(a.token, '/api/agents/assistants/preferred', { method: 'PUT', body: JSON.stringify({ assistantId: 'skynet' }) })).status).toBe(400);
    expect((await api(a.token, '/api/agents/assistants/preferred', { method: 'PUT', body: JSON.stringify({ assistantId: 'claude', extra: 1 }) })).status).toBe(400);
    expect((await (await api(a.token, '/api/agents/assistants')).json()).preferred).toBe('claude');

    expect((await api(a.token, '/api/agents/assistants/preferred', { method: 'PUT', body: JSON.stringify({ assistantId: null }) })).status).toBe(200);
    expect((await (await api(a.token, '/api/agents/assistants')).json()).preferred).toBeNull();
  });

  it('does not exist while the feature is off, and needs a signed-in person', async () => {
    expect((await fetch(`${h.origin}/api/agents/assistants`)).status).toBe(401);
    await setFlag(false);
    try {
      expect((await api(a.token, '/api/agents/assistants')).status).toBe(404);
      expect((await api(a.token, '/api/agents/assistants/preferred', { method: 'PUT', body: JSON.stringify({ assistantId: 'claude' }) })).status).toBe(404);
    } finally { await setFlag(true); }
  });
});
