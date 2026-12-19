import { randomUUID } from 'crypto';
import * as db from '../../src/db';
import { clearFeatureFlagCacheForTesting } from '../../src/services/entitlementService';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember } from '../providerRows';
import { connectAssistant, startAgentServer, type Harness } from './agentOAuthHarness';
import { callTool, mcpClient } from './agentToolHarness';

// An assistant may propose new dates or destinations for a trip; only a person changes them.

const SCOPES = 'trips:read itinerary:draft feedback:read itinerary:apply';
const key = () => randomUUID();
const isoDay = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10);

describe('propose_trip_changes', () => {
  let h: Harness;
  let owner: { token: string; userId: string };
  let member: { token: string; userId: string };
  const stamp = Date.now();
  const places = { porto: '', lisbon: '', sintra: '' };

  const api = (token: string, p: string, body?: unknown) =>
    fetch(`${h.origin}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const newTrip = async (extra: Record<string, unknown> = { startDate: '2027-04-12', endDate: '2027-04-14' }) => {
    const group = (await api(owner.token, '/api/groups', { name: randomUUID() })).body;
    const made = await api(owner.token, '/api/trips', { groupId: group.id, name: 'Portugal', ...extra });
    expect(made.status).toBe(201);
    await addTripMember(made.body.id, member.userId);
    return made.body.id as string;
  };
  const connect = async (tripId: string, who = member) => mcpClient(h, (await connectAssistant(h, who.token, { scope: SCOPES, tripIds: [tripId] })).accessToken);
  const drafts = (tripId: string) => `/api/trips/${tripId}/itinerary-drafts`;
  const view = async (tripId: string, draftId: string, token = member.token) => (await api(token, `${drafts(tripId)}/${draftId}`)).body;
  const apply = (tripId: string, draftId: string, operationIds: string[], token = member.token) =>
    api(token, `${drafts(tripId)}/${draftId}/apply`, { revision: 1, operationIds, operationKey: key() });
  const dates = async (tripId: string) => { const t: any = await db.getTripById(tripId); return [isoDay(t.startDate), isoDay(t.endDate)]; };
  const addActivity = (tripId: string, name: string, date: string, startTime = '10:00') => db.insertActivity({
    userId: owner.userId, tripId, name, date, startTime, startLocation: '', duration: '', cost: 0, freeCancelBy: null, bookedOn: '', reference: '', paidBy: [], travelerIds: [], status: 'Proposed', activityType: 'Museum',
  } as any);

  beforeAll(async () => {
    await db.initDb();
    h = await startAgentServer();
    await seedTiersForTest();
    owner = await makeAdminUser({ firstName: 'Ada', lastName: 'Changes', email: `changes-owner-${stamp}@example.com`, password: 'secret123' });
    member = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Changes', email: `changes-member-${stamp}@example.com`, password: 'secret123' });
    for (const name of ['Porto', 'Lisbon', 'Sintra', 'Old Lisbon Quarter'] as const) {
      const saved = await db.upsertLocation({ place_id: randomUUID(), name, address: `${name}, Portugal`, types: ['locality'] });
      if (name !== 'Old Lisbon Quarter') places[name.toLowerCase() as keyof typeof places] = saved.id;
    }
    for (const flag of ['agent_mcp_server', 'itinerary_drafts', 'agent_direct_apply']) await db.setFeatureFlag(flag, true, null);
    clearFeatureFlagCacheForTesting();
  });
  afterAll(async () => { await h.close(); });

  it('changes nothing until a person accepts it, and undo puts the dates back', async () => {
    const tripId = await newTrip();
    await addActivity(tripId, 'Castle', '2027-04-12');
    const client = await connect(tripId);
    const request = { tripId, operationKey: key(), startDate: '2027-04-13', endDate: '2027-04-20', reason: 'Your return flight is on 20 April' };
    const made = await callTool(client, 'propose_trip_changes', request);
    expect(made.isError).toBe(false);
    expect(made.body.proposed).toEqual([{ change: 'Trip dates: 2027-04-13 to 2027-04-20', note: expect.stringContaining('1 item already in the trip would fall outside') }]);
    expect(await dates(tripId)).toEqual(['2027-04-12', '2027-04-14']);
    expect((await callTool(client, 'propose_trip_changes', request)).body).toMatchObject({ draftId: made.body.draftId, replayed: true });
    expect((await callTool(client, 'propose_trip_changes', { ...request, endDate: '2027-04-21' })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    const { diff, revision } = await view(tripId, made.body.draftId);
    expect(diff.operations).toHaveLength(1);
    expect(diff.operations[0]).toMatchObject({ kind: 'update_trip', tripField: 'dates', requiresHuman: true, selectable: true });
    expect(revision.payload.tripChanges.reason).toContain('return flight');
    const applied = await apply(tripId, made.body.draftId, [diff.operations[0].id]);
    expect(applied.status).toBe(200);
    expect(await dates(tripId)).toEqual(['2027-04-13', '2027-04-20']);
    const [castle] = await db.listActivities(owner.userId, tripId);
    expect(isoDay(castle.date)).toBe('2027-04-12'); // items keep their own dates

    const undone = await api(member.token, `${drafts(tripId)}/${made.body.draftId}/applications/${applied.body.application.id}/undo`, {});
    expect(undone.status).toBe(200);
    expect(await dates(tripId)).toEqual(['2027-04-12', '2027-04-14']);
    await client.close();
  });

  it('never lets an assistant apply it, even with direct apply approved', async () => {
    const tripId = await newTrip();
    const { accessToken } = await connectAssistant(h, owner.token, { scope: SCOPES, tripIds: [tripId] });
    const client = await mcpClient(h, accessToken);
    const made = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), startDate: '2027-05-01', endDate: '2027-05-04' });
    const { applyDraft } = await import('../../src/agents/core/itineraryDraftService');
    const { diff } = await view(tripId, made.body.draftId, owner.token);
    await expect(applyDraft({ userId: owner.userId, kind: 'agent' }, tripId, made.body.draftId, { revision: 1, operationIds: [diff.operations[0].id], operationKey: key() }))
      .rejects.toMatchObject({ code: 'HUMAN_REVIEW_REQUIRED' });
    expect(await dates(tripId)).toEqual(['2027-04-12', '2027-04-14']);
    await client.close();
  });

  it('sets destinations by place, prefers the exact name, and shows them to the assistant afterwards', async () => {
    const tripId = await newTrip({ startDate: '2027-04-12', endDate: '2027-04-14', locationIds: [places.porto] });
    const client = await connect(tripId);
    expect((await callTool(client, 'get_trip_context', { tripId })).body.trip.destinations).toEqual(['Porto']);
    const missing = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), destinations: ['Porto', 'Zzyzxville'] });
    expect(missing.body.error).toMatchObject({ code: 'DESTINATION_NOT_FOUND', message: expect.stringContaining('Zzyzxville') });

    const made = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), destinations: ['Porto', 'lisbon'] });
    const { diff } = await view(tripId, made.body.draftId);
    expect(diff.operations[0]).toMatchObject({ tripField: 'destinations', changes: [{ field: 'destinations', from: 'Porto', to: 'Porto; Lisbon, Portugal' }] });
    const applied = await apply(tripId, made.body.draftId, [diff.operations[0].id]);
    expect(applied.status).toBe(200);
    expect((await db.getTripById(tripId))!.locationIds).toEqual([places.porto, expect.stringMatching(/^destination:/)]);
    expect((await callTool(client, 'get_trip_context', { tripId })).body.trip.destinations).toEqual(['Porto', 'Lisbon, Portugal']);
    expect((await api(member.token, `${drafts(tripId)}/${made.body.draftId}/applications/${applied.body.application.id}/undo`, {})).status).toBe(200);
    expect((await db.getTripById(tripId))!.locationIds).toEqual([places.porto]);
    await client.close();
  });

  it('reads and matches the places the app\'s own picker stores', async () => {
    const options = await api(owner.token, `/api/places/location-options?kind=country_destination&q=${encodeURIComponent('Kyoto')}`);
    const kyoto = options.body.find((o: any) => o.name === 'Kyoto' && o.countryName === 'Japan');
    expect(kyoto.id).toMatch(/^(destination|state):/);
    const tripId = await newTrip({ startDate: '2027-04-12', endDate: '2027-04-14', locationIds: [kyoto.id] });
    const client = await connect(tripId);
    expect((await callTool(client, 'get_trip_context', { tripId })).body.trip.destinations).toEqual(['Kyoto, Japan']);
    expect((await callTool(client, 'list_trips')).body.trips[0].destination).toBe('Kyoto, Japan');
    const made = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), destinations: ['Kyoto, Japan', 'Osaka, Japan'] });
    expect(made.isError).toBe(false);
    const { revision } = await view(tripId, made.body.draftId);
    expect(revision.payload.tripChanges.destinations).toEqual([{ locationId: kyoto.id, name: 'Kyoto, Japan' }, { locationId: expect.stringMatching(/^(destination|state):/), name: 'Osaka, Japan' }]);
    await client.close();
  });

  it('shows the real place name whatever name the payload claims', async () => {
    const tripId = await newTrip();
    const payload = { schema: 'wb-itinerary/v1', tripId, basedOnRevision: null, days: [], tripChanges: { destinations: [{ locationId: places.sintra, name: 'Lisbon' }] } };
    const made = await api(member.token, drafts(tripId), { payload });
    expect(made.status).toBe(201);
    expect(made.body.revision.payload.tripChanges.destinations[0].name).toBe('Sintra');
    expect((await api(member.token, drafts(tripId), { payload: { ...payload, tripChanges: { destinations: [{ locationId: randomUUID(), name: 'X' }] } } })).status).toBe(422);
  });

  it('refuses bad, past and overlong dates', async () => {
    const tripId = await newTrip();
    const client = await connect(tripId);
    const code = async (extra: Record<string, unknown>) => (await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), ...extra })).body.error?.code;
    expect(await code({})).toBe('INVALID_TRIP');
    expect(await code({ startDate: '2027-04-12' })).toBe('INVALID_TRIP');
    expect(await code({ startDate: '2027-02-30', endDate: '2027-03-02' })).toBe('INVALID_TRIP');
    expect(await code({ startDate: '2020-01-01', endDate: '2020-01-03' })).toBe('PAST_TRIP_DATE');
    expect(await code({ startDate: '2027-04-14', endDate: '2027-04-12' })).toBe('INVALID_ITINERARY');
    expect(await code({ startDate: '2027-04-01', endDate: '2027-08-01' })).toBe('INVALID_ITINERARY');
    await client.close();
  });

  it('replaces its own earlier proposal, can be dismissed, and never mixes with saved places', async () => {
    const tripId = await newTrip();
    const client = await connect(tripId);
    const first = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), startDate: '2027-04-12', endDate: '2027-04-15' });
    const second = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), startDate: '2027-04-12', endDate: '2027-04-16' });
    expect((await db.itineraryDraftStore().getItineraryDraft(first.body.draftId))!.status).toBe('superseded');
    const saved = await callTool(client, 'save_places_to_draft', { tripId, operationKey: key(), day: { date: '2027-04-14' }, places: [{ title: 'Cafe' }] });
    expect(saved.body.draftId).not.toBe(second.body.draftId);

    const shown = await view(tripId, second.body.draftId);
    const op = shown.diff.operations[0].id;
    expect((await api(member.token, `${drafts(tripId)}/${second.body.draftId}/decisions`, { revision: 1, operationId: op, decision: 'dismissed' })).status).toBeLessThan(300);
    expect((await view(tripId, second.body.draftId)).dismissedOperationIds).toEqual([op]);

    // Shorter dates leave the saved place outside the trip. New places then start a fresh draft instead of failing.
    const shorter = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), startDate: '2027-04-12', endDate: '2027-04-13' });
    const { diff } = await view(tripId, shorter.body.draftId);
    expect((await apply(tripId, shorter.body.draftId, [diff.operations[0].id])).status).toBe(200);
    const later = await callTool(client, 'save_places_to_draft', { tripId, operationKey: key(), day: { date: '2027-04-13' }, places: [{ title: 'Garden' }] });
    expect(later.isError).toBe(false);
    expect(later.body.draftId).not.toBe(saved.body.draftId);
    await client.close();
  });

  it('applies new dates apart from item changes', async () => {
    const tripId = await newTrip();
    const payload = { schema: 'wb-itinerary/v1', tripId, basedOnRevision: null, days: [{ date: '2027-04-13', items: [{ kind: 'activity', ref: 'a', title: 'Cafe' }] }], tripChanges: { startDate: '2027-04-13', endDate: '2027-04-15' } };
    const made = await api(member.token, drafts(tripId), { payload });
    const { diff } = await view(tripId, made.body.draft.id);
    const both = await apply(tripId, made.body.draft.id, diff.operations.map((o: any) => o.id));
    expect(both).toMatchObject({ status: 409, body: { code: 'TRIP_DATES_FIRST' } });
    expect((await apply(tripId, made.body.draft.id, [diff.operations.find((o: any) => o.tripField).id])).status).toBe(200);
    // The item still lands on the date it was proposed for, now day 1.
    const after = await view(tripId, made.body.draft.id);
    expect(after.diff.operations).toEqual([expect.objectContaining({ kind: 'add', day: 1 })]);
    expect((await apply(tripId, made.body.draft.id, [after.diff.operations[0].id])).status).toBe(200);
    expect((await db.listActivities(owner.userId, tripId)).map((a) => isoDay(a.date))).toEqual(['2027-04-13']);
  });

  it('gives a month-only trip real dates, moving suggested items with it, and undoes both', async () => {
    const tripId = await newTrip({ startMonth: 6, startYear: 2027, durationDays: 4 });
    const suggested = await addActivity(tripId, 'Suggested', '2027-06-02');
    const chosen = await addActivity(tripId, 'Chosen', '2027-06-03');
    await db.addTripEstimatedItems(tripId, [{ type: 'activity', id: suggested.id }]);
    const client = await connect(tripId);
    const made = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), startDate: '2027-06-11', endDate: '2027-06-14' });
    const { diff } = await view(tripId, made.body.draftId);
    expect(diff.operations[0].changes[0]).toMatchObject({ from: null, to: '2027-06-11' });
    const applied = await apply(tripId, made.body.draftId, [diff.operations[0].id]);
    expect(applied.status).toBe(200);
    const on = async () => Object.fromEntries((await db.listActivities(owner.userId, tripId)).map((a) => [a.id, isoDay(a.date)]));
    expect(await on()).toEqual({ [suggested.id]: '2027-06-12', [chosen.id]: '2027-06-03' });
    expect((await callTool(client, 'get_trip_context', { tripId })).body.trip).toMatchObject({ mode: 'dated', startDate: '2027-06-11', endDate: '2027-06-14' });
    expect(await db.listTripEstimatedItems(tripId)).toEqual([]);

    expect((await api(member.token, `${drafts(tripId)}/${made.body.draftId}/applications/${applied.body.application.id}/undo`, {})).status).toBe(200);
    expect(await on()).toEqual({ [suggested.id]: '2027-06-02', [chosen.id]: '2027-06-03' });
    expect((await callTool(client, 'get_trip_context', { tripId })).body.trip).toMatchObject({ mode: 'month', startMonth: 6, durationDays: 4 });
    expect(await db.listTripEstimatedItems(tripId)).toHaveLength(1);
    await client.close();
  });

  it('flags a conflict when someone changed the dates after the proposal', async () => {
    const tripId = await newTrip();
    const client = await connect(tripId);
    const made = await callTool(client, 'propose_trip_changes', { tripId, operationKey: key(), startDate: '2027-04-12', endDate: '2027-04-20' });
    await db.updateTripDetails(owner.userId, tripId, { startDate: '2027-04-12', endDate: '2027-04-17', dateMode: 'range' } as any);
    const { diff } = await view(tripId, made.body.draftId);
    expect(diff.operations[0]).toMatchObject({ kind: 'conflict', tripField: 'dates', conflict: { reason: 'CONCURRENT_EDIT' } });
    await client.close();
  });

  it('updates a live activity by wbTarget without moving it or clearing its time and type', async () => {
    const tripId = await newTrip();
    const museum = await addActivity(tripId, 'Museum', '2027-04-13', '14:30');
    const client = await connect(tripId);
    for (const tool of ['save_places_to_draft', 'save_bookings_to_draft']) {
      const item = { title: 'Museum', wbTarget: { type: 'activity', id: museum.id }, notes: `Bring tickets (${tool})` };
      const made = await callTool(client, tool, { tripId, operationKey: key(), ...(tool === 'save_places_to_draft' ? { places: [item] } : { activities: [item] }) });
      expect(made.isError).toBe(false);
      const { diff } = await view(tripId, made.body.draftId);
      expect(diff.operations).toHaveLength(1);
      expect(diff.operations[0]).toMatchObject({ kind: 'update', day: 2, changes: [{ field: 'notes', to: `Bring tickets (${tool})` }] });
    }
    await client.close();
  });
});
