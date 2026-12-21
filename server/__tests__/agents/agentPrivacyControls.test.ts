import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { buildUserDataExport } from '../../src/services/userDataExport';
import { listErasureSteps } from '../../src/services/privacyRightsService';
import { runRetentionTick } from '../../src/services/retentionService';
import { REVOKED_AGENT_GRANT_RETENTION_DAYS, type AgentGrant } from '../../src/agents/store/agentAuthStoreTypes';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient } from './agentToolHarness';

const setTierFeatureAllowed = async (tierKey: string, featureKey: string, allowed: boolean) => {
  await db.upsertFeature(featureKey, 'Outside assistant access', true);
  const tier = await db.getTierByKey(tierKey);
  const feature = (await db.listFeatures()).find(row => row.key === featureKey);
  if (!tier || !feature) throw new Error('Missing entitlement fixture');
  await db.upsertTierEntitlement(tier.id, feature.id, allowed);
  clearFeatureFlagCacheForTesting();
};

// Runs unchanged against pg-mem and the disposable Firestore test project.
describe('AI plugin privacy controls', () => {
  let h: Harness;
  let owner: { token: string; userId: string };
  let member: { token: string; userId: string };
  let tripId: string;
  const api = (token: string, path: string, method = 'GET', body?: unknown) => fetch(`${h.origin}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const mcp = (token: string) => fetch(h.mcpUrl, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  const setFlag = async (on: boolean) => {
    await db.setFeatureFlag('agent_mcp_server', on, null);
    clearFeatureFlagCacheForTesting();
  };
  const grantFor = async (userId: string, clientId: string) => (await db.agentAuthStore().listAgentGrantsForUser(userId)).find(g => g.clientId === clientId && !g.revokedAt)!;
  const fakeGrant = (over: Partial<AgentGrant> = {}): AgentGrant => ({
    id: `privacy-${randomUUID()}`, userId: owner.userId, clientId: 'history-client', clientName: 'History', resource: h.mcpUrl,
    scopes: ['trips:read'], tripIds: [tripId], allTrips: false, createdAt: new Date().toISOString(),
    lastUsedAt: null, revokedAt: null, revokedReason: null, ...over,
  });

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Privacy', email: `privacy-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Privacy', email: `privacy-member-${stamp}@example.com`, password: 'secret123' });
    const group = await (await api(owner.token, '/api/groups', 'POST', { name: 'Privacy group' })).json();
    tripId = (await (await api(owner.token, '/api/trips', 'POST', { groupId: group.id, name: 'Paris', destination: 'Paris', startDate: '2099-04-12', endDate: '2099-04-14' })).json()).id;
    await addTripMember(tripId, member.userId);
    await db.setFeatureFlag('itinerary_drafts', true, null);
    await setFlag(true);
  });
  afterEach(async () => { jest.restoreAllMocks(); await setFlag(true); });
  afterAll(async () => { await h.close(); });

  it('redacts private human and shared draft booking notes through tools and resources', async () => {
    const payload = { schema: 'wb-itinerary/v1', tripId, basedOnRevision: null, days: [], bookings: [{
      ref: 'hotel', kind: 'lodging', title: 'Planning hotel', checkInDate: '2099-04-12', checkOutDate: '2099-04-14', notes: 'SYNTHETIC-PRIVATE-BOOKING-NOTE', reference: 'SYNTHETIC-CODE',
    }] };
    const created = await api(owner.token, `/api/trips/${tripId}/itinerary-drafts`, 'POST', { payload });
    expect(created.status).toBe(201);
    const draftId = (await created.json()).draft.id;
    const assertRedacted = async (token: string) => {
      const client = await mcpClient(h, token);
      try {
        const tool = await callTool(client, 'get_itinerary', { tripId, draftId });
        expect(tool.isError).toBe(false);
        const resource = await client.readResource({ uri: `wanderbunnies://trips/${tripId}/drafts/${draftId}` });
        for (const result of [tool.body, resource]) {
          expect(JSON.stringify(result)).toContain('Planning hotel');
          expect(JSON.stringify(result)).not.toContain('SYNTHETIC-PRIVATE-BOOKING-NOTE');
          expect(JSON.stringify(result)).not.toContain('SYNTHETIC-CODE');
        }
      } finally { await client.close(); }
    };
    await assertRedacted((await connectAssistant(h, owner.token, { tripIds: [tripId] })).accessToken);
    expect((await api(owner.token, `/api/trips/${tripId}/itinerary-drafts/${draftId}/share`, 'POST', {})).status).toBe(200);
    await assertRedacted((await connectAssistant(h, member.token, { tripIds: [tripId] })).accessToken);
    const human = await (await api(owner.token, `/api/trips/${tripId}/itinerary-drafts/${draftId}`)).json();
    expect(human.revision.payload.bookings[0].notes).toBe('SYNTHETIC-PRIVATE-BOOKING-NOTE');
  });

  it('allows disconnect while disabled and keeps the connection revoked after re-enabling', async () => {
    const c = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    const grant = await grantFor(owner.userId, c.clientId);
    await setFlag(false);
    expect((await mcp(c.accessToken)).status).toBe(404);
    const listed = await api(owner.token, '/api/agents/grants');
    expect(listed.status).toBe(200);
    expect((await listed.json()).grants.map((g: AgentGrant) => g.id)).toContain(grant.id);
    expect((await api(member.token, `/api/agents/grants/${grant.id}`, 'DELETE')).status).toBe(404);
    expect((await api(owner.token, `/api/agents/grants/${grant.id}`, 'DELETE')).status).toBe(204);
    await setFlag(true);
    expect((await mcp(c.accessToken)).status).toBe(401);
  });

  it('keeps management available after tier access is denied', async () => {
    const c = await connectAssistant(h, member.token, { tripIds: [tripId] });
    const grant = await grantFor(member.userId, c.clientId);
    await setTierFeatureAllowed('free', 'agent_mcp_server', false);
    try {
      expect((await mcp(c.accessToken)).status).toBe(402);
      expect((await api(member.token, '/api/agents/grants')).status).toBe(200);
      expect((await api(member.token, `/api/agents/grants/${grant.id}`, 'DELETE')).status).toBe(204);
    } finally { await setTierFeatureAllowed('free', 'agent_mcp_server', true); }
    expect((await mcp(c.accessToken)).status).toBe(401);
  });

  it('lists, exports and erases older active connections beyond 200 revoked history records', async () => {
    const person = await registerAndLoginWebUser({ firstName: 'Cy', lastName: 'History', email: `privacy-history-${Date.now()}@example.com`, password: 'secret123' });
    await addTripMember(tripId, person.userId);
    const c = await connectAssistant(h, person.token, { tripIds: [tripId] });
    const original = await grantFor(person.userId, c.clientId);
    const createdAt = new Date(Date.now() + 1000).toISOString(); // equal timestamps exercise the page tiebreaker
    for (let start = 0; start < 205; start += 25) {
      await Promise.all(Array.from({ length: Math.min(25, 205 - start) }, (_, index) => db.agentAuthStore().putAgentGrant(fakeGrant({
        id: `history-${person.userId}-${String(start + index).padStart(4, '0')}`, userId: person.userId,
        createdAt, revokedAt: new Date().toISOString(), revokedReason: 'user',
      }))));
    }
    const all = await db.agentAuthStore().listAgentGrantsForUser(person.userId);
    expect(all).toHaveLength(206);
    expect(new Set(all.map(g => g.id)).size).toBe(206);
    const listing = await (await api(person.token, '/api/agents/grants')).json();
    expect(listing.grants.map((g: AgentGrant) => g.id)).toEqual([original.id]);
    expect((await buildUserDataExport(person.userId)).connectedAssistants).toHaveLength(206);
    const replacement = await connectAssistant(h, person.token, { clientId: c.clientId, tripIds: [tripId] });
    expect((await db.agentAuthStore().getAgentGrant(original.id))?.revokedAt).not.toBeNull();
    expect((await mcp(c.accessToken)).status).toBe(401);
    expect((await mcp(replacement.accessToken)).status).toBe(200);
    await db.agentAuthStore().putDirectApplyApproval({ tripId, grantId: original.id, approvedBy: owner.userId, approvedAt: createdAt, revokedAt: null });
    const step = listErasureSteps('account').find(s => s.name === 'agent_grants')!;
    await step.run(person.userId, {} as Parameters<typeof step.run>[1]);
    expect(await db.agentAuthStore().listAgentGrantsForUser(person.userId)).toEqual([]);
    expect(await db.agentAuthStore().getDirectApplyApproval(tripId, original.id)).toBeNull();
    expect((await mcp(replacement.accessToken)).status).toBe(401);
    expect((await mcp(c.accessToken)).status).toBe(401);
  });

  it.each(['grant storage', 'token cleanup'])('refuses narrowed consent on %s failure and recovers on retry', async failure => {
    const c = await connectAssistant(h, owner.token, { allTrips: true });
    const original = await grantFor(owner.userId, c.clientId);
    const store = db.agentAuthStore();
    const spy = failure === 'grant storage'
      ? jest.spyOn(store, 'revokeAgentGrant').mockRejectedValueOnce(new Error('synthetic storage outage'))
      : jest.spyOn(store, 'revokeOAuthRecordsByGrant').mockRejectedValueOnce(new Error('synthetic cleanup outage'));
    try {
      await expect(connectAssistant(h, owner.token, { clientId: c.clientId, tripIds: [tripId] })).rejects.toThrow(/consent failed 503.*CONSENT_REPLACEMENT_FAILED/);
    } finally { spy.mockRestore(); }
    const attempts = (await store.listAgentGrantsForUser(owner.userId)).filter(g => g.clientId === c.clientId && g.id !== original.id);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].revokedAt).not.toBeNull();
    const retry = await connectAssistant(h, owner.token, { clientId: c.clientId, tripIds: [tripId] });
    expect((await store.getAgentGrant(original.id))?.revokedAt).not.toBeNull();
    expect((await mcp(c.accessToken)).status).toBe(401);
    expect((await mcp(retry.accessToken)).status).toBe(200);
    expect((await grantFor(owner.userId, c.clientId)).allTrips).toBe(false);
  });

  it('bounds revoked-grant retention, removes approvals, and runs cleanup while plugins are disabled', async () => {
    const now = new Date();
    const cutoff = new Date(now.getTime() - REVOKED_AGENT_GRANT_RETENTION_DAYS * 86_400_000).toISOString();
    const old = new Date(Date.parse(cutoff) - 1000).toISOString();
    const rows = [fakeGrant({ revokedAt: old, revokedReason: 'user' }), fakeGrant({ revokedAt: old, revokedReason: 'replaced' }),
      fakeGrant({ revokedAt: cutoff, revokedReason: 'user' }), fakeGrant({ revokedAt: now.toISOString(), revokedReason: 'user' }), fakeGrant()];
    const store = db.agentAuthStore();
    for (const row of rows) {
      await store.putAgentGrant(row);
      await store.putDirectApplyApproval({ tripId, grantId: row.id, approvedBy: owner.userId, approvedAt: old, revokedAt: null });
    }
    expect(await store.pruneRevokedAgentGrants(cutoff, 1)).toBe(1);
    expect((await Promise.all(rows.slice(0, 2).map(row => store.getAgentGrant(row.id)))).filter(Boolean)).toHaveLength(1);
    await setFlag(false);
    await runRetentionTick({ now });
    for (const row of rows.slice(0, 2)) {
      expect(await store.getAgentGrant(row.id)).toBeNull();
      expect(await store.getDirectApplyApproval(tripId, row.id)).toBeNull();
    }
    for (const row of rows.slice(2)) expect(await store.getAgentGrant(row.id)).not.toBeNull();
  });

  it('persists clientVerified and redirectHost on grants, share requests, and direct-apply overview', async () => {
    await db.setFeatureFlag('agent_direct_apply', true, null);
    await db.setFeatureFlag('agent_share_requests', true, null);
    clearFeatureFlagCacheForTesting();
    const c = await connectAssistant(h, member.token, { tripIds: [tripId], scope: 'trips:read itinerary:apply share:manage' });
    const grants = (await (await api(member.token, '/api/agents/grants')).json()).grants;
    const mine = grants.find((g: any) => g.clientId === c.clientId);
    expect(mine.clientVerified).toBe(false);
    expect(mine.redirectHost).toBeTruthy();

    const overview = await (await api(owner.token, `/api/agents/trips/${tripId}/direct-apply`)).json();
    const conn = overview.connections.find((x: any) => x.grantId === mine.id);
    expect(conn).toMatchObject({ clientVerified: false, redirectHost: mine.redirectHost });

    const client = await mcpClient(h, c.accessToken);
    try {
      const staged = await callTool(client, 'share_itinerary', { tripId, mode: 'follow_link' });
      expect(staged.isError).toBe(false);
      const reqId = (staged.body as { requestId: string }).requestId;
      const detail = await (await api(owner.token, `/api/agents/share-requests/${reqId}`)).json();
      expect(detail.request).toMatchObject({ clientVerified: false, redirectHost: mine.redirectHost });
    } finally { await client.close(); }
  });

  it('allows a downgraded group owner to inspect/disable direct-apply, revoke approvals, and reject share requests', async () => {
    await db.setFeatureFlag('agent_direct_apply', true, null);
    await db.setFeatureFlag('agent_share_requests', true, null);
    clearFeatureFlagCacheForTesting();
    const nonAdminOwner = await registerAndLoginWebUser({ firstName: 'Downgraded', lastName: 'Owner', email: `down-owner-${Date.now()}@example.com`, password: 'secret123' });
    const group = await (await api(nonAdminOwner.token, '/api/groups', 'POST', { name: 'Owner group' })).json();
    const ownerTripId = (await (await api(nonAdminOwner.token, '/api/trips', 'POST', { groupId: group.id, name: 'Rome', destination: 'Rome', startDate: '2099-06-01', endDate: '2099-06-03' })).json()).id;
    await addTripMember(ownerTripId, owner.userId);

    const conn = await connectAssistant(h, owner.token, { tripIds: [ownerTripId], scope: 'trips:read itinerary:apply share:manage' });
    const grant = await grantFor(owner.userId, conn.clientId);
    expect((await api(nonAdminOwner.token, `/api/agents/trips/${ownerTripId}/direct-apply`, 'PUT', { allow: true })).status).toBe(200);
    expect((await api(nonAdminOwner.token, `/api/agents/trips/${ownerTripId}/direct-apply/connections/${grant.id}`, 'POST', {})).status).toBe(200);

    const client = await mcpClient(h, conn.accessToken);
    let shareReqId = '';
    try {
      const staged = await callTool(client, 'share_itinerary', { tripId: ownerTripId, mode: 'follow_link' });
      shareReqId = (staged.body as { requestId: string }).requestId;
    } finally { await client.close(); }

    await setTierFeatureAllowed('free', 'agent_mcp_server', false);
    try {
      // Enabling or approving is still denied (402).
      expect((await api(nonAdminOwner.token, `/api/agents/trips/${ownerTripId}/direct-apply`, 'PUT', { allow: true })).status).toBe(402);
      expect((await api(nonAdminOwner.token, `/api/agents/trips/${ownerTripId}/direct-apply/connections/${grant.id}`, 'POST', {})).status).toBe(402);
      expect((await api(nonAdminOwner.token, `/api/agents/share-requests/${shareReqId}/approve`, 'POST', {})).status).toBe(402);
      // Inspecting, revoking, turning OFF, and rejecting remain available.
      expect((await api(nonAdminOwner.token, `/api/agents/trips/${ownerTripId}/direct-apply`)).status).toBe(200);
      expect((await api(nonAdminOwner.token, `/api/agents/trips/${ownerTripId}/direct-apply/connections/${grant.id}`, 'DELETE')).status).toBe(200);
      expect((await api(nonAdminOwner.token, `/api/agents/trips/${ownerTripId}/direct-apply`, 'PUT', { allow: false })).status).toBe(200);
      expect((await api(nonAdminOwner.token, `/api/agents/share-requests/${shareReqId}`)).status).toBe(200);
      expect((await api(nonAdminOwner.token, `/api/agents/share-requests/${shareReqId}/reject`, 'POST', {})).status).toBe(200);
    } finally {
      await setTierFeatureAllowed('free', 'agent_mcp_server', true);
    }
  });

  it('sets security headers and rejects unauthenticated malformed/oversized POST /mcp before JSON parsing', async () => {
    const res = await fetch(h.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid-json'.repeat(30_000),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');

    const oauthRes = await fetch(`${h.origin}/oauth/auth/invalid-uid?approval=fake`);
    expect(oauthRes.status).toBe(400);
    expect(oauthRes.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('redacts Booked activity notes while preserving Proposed activity notes and omitted booked notes on draft replacement', async () => {
    const { redactItinerary } = require('../../src/agents/core/tripContextService') as typeof import('../../src/agents/core/tripContextService');
    const { restoreRedactedBookingNotes } = require('../../src/routes/itineraryDraftDtos') as typeof import('../../src/routes/itineraryDraftDtos');
    const payload: any = {
      schema: 'wb-itinerary/v1', tripId, basedOnRevision: null,
      days: [{
        date: '2099-04-12',
        items: [
          { ref: 'booked_act', kind: 'activity', title: 'Colosseum Tour', status: 'Booked', notes: 'GATE-CODE-9999', reference: 'REF-1' },
          { ref: 'prop_act', kind: 'activity', title: 'Gelato Walk', status: 'Proposed', notes: 'Try pistachio' },
        ],
      }],
    };
    const redacted = redactItinerary(payload, false);
    expect(JSON.stringify(redacted)).not.toContain('GATE-CODE-9999');
    expect(JSON.stringify(redacted)).not.toContain('REF-1');
    expect(JSON.stringify(redacted)).toContain('Try pistachio');

    const replacement: any = {
      schema: 'wb-itinerary/v1', tripId, basedOnRevision: 1,
      days: [{
        date: '2099-04-12',
        items: [
          { ref: 'booked_act', kind: 'activity', title: 'Colosseum Tour Updated', status: 'Booked' },
          { ref: 'prop_act', kind: 'activity', title: 'Gelato Walk', status: 'Proposed', notes: 'Try pistachio' },
        ],
      }],
    };
    const restored = restoreRedactedBookingNotes(replacement, payload);
    expect((restored.days[0].items[0] as any).notes).toBe('GATE-CODE-9999');
  });

  it('prunes unused dynamically registered OAuth clients after 90 days while keeping active ones', async () => {
    const unused = await connectAssistant(h, owner.token, { tripIds: [tripId] });
    const unusedGrant = await grantFor(owner.userId, unused.clientId);
    expect((await api(owner.token, `/api/agents/grants/${unusedGrant.id}`, 'DELETE')).status).toBe(204);

    const active = await connectAssistant(h, member.token, { tripIds: [tripId] });
    const future = new Date(Date.now() + 95 * 86_400_000);
    await runRetentionTick({ now: future });

    const { hashOAuthId } = require('../../src/agents/auth/oidcAdapter') as typeof import('../../src/agents/auth/oidcAdapter');
    expect(await db.agentAuthStore().findOAuthRecord('Client', hashOAuthId(unused.clientId))).toBeNull();
    expect(await db.agentAuthStore().findOAuthRecord('Client', hashOAuthId(active.clientId))).not.toBeNull();
  });

  it('includes agentShareRequests and agentA2aTasks in GDPR user data export', async () => {
    await db.setFeatureFlag('agent_share_requests', true, null);
    clearFeatureFlagCacheForTesting();
    const person = await registerAndLoginWebUser({ firstName: 'Export', lastName: 'User', email: `export-agent-${Date.now()}@example.com`, password: 'secret123' });
    await addTripMember(tripId, person.userId);
    const c = await connectAssistant(h, person.token, { tripIds: [tripId], scope: 'trips:read share:manage' });
    const grant = await grantFor(person.userId, c.clientId);
    const client = await mcpClient(h, c.accessToken);
    try {
      const staged = await callTool(client, 'share_itinerary', { tripId, mode: 'follow_link' });
      expect(staged.isError).toBe(false);
    } finally { await client.close(); }
    await db.agentAuthStore().putA2aTask({
      id: `task-${randomUUID()}`, userId: person.userId, grantId: grant.id, tripId, contextId: `ctx-${randomUUID()}`,
      state: 'TASK_STATE_COMPLETED', skill: 'trip-context', messageId: 'msg-1', task: { id: 't' },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const exported = await buildUserDataExport(person.userId);
    expect(exported.agentShareRequests.length).toBeGreaterThanOrEqual(1);
    expect(exported.agentA2aTasks.length).toBeGreaterThanOrEqual(1);
    expect(exported.connectedAssistants[0]).toHaveProperty('clientVerified');
  });
});
