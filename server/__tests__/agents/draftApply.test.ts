import request from 'supertest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { app } from '../../src/app';
import * as db from '../../src/db';
import {
  addRevision,
  applyDraft,
  createDraft,
  discardDraft,
  listDrafts,
  previewDraft,
  restoreRevision,
  shareDraft,
  undoApplication,
  UndoConflictError,
  type DraftActor,
} from '../../src/agents/core/itineraryDraftService';
import type { DraftOperation, WbItinerary } from '../../src/types';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, docs, firestore, followTripAs, isFirebase, sql } from '../providerRows';

// Plan task 1.18: apply, receipts and undo through the adapter-owned transaction. Runs on pg-mem
// by default and on the Firestore emulator with `npm run test:firestore`.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const human = (userId: string): DraftActor => ({ userId, kind: 'human' });
const agent = (userId: string): DraftActor => ({ userId, kind: 'agent', grantId: 'grant_test', clientId: 'client_test' });
const source = { kind: 'import' as const };

const payloadFor = (tripId: string, overrides: Partial<WbItinerary> = {}): WbItinerary => ({ ...fixture.payload, tripId, ...overrides });

const activityRows = async (tripId: string) => isFirebase()
  ? docs('tours', [['tripId', tripId]])
  : (await sql('SELECT id, name, cost, estimated_cost as "estimatedCost", status, date, notes FROM tours WHERE trip_id = $1', [tripId])).rows;
const expenseRows = async (tripId: string) => isFirebase()
  ? docs('expenses', [['tripId', tripId]])
  : (await sql('SELECT id FROM expenses WHERE trip_id = $1', [tripId])).rows;
const setActivityField = async (id: string, field: 'notes' | 'status' | 'name', value: string) => {
  const column = { notes: 'notes', status: 'status', name: 'name' }[field];
  if (isFirebase()) await firestore().collection('tours').doc(id).update({ [field]: value });
  else await sql(`UPDATE tours SET ${column} = $2 WHERE id = $1`, [id, value]);
};
const opsOf = (ops: DraftOperation[], kind: DraftOperation['kind']) => ops.filter((op) => op.kind === kind);
const ids = (ops: DraftOperation[]) => ops.map((op) => op.id);
const expectCode = async (promise: Promise<unknown>, code: string) => {
  await expect(promise).rejects.toMatchObject({ code });
};

