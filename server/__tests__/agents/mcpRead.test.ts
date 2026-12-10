import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { futureDateString, futureDateStringPlusDays, makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';

// Plan 2.19: the pinned SDK client against the real /mcp, over the real OAuth flow.

describe('MCP read tools over OAuth', () => {
  let h: Harness; let owner: { token: string; userId: string }; let tripId: string; let otherTripId: string;

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Mcp', email: `mcp-owner-${stamp}@example.com`, password: 'secret123' });
    const post = (p: string, body: unknown) => fetch(`${h.origin}${p}`, { method: 'POST', headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const group = await post('/api/groups', { name: 'Mcp group' });
    tripId = (await post('/api/trips', { groupId: group.id, name: 'Paris', destination: 'Paris', startDate: futureDateString(), endDate: futureDateStringPlusDays(2) })).id;
    otherTripId = (await post('/api/trips', { groupId: group.id, name: 'Rome', destination: 'Rome', startDate: futureDateString(), endDate: futureDateStringPlusDays(2) })).id;
    await db.setFeatureFlag('agent_mcp_server', true, null);
    clearFeatureFlagCacheForTesting();
  });
  afterAll(async () => { await h.close(); });

  const clientFor = async (accessToken: string) => {
    const client = new Client({ name: 'jest', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(h.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
    return client;
  };

  it('lists the read tools and returns only the trips in the grant', async () => {
    const connected = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    const client = await clientFor(connected.accessToken);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(['get_itinerary', 'get_trip_context', 'list_trips', 'search_attractions']);
    const result: any = await client.callTool({ name: 'list_trips', arguments: {} });
    const trips = JSON.parse(result.content[0].text).trips;
    expect(trips.map((t: any) => t.id)).toEqual([tripId]);
    const denied: any = await client.callTool({ name: 'get_trip_context', arguments: { tripId: otherTripId } });
    expect(denied.isError).toBe(true);
    expect(JSON.parse(denied.content[0].text).error.code).toBe('TRIP_NOT_FOUND');
    const context: any = await client.callTool({ name: 'get_trip_context', arguments: { tripId } });
    const body = JSON.parse(context.content[0].text);
    expect(body.schema).toBe('wb-trip-context/v1');
    expect(body.costs).toBeUndefined();
    await client.close();
  });
});
