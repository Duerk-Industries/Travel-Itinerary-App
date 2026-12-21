import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, groupIdForTrip } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient } from './agentToolHarness';

// Plan 5.5: the A2A 1.0 endpoint over the real OAuth flow. Wire JSON is the protocol's proto-JSON.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const SCOPES = 'trips:read itinerary:draft feedback:read share:manage costs:read';
const id = () => randomUUID();

describe('A2A server', () => {
  let h: Harness;
  let owner: { token: string; userId: string };
  let member: { token: string; userId: string };
  let tripId: string;
  const post = (token: string, p: string, body: unknown) => fetch(`${h.origin}${p}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const setFlag = async (name: string, on: boolean) => { await db.setFeatureFlag(name, on, null); clearFeatureFlagCacheForTesting(); };
  const itinerary = (trip: string) => ({ ...JSON.parse(JSON.stringify(fixture.payload)), tripId: trip });
  const newTrip = async (name: string, withMember = true) => {
    const group = (await post(owner.token, '/api/groups', { name: `${name} group` })).body;
    const trip = (await post(owner.token, '/api/trips', { groupId: group.id, name, destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' })).body.id as string;
    if (withMember) await addTripMember(trip, member.userId);
    return trip;
  };
  /** An A2A client: tokens for the /a2a resource, JSON-RPC over POST with the version header. */
  const connect = async (who: { token: string }, trips: string[], scope = SCOPES) => {
    const c = await connectAssistant(h, who.token, { scope, tripIds: trips, resource: h.a2aUrl });
    return c;
  };
  const rpc = async (token: string, method: string, params: unknown, headers: Record<string, string> = { 'A2A-Version': '1.0' }) => {
    const res = await fetch(h.a2aUrl, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: id(), method, params }) });
    return { status: res.status, body: await res.json().catch(() => null) as any, headers: res.headers };
  };
  const send = (token: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}, text?: string) =>
    rpc(token, 'SendMessage', { message: { messageId: id(), role: 'ROLE_USER', parts: [...(text ? [{ text }] : []), { data }], ...extra } });
  const artifactData = (task: any) => task.artifacts?.[0]?.parts?.[0]?.data;

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ola', lastName: 'Agent', email: `a2a-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Mia', lastName: 'Agent', email: `a2a-member-${stamp}@example.com`, password: 'secret123' });
    await setFlag('agent_mcp_server', true);
    await setFlag('agent_a2a_server', true);
    await setFlag('itinerary_drafts', true);
    await setFlag('agent_share_requests', true);
  });
  beforeEach(async () => { tripId = await newTrip(`A2A trip ${Date.now()}`); });
  afterAll(async () => { await h.close(); });

  it('publishes a public Agent Card that declares only what is implemented', async () => {
    const res = await fetch(`${h.origin}/.well-known/agent-card.json`);
    expect(res.status).toBe(200);
    const card = await res.json();
    expect(JSON.stringify(card)).toContain('JSONRPC');
    expect(card.supportedInterfaces[0].url).toBe(h.a2aUrl);
    expect(card.supportedInterfaces[0].protocolVersion).toBe('1.0');
    expect(card.skills.map((s: any) => s.id).sort()).toEqual(['itinerary-feedback', 'itinerary-intake', 'share-itinerary', 'trip-context']);
    expect(card.capabilities.streaming).toBeFalsy();
    expect(card.capabilities.pushNotifications).toBeFalsy();
    expect(JSON.stringify(card)).toContain(`${h.a2aUrl}/schemas/itinerary-v1.json`);
    expect(JSON.stringify(card)).not.toContain(tripId);
    const schema = await fetch(`${h.a2aUrl}/schemas/itinerary-v1.json`);
    expect(schema.status).toBe(200);
    expect((await schema.json()).type).toBe('object');
  });

  it('is invisible while its flag is off', async () => {
    await setFlag('agent_a2a_server', false);
    try {
      expect((await fetch(`${h.origin}/.well-known/agent-card.json`)).status).toBe(404);
      expect((await fetch(h.a2aUrl, { method: 'POST' })).status).toBe(404);
    } finally { await setFlag('agent_a2a_server', true); }
  });

  it('challenges without a token, and binds tokens to their own resource', async () => {
    const none = await fetch(h.a2aUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource/a2a');
    const meta = await (await fetch(`${h.origin}/.well-known/oauth-protected-resource/a2a`)).json();
    expect(meta.resource).toBe(h.a2aUrl);

    const forA2a = await connect(member, [tripId]);
    const forMcp = await connectAssistant(h, member.token, { scope: SCOPES, tripIds: [tripId] });
    // an MCP token is refused at /a2a, and an A2A token at /mcp
    expect((await rpc(forMcp.accessToken, 'GetTask', { id: id() })).status).toBe(401);
    const mcpWithA2a = await fetch(h.mcpUrl, { method: 'POST', headers: { authorization: `Bearer ${forA2a.accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(mcpWithA2a.status).toBe(401);
  });

  it('requires the A2A-Version header and refuses streaming', async () => {
    const { accessToken } = await connect(member, [tripId]);
    const old = await rpc(accessToken, 'GetTask', { id: id() }, {});
    expect(JSON.stringify(old.body)).toMatch(/-32009|VERSION|-32601/);
    const stream = await rpc(accessToken, 'SendStreamingMessage', { message: { messageId: id(), role: 'ROLE_USER', parts: [{ data: { skill: 'trip-context', tripId } }] } });
    expect(stream.body.error.code).toBe(-32004);
  });

  it('answers trip-context with a completed task, and shows costs only with costs:read', async () => {
    const withCosts = await connect(member, [tripId]);
    const first = await send(withCosts.accessToken, { skill: 'trip-context', tripId });
    expect(first.status).toBe(200);
    const task = first.body.result.task;
    expect(task.status.state).toBe('TASK_STATE_COMPLETED');
    const context = artifactData(task);
    expect(context.schema).toBe('wb-trip-context/v1');
    expect(context.trip).toBeTruthy();

    const without = await connect(member, [tripId], 'trips:read');
    const second = await send(without.accessToken, { skill: 'trip-context', tripId });
    expect(artifactData(second.body.result.task).costs).toBeUndefined();
  });

  it('asks for input on a conflicting draft and accepts a corrected itinerary on the same task', async () => {
    const { accessToken } = await connect(member, [tripId]);
    const bad = itinerary(tripId);
    const first = bad.days[0].items[0];
    first.wbTarget = { type: 'activity', id: 'no-such-activity' }; // points at nothing in the live trip
    const asked = (await send(accessToken, { skill: 'itinerary-intake', tripId, itinerary: bad })).body.result.task;
    expect(asked.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(asked.status.message.parts[0].text).toContain('conflict');
    const draft = artifactData(asked);
    expect(draft.conflicts.length).toBeGreaterThan(0);
    // A new task is not needed: the corrected itinerary goes on the waiting task and replaces the same draft.
    const fixed = (await send(accessToken, { skill: 'itinerary-intake', tripId, itinerary: itinerary(tripId) }, { taskId: asked.id, contextId: asked.contextId })).body.result.task;
    expect(fixed.id).toBe(asked.id);
    expect(fixed.status.state).toBe('TASK_STATE_COMPLETED');
    const done = fixed.artifacts.map((a: any) => a.parts[0].data).filter((d: any) => d.draftId).pop();
    expect(done.draftId).toBe(draft.draftId);
    expect(done.revision).toBeGreaterThan(draft.revision);
    expect(done.conflicts).toEqual([]);
    // Another traveler's connection cannot add to that task.
    const other = await connect(member, [tripId]);
    const stolen = await send(other.accessToken, { skill: 'itinerary-intake', tripId, itinerary: itinerary(tripId) }, { taskId: asked.id, contextId: asked.contextId });
    expect(stolen.body.result?.task?.id).not.toBe(asked.id);
  });

  it('saves a private draft from itinerary-intake, once per message', async () => {
    const { accessToken } = await connect(member, [tripId]);
    const messageId = id();
    const message = { messageId, role: 'ROLE_USER', parts: [{ text: 'A relaxed Paris plan' }, { data: { skill: 'itinerary-intake', tripId, itinerary: itinerary(tripId) } }] };
    const first = await rpc(accessToken, 'SendMessage', { message });
    const task1 = first.body.result.task;
    expect(task1.status.state).toBe('TASK_STATE_COMPLETED');
    const result = artifactData(task1);
    expect(result.draftId).toBeTruthy();
    expect(result.reviewUrl).toContain(`/app/trips/${tripId}/drafts/${result.draftId}`);
    const again = await rpc(accessToken, 'SendMessage', { message });
    expect(artifactData(again.body.result.task).draftId).toBe(result.draftId);
    expect(artifactData(again.body.result.task).replayed).toBe(true);
    // it is the traveler's private draft written through A2A
    const stored = await db.itineraryDraftStore().getItineraryDraft(result.draftId);
    expect(stored?.source.kind).toBe('a2a');
    expect(stored?.visibility).toBe('private');
    expect(stored?.createdBy).toBe(member.userId);
    // nothing in the live trip changed
    expect((await db.listActivities(member.userId, tripId)).length).toBe(0);
  });

  it('reads feedback on its own draft and refuses a skill the grant lacks', async () => {
    const { accessToken } = await connect(member, [tripId]);
    const made = artifactData((await send(accessToken, { skill: 'itinerary-intake', tripId, itinerary: itinerary(tripId) })).body.result.task);
    const feedback = await send(accessToken, { skill: 'itinerary-feedback', tripId, draftId: made.draftId });
    expect(feedback.body.result.task.status.state).toBe('TASK_STATE_COMPLETED');
    expect(artifactData(feedback.body.result.task).draft.id).toBe(made.draftId);
    const noShare = await connect(member, [tripId], 'trips:read');
    const refused = await send(noShare.accessToken, { skill: 'share-itinerary', tripId, mode: 'follow_link' });
    expect(refused.body.result.message).toBeTruthy();
    expect(JSON.stringify(refused.body.result.message)).toContain('INSUFFICIENT_SCOPE');
    expect(refused.body.result.task).toBeUndefined();
  });

  it('stages a share request that nothing acts on until the owner approves', async () => {
    const { accessToken } = await connect(member, [tripId]);
    const res = await send(accessToken, { skill: 'share-itinerary', tripId, mode: 'invites', recipients: [{ email: 'friend@example.com', role: 'follower' }] });
    const out = artifactData(res.body.result.task);
    expect(out.status).toBe('pending');
    expect(out.reviewUrl).toContain(`/app/trips/${tripId}/share-requests/`);
    const req = await db.agentAuthStore().getShareRequest(out.requestId);
    expect(req?.status).toBe('pending');
  });

  it('refuses unknown skills, bad input and trips the grant does not include, keeping no task', async () => {
    const { accessToken } = await connect(member, [tripId]);
    const other = await newTrip(`Other ${Date.now()}`);
    const unknown = await send(accessToken, { skill: 'delete-everything', tripId });
    expect(JSON.stringify(unknown.body.result.message)).toContain('UNKNOWN_SKILL');
    const bad = await send(accessToken, { skill: 'trip-context' });
    expect(JSON.stringify(bad.body.result.message)).toContain('INVALID_INPUT');
    const outside = await send(accessToken, { skill: 'trip-context', tripId: other });
    expect(JSON.stringify(outside.body.result.message)).toContain('TRIP_NOT_FOUND');
    const strangerTrip = await send(accessToken, { skill: 'trip-context', tripId: randomUUID() });
    expect(JSON.stringify(strangerTrip.body.result.message)).toContain('TRIP_NOT_FOUND');
    expect((await rpc(accessToken, 'ListTasks', {})).body.result.tasks).toEqual([]);
  });

  it('keeps tasks to their own grant, and ends access when the traveler leaves the trip', async () => {
    const a = await connect(member, [tripId]);
    const b = await connect(member, [tripId]);
    const task = (await send(a.accessToken, { skill: 'trip-context', tripId })).body.result.task;
    expect((await rpc(a.accessToken, 'GetTask', { id: task.id })).body.result.id).toBe(task.id);
    // another connection of the same person
    expect((await rpc(b.accessToken, 'GetTask', { id: task.id })).body.error.code).toBe(-32001);
    expect((await rpc(b.accessToken, 'ListTasks', {})).body.result.tasks).toEqual([]);
    expect((await rpc(a.accessToken, 'ListTasks', {})).body.result.tasks.map((t: any) => t.id)).toContain(task.id);
    // the person is removed from the trip: the id alone grants nothing
    const groupId = await groupIdForTrip(tripId);
    const row = (await db.listGroupMembers(groupId, owner.userId)).find((m: any) => m.userId === member.userId)!;
    expect((await fetch(`${h.origin}/api/groups/${groupId}/members/${row.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${owner.token}` } })).status).toBe(204);
    expect((await rpc(a.accessToken, 'GetTask', { id: task.id })).body.error.code).toBe(-32001);
    expect((await rpc(a.accessToken, 'ListTasks', {})).body.result.tasks).toEqual([]);
    // and a message that continues the task cannot reach it either
    const follow = await send(a.accessToken, { skill: 'trip-context', tripId }, { taskId: task.id, contextId: task.contextId });
    expect(follow.body.error).toBeTruthy();
  });

  it('binds a context to one trip and one grant, and cannot cancel a finished task', async () => {
    const a = await connect(member, [tripId]);
    const second = await newTrip(`Second ${Date.now()}`);
    const both = await connect(member, [tripId, second]);
    const task = (await send(both.accessToken, { skill: 'trip-context', tripId })).body.result.task;
    const switched = await send(both.accessToken, { skill: 'trip-context', tripId: second }, { contextId: task.contextId });
    expect(JSON.stringify(switched.body.result.message)).toContain('CONTEXT_NOT_AVAILABLE');
    const stolen = await send(a.accessToken, { skill: 'trip-context', tripId }, { contextId: task.contextId });
    expect(JSON.stringify(stolen.body.result.message)).toContain('CONTEXT_NOT_AVAILABLE');
    const cancel = await rpc(both.accessToken, 'CancelTask', { id: task.id });
    expect(cancel.body.error.code).toBe(-32002);
  });

  it('hides costs from a stored task once the grant can no longer read them', async () => {
    const connected = await connect(member, [tripId]);
    const task = (await send(connected.accessToken, { skill: 'trip-context', tripId })).body.result.task;
    expect(artifactData(task).costs).toBeTruthy();
    const grants = await db.agentAuthStore().listAgentGrantsForUser(member.userId);
    const grant = grants.find((g) => g.clientId === connected.clientId)!;
    await db.agentAuthStore().putAgentGrant({ ...grant, scopes: grant.scopes.filter((scope) => scope !== 'costs:read') });
    const reread = (await rpc(connected.accessToken, 'GetTask', { id: task.id })).body.result;
    expect(artifactData(reread).costs).toBeUndefined();
    expect(JSON.stringify(reread)).not.toContain('lodgingTotal');
    const listed = (await rpc(connected.accessToken, 'ListTasks', { includeArtifacts: true })).body.result.tasks[0];
    expect(JSON.stringify(listed)).not.toContain('lodgingTotal');
  });

  it('works with the pinned SDK client: card discovery, SendMessage and GetTask', async () => {
    const { ClientFactory, ClientFactoryOptions, JsonRpcTransportFactory } = require('@a2a-js/sdk/client');
    const { accessToken } = await connect(member, [tripId]);
    const authed = ((input: any, init: any = {}) => fetch(input, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${accessToken}` } })) as typeof fetch;
    const factory = new ClientFactory(ClientFactoryOptions.createFrom(ClientFactoryOptions.default, { transports: [new JsonRpcTransportFactory({ fetchImpl: authed })], cardResolver: undefined }));
    const client = await factory.createFromUrl(h.origin);
    const result: any = await client.sendMessage({
      tenant: '', configuration: undefined, metadata: undefined,
      message: { messageId: id(), contextId: '', taskId: '', role: 1, parts: [{ content: { $case: 'data', value: { skill: 'trip-context', tripId } }, metadata: undefined, filename: '', mediaType: 'application/json' }], metadata: undefined, extensions: [], referenceTaskIds: [] },
    });
    const task = result.payload?.value ?? result;
    expect(task.status.state).toBe(3);
    const fetched: any = await client.getTask({ tenant: '', id: task.id });
    expect(fetched.id).toBe(task.id);
    expect(fetched.artifacts[0].parts[0].content.value.schema).toBe('wb-trip-context/v1');
  });

  it('writes the same draft over MCP and A2A with the same checks', async () => {
    const a2a = await connect(member, [tripId]);
    const mcpToken = await connectAssistant(h, member.token, { scope: SCOPES, tripIds: [tripId] });
    const client = await mcpClient(h, mcpToken.accessToken);
    const viaMcp = await callTool(client, 'propose_itinerary', { tripId, operationKey: id(), itinerary: itinerary(tripId) });
    expect(viaMcp.isError).toBe(false);
    const viaA2a = artifactData((await send(a2a.accessToken, { skill: 'itinerary-intake', tripId, itinerary: itinerary(tripId) })).body.result.task);
    expect(Object.keys(viaA2a).sort()).toEqual(Object.keys(viaMcp.body).sort());
  });
});