describe('itinerary drafts: apply, receipts and undo', () => {
  let owner: string; let member: string; let follower: string; let outsider: string;
  let ownerToken: string;
  let tripId: string;

  const newTrip = async (body: Record<string, unknown> = { startDate: '2027-04-12', endDate: '2027-04-14' }) => {
    const group = await request(app).post('/api/groups').set('Authorization', `Bearer ${ownerToken}`).send({ name: `Drafts ${randomUUID().slice(0, 6)}` }).expect(201);
    const trip = await request(app).post('/api/trips').set('Authorization', `Bearer ${ownerToken}`)
      .send({ groupId: group.body.id, name: 'Paris', destination: 'Paris', currency: 'EUR', ...body }).expect(201);
    await addTripMember(trip.body.id, member);
    await followTripAs(trip.body.id, follower);
    return trip.body.id as string;
  };

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    const stamp = Date.now();
    // Admin only so the many small trips below stay clear of the active-trip tier limit.
    ({ userId: owner, token: ownerToken } = await makeAdminUser({ firstName: 'Ada', lastName: 'Owner', email: `drafts-owner-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: member } = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Member', email: `drafts-member-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: follower } = await registerAndLoginWebUser({ firstName: 'Cy', lastName: 'Follower', email: `drafts-follower-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: outsider } = await registerAndLoginWebUser({ firstName: 'Di', lastName: 'Outsider', email: `drafts-outsider-${stamp}@example.com`, password: 'secret123' }));
    tripId = await newTrip();
  });

  it('keeps a private draft to its author, and sharing is one-way', async () => {
    const { draft } = await createDraft(human(owner), tripId, { payload: payloadFor(tripId), source });
    expect(draft.visibility).toBe('private');
    await expectCode(previewDraft(human(member), tripId, draft.id), 'DRAFT_NOT_FOUND');
    await expectCode(previewDraft(human(follower), tripId, draft.id), 'TRIP_FORBIDDEN');
    await expectCode(previewDraft(human(outsider), tripId, draft.id), 'TRIP_FORBIDDEN');
    expect((await listDrafts(human(member), tripId)).drafts.map((d) => d.id)).not.toContain(draft.id);
    expect((await listDrafts(human(owner), tripId)).drafts.map((d) => d.id)).toContain(draft.id);
    await expectCode(shareDraft(human(member), tripId, draft.id), 'DRAFT_NOT_FOUND');

    const shared = await shareDraft(human(owner), tripId, draft.id);
    expect(shared.visibility).toBe('group');
    expect((await shareDraft(human(owner), tripId, draft.id)).visibility).toBe('group');
    const view = await previewDraft(human(member), tripId, draft.id);
    expect(view.diff.operations.length).toBeGreaterThan(0);
    expect((await listDrafts(human(member), tripId)).drafts.map((d) => d.id)).toContain(draft.id);
    await expectCode(discardDraft(human(member), tripId, draft.id), 'DRAFT_FORBIDDEN');
    expect((await discardDraft(human(owner), tripId, draft.id)).status).toBe('discarded');
  });

  it('applies in parts, replays a lost response, and never creates expenses or actual costs', async () => {
    const trip = await newTrip();
    const { draft } = await createDraft(human(owner), trip, { payload: payloadFor(trip), source });
    const { diff } = await previewDraft(human(owner), trip, draft.id);
    const adds = opsOf(diff.operations, 'add');
    expect(adds).toHaveLength(6);
    expect(opsOf(diff.operations, 'set_theme')).toHaveLength(2);
    expect(opsOf(diff.operations, 'set_guide')).toHaveLength(1);
    expect(diff.operations.every((op) => op.selectable)).toBe(true);

    const louvre = adds.find((op) => op.ref === 'itm_louvre')!;
    const first = await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: [louvre.id], operationKey: 'apply-a' });
    expect(first.replayed).toBe(false);
    expect(first.draft.status).toBe('partially_applied');

    const after = await previewDraft(human(owner), trip, draft.id);
    expect(after.diff.operations.find((op) => op.ref === 'itm_louvre')).toBeUndefined();
    const rest = after.diff.operations.filter((op) => op.selectable);
    const second = await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: ids(rest), operationKey: 'apply-b' });
    expect(second.draft.status).toBe('applied');
    expect(second.remaining).toBe(0);

    // Retry of A after B committed: same receipt, no duplicates, no self-conflict.
    const retry = await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: [louvre.id], operationKey: 'apply-a' });
    expect(retry.replayed).toBe(true);
    expect(retry.application.id).toBe(first.application.id);
    await expectCode(applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: ids(rest), operationKey: 'apply-a' }), 'IDEMPOTENCY_CONFLICT');

    const rows = await activityRows(trip);
    expect(rows).toHaveLength(3);
    const louvreRow = rows.find((row: any) => row.name === 'Louvre Museum')!;
    expect(Number(louvreRow.cost)).toBe(0);
    expect(Number(louvreRow.estimatedCost)).toBe(22);
    expect(louvreRow.status).toBe('Needs Booking');
    const orsay = rows.find((row: any) => row.name === "Musée d'Orsay")!;
    expect(String(orsay.date ?? '')).toBe('');
    expect(orsay.status).toBe('Proposed');
    expect(await expenseRows(trip)).toHaveLength(0);

    const clean = await previewDraft(human(owner), trip, draft.id);
    expect(clean.diff.operations).toHaveLength(0);
  });

  it('turns a human edit between preview and apply into a stale selection, and a concurrent edit into a conflict', async () => {
    const trip = await newTrip();
    const { draft } = await createDraft(human(owner), trip, { payload: payloadFor(trip), source });
    const { diff } = await previewDraft(human(owner), trip, draft.id);
    await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: ids(diff.operations), operationKey: 'all' });
    const louvre = (await activityRows(trip)).find((row: any) => row.name === 'Louvre Museum')!;

    // Revision 2, written against the live trip, changes the Louvre notes.
    const view = await previewDraft(human(owner), trip, draft.id);
    expect(view.diff.operations).toHaveLength(0);
    const rev2Payload = payloadFor(trip, { basedOnRevision: 1 });
    rev2Payload.days[0].items[0] = { ...rev2Payload.days[0].items[0], notes: 'Go at opening time.' } as never;
    await addRevision(human(owner), trip, draft.id, rev2Payload);
    const preview2 = await previewDraft(human(owner), trip, draft.id);
    const update = opsOf(preview2.diff.operations, 'update');
    expect(update).toHaveLength(1);
    expect(update[0].changes).toEqual([{ field: 'notes', from: 'Book the timed entry.', to: 'Go at opening time.' }]);

    // Someone edits the same field in the live trip before the apply.
    await setActivityField(louvre.id, 'notes', 'Ben already has tickets');
    await expectCode(applyDraft(human(owner), trip, draft.id, { revision: 2, operationIds: ids(update), operationKey: 'stale' }), 'OPERATIONS_STALE');
    const preview3 = await previewDraft(human(owner), trip, draft.id);
    const conflict = opsOf(preview3.diff.operations, 'conflict');
    expect(conflict).toHaveLength(1);
    expect(conflict[0].conflict).toEqual({ reason: 'CONCURRENT_EDIT', fields: ['notes'] });
    expect(conflict[0].selectable).toBe(true);

    // A booked item still changes, but only by a person.
    await setActivityField(louvre.id, 'status', 'Booked');
    const bookedOp = opsOf((await previewDraft(human(owner), trip, draft.id)).diff.operations, 'conflict')[0];
    expect(bookedOp.requiresHuman).toBe(true);
    expect(bookedOp.humanReason).toBe('booking');

    // Completed items never change.
    await setActivityField(louvre.id, 'status', 'Completed');
    const preview4 = await previewDraft(human(owner), trip, draft.id);
    const protectedOp = opsOf(preview4.diff.operations, 'conflict')[0];
    expect(protectedOp.conflict?.reason).toBe('PROTECTED');
    expect(protectedOp.selectable).toBe(false);
    await expectCode(applyDraft(human(owner), trip, draft.id, { revision: 2, operationIds: [protectedOp.id], operationKey: 'protected' }), 'OPERATION_NOT_APPLICABLE');
  });

  it('enforces the revision compare-and-swap and restores by writing a new revision', async () => {
    const trip = await newTrip();
    const { draft } = await createDraft(human(owner), trip, { payload: payloadFor(trip), source });
    await addRevision(human(owner), trip, draft.id, payloadFor(trip, { basedOnRevision: 1, summary: 'two' }));
    await expectCode(addRevision(human(owner), trip, draft.id, payloadFor(trip, { basedOnRevision: 1, summary: 'stale' })), 'REVISION_CONFLICT');
    const restored = await restoreRevision(human(owner), trip, draft.id, 1);
    expect(restored.revision.revision).toBe(3);
    expect(restored.revision.payload.summary).toBe(fixture.payload.summary);
  });

  it('never infers a removal from omission; explicit removals need a person', async () => {
    const trip = await newTrip();
    const { draft } = await createDraft(human(owner), trip, { payload: payloadFor(trip), source });
    const all = (await previewDraft(human(owner), trip, draft.id)).diff.operations;
    await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: ids(all), operationKey: 'all' });
    const orsay = (await activityRows(trip)).find((row: any) => row.name === "Musée d'Orsay")!;

    // Revision 2 leaves Orsay out entirely: nothing to do.
    const without = payloadFor(trip, { basedOnRevision: 1, unscheduled: [] });
    await addRevision(human(owner), trip, draft.id, without);
    expect((await previewDraft(human(owner), trip, draft.id)).diff.operations).toHaveLength(0);

    // Revision 3 asks for the removal explicitly.
    await addRevision(human(owner), trip, draft.id, { ...without, basedOnRevision: 2, removals: [{ wbTarget: { type: 'activity', id: orsay.id } }] });
    const remove = opsOf((await previewDraft(human(owner), trip, draft.id)).diff.operations, 'remove');
    expect(remove).toHaveLength(1);
    expect(remove[0].requiresHuman).toBe(true);
    await expectCode(applyDraft(agent(owner), trip, draft.id, { revision: 3, operationIds: ids(remove), operationKey: 'agent-remove' }), 'HUMAN_REVIEW_REQUIRED');
    expect((await activityRows(trip)).some((row: any) => row.id === orsay.id)).toBe(true);
    await applyDraft(human(owner), trip, draft.id, { revision: 3, operationIds: ids(remove), operationKey: 'human-remove' });
    expect((await activityRows(trip)).some((row: any) => row.id === orsay.id)).toBe(false);
  });

  it('rejects an over-budget selection before any write', async () => {
    const trip = await newTrip();
    const { draft } = await createDraft(human(owner), trip, { payload: payloadFor(trip), source });
    const tooMany = Array.from({ length: 121 }, (_, i) => `op_${i}`);
    await expectCode(applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: tooMany, operationKey: 'big' }), 'APPLY_SELECTION_TOO_LARGE');
    expect(await activityRows(trip)).toHaveLength(0);
  });

  it('undoes an application, and refuses once a later human edit touched it', async () => {
    const trip = await newTrip();
    const { draft } = await createDraft(human(owner), trip, { payload: payloadFor(trip), source });
    const all = (await previewDraft(human(owner), trip, draft.id)).diff.operations;
    const first = await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: ids(all), operationKey: 'all' });
    expect(await activityRows(trip)).toHaveLength(3);
    const undone = await undoApplication(human(owner), trip, draft.id, first.application.id);
    expect(undone.undoneAt).toBeTruthy();
    expect(await activityRows(trip)).toHaveLength(0);
    // Undo is idempotent, and the same changes can be applied again afterwards.
    await undoApplication(human(owner), trip, draft.id, first.application.id);
    const again = (await previewDraft(human(owner), trip, draft.id)).diff.operations;
    expect(opsOf(again, 'add')).toHaveLength(6);
    const second = await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: ids(again), operationKey: 'again' });
    const louvre = (await activityRows(trip)).find((row: any) => row.name === 'Louvre Museum')!;
    await setActivityField(louvre.id, 'notes', 'edited by Ben');
    await expect(undoApplication(human(owner), trip, draft.id, second.application.id)).rejects.toBeInstanceOf(UndoConflictError);
    expect(await activityRows(trip)).toHaveLength(3);
  });

  it('caps open drafts per author and per trip', async () => {
    const trip = await newTrip();
    for (let i = 0; i < 5; i += 1) await createDraft(human(member), trip, { payload: payloadFor(trip), source });
    await expectCode(createDraft(human(member), trip, { payload: payloadFor(trip), source }), 'DRAFT_LIMIT_REACHED');
    await createDraft(human(owner), trip, { payload: payloadFor(trip), source });
  });

  it('stores month-only days on the placeholder dates and never shows them back', async () => {
    const monthFixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-month-only.json'), 'utf8'));
    const trip = await newTrip({ startMonth: monthFixture.trip.startMonth, startYear: monthFixture.trip.startYear, durationDays: monthFixture.trip.durationDays });
    const stored = await db.getTripById(trip);
    const { draft } = await createDraft(human(owner), trip, { payload: { ...monthFixture.payload, tripId: trip }, source });
    const ops = (await previewDraft(human(owner), trip, draft.id)).diff.operations;
    await applyDraft(human(owner), trip, draft.id, { revision: 1, operationIds: ids(ops), operationKey: 'month' });
    const isoDay = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10);
    const start = isoDay(stored?.startDate) || `${monthFixture.trip.startYear}-0${monthFixture.trip.startMonth}-01`;
    const dated = (await activityRows(trip)).map((row: any) => isoDay(row.date)).filter(Boolean);
    expect(dated.length).toBeGreaterThan(0);
    for (const day of dated) expect(day >= start && day < '2027-07-01').toBe(true);
    // The model-facing projection shows day numbers only.
    const again = await previewDraft(human(owner), trip, draft.id);
    expect(again.diff.operations).toHaveLength(0);
  });
});
