import { decideProposal } from '../../src/agents/core/proposalDecisions';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { shareDraft } from '../../src/agents/core/itineraryDraftService';
import { notificationRepository } from '../../src/services/notificationRepository';
import { dispatchDraftEvents } from '../../src/agents/core/draftOutboxDispatcher';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient, toolNames } from './agentToolHarness';

// Plan 3.6: the write tools over the real OAuth flow and the real /mcp endpoint.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const WRITE_SCOPES = 'trips:read itinerary:draft feedback:read costs:read';
const drain = async () => { for (let i = 0; i < 5 && (await dispatchDraftEvents({ limit: 100 })) > 0; i += 1) { /* drain */ } };
const key = () => randomUUID();

describe('MCP write tools', () => {
  let h: Harness;
  let owner: { token: string; userId: string };
  let member: { token: string; userId: string };
  let tripId: string;
  let itinerary: any;
  const post = (token: string, p: string, body: unknown) => fetch(`${h.origin}${p}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

  const newTrip = async (name: string) => {
    const group = (await post(owner.token, '/api/groups', { name: `${name} group` })).body;
    const id = (await post(owner.token, '/api/trips', { groupId: group.id, name, destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' })).body.id as string;
    await addTripMember(id, member.userId);
    return id;
  };
  const connect = async (who: { token: string }, trips: string[], scope = WRITE_SCOPES) => {
    const connected = await connectAssistant(h, who.token, { scope, tripIds: trips });
    return mcpClient(h, connected.accessToken);
  };
  const propose = (client: any, extra: Record<string, unknown> = {}) =>
    callTool(client, 'propose_itinerary', { tripId, operationKey: key(), itinerary: itinerary(tripId), ...extra });
  /** Only a person can share: the app calls this with the traveler's own session. */
  const shareAsPerson = async (trip: string, draftId: string, revision = 1) =>
    expect(await post(owner.token, `/api/trips/${trip}/itinerary-drafts/${draftId}/share`, { revision })).toMatchObject({ status: 200, body: { draft: { visibility: 'group' } } });
  const liveCounts = async () => ({
    activities: (await db.listActivities(owner.userId, tripId)).length,
    expenses: (await db.listExpenses(owner.userId, tripId)).length,
  });

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Writes', email: `writes-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Writes', email: `writes-member-${stamp}@example.com`, password: 'secret123' });
    itinerary = (id: string) => ({ ...JSON.parse(JSON.stringify(fixture.payload)), tripId: id });
    await db.setFeatureFlag('agent_mcp_server', true, null);
    await db.setFeatureFlag('itinerary_drafts', true, null);
    clearFeatureFlagCacheForTesting();
  });
  // Each test gets its own trip: a person may have only five open drafts on one.
  let trips = 0;
  beforeEach(async () => { trips += 1; tripId = await newTrip(`Writes trip ${trips}`); });
  afterAll(async () => { await h.close(); });

  it('shows only the tools and prompts the grant allows', async () => {
    const readOnly = await connect(owner, [tripId], 'trips:read');
    expect(await toolNames(readOnly)).toEqual(['get_itinerary', 'get_trip_context', 'list_trips', 'search_attractions']);
    expect((await readOnly.listPrompts()).prompts).toEqual([]);
    await readOnly.close();

    const writer = await connect(owner, [tripId]);
    expect(await toolNames(writer)).toEqual(expect.arrayContaining(['propose_itinerary', 'save_places_to_draft', 'save_bookings_to_draft', 'revise_itinerary', 'fork_itinerary_draft', 'share_draft_with_group', 'get_feedback']));
    expect(await toolNames(writer)).not.toContain('create_trip');
    expect((await writer.listPrompts()).prompts.map((p) => p.name).sort()).toEqual(['fit_around_bookings', 'import_from_email', 'incorporate_group_feedback', 'plan_trip', 'refine_day', 'save_places', 'suggest_for_today']);
    // Descriptions are static text: no trip content ever appears in them.
    const text = JSON.stringify((await writer.listTools()).tools) + JSON.stringify((await writer.listPrompts()).prompts);
    expect(text).not.toContain('Writes trip');
    const prompt = await writer.getPrompt({ name: 'plan_trip', arguments: { tripId } });
    expect(JSON.stringify(prompt)).not.toContain('Writes trip');
    expect(JSON.stringify(prompt)).toContain('propose_itinerary');
    const emailPrompt = await writer.getPrompt({ name: 'import_from_email', arguments: { tripId } });
    expect(JSON.stringify(emailPrompt)).toContain('save_bookings_to_draft');
    expect(JSON.stringify(emailPrompt)).toContain('messageId');
    const todayPrompt = await writer.getPrompt({ name: 'suggest_for_today', arguments: { tripId } });
    expect(JSON.stringify(todayPrompt)).toContain('currentDayNumber');
    await writer.close();
  });

  it('saves a private draft, never touches the live trip, and is repeat-safe', async () => {
    const before = await liveCounts();
    const writer = await connect(owner, [tripId]);
    const request = { tripId, operationKey: key(), itinerary: itinerary(tripId) };
    const first = await callTool(writer, 'propose_itinerary', request);
    expect(first.isError).toBe(false);
    expect(first.body).toMatchObject({ revision: 1, visibility: 'private', replayed: false });
    expect(first.body.reviewUrl).toContain(`/app/trips/${tripId}/drafts/${first.body.draftId}`);
    expect(first.body.diffSummary.added).toBeGreaterThan(0);

    const again = await callTool(writer, 'propose_itinerary', request);
    expect(again.body).toMatchObject({ draftId: first.body.draftId, replayed: true });
    const changed = await callTool(writer, 'propose_itinerary', { ...request, itinerary: { ...itinerary(tripId), summary: 'A different plan' } });
    expect(changed.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    expect(await liveCounts()).toEqual(before);
    await writer.close();
  });

  it('keeps a private draft from other travelers, and shows hasDraft only to its author', async () => {
    const writer = await connect(owner, [tripId]);
    const made = await propose(writer);
    const theirs = await connect(member, [tripId]);
    const peek = await callTool(theirs, 'get_itinerary', { tripId, draftId: made.body.draftId });
    expect(peek.body.error.code).toBe('DRAFT_NOT_FOUND');
    const trips = await callTool(theirs, 'list_trips');
    expect(trips.body.trips.find((t: any) => t.id === tripId).hasDraft).toBe(false);
    const feedback = await callTool(theirs, 'get_feedback', { tripId, draftId: made.body.draftId });
    expect(feedback.body.error.code).toBe('DRAFT_NOT_FOUND');
    await writer.close(); await theirs.close();
  });

  it('revises with patch operations, rejects a stale base and replays a lost response', async () => {
    const writer = await connect(owner, [tripId]);
    const made = await propose(writer);
    const draftId = made.body.draftId;
    const operations = [
      { op: 'add_item', day: { date: '2027-04-14' }, item: { ref: 'itm_new_cafe', kind: 'activity', title: 'Musée d\'Orsay', time: '10:00', durationMinutes: 120 } },
      { op: 'update_item', ref: 'itm_louvre', set: { time: '11:00', notes: 'Later start.' } },
      { op: 'move_item', ref: 'itm_falafel', toDay: { date: '2027-04-13' }, position: 0 },
      { op: 'set_day_theme', day: { date: '2027-04-14' }, theme: 'Art day' },
    ];
    const revise = { tripId, draftId, basedOnRevision: 1, operationKey: key(), operations };
    const second = await callTool(writer, 'revise_itinerary', revise);
    expect(second.body).not.toHaveProperty('error');
    expect(second).toMatchObject({ isError: false });
    expect(second.body).toMatchObject({ revision: 2, replayed: false });

    const read = await callTool(writer, 'get_itinerary', { tripId, draftId });
    const days = read.body.itinerary.days;
    const byDate = (date: string) => days.find((d: any) => d.date === date);
    expect(byDate('2027-04-14').theme).toBe('Art day');
    expect(byDate('2027-04-14').items.map((i: any) => i.ref)).toContain('itm_new_cafe');
    expect(byDate('2027-04-13').items[0].ref).toBe('itm_falafel');
    expect(byDate('2027-04-12').items.find((i: any) => i.ref === 'itm_louvre')).toMatchObject({ time: '11:00', notes: 'Later start.' });

    // The response to the first call was lost: the same call again returns revision 2, writes no revision 3.
    const retry = await callTool(writer, 'revise_itinerary', revise);
    expect(retry.body).toMatchObject({ revision: 2, replayed: true });
    // A different change on the old base is a conflict that says where the draft is now.
    const stale = await callTool(writer, 'revise_itinerary', { ...revise, operationKey: key(), operations: [{ op: 'set_day_theme', day: { date: '2027-04-12' }, theme: 'Other' }] });
    expect(stale.body.error.code).toBe('REVISION_CONFLICT');
    expect(stale.body.error.message).toContain('revision 2');
    await writer.close();
  });

  // Shared by two tests: this suite is close to the limit of 20 new assistants a minute.
  let sharedWriter: Awaited<ReturnType<typeof mcpClient>> | null = null;
  const allTripsWriter = async () => {
    sharedWriter ??= await connectAssistant(h, owner.token, { scope: WRITE_SCOPES, allTrips: true }).then((c) => mcpClient(h, c.accessToken));
    return sharedWriter;
  };
  afterAll(async () => { await sharedWriter?.close(); });

  it('rejects patches that change identity, repeat a ref, or break the schema', async () => {
    const writer = await allTripsWriter();
    const draftId = (await propose(writer)).body.draftId;
    const base = { tripId, draftId, basedOnRevision: 1 };
    const locked = await callTool(writer, 'revise_itinerary', { ...base, operationKey: key(), operations: [{ op: 'update_item', ref: 'itm_louvre', set: { ref: 'other' } }] });
    expect(locked.body.error.code).toBe('INVALID_PATCH');
    const duplicate = await callTool(writer, 'revise_itinerary', { ...base, operationKey: key(), operations: [{ op: 'add_item', day: { date: '2027-04-12' }, item: { ref: 'itm_louvre', kind: 'note', title: 'Again' } }] });
    expect(duplicate.body.error.code).toBe('INVALID_PATCH');
    const missing = await callTool(writer, 'revise_itinerary', { ...base, operationKey: key(), operations: [{ op: 'remove_item', ref: 'nope' }] });
    expect(missing.body.error.code).toBe('INVALID_PATCH');
    const outside = await callTool(writer, 'revise_itinerary', { ...base, operationKey: key(), operations: [{ op: 'update_item', ref: 'itm_louvre', set: { time: '25:99' } }] });
    expect(outside.body.error.code).toBe('INVALID_ITINERARY');
    // Nothing was written by any of them.
    expect((await callTool(writer, 'get_itinerary', { tripId, draftId })).body.draft.revision).toBe(1);
  });

  it('lets a connection revise only what it wrote: others fork the shared draft instead', async () => {
    const first = await connect(owner, [tripId]);
    const second = await connect(owner, [tripId]); // the same person, a different connection
    const theirs = await connect(member, [tripId]);
    const draftId = (await propose(first)).body.draftId;
    const patch = { tripId, draftId, basedOnRevision: 1, operationKey: key(), operations: [{ op: 'set_day_theme', day: { date: '2027-04-12' }, theme: 'Mine' }] };

    expect((await callTool(second, 'revise_itinerary', patch)).body.error.code).toBe('DRAFT_NOT_YOURS');
    // Private: the member cannot even fork it.
    expect((await callTool(theirs, 'fork_itinerary_draft', { tripId, draftId, operationKey: key() })).body.error.code).toBe('DRAFT_NOT_FOUND');

    await shareAsPerson(tripId, draftId);
    // Shared: the member sees it but cannot revise someone else's draft.
    expect((await callTool(theirs, 'get_itinerary', { tripId, draftId })).isError).toBe(false);
    expect((await callTool(theirs, 'revise_itinerary', { ...patch, operationKey: key() })).body.error.code).toBe('DRAFT_NOT_YOURS');

    const forkKey = key();
    const fork = await callTool(theirs, 'fork_itinerary_draft', { tripId, draftId, operationKey: forkKey });
    expect(fork.isError).toBe(false);
    expect(fork.body).toMatchObject({ visibility: 'private', forkedFrom: { draftId, revision: 1 } });
    expect(fork.body.draftId).not.toBe(draftId);
    const forkAgain = await callTool(theirs, 'fork_itinerary_draft', { tripId, draftId, operationKey: forkKey });
    expect(forkAgain.body.draftId).toBe(fork.body.draftId);

    const revised = await callTool(theirs, 'revise_itinerary', { tripId, draftId: fork.body.draftId, basedOnRevision: 1, operationKey: key(), operations: patch.operations });
    expect(revised.body.revision).toBe(2);
    // The source draft did not move.
    expect((await callTool(first, 'get_itinerary', { tripId, draftId })).body.draft.revision).toBe(1);
    await first.close(); await second.close(); await theirs.close();
  });

  it('cannot share a draft: it only returns the link where the traveler decides', async () => {
    const writer = await connect(owner, [tripId]);
    const draftId = (await propose(writer)).body.draftId;
    const asked = await callTool(writer, 'share_draft_with_group', { tripId, draftId });
    expect(asked.body).toMatchObject({ requiresHumanApproval: true, visibility: 'private' });
    expect(asked.body.reviewUrl).toContain(draftId);
    expect((await fetch(`${h.origin}/api/trips/${tripId}/itinerary-drafts/${draftId}`, { headers: { authorization: `Bearer ${member.token}` } })).status).toBe(404);
    await expect(shareDraft({ userId: owner.userId, kind: 'agent' } as any, tripId, draftId)).rejects.toMatchObject({ code: 'HUMAN_REVIEW_REQUIRED' });

    // The person approves what they saw: a revision written meanwhile stops the sharing.
    const patch = { tripId, draftId, operations: [{ op: 'set_day_theme', day: { date: '2027-04-12' }, theme: 'Newer' }] };
    expect((await callTool(writer, 'revise_itinerary', { ...patch, basedOnRevision: 1, operationKey: key() })).body.revision).toBe(2);
    expect(await post(owner.token, `/api/trips/${tripId}/itinerary-drafts/${draftId}/share`, { revision: 1 })).toMatchObject({ status: 409, body: { code: 'REVISION_CONFLICT' } });
    await shareAsPerson(tripId, draftId, 2);
    expect((await callTool(writer, 'share_draft_with_group', { tripId, draftId })).body).toMatchObject({ requiresHumanApproval: false, visibility: 'group' });

    // Once the group sees it, the assistant continues in a private copy.
    expect((await callTool(writer, 'revise_itinerary', { ...patch, basedOnRevision: 2, operationKey: key() })).body.error.code).toBe('DRAFT_SHARED');
    const copy = await callTool(writer, 'fork_itinerary_draft', { tripId, draftId, operationKey: key() });
    expect(copy.body.visibility).toBe('private');
    expect((await callTool(writer, 'revise_itinerary', { ...patch, draftId: copy.body.draftId, basedOnRevision: 1, operationKey: key() })).body.revision).toBe(2);
    await writer.close();
  });

  it('never adds saved places to a draft the group can see, and still recognises a retry', async () => {
    const writer = await connect(owner, [tripId]);
    const save = { tripId, operationKey: key(), day: { date: '2027-04-12' }, places: [{ title: 'Cafe One' }] };
    const first = await callTool(writer, 'save_places_to_draft', save);
    const more = { tripId, operationKey: key(), day: { date: '2027-04-12' }, places: [{ title: 'Cafe Two' }] };
    expect((await callTool(writer, 'save_places_to_draft', more)).body).toMatchObject({ draftId: first.body.draftId, revision: 2 });
    await shareAsPerson(tripId, first.body.draftId, 2);

    expect((await callTool(writer, 'save_places_to_draft', save)).body).toMatchObject({ draftId: first.body.draftId, replayed: true });
    expect((await callTool(writer, 'save_places_to_draft', more)).body).toMatchObject({ draftId: first.body.draftId, revision: 2, replayed: true });
    const next = await callTool(writer, 'save_places_to_draft', { tripId, operationKey: key(), day: { date: '2027-04-13' }, places: [{ title: 'Cafe Three' }] });
    expect(next.body).toMatchObject({ visibility: 'private' });
    expect(next.body.draftId).not.toBe(first.body.draftId);
    await writer.close();
  });

  it('notifies the group exactly once when a draft is shared, and only in-app for revisions', async () => {
    const tripForNotice = await newTrip('Notice trip');
    const writer = await connectAssistant(h, owner.token, { scope: WRITE_SCOPES, tripIds: [tripForNotice] }).then((c) => mcpClient(h, c.accessToken));
    const made = await callTool(writer, 'propose_itinerary', { tripId: tripForNotice, operationKey: key(), itinerary: itinerary(tripForNotice) });
    await drain();
    const inboxOf = async () => (await notificationRepository().listNotifications(member.userId, { limit: 100 })).filter((n: any) => JSON.stringify(n).includes(tripForNotice));
    expect(await inboxOf()).toHaveLength(0); // private: nothing reaches the group

    await shareAsPerson(tripForNotice, made.body.draftId);
    await shareAsPerson(tripForNotice, made.body.draftId); // idempotent
    await drain();
    expect((await inboxOf()).filter((n: any) => n.category === 'itinerary_draft_shared')).toHaveLength(1);

    expect((await post(owner.token, `/api/trips/${tripForNotice}/itinerary-drafts/${made.body.draftId}/revisions`, { payload: { ...itinerary(tripForNotice), basedOnRevision: 1 } })).status).toBe(201);
    await drain();
    const after = await inboxOf();
    expect(after.filter((n: any) => n.category === 'itinerary_draft_shared')).toHaveLength(1);
    expect(after.filter((n: any) => n.category === 'itinerary_draft_revised')).toHaveLength(1);

    // The group sees the share in the trip feed, with the connection named and the person as actor.
    const feed = await db.listTripActivity(tripForNotice, { limit: 20 });
    const entry = feed.events.find((e) => e.type === 'ITINERARY_DRAFT_SHARED');
    expect(entry).toBeTruthy();
    expect(entry?.actorUserId).toBe(owner.userId);
    expect(entry?.metadata.connection).toBe('Test Assistant');
    expect(feed.events.filter((e) => e.type === 'ITINERARY_DRAFT_SHARED')).toHaveLength(1);
    await writer.close();
  });

  it('returns feedback without other travelers\' identities, and advances with its cursor', async () => {
    const writer = await connect(owner, [tripId]);
    const draftId = (await propose(writer)).body.draftId;
    await shareAsPerson(tripId, draftId);
    const react = await post(member.token, `/api/trips/${tripId}/itinerary-drafts/${draftId}/feedback`, { revision: 1, kind: 'reaction', itemRef: 'itm_louvre', value: -1 });
    expect(react).toMatchObject({ status: 201 });
    await post(member.token, `/api/trips/${tripId}/itinerary-drafts/${draftId}/feedback`, { revision: 1, kind: 'comment', itemRef: 'itm_louvre', value: 'Too early for us.' });

    const first = await callTool(writer, 'get_feedback', { tripId, draftId });
    expect(first.body.feedback.map((f: any) => f.kind)).toEqual(['reaction', 'comment']);
    expect(first.body.feedback.every((f: any) => f.byYou === false)).toBe(true);
    expect(JSON.stringify(first.body)).not.toContain(member.userId);
    expect(first.body.notice).toContain('untrusted_user_content');
    const next = await callTool(writer, 'get_feedback', { tripId, draftId, cursor: first.body.cursor });
    expect(next.body.feedback).toEqual([]);

    // Dismissing a proposal reaches the assistant as a plain decision, not as stored text.
    const view = await (await fetch(`${h.origin}/api/trips/${tripId}/itinerary-drafts/${draftId}`, { headers: { authorization: `Bearer ${member.token}` } })).json();
    const op = view.diff.operations.find((o: any) => o.ref === 'itm_louvre');
    await decideProposal({ userId: member.userId, kind: 'human' }, tripId, draftId, 1, op.id, 'dismissed');
    const decided = await callTool(writer, 'get_feedback', { tripId, draftId, cursor: first.body.cursor });
    expect(decided.body.feedback).toEqual([expect.objectContaining({ kind: 'decision', value: 'dismissed', itemRef: 'itm_louvre', byYou: false })]);
    expect(JSON.stringify(decided.body)).not.toContain('proposal:decision');
    await writer.close();
  });

  it('needs the feedback and draft scopes', async () => {
    const readOnly = await connect(owner, [tripId], 'trips:read');
    expect(await toolNames(readOnly)).not.toContain('get_feedback');
    const noFeedback = await connect(owner, [tripId], 'trips:read itinerary:draft');
    const names = await toolNames(noFeedback);
    expect(names).toContain('propose_itinerary');
    expect(names).not.toContain('get_feedback');
    expect((await noFeedback.listPrompts()).prompts.map((p) => p.name)).not.toContain('incorporate_group_feedback');
    await readOnly.close(); await noFeedback.close();
  });

  it('refuses every write tool when the itinerary_drafts flag is off, and when the grant lacks the trip', async () => {
    const writer = await connect(owner, [tripId]);
    const other = await newTrip('Not in the grant');
    expect((await callTool(writer, 'propose_itinerary', { tripId: other, operationKey: key(), itinerary: itinerary(other) })).body.error.code).toBe('TRIP_NOT_FOUND');
    await db.setFeatureFlag('itinerary_drafts', false, null);
    clearFeatureFlagCacheForTesting();
    const off = await propose(writer);
    expect(off.isError).toBe(true);
    expect(off.body.error.code).toBe('FEATURE_DISABLED');
    await db.setFeatureFlag('itinerary_drafts', true, null);
    clearFeatureFlagCacheForTesting();
    await writer.close();
  });

  it('keeps estimates out of the ledger: applying leaves cost at 0 and creates no expense', async () => {
    const trip = await newTrip('Estimates trip');
    const writer = await connectAssistant(h, owner.token, { scope: WRITE_SCOPES, tripIds: [trip] }).then((c) => mcpClient(h, c.accessToken));
    const made = await callTool(writer, 'propose_itinerary', { tripId: trip, operationKey: key(), itinerary: itinerary(trip) });
    expect(made.isError).toBe(false);
    const before = { expenses: (await db.listExpenses(owner.userId, trip)).length };
    const diff = (await (await fetch(`${h.origin}/api/trips/${trip}/itinerary-drafts/${made.body.draftId}`, { headers: { authorization: `Bearer ${owner.token}` } })).json()).diff;
    const adds = diff.operations.filter((op: any) => op.kind === 'add').map((op: any) => op.id);
    const applied = await post(owner.token, `/api/trips/${trip}/itinerary-drafts/${made.body.draftId}/apply`, { revision: 1, operationIds: adds, operationKey: key() });
    expect(applied.status).toBe(200);
    const louvre = (await db.listActivities(owner.userId, trip)).find((a: any) => /louvre/i.test(a.name));
    expect(louvre).toBeTruthy();
    expect(Number((louvre as any).cost ?? 0)).toBe(0);
    expect((await db.listExpenses(owner.userId, trip)).length).toBe(before.expenses);
    await writer.close();
  });

  it('drops estimates a grant without costs:read tries to write, and keeps the stored ones when revising', async () => {
    const trip = await newTrip('Costs trip');
    const noCosts = await connectAssistant(h, owner.token, { scope: 'trips:read itinerary:draft', tripIds: [trip] }).then((c) => mcpClient(h, c.accessToken));
    const made = await callTool(noCosts, 'propose_itinerary', { tripId: trip, operationKey: key(), itinerary: itinerary(trip) });
    expect(made.isError).toBe(false);
    const stored = (await (await fetch(`${h.origin}/api/trips/${trip}/itinerary-drafts/${made.body.draftId}`, { headers: { authorization: `Bearer ${owner.token}` } })).json()).revision.payload;
    const everyItem = [...stored.days.flatMap((d: any) => d.items), ...(stored.unscheduled ?? [])];
    expect(everyItem.some((item: any) => item.estimatedCost != null)).toBe(false);
    // And an update that tries to set one is ignored rather than stored.
    const revised = await callTool(noCosts, 'revise_itinerary', { tripId: trip, draftId: made.body.draftId, basedOnRevision: 1, operationKey: key(), operations: [{ op: 'update_item', ref: 'itm_louvre', set: { estimatedCost: 99, notes: 'ok' } }] });
    expect(revised.isError).toBe(false);
    const read = await callTool(noCosts, 'get_itinerary', { tripId: trip, draftId: made.body.draftId });
    expect(JSON.stringify(read.body)).not.toContain('estimatedCost');
    await noCosts.close();
  });

  it('never gives an assistant a confirmation number, and keeps it when the draft is replaced', async () => {
    const writer = await allTripsWriter();
    const booking = { kind: 'lodging', ref: 'hotel', title: 'Hotel Montmartre', checkInDate: '2027-04-12', checkOutDate: '2027-04-14', status: 'Booked', notes: 'PRIVATE-ROOM-NOTE-889', reference: 'SECRET-889', source: { kind: 'user', evidence: 'confirmation' } };
    const made = await callTool(writer, 'propose_itinerary', { tripId, operationKey: key(), itinerary: { ...itinerary(tripId), bookings: [booking] } });
    expect(made.isError).toBe(false);
    const draftId = made.body.draftId;
    const stored = async () => (await (await fetch(`${h.origin}/api/trips/${tripId}/itinerary-drafts/${draftId}`, { headers: { authorization: `Bearer ${owner.token}` } })).json()).revision.payload.bookings[0];
    expect((await stored()).reference).toBe('SECRET-889');

    const read = await callTool(writer, 'get_itinerary', { tripId, draftId });
    expect(read.body.itinerary.bookings[0].title).toBe('Hotel Montmartre');
    expect(JSON.stringify(read.body)).not.toContain('SECRET-889');
    expect(JSON.stringify(read.body)).not.toContain('PRIVATE-ROOM-NOTE-889');
    const resource = await writer.readResource({ uri: `wanderbunnies://trips/${tripId}/drafts/${draftId}` });
    expect(JSON.stringify(resource)).toContain('Hotel Montmartre');
    expect(JSON.stringify(resource)).not.toContain('SECRET-889');
    expect(JSON.stringify(resource)).not.toContain('PRIVATE-ROOM-NOTE-889');

    // What it read goes back with a change: the number it was not shown survives. An explicit null clears it.
    const { basePlanningRevision: _ignored, ...copy } = read.body.itinerary;
    const replace = (basedOnRevision: number, over: object) => callTool(writer, 'propose_itinerary', { tripId, draftId, operationKey: key(), itinerary: { ...copy, basedOnRevision, bookings: [{ ...copy.bookings[0], title: 'Hotel Montmartre, late arrival', ...over }] } });
    expect(await replace(1, {})).toMatchObject({ isError: false });
    expect(await stored()).toMatchObject({ title: 'Hotel Montmartre, late arrival', reference: 'SECRET-889', notes: 'PRIVATE-ROOM-NOTE-889' });
    expect(await replace(2, { reference: null, notes: null })).toMatchObject({ isError: false });
    expect((await stored()).reference ?? null).toBeNull();
    expect((await stored()).notes ?? null).toBeNull();
  });

  it('saves discovered places to a private draft, appends subsequent saves, replays safely, and preserves mapsUrl on apply', async () => {
    const trip = await newTrip('Maps spots trip');
    const writer = await connectAssistant(h, owner.token, { scope: 'trips:read itinerary:draft', tripIds: [trip] }).then((c) => mcpClient(h, c.accessToken));
    const mapsUrl = 'https://maps.app.goo.gl/cafeflore123';
    const firstKey = key();
    const firstReq = {
      tripId: trip,
      operationKey: firstKey,
      places: [{
        title: 'Cafe de Flore',
        activityType: 'Food & Drink',
        durationMinutes: 60,
        needsBooking: false,
        estimatedCost: 40,
        estimatedCostCurrency: 'EUR',
        location: {
          name: 'Cafe de Flore',
          address: '172 Bd Saint-Germain, 75006 Paris, France',
          lat: 48.854,
          lng: 2.3325,
          mapsUrl,
        },
        placeDetails: {
          openingHours: '07:30-01:30 daily',
          neighborhood: 'Saint-Germain-des-Prés',
          rating: 4.3,
          reviewCount: 15200,
          priceTier: '$$$',
          highlights: 'Iconic terrace seating',
          savedList: 'Paris Coffee',
          phone: null,
        },
        notes: 'Great for morning espresso.',
      }],
    };
    const first = await callTool(writer, 'save_places_to_draft', firstReq);
    expect(first.isError).toBe(false);
    expect(first.body.revision).toBe(1);
    expect(first.body.visibility).toBe('private');
    expect(first.body.replayed).toBe(false);
    expect(first.body.addedRefs).toHaveLength(1);
    // Live trip untouched before apply.
    expect((await db.listActivities(owner.userId, trip)).length).toBe(0);

    // Same operationKey + same request replays cleanly.
    const replay = await callTool(writer, 'save_places_to_draft', firstReq);
    expect(replay.isError).toBe(false);
    expect(replay.body.draftId).toBe(first.body.draftId);
    expect(replay.body.revision).toBe(1);
    expect(replay.body.replayed).toBe(true);

    // Same operationKey + different payload is an IDEMPOTENCY_CONFLICT.
    const conflict = await callTool(writer, 'save_places_to_draft', {
      tripId: trip,
      operationKey: firstKey,
      places: [{ title: 'Different Cafe' }],
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    // Second save without draftId appends to the same open draft and can target a specific dayNumber on a dated trip.
    const secondKey = key();
    const second = await callTool(writer, 'save_places_to_draft', {
      tripId: trip,
      operationKey: secondKey,
      day: { dayNumber: 1 },
      places: [{ title: 'Musée d\'Orsay', activityType: 'Ticketed Attraction', time: '10:00', durationMinutes: 150, needsBooking: true }],
    });
    expect(second.isError).toBe(false);
    expect(second.body.draftId).toBe(first.body.draftId);
    expect(second.body.revision).toBe(2);
    expect(second.body.replayed).toBe(false);

    // Replay of the append call also works cleanly.
    const secondReplay = await callTool(writer, 'save_places_to_draft', {
      tripId: trip,
      operationKey: secondKey,
      day: { dayNumber: 1 },
      places: [{ title: 'Musée d\'Orsay', activityType: 'Ticketed Attraction', time: '10:00', durationMinutes: 150, needsBooking: true }],
    });
    expect(secondReplay.isError).toBe(false);
    expect(secondReplay.body.revision).toBe(2);
    expect(secondReplay.body.replayed).toBe(true);

    // Without costs:read, estimates were stripped.
    const preview = await (await fetch(`${h.origin}/api/trips/${trip}/itinerary-drafts/${first.body.draftId}`, { headers: { authorization: `Bearer ${owner.token}` } })).json();
    expect(JSON.stringify(preview.revision.payload)).not.toContain('estimatedCost');

    // Applying persists coordinates and the Google Maps link into notes.
    const addIds = preview.diff.operations.filter((op: any) => op.kind === 'add').map((op: any) => op.id);
    const applied = await post(owner.token, `/api/trips/${trip}/itinerary-drafts/${first.body.draftId}/apply`, { revision: 2, operationIds: addIds, operationKey: key() });
    expect(applied.status).toBe(200);
    const saved = (await db.listActivities(owner.userId, trip)).find((a: any) => a.name === 'Cafe de Flore') as any;
    expect(saved).toBeTruthy();
    expect(saved.lat).toBeCloseTo(48.854, 4);
    expect(saved.lng).toBeCloseTo(2.3325, 4);
    expect(saved.coordinateSource).toBe('agent');
    expect(saved.notes).toContain('Great for morning espresso.');
    expect(saved.notes).toContain('Rating: 4.3★ (15,200 reviews) · $$$');
    expect(saved.notes).toContain('Hours: 07:30-01:30 daily');
    expect(saved.notes).toContain('Neighborhood: Saint-Germain-des-Prés');
    expect(saved.notes).toContain('Highlights: Iconic terrace seating');
    expect(saved.notes).toContain('Saved list: Paris Coffee');
    expect(saved.notes).toContain(`Google Maps: ${mapsUrl}`);
    // Unfilled optional fields are never rendered in notes.
    expect(saved.notes).not.toMatch(/Phone:|Transit:|Website:|Accessibility:|Booking tips:/);

    // Disallowed non-Google URLs are rejected.
    const badUrl = await callTool(writer, 'save_places_to_draft', {
      tripId: trip,
      operationKey: key(),
      places: [{ title: 'Bad Spot', location: { name: 'Bad', mapsUrl: 'https://evil.example.com/maps' } }],
    });
    expect(badUrl.isError).toBe(true);
    await writer.close();
  });

  it('saves bookings and activities via save_bookings_to_draft with foreign currency, wbTarget upserts, and replay safety', async () => {
    const confirmed = { kind: 'user', evidence: 'confirmation' };
    const trip = await newTrip('Email imports');
    const existingLodging = await db.insertLodging({
      userId: owner.userId,
      tripId: trip,
      status: 'Proposed',
      name: 'Hotel Montmartre',
      checkInDate: '2027-04-12',
      checkOutDate: '2027-04-15',
      rooms: 1,
      totalCost: 0,
      costPerNight: 0,
    });
    const writer = await connectAssistant(h, owner.token, { scope: `${WRITE_SCOPES} costs:read`, tripIds: [trip] }).then((c) => mcpClient(h, c.accessToken));

    const firstKey = key();
    const first = await callTool(writer, 'save_bookings_to_draft', {
      tripId: trip,
      operationKey: firstKey,
      title: 'Gmail confirmations',
      bookings: [
        {
          kind: 'lodging',
          title: 'Hotel Montmartre',
          wbTarget: { type: 'lodging', id: existingLodging.id },
          status: 'Booked',
          source: confirmed,
          checkInDate: '2027-04-12',
          checkOutDate: '2027-04-15',
          cost: 600,
          costCurrency: 'EUR',
          reference: 'HTL-889',
          refundBy: '2027-04-05',
          location: { address: '12 Rue Lepic, Paris', lat: 48.8842, lng: 2.3335, mapsUrl: 'https://maps.google.com/?q=48.8842,2.3335' },
        },
        {
          kind: 'transfer',
          title: 'AF 22 to Paris',
          status: 'Booked',
          source: confirmed,
          transferType: 'Flight',
          departureDate: '2027-04-12',
          departureTime: '08:00',
          from: 'JFK',
          arrivalDate: '2027-04-12',
          arrivalTime: '21:15',
          to: 'CDG',
          carrier: 'Air France',
          number: 'AF 22',
          reference: 'AFPNR9',
        },
      ],
      activities: [
        {
          day: { date: '2027-04-13' },
          title: 'Louvre Timed Entry',
          status: 'Booked',
          source: confirmed,
          time: '10:30',
          cost: 22,
          costCurrency: 'EUR',
          reference: 'LVR-42',
          freeCancelBy: '2027-04-11',
          bookedOn: '2027-01-15',
        },
      ],
    });
    expect(first.isError).toBe(false);
    expect(first.body).toMatchObject({ revision: 1, replayed: false });
    expect(first.body.addedRefs).toHaveLength(3);

    // Idempotent replay returns same draft & revision.
    const replay = await callTool(writer, 'save_bookings_to_draft', {
      tripId: trip,
      operationKey: firstKey,
      title: 'Gmail confirmations',
      bookings: [
        {
          kind: 'lodging',
          title: 'Hotel Montmartre',
          wbTarget: { type: 'lodging', id: existingLodging.id },
          status: 'Booked',
          source: confirmed,
          checkInDate: '2027-04-12',
          checkOutDate: '2027-04-15',
          cost: 600,
          costCurrency: 'EUR',
          reference: 'HTL-889',
          refundBy: '2027-04-05',
          location: { address: '12 Rue Lepic, Paris', lat: 48.8842, lng: 2.3335, mapsUrl: 'https://maps.google.com/?q=48.8842,2.3335' },
        },
        {
          kind: 'transfer',
          title: 'AF 22 to Paris',
          status: 'Booked',
          source: confirmed,
          transferType: 'Flight',
          departureDate: '2027-04-12',
          departureTime: '08:00',
          from: 'JFK',
          arrivalDate: '2027-04-12',
          arrivalTime: '21:15',
          to: 'CDG',
          carrier: 'Air France',
          number: 'AF 22',
          reference: 'AFPNR9',
        },
      ],
      activities: [
        {
          day: { date: '2027-04-13' },
          title: 'Louvre Timed Entry',
          status: 'Booked',
          source: confirmed,
          time: '10:30',
          cost: 22,
          costCurrency: 'EUR',
          reference: 'LVR-42',
          freeCancelBy: '2027-04-11',
          bookedOn: '2027-01-15',
        },
      ],
    });
    expect(replay.isError).toBe(false);
    expect(replay.body).toMatchObject({ draftId: first.body.draftId, revision: 1, replayed: true });

    // Updating the same wbTarget in the same draft revises in place without duplicate wbTarget conflict.
    const updated = await callTool(writer, 'save_bookings_to_draft', {
      tripId: trip,
      draftId: first.body.draftId,
      operationKey: key(),
      bookings: [
        {
          kind: 'lodging',
          title: 'Hotel Montmartre',
          wbTarget: { type: 'lodging', id: existingLodging.id },
          status: 'Booked',
          source: confirmed,
          checkInDate: '2027-04-12',
          checkOutDate: '2027-04-16',
          cost: 800,
          costCurrency: 'EUR',
          reference: 'HTL-889',
          refundBy: '2027-04-05',
          location: { address: '12 Rue Lepic, Paris', lat: 48.8842, lng: 2.3335, mapsUrl: 'https://maps.google.com/?q=48.8842,2.3335' },
        },
      ],
    });
    expect(updated.isError).toBe(false);
    expect(updated.body).toMatchObject({ draftId: first.body.draftId, revision: 2, replayed: false });

    // Apply all operations as owner and verify persisted lodging coordinates, refundBy, and activity fields.
    const preview = await (await fetch(`${h.origin}/api/trips/${trip}/itinerary-drafts/${first.body.draftId}`, { headers: { authorization: `Bearer ${owner.token}` } })).json();
    const opIds = preview.diff.operations.filter((o: any) => o.selectable).map((o: any) => o.id);
    expect(opIds).toHaveLength(3);
    const applied = await post(owner.token, `/api/trips/${trip}/itinerary-drafts/${first.body.draftId}/apply`, { revision: 2, operationIds: opIds, operationKey: key() });
    expect(applied.status).toBe(200);

    const lodgings = await db.listLodgings(owner.userId, trip) as any[];
    const savedLodging = lodgings.find((l) => l.id === existingLodging.id);
    expect(savedLodging).toMatchObject({ status: 'Booked', address: '12 Rue Lepic, Paris' });
    expect(savedLodging.lat).toBeCloseTo(48.8842, 4);
    expect(savedLodging.lng).toBeCloseTo(2.3335, 4);
    const isoDay = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v ?? '')).slice(0, 10);
    expect(isoDay(savedLodging.refundBy ?? savedLodging.refund_by)).toBe('2027-04-05');

    const activities = await db.listActivities(owner.userId, trip) as any[];
    const savedActivity = activities.find((a) => a.name === 'Louvre Timed Entry');
    expect(savedActivity).toMatchObject({ status: 'Booked', reference: 'LVR-42' });
    expect(isoDay(savedActivity.freeCancelBy ?? savedActivity.free_cancel_by)).toBe('2027-04-11');
    expect(isoDay(savedActivity.bookedOn ?? savedActivity.booked_on)).toBe('2027-01-15');
    await writer.close();
  });

  it('limits draft changes to 20 an hour per trip', async () => {
    const trip = await newTrip('Rate trip');
    const writer = await connectAssistant(h, owner.token, { scope: WRITE_SCOPES, tripIds: [trip] }).then((c) => mcpClient(h, c.accessToken));
    const made = await callTool(writer, 'propose_itinerary', { tripId: trip, operationKey: key(), itinerary: itinerary(trip) });
    let revision = 1;
    let limited: any = null;
    for (let i = 0; i < 25 && !limited; i += 1) {
      const result = await callTool(writer, 'revise_itinerary', { tripId: trip, draftId: made.body.draftId, basedOnRevision: revision, operationKey: key(), operations: [{ op: 'set_day_theme', day: { date: '2027-04-12' }, theme: `Theme ${i}` }] });
      if (result.isError) limited = result.body.error; else revision = result.body.revision;
    }
    expect(limited?.code).toBe('RATE_LIMITED');
    expect(revision).toBeLessThanOrEqual(20); // the proposal counted too
    await writer.close();
  });
});
