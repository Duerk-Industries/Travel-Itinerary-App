import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient, toolNames } from './agentToolHarness';

// Plan 3.6: the "Creation boundary" cases of spec §10. An assistant makes a trip shell in a group
// the person already belongs to, and nothing else.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const SCOPES = 'trips:read trips:create itinerary:draft';
const key = () => randomUUID();

const setFreeTripLimit = async (limit: number) => {
  const tier = await db.getTierByKey('free');
  await db.upsertTierLimit(tier!.id, 'max_active_trips', limit);
  clearFeatureFlagCacheForTesting();
};

describe('create_trip through an assistant', () => {
  let h: Harness;
  let admin: { token: string; userId: string };
  let person: { token: string; userId: string };
  let groupId: string;
  let anchorTripId: string;
  const api = (token: string, p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
    fetch(`${h.origin}${p}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const connect = async (who: { token: string }, scope = SCOPES, trips = [anchorTripId]) =>
    mcpClient(h, (await connectAssistant(h, who.token, { scope, tripIds: trips })).accessToken);
  const tripsIn = async (group: string) => (await db.listTrips(person.userId)).filter((t: any) => t.groupId === group);

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    const stamp = Date.now();
    admin = await makeAdminUser({ firstName: 'Ada', lastName: 'Create', email: `create-admin-${stamp}@example.com`, password: 'secret123' });
    person = await registerAndLoginWebUser({ firstName: 'Pia', lastName: 'Create', email: `create-person-${stamp}@example.com`, password: 'secret123' });
    // The admin owns the group; Pia is an ordinary member on the free plan.
    groupId = (await api(admin.token, '/api/groups', { name: 'Create group' })).body.id;
    anchorTripId = (await api(admin.token, '/api/trips', { groupId, name: 'Anchor', startDate: '2027-04-12', endDate: '2027-04-14' })).body.id;
    await addTripMember(anchorTripId, person.userId);
    // The free plan allows 3 active trips; most tests need room, and the limit test sets its own.
    await setFreeTripLimit(250);
    await db.setFeatureFlag('agent_mcp_server', true, null);
    await db.setFeatureFlag('itinerary_drafts', true, null);
    clearFeatureFlagCacheForTesting();
  });
  afterAll(async () => { await h.close(); });

  it('offers the creation tools only with the trips:create scope', async () => {
    const without = await connect(person, 'trips:read itinerary:draft');
    expect(await toolNames(without)).not.toEqual(expect.arrayContaining(['create_trip']));
    expect(await toolNames(without)).not.toContain('list_groups');
    const withScope = await connect(person);
    expect(await toolNames(withScope)).toEqual(expect.arrayContaining(['create_trip', 'list_groups']));
    await without.close(); await withScope.close();
  });

  it('lists groups without their members', async () => {
    const client = await connect(person);
    const result = await callTool(client, 'list_groups');
    expect(result.isError).toBe(false);
    expect(result.body.groups).toEqual(expect.arrayContaining([{ id: groupId, name: 'Create group', isOwner: false }]));
    expect(result.body.groups.every((g: any) => Object.keys(g).sort().join() === 'id,isOwner,name')).toBe(true);
    expect(JSON.stringify(result.body)).not.toMatch(/members|email|userId/);
    await client.close();
  });

  it('creates a group trip with the person as creator, and adds it to this grant only', async () => {
    const mine = await connect(person);
    const other = await connect(person); // a second connection with the same anchor trip
    const groupsBefore = (await db.listGroupsForUser(person.userId)).length;
    const result = await callTool(mine, 'create_trip', { groupId, name: 'Lisbon', operationKey: key(), startDate: '2027-04-12', endDate: '2027-04-14', destinations: ['Zzyzxville'] });
    expect(result).toMatchObject({ isError: false });
    expect(result.body.tripUrl).toContain(`/app/trips/${result.body.tripId}`);
    expect(result.body.unresolvedDestinations).toEqual(['Zzyzxville']);

    const trip = await db.getTripById(result.body.tripId);
    expect(trip).toMatchObject({ name: 'Lisbon', groupId, createdBy: person.userId });
    // The group, its owner and its members are unchanged; no group or invite was made.
    expect((await db.listGroupsForUser(person.userId)).length).toBe(groupsBefore);
    const groupRow = (await db.listGroupsForUser(admin.userId)).find((g: any) => g.id === groupId);
    expect(groupRow?.ownerId).toBe(admin.userId);

    // Visible to the grant that made it, not to another grant's selection.
    expect((await callTool(mine, 'list_trips')).body.trips.map((t: any) => t.id)).toContain(result.body.tripId);
    expect((await callTool(other, 'list_trips')).body.trips.map((t: any) => t.id)).not.toContain(result.body.tripId);
    // And the whole group can see it.
    expect((await api(admin.token, `/api/trips/${result.body.tripId}`)).status).toBe(200);
    await mine.close(); await other.close();
  });

  it('is repeat-safe: the same key returns the same trip, a different request is a conflict', async () => {
    const client = await connect(person);
    const request = { groupId, name: 'Porto', operationKey: key() };
    const before = (await tripsIn(groupId)).length;
    const first = await callTool(client, 'create_trip', request);
    const again = await callTool(client, 'create_trip', request);
    expect(again.body).toMatchObject({ tripId: first.body.tripId, replayed: true });
    expect((await tripsIn(groupId)).length).toBe(before + 1);
    const different = await callTool(client, 'create_trip', { ...request, name: 'Faro' });
    expect(different.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await tripsIn(groupId)).length).toBe(before + 1);
    await client.close();
  });

  it('plans the new trip right away with a private draft', async () => {
    const client = await connect(person);
    const made = await callTool(client, 'create_trip', { groupId, name: 'Paris again', operationKey: key(), startDate: '2027-04-12', endDate: '2027-04-14' });
    const tripId = made.body.tripId;
    const draft = await callTool(client, 'propose_itinerary', { tripId, operationKey: key(), itinerary: { ...fixture.payload, tripId } });
    expect(draft).toMatchObject({ isError: false });
    expect(draft.body.visibility).toBe('private');
    await client.close();
  });

  it('refuses a group the person is not in, and never brings back a removed member', async () => {
    const client = await connect(person);
    const strangerGroup = (await api(admin.token, '/api/groups', { name: 'Not hers' })).body.id;
    const outside = await callTool(client, 'create_trip', { groupId: strangerGroup, name: 'Nope', operationKey: key() });
    expect(outside.body.error.code).toBe('GROUP_NOT_FOUND');

    const removedGroup = (await api(admin.token, '/api/groups', { name: 'Left group' })).body.id;
    const removedTrip = (await api(admin.token, '/api/trips', { groupId: removedGroup, name: 'Left trip', startDate: '2027-04-12', endDate: '2027-04-14' })).body.id;
    await addTripMember(removedTrip, person.userId);
    const members = await db.listGroupMembers(removedGroup, admin.userId);
    const row = members.find((m: any) => m.userId === person.userId)!;
    expect((await api(admin.token, `/api/groups/${removedGroup}/members/${row.id}`, undefined, 'DELETE')).status).toBe(204);
    const afterRemoval = await callTool(client, 'create_trip', { groupId: removedGroup, name: 'Back door', operationKey: key() });
    expect(afterRemoval.body.error.code).toBe('GROUP_NOT_FOUND');
    expect((await db.listGroupsForUser(person.userId)).some((g: any) => g.id === removedGroup)).toBe(false);
    expect((await db.listTrips(admin.userId)).some((t: any) => t.name === 'Back door')).toBe(false);
    await client.close();
  });

  it('applies the app\'s rules: dates in the past and impossible dates are refused', async () => {
    const client = await connect(person);
    const past = await callTool(client, 'create_trip', { groupId, name: 'Old', operationKey: key(), startDate: '2020-01-01', endDate: '2020-01-05' });
    expect(past.body.error.code).toBe('PAST_TRIP_DATE');
    const both = await callTool(client, 'create_trip', { groupId, name: 'Mixed', operationKey: key(), startDate: '2027-04-12', endDate: '2027-04-14', startMonth: 4 });
    expect(both.body.error.code).toBe('INVALID_TRIP');
    const backwards = await callTool(client, 'create_trip', { groupId, name: 'Backwards', operationKey: key(), startDate: '2027-04-14', endDate: '2027-04-12' });
    expect(backwards.body.error.code).toBe('INVALID_TRIP');
    const month = await callTool(client, 'create_trip', { groupId, name: 'Month only', operationKey: key(), startMonth: 9, startYear: 2027, durationDays: 5 });
    expect(month).toMatchObject({ isError: false });
    expect(await db.getTripById(month.body.tripId)).toMatchObject({ startMonth: 9, durationDays: 5 });
    await client.close();
  });

  it('respects the trip_creation feature switch', async () => {
    const client = await connect(person);
    await db.setFeatureFlag('trip_creation', false, null);
    clearFeatureFlagCacheForTesting();
    const off = await callTool(client, 'create_trip', { groupId, name: 'Switched off', operationKey: key() });
    expect(off.body.error.code).toBe('FEATURE_DISABLED');
    await db.setFeatureFlag('trip_creation', true, null);
    clearFeatureFlagCacheForTesting();
    await client.close();
  });

  it('stops at the active-trip limit of the plan, even with calls made at the same time', async () => {
    const client = await connect(person);
    const group = (await api(person.token, '/api/groups', { name: 'Pia limit group' })).body.id;
    const have = (await db.listTrips(person.userId)).length;
    await setFreeTripLimit(have + 2);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => callTool(client, 'create_trip', { groupId: group, name: `Burst ${i}`, operationKey: key() })));
    const codes = results.map((r) => (r.isError ? r.body.error.code : 'ok'));
    expect(codes.filter((c) => c === 'ok')).toHaveLength(2);
    expect(codes.filter((c) => c === 'TIER_LIMIT_REACHED')).toHaveLength(4);
    expect((await tripsIn(group)).length).toBe(2);
    await setFreeTripLimit(250);
    await client.close();
  });

  it('enforces a dedicated per-user hourly rate limit on create_trip while still allowing idempotent replays', async () => {
    const fresh = await registerAndLoginWebUser({ firstName: 'Rory', lastName: 'Rate', email: `create-rate-${Date.now()}@example.com`, password: 'secret123' });
    const freshGroup = (await api(fresh.token, '/api/groups', { name: 'Rate group' })).body.id;
    const freshAnchor = (await api(fresh.token, '/api/trips', { groupId: freshGroup, name: 'Rate anchor', startDate: '2027-04-12', endDate: '2027-04-14' })).body.id;
    const client = await connect(fresh, SCOPES, [freshAnchor]);
    const prev = process.env.AGENT_CREATE_TRIP_PER_HOUR_LIMIT;
    process.env.AGENT_CREATE_TRIP_PER_HOUR_LIMIT = '2';
    try {
      const firstKey = key();
      const first = await callTool(client, 'create_trip', { groupId: freshGroup, name: 'First', operationKey: firstKey });
      expect(first.isError).toBe(false);
      const second = await callTool(client, 'create_trip', { groupId: freshGroup, name: 'Second', operationKey: key() });
      expect(second.isError).toBe(false);

      const third = await callTool(client, 'create_trip', { groupId: freshGroup, name: 'Third', operationKey: key() });
      expect(third.isError).toBe(true);
      expect(third.body.error.code).toBe('RATE_LIMITED');

      // Replaying an already-created operationKey still succeeds even while at the hourly cap.
      const replay = await callTool(client, 'create_trip', { groupId: freshGroup, name: 'First', operationKey: firstKey });
      expect(replay.isError).toBe(false);
      expect(replay.body).toMatchObject({ tripId: first.body.tripId, replayed: true });
    } finally {
      if (prev === undefined) delete process.env.AGENT_CREATE_TRIP_PER_HOUR_LIMIT;
      else process.env.AGENT_CREATE_TRIP_PER_HOUR_LIMIT = prev;
      await client.close();
    }
  });
});
