import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { notificationRepository } from '../../src/services/notificationRepository';
import { dispatchDraftEvents } from '../../src/agents/core/draftOutboxDispatcher';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, groupIdForTrip, setGroupOwner } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient } from './agentToolHarness';

// Plan 4.6: delegated apply. A model applies its own draft without a person only when the flag, the
// scope, the trip switch and the CURRENT group owner's approval of this connection all hold.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const APPLY_SCOPES = 'trips:read itinerary:draft itinerary:apply';
const key = () => randomUUID();
const drain = async () => { for (let i = 0; i < 5 && (await dispatchDraftEvents({ limit: 100 })) > 0; i += 1) { /* drain */ } };

describe('delegated apply', () => {
  let h: Harness;
  let owner: { token: string; userId: string };
  let member: { token: string; userId: string };
  let tripId: string;
  let groupId: string;
  const api = (token: string, p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
    fetch(`${h.origin}${p}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const itinerary = (id: string) => ({ ...JSON.parse(JSON.stringify(fixture.payload)), tripId: id });
  const newTrip = async (name: string) => {
    groupId = (await api(owner.token, '/api/groups', { name: `${name} group` })).body.id;
    const id = (await api(owner.token, '/api/trips', { groupId, name, startDate: '2027-04-12', endDate: '2027-04-14' })).body.id as string;
    await addTripMember(id, member.userId);
    return id;
  };
  /** A connection of the member, and its grant id. */
  const connect = async (scope = APPLY_SCOPES, trips = [tripId]) => {
    const connected = await connectAssistant(h, member.token, { scope, tripIds: trips });
    const grant = (await api(member.token, '/api/agents/grants')).body.grants.find((g: any) => g.clientId === connected.clientId);
    return { client: await mcpClient(h, connected.accessToken), grantId: grant.id as string };
  };
  const approve = (grantId: string, trip = tripId) => api(owner.token, `/api/agents/trips/${trip}/direct-apply/connections/${grantId}`, {});
  const switchOn = (on = true, trip = tripId) => api(owner.token, `/api/agents/trips/${trip}/direct-apply`, { allow: on }, 'PUT');
  const propose = (client: any, extra: Record<string, unknown> = {}) => callTool(client, 'propose_itinerary', { tripId, operationKey: key(), itinerary: itinerary(tripId), ...extra });
  const liveCount = async () => (await db.listActivities(owner.userId, tripId)).length;
  const setFlag = async (name: string, on: boolean) => { await db.setFeatureFlag(name, on, null); clearFeatureFlagCacheForTesting(); };

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Apply', email: `apply-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Apply', email: `apply-member-${stamp}@example.com`, password: 'secret123' });
    await setFlag('agent_mcp_server', true);
    await setFlag('itinerary_drafts', true);
    await setFlag('agent_direct_apply', true);
  });
  beforeEach(async () => { tripId = await newTrip(`Apply trip ${Date.now()}`); });
  afterAll(async () => { await h.close(); });

  it('asks for a person unless the owner switched it on and approved this connection', async () => {
    const { client, grantId } = await connect();
    const made = await propose(client);
    const before = await liveCount();

    const noSwitch = await callTool(client, 'apply_draft', { tripId, draftId: made.body.draftId, operationKey: key() });
    expect(noSwitch.body).toMatchObject({ requiresHumanApproval: true, reason: 'TRIP_SWITCH_OFF' });
    expect(noSwitch.body.reviewUrl).toContain(`/drafts/${made.body.draftId}`);

    expect((await switchOn()).status).toBe(200);
    const noApproval = await callTool(client, 'apply_draft', { tripId, draftId: made.body.draftId, operationKey: key() });
    expect(noApproval.body).toMatchObject({ requiresHumanApproval: true, reason: 'NOT_APPROVED' });
    expect(await liveCount()).toBe(before);

    await approve(grantId);
    await setFlag('agent_direct_apply', false);
    const flagOff = await callTool(client, 'apply_draft', { tripId, draftId: made.body.draftId, operationKey: key() });
    expect(flagOff.body).toMatchObject({ requiresHumanApproval: true, reason: 'FEATURE_OFF' });
    await setFlag('agent_direct_apply', true);
    expect(await liveCount()).toBe(before);
    await client.close();
  });

  it('applies new items as proposed, creates no expense, notifies the group with the connection named, and is repeat-safe', async () => {
    const { client, grantId } = await connect();
    await switchOn(); await approve(grantId);
    const made = await propose(client);
    const expensesBefore = (await db.listExpenses(owner.userId, tripId)).length;

    const request = { tripId, draftId: made.body.draftId, operationKey: key() };
    const applied = await callTool(client, 'apply_draft', request);
    expect(applied).toMatchObject({ isError: false });
    expect(applied.body.applied).toBeGreaterThan(0);

    const activities: any[] = await db.listActivities(owner.userId, tripId);
    expect(activities.length).toBeGreaterThan(0);
    expect(activities.every((a) => ['Proposed', 'Needs Booking'].includes(a.status))).toBe(true);
    expect(activities.every((a) => Number(a.cost ?? 0) === 0)).toBe(true);
    expect((await db.listExpenses(owner.userId, tripId)).length).toBe(expensesBefore);

    await drain();
    // The member applied, so the others hear of it, naming the connection and the person.
    const heard = (await notificationRepository().listNotifications(owner.userId, { limit: 100 })).filter((n: any) => n.category === 'itinerary_draft_applied' && JSON.stringify(n).includes(tripId));
    expect(heard).toHaveLength(1);
    expect(heard[0].body).toMatch(/by Test Assistant for Ben Apply/);

    const again = await callTool(client, 'apply_draft', request);
    expect(again.body).toMatchObject({ replayed: true, applied: applied.body.applied });
    expect((await db.listActivities(owner.userId, tripId)).length).toBe(activities.length);
    await client.close();
  });

  it('stops at the very next call once the owner revokes the approval', async () => {
    const { client, grantId } = await connect();
    await switchOn(); await approve(grantId);
    const made = await propose(client);
    const first = await callTool(client, 'apply_draft', { tripId, draftId: made.body.draftId, operationIds: undefined, operationKey: key() });
    expect(first.body.applied).toBeGreaterThan(0);
    const revised = await callTool(client, 'revise_itinerary', { tripId, draftId: made.body.draftId, basedOnRevision: 1, operationKey: key(), operations: [{ op: 'add_item', day: { date: '2027-04-14' }, item: { ref: 'itm_extra', kind: 'note', title: 'Extra' } }] });
    expect(revised.isError).toBe(false);

    expect((await api(owner.token, `/api/agents/trips/${tripId}/direct-apply/connections/${grantId}`, undefined, 'DELETE')).status).toBe(200);
    const before = await liveCount();
    const blocked = await callTool(client, 'apply_draft', { tripId, draftId: made.body.draftId, operationKey: key() });
    expect(blocked.body).toMatchObject({ requiresHumanApproval: true, reason: 'NOT_APPROVED' });
    expect(await liveCount()).toBe(before);
    await client.close();
  });

  it('does not carry an approval to another connection, another trip, or a new group owner', async () => {
    const one = await connect();
    const two = await connect(); // the same person, a second connection
    await switchOn(); await approve(one.grantId);
    const madeTwo = await propose(two.client);
    expect((await callTool(two.client, 'apply_draft', { tripId, draftId: madeTwo.body.draftId, operationKey: key() })).body.reason).toBe('NOT_APPROVED');

    // Another trip: the switch and the approval are per trip.
    const otherTrip = await newTrip('Other trip');
    const wide = await connect(APPLY_SCOPES, [tripId, otherTrip]);
    await switchOn(true, otherTrip);
    const madeOther = await callTool(wide.client, 'propose_itinerary', { tripId: otherTrip, operationKey: key(), itinerary: itinerary(otherTrip) });
    expect((await callTool(wide.client, 'apply_draft', { tripId: otherTrip, draftId: madeOther.body.draftId, operationKey: key() })).body.reason).toBe('NOT_APPROVED');

    // Ownership moves to the member: the earlier owner's approval no longer counts.
    const madeOne = await propose(one.client);
    expect((await callTool(one.client, 'apply_draft', { tripId, draftId: madeOne.body.draftId, operationKey: key() })).body.applied).toBeGreaterThan(0);
    const madeAgain = await propose(one.client);
    await setGroupOwner(await groupIdForTrip(tripId), member.userId);
    const moved = await callTool(one.client, 'apply_draft', { tripId, draftId: madeAgain.body.draftId, operationKey: key() });
    expect(moved.body).toMatchObject({ requiresHumanApproval: true, reason: 'OWNER_CHANGED' });
    await setGroupOwner(await groupIdForTrip(tripId), owner.userId);
    await one.client.close(); await two.client.close(); await wide.client.close();
  });

  it('applies only the connection\'s own drafts', async () => {
    const one = await connect();
    const two = await connect();
    await switchOn(); await approve(one.grantId); await approve(two.grantId);
    const made = await propose(one.client);
    const result = await callTool(two.client, 'apply_draft', { tripId, draftId: made.body.draftId, operationKey: key() });
    expect(result.body.error.code).toBe('DRAFT_NOT_YOURS');
    await one.client.close(); await two.client.close();
  });

  it('never removes a live item: the removal is left for a person', async () => {
    const { client, grantId } = await connect();
    await switchOn(); await approve(grantId);
    // Put live items on the trip first (a person applies a draft in the app).
    const ownerClient = await mcpClient(h, (await connectAssistant(h, owner.token, { scope: 'trips:read itinerary:draft', tripIds: [tripId] })).accessToken);
    const seed = await callTool(ownerClient, 'propose_itinerary', { tripId, operationKey: key(), itinerary: itinerary(tripId) });
    const diff = (await api(owner.token, `/api/trips/${tripId}/itinerary-drafts/${seed.body.draftId}`)).body.diff;
    await api(owner.token, `/api/trips/${tripId}/itinerary-drafts/${seed.body.draftId}/apply`, { revision: 1, operationIds: diff.operations.filter((o: any) => o.kind === 'add').map((o: any) => o.id), operationKey: key() });
    const live: any = await callTool(client, 'get_itinerary', { tripId });
    const target = live.body.itinerary.days.flatMap((d: any) => d.items).find((i: any) => i.wbTarget)?.wbTarget;
    expect(target).toBeTruthy();

    const kept = live.body.itinerary.days.map((d: any) => ({ ...d, items: d.items.filter((i: any) => i.wbTarget?.id !== target.id) }));
    const withRemoval = { ...live.body.itinerary, days: kept, tripId, basedOnRevision: null, removals: [{ wbTarget: target, reason: 'duplicate' }] };
    const made = await callTool(client, 'propose_itinerary', { tripId, operationKey: key(), itinerary: withRemoval });
    expect(made.body).not.toHaveProperty('error');
    const before = await liveCount();
    const preview = await callTool(client, 'get_itinerary', { tripId, draftId: made.body.draftId });
    expect(preview.isError).toBe(false);
    const diffNow = (await api(member.token, `/api/trips/${tripId}/itinerary-drafts/${made.body.draftId}`)).body.diff;
    const removal = diffNow.operations.find((o: any) => o.kind === 'remove');
    expect(removal.requiresHuman).toBe(true);

    const explicit = await callTool(client, 'apply_draft', { tripId, draftId: made.body.draftId, operationIds: [removal.id], operationKey: key() });
    expect(explicit.body.error.code).toBe('HUMAN_REVIEW_REQUIRED');
    const implicit = await callTool(client, 'apply_draft', { tripId, draftId: made.body.draftId, operationKey: key() });
    expect(implicit.body.leftForPerson).toBeGreaterThanOrEqual(1);
    expect(await liveCount()).toBe(before);
    await client.close(); await ownerClient.close();
  });

  it('lets only the group owner change the switch or approve, and only for grants that could apply', async () => {
    const { client, grantId } = await connect();
    expect((await api(member.token, `/api/agents/trips/${tripId}/direct-apply`, { allow: true }, 'PUT')).body.code).toBe('OWNER_ONLY');
    expect((await api(member.token, `/api/agents/trips/${tripId}/direct-apply/connections/${grantId}`, {})).body.code).toBe('OWNER_ONLY');
    const overview = (await api(member.token, `/api/agents/trips/${tripId}/direct-apply`)).body;
    expect(overview).toMatchObject({ isOwner: false, connections: [] });

    const readOnly = await connect('trips:read');
    const refused = await approve(readOnly.grantId);
    expect(refused.body.code).toBe('CONNECTION_NOT_FOUND');
    const list = (await api(owner.token, `/api/agents/trips/${tripId}/direct-apply`)).body;
    expect(list.connections.map((c: any) => c.grantId)).toContain(grantId);
    expect(list.connections.map((c: any) => c.grantId)).not.toContain(readOnly.grantId);
    expect(list.connections[0].person).toBe('Ben Apply');
    // Every traveler sees which assistants can read the trip, whatever they may do, without grant ids.
    const seen = (await api(member.token, `/api/agents/trips/${tripId}/direct-apply`)).body;
    expect(seen.assistants.length).toBeGreaterThan(list.connections.length);
    expect(seen.assistants[0]).toEqual({ clientName: expect.any(String), clientVerified: expect.any(Boolean), redirectHost: expect.any(String), person: 'Ben Apply' });
    // A stranger gets "not found" for a trip they are not on.
    const stranger = await registerAndLoginWebUser({ firstName: 'Sam', lastName: 'Stranger', email: `apply-stranger-${Date.now()}@example.com`, password: 'secret123' });
    expect((await api(stranger.token, `/api/agents/trips/${tripId}/direct-apply`)).status).toBe(404);
    await client.close(); await readOnly.client.close();
  });

  it('forgets an approval when the traveler leaves the group', async () => {
    const { client, grantId } = await connect();
    await switchOn(); await approve(grantId);
    const members = await db.listGroupMembers(groupId, owner.userId);
    const row = members.find((m: any) => m.userId === member.userId)!;
    expect((await api(owner.token, `/api/groups/${groupId}/members/${row.id}`, undefined, 'DELETE')).status).toBe(204);
    expect((await db.agentAuthStore().getDirectApplyApproval(tripId, grantId))?.revokedAt).toBeTruthy();
    await client.close();
  });
});
