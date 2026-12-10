import fs from 'fs';
import path from 'path';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { listErasureSteps } from '../../src/services/privacyRightsService';
import { buildUserDataExport } from '../../src/services/userDataExport';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';

// Plan 2.12: what happens to an assistant's access when a person is removed, exports their data or
// deletes their account.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));

describe('agent grant lifecycle', () => {
  let h: Harness; let owner: { token: string; userId: string }; let member: { token: string; userId: string };
  let tripId: string; let groupId: string;
  const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
  const api = (token: string, p: string, init: RequestInit = {}) => fetch(`${h.origin}${p}`, { ...init, headers: { ...bearer(token), ...(init.headers as object) } });
  const mcp = (token: string) => fetch(h.mcpUrl, { method: 'POST', headers: { ...bearer(token), accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Life', email: `life-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Life', email: `life-member-${stamp}@example.com`, password: 'secret123' });
    groupId = (await (await api(owner.token, '/api/groups', { method: 'POST', body: JSON.stringify({ name: 'Life group' }) })).json()).id;
    tripId = (await (await api(owner.token, '/api/trips', { method: 'POST', body: JSON.stringify({ groupId, name: 'Paris', destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' }) })).json()).id;
    await addTripMember(tripId, member.userId);
    await db.setFeatureFlag('agent_mcp_server', true, null);
    await db.setFeatureFlag('itinerary_drafts', true, null);
    clearFeatureFlagCacheForTesting();
  });
  afterAll(async () => { await h.close(); });

  it('lists connected assistants in the data export without any credential', async () => {
    const c = await connectAssistant(h, member.token, { tripIds: [tripId], clientName: 'Export Bot' });
    const exported = await buildUserDataExport(member.userId);
    const mine = exported.connectedAssistants.find((g) => g.clientId === c.clientId);
    expect(mine).toMatchObject({ clientName: 'Export Bot', scopes: ['trips:read'], tripIds: [tripId], revokedAt: null });
    const text = JSON.stringify(exported.connectedAssistants);
    expect(text).not.toContain(c.accessToken);
    expect(text).not.toContain(c.refreshToken!);
  });

  it('forgets the trip and discards private drafts when the traveler is removed', async () => {
    const c = await connectAssistant(h, member.token, { tripIds: [tripId] });
    const created = await api(member.token, `/api/trips/${tripId}/itinerary-drafts`, { method: 'POST', body: JSON.stringify({ payload: { ...fixture.payload, tripId }, title: 'Ben ideas' }) });
    expect(created.status).toBe(201);
    const draftId = (await created.json()).draft.id;
    const row = (await db.listGroupMembers(groupId, owner.userId)).find((m: any) => m.userId === member.userId)!;
    expect((await api(owner.token, `/api/groups/${groupId}/members/${row.id}`, { method: 'DELETE' })).status).toBe(204);

    const grant = (await db.agentAuthStore().listAgentGrantsForUser(member.userId)).find((g) => g.clientId === c.clientId)!;
    expect(grant.tripIds).not.toContain(tripId);
    const store = db.itineraryDraftStore();
    const drafts = await store.listDraftsByAuthor(member.userId);
    expect(drafts.find((d) => d.id === draftId)?.status).toBe('discarded');
    // The assistant itself still authenticates (the person has an account) but sees no trip.
    expect((await mcp(c.accessToken)).status).toBe(200);
  });

  it('revokes every grant and deletes the records when the account is erased', async () => {
    const person = await registerAndLoginWebUser({ firstName: 'Eve', lastName: 'Life', email: `life-erase-${Date.now()}@example.com`, password: 'secret123' });
    const group = await (await api(person.token, '/api/groups', { method: 'POST', body: JSON.stringify({ name: 'Eve group' }) })).json();
    const trip = await (await api(person.token, '/api/trips', { method: 'POST', body: JSON.stringify({ groupId: group.id, name: 'Rome', destination: 'Rome', startDate: '2099-04-12', endDate: '2099-04-14' }) })).json();
    expect(trip.id).toBeTruthy();
    const c = await connectAssistant(h, person.token, { tripIds: [trip.id] });
    expect((await mcp(c.accessToken)).status).toBe(200);
    const step = listErasureSteps('account').find((s) => s.name === 'agent_grants')!;
    expect(step).toBeTruthy();
    const result = await step.run(person.userId, {} as any);
    expect(result.affected).toBe(1);
    expect(await db.agentAuthStore().listAgentGrantsForUser(person.userId)).toEqual([]);
    expect((await mcp(c.accessToken)).status).toBe(401);
    const refreshed = await fetch(`${h.issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refreshToken!, client_id: c.clientId }) });
    expect(refreshed.status).toBe(400);
  });

  it('prunes expired OAuth records', async () => {
    const { EXPIRING_OAUTH_MODELS } = require('../../src/agents/store/agentAuthStoreTypes');
    const store = db.agentAuthStore();
    await store.upsertOAuthRecord('AccessToken', 'prune-me', { jti: null }, new Date(Date.now() - 60_000).toISOString(), {});
    await store.upsertOAuthRecord('AccessToken', 'keep-me', { jti: null }, new Date(Date.now() + 3_600_000).toISOString(), {});
    expect(await store.pruneExpiredOAuthRecords(EXPIRING_OAUTH_MODELS, new Date().toISOString(), 100)).toBeGreaterThanOrEqual(1);
    expect(await store.findOAuthRecord('AccessToken', 'prune-me')).toBeNull();
    expect(await store.findOAuthRecord('AccessToken', 'keep-me')).not.toBeNull();
  });
});
