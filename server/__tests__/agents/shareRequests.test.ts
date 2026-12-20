import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, followTripAs, groupIdForTrip, setGroupOwner } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient, toolNames } from './agentToolHarness';

// Plan 4.6: share requests. An assistant may ask; only the current group owner can approve, and
// nothing is published or sent before that.

const SHARE_SCOPES = 'trips:read share:manage';

describe('share requests from assistants', () => {
  let h: Harness;
  let owner: { token: string; userId: string };
  let member: { token: string; userId: string };
  let other: { token: string; userId: string };
  let tripId: string;
  const api = (token: string, p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
    fetch(`${h.origin}${p}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const connect = async (who: { token: string }, scope = SHARE_SCOPES) => {
    const connected = await connectAssistant(h, who.token, { scope, tripIds: [tripId] });
    return { client: await mcpClient(h, connected.accessToken), clientId: connected.clientId };
  };
  const invitesOf = async () => ((await api(owner.token, `/api/trips/${tripId}/share/meta`)).body.invites ?? []) as Array<{ inviteeEmail: string }>;
  const ask = (client: any, extra: Record<string, unknown> = {}) =>
    callTool(client, 'share_itinerary', { tripId, mode: 'invites', recipients: [{ email: `friend-${randomUUID().slice(0, 6)}@example.com`, role: 'follower' }], ...extra });
  const setFlag = async (name: string, on: boolean) => { await db.setFeatureFlag(name, on, null); clearFeatureFlagCacheForTesting(); };

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Share', email: `share-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Share', email: `share-member-${stamp}@example.com`, password: 'secret123' });
    other = await registerAndLoginWebUser({ firstName: 'Cy', lastName: 'Share', email: `share-other-${stamp}@example.com`, password: 'secret123' });
    await setFlag('agent_mcp_server', true);
    await setFlag('itinerary_drafts', true);
    await setFlag('agent_share_requests', true);
  });
  beforeEach(async () => {
    const group = (await api(owner.token, '/api/groups', { name: `Share group ${Date.now()}` })).body.id;
    tripId = (await api(owner.token, '/api/trips', { groupId: group, name: 'Share trip', startDate: '2027-04-12', endDate: '2027-04-14' })).body.id;
    await addTripMember(tripId, member.userId);
    await addTripMember(tripId, other.userId);
  });
  afterAll(async () => { await h.close(); });

  it('is offered only with the share:manage scope', async () => {
    const without = await connect(member, 'trips:read');
    expect(await toolNames(without.client)).not.toContain('share_itinerary');
    const withScope = await connect(member);
    expect(await toolNames(withScope.client)).toContain('share_itinerary');
    await without.client.close(); await withScope.client.close();
  });

  it('lets a traveler stage a request but shares nothing and sends nothing until the owner approves', async () => {
    const { client } = await connect(member);
    const before = (await invitesOf()).length;
    const staged = await ask(client, { recipients: [{ email: 'Friend@Example.com', role: 'member' }] });
    expect(staged).toMatchObject({ isError: false });
    expect(staged.body).toMatchObject({ status: 'pending', alreadyRequested: false });
    expect(staged.body.reviewUrl).toContain(`/app/trips/${tripId}/share-requests/${staged.body.requestId}`);
    expect(staged.body.notice).toContain('Nothing has been shared');
    expect(await invitesOf()).toHaveLength(before);

    const link = await callTool(client, 'share_itinerary', { tripId, mode: 'follow_link' });
    expect(link.body.status).toBe('pending');
    expect(JSON.stringify(link.body)).not.toMatch(/inviteCode|followCode/);
    await client.close();
  });

  it('treats the same ask as one request, and validates the recipients', async () => {
    const { client } = await connect(member);
    const request = { recipients: [{ email: 'same@example.com', role: 'follower' }] };
    const first = await ask(client, request);
    const second = await ask(client, { recipients: [{ email: ' SAME@example.com ', role: 'follower' }] });
    expect(second.body).toMatchObject({ requestId: first.body.requestId, alreadyRequested: true });
    expect((await ask(client, { recipients: [{ email: 'not-an-email', role: 'member' }] })).body.error.code).toBe('INVALID_SHARE');
    expect((await callTool(client, 'share_itinerary', { tripId, mode: 'invites' })).body.error.code).toBe('INVALID_SHARE');
    expect((await callTool(client, 'share_itinerary', { tripId, mode: 'follow_link', recipients: [{ email: 'a@example.com', role: 'member' }] })).body.error.code).toBe('INVALID_SHARE');
    await client.close();
  });

  it('keeps a request away from travelers who did not make it, and lets the owner alone approve', async () => {
    const { client } = await connect(member);
    const staged = await ask(client);
    const id = staged.body.requestId;
    expect((await api(other.token, `/api/agents/share-requests/${id}`)).status).toBe(404);
    expect((await api(other.token, `/api/agents/share-requests/${id}/approve`, {})).status).toBe(404);
    const own = await api(member.token, `/api/agents/share-requests/${id}`);
    expect(own.body).toMatchObject({ isOwner: false });
    expect((await api(member.token, `/api/agents/share-requests/${id}/approve`, {})).body.code).toBe('OWNER_ONLY');
    const seenByOwner = await api(owner.token, `/api/agents/trips/${tripId}/share-requests`);
    expect(seenByOwner.body.requests.map((r: any) => r.id)).toContain(id);
    expect((await api(other.token, `/api/agents/trips/${tripId}/share-requests`)).body.requests).toEqual([]);
    expect(await invitesOf()).toHaveLength(0);
    await client.close();
  });

  it('runs the owner\'s approval once: invites are made, and an approval repeated makes none more', async () => {
    const { client } = await connect(member);
    const staged = await ask(client, { recipients: [{ email: 'one@example.com', role: 'follower' }, { email: 'two@example.com', role: 'member' }] });
    const id = staged.body.requestId;
    const detail = (await api(owner.token, `/api/agents/share-requests/${id}`)).body;
    expect(detail.request.recipients).toHaveLength(2);

    const approved = await api(owner.token, `/api/agents/share-requests/${id}/approve`, { planningRevision: detail.request.planningRevision });
    expect(approved.status).toBe(200);
    expect(approved.body.request.status).toBe('executed');
    expect(approved.body.request.receipt.results.map((r: any) => r.error)).toEqual([null, null]);
    const after = (await invitesOf()).map((i) => i.inviteeEmail).sort();
    expect(after).toEqual(['one@example.com', 'two@example.com']);

    const repeat = await api(owner.token, `/api/agents/share-requests/${id}/approve`, {});
    expect(repeat.status).toBe(200);
    expect(await invitesOf()).toHaveLength(2);
    expect((await api(owner.token, `/api/agents/share-requests/${id}/reject`, {})).body.code).toBe('REQUEST_CLOSED');
    await client.close();
  });

  it('does not run an approval twice at once, and lets a stopped one be finished later', async () => {
    const { client } = await connect(member);
    const staged = await ask(client, { recipients: [{ email: 'busy@example.com', role: 'follower' }] });
    const id = staged.body.requestId;
    const before = (await invitesOf()).length;
    const store = db.agentAuthStore();
    await store.updateShareRequestIf(id, ['pending'], { status: 'executing', decidedBy: owner.userId, decidedAt: new Date().toISOString() });
    const second = await api(owner.token, `/api/agents/share-requests/${id}/approve`, {});
    expect(second).toMatchObject({ status: 409, body: { code: 'REQUEST_BUSY' } });
    expect(await invitesOf()).toHaveLength(before);
    await store.updateShareRequestIf(id, ['executing'], { decidedAt: new Date(Date.now() - 10 * 60_000).toISOString() });
    expect((await api(owner.token, `/api/agents/share-requests/${id}/approve`, {})).body.request.status).toBe('executed');
    await client.close();
  });

  it('shows a follow link only to the owner, and never stores it', async () => {
    const { client } = await connect(member);
    const staged = await callTool(client, 'share_itinerary', { tripId, mode: 'follow_link' });
    const approved = await api(owner.token, `/api/agents/share-requests/${staged.body.requestId}/approve`, {});
    expect(approved.status).toBe(200);
    expect(typeof approved.body.followCode).toBe('string');
    const stored = await db.agentAuthStore().getShareRequest(staged.body.requestId);
    expect(JSON.stringify(stored)).not.toContain(approved.body.followCode);
    expect(approved.body.request.receipt).toEqual({ kind: 'follow_link', revealed: true });
    await client.close();
  });

  it('refuses an approval for an outdated trip, an expired request, a withdrawn one, or without trip sharing', async () => {
    const { client } = await connect(member);
    const stale = await ask(client);
    expect((await api(owner.token, `/api/agents/share-requests/${stale.body.requestId}/approve`, { planningRevision: 'older' })).body.code).toBe('STALE_REQUEST');

    const expired = await ask(client);
    await db.agentAuthStore().updateShareRequestIf(expired.body.requestId, ['pending'], { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await api(owner.token, `/api/agents/share-requests/${expired.body.requestId}/approve`, {})).body.code).toBe('REQUEST_EXPIRED');

    const withdrawn = await ask(client);
    expect((await api(member.token, `/api/agents/share-requests/${withdrawn.body.requestId}/reject`, {})).status).toBe(200);
    expect((await api(owner.token, `/api/agents/share-requests/${withdrawn.body.requestId}/approve`, {})).body.code).toBe('REQUEST_CLOSED');

    const gated = await ask(client);
    await setFlag('trip_sharing', false);
    expect((await api(owner.token, `/api/agents/share-requests/${gated.body.requestId}/approve`, {})).status).toBe(402);
    await setFlag('trip_sharing', true);
    expect(await invitesOf()).toHaveLength(0);
    await client.close();
  });

  it('refuses to run for a connection that was disconnected, and for a group with a new owner', async () => {
    const { client, clientId } = await connect(member);
    const staged = await ask(client);
    const grant = (await api(member.token, '/api/agents/grants')).body.grants.find((g: any) => g.clientId === clientId);
    expect((await api(member.token, `/api/agents/grants/${grant.id}`, undefined, 'DELETE')).status).toBe(204);
    expect((await api(owner.token, `/api/agents/share-requests/${staged.body.requestId}/approve`, {})).body.code).toBe('REQUEST_CLOSED');
    expect(await invitesOf()).toHaveLength(0);

    const second = await connect(member);
    const again = await ask(second.client);
    await setGroupOwner(await groupIdForTrip(tripId), member.userId);
    expect((await api(owner.token, `/api/agents/share-requests/${again.body.requestId}/approve`, {})).body.code).toBe('REQUEST_NOT_FOUND'); // the former owner no longer sees it
    await setGroupOwner(await groupIdForTrip(tripId), owner.userId);
    await client.close(); await second.client.close();
  });

  it('does not let a follower even connect an assistant to the trip', async () => {
    const follower = await registerAndLoginWebUser({ firstName: 'Fay', lastName: 'Share', email: `share-follower-${Date.now()}@example.com`, password: 'secret123' });
    await followTripAs(tripId, follower.userId);
    await expect(connectAssistant(h, follower.token, { scope: SHARE_SCOPES, tripIds: [tripId] })).rejects.toThrow(/TRIP_NOT_ALLOWED/);
  });
});
