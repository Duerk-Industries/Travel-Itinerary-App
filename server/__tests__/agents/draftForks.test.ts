import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app } from '../../src/app';
import * as db from '../../src/db';
import { applyDraft, createDraft, forkDraft, previewDraft, shareDraft, addRevision, type DraftActor } from '../../src/agents/core/itineraryDraftService';
import { pruneDraftRevisions } from '../../src/agents/core/draftRevisionPruning';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, docs, isFirebase, sql } from '../providerRows';

// Plan task 1.33: forks (spec §5.2 and §10 "Forks").

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const human = (userId: string): DraftActor => ({ userId, kind: 'human' });
const louvreRows = async (tripId: string) => (isFirebase()
  ? await docs('tours', [['tripId', tripId]])
  : (await sql('SELECT name FROM tours WHERE trip_id = $1', [tripId])).rows).filter((row: any) => row.name === 'Louvre Museum');

describe('itinerary draft forks', () => {
  let owner: string; let member: string; let token: string;

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    const stamp = Date.now();
    ({ userId: owner, token } = await makeAdminUser({ firstName: 'Ada', lastName: 'Fork', email: `fork-owner-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: member } = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Fork', email: `fork-member-${stamp}@example.com`, password: 'secret123' }));
  });

  const newTrip = async () => {
    const group = await request(app).post('/api/groups').set('Authorization', `Bearer ${token}`).send({ name: 'Fork group' }).expect(201);
    const trip = await request(app).post('/api/trips').set('Authorization', `Bearer ${token}`)
      .send({ groupId: group.body.id, name: 'Paris', destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' }).expect(201);
    await addTripMember(trip.body.id, member);
    return trip.body.id as string;
  };

  it('forks only shared drafts, idempotently, carrying provenance and nothing else', async () => {
    const tripId = await newTrip();
    const { draft } = await createDraft(human(owner), tripId, { payload: { ...fixture.payload, tripId }, source: { kind: 'import' }, title: 'Plan A' });
    await expect(forkDraft(human(member), tripId, draft.id, 1, 'fork-key-1')).rejects.toMatchObject({ code: 'DRAFT_NOT_FOUND' });
    await shareDraft(human(owner), tripId, draft.id);
    const fork = await forkDraft(human(member), tripId, draft.id, 1, 'fork-key-1');
    const again = await forkDraft(human(member), tripId, draft.id, 1, 'fork-key-1');
    expect(again.draft.id).toBe(fork.draft.id);
    expect(fork.draft).toMatchObject({ visibility: 'private', createdBy: member, forkedFrom: { draftId: draft.id, revision: 1 }, feedbackSequence: 0 });
    const source = await db.itineraryDraftStore().getItineraryDraftRevision(draft.id, 1);
    expect(fork.revision.lineage).toEqual(source?.lineage);
  });

  // pg-mem gives interleaved transactions no isolation (a rolled-back loser's rows survive), so the
  // race runs only where it means something: the Firestore emulator and real Postgres (spec §5.1).
  const raceIt = db.getCurrentDbProvider() === 'memory' ? it.skip : it;
  raceIt('lets exactly one of two racing branches add an inherited item', async () => {
    const tripId = await newTrip();
    const { draft } = await createDraft(human(owner), tripId, { payload: { ...fixture.payload, tripId }, source: { kind: 'import' } });
    await shareDraft(human(owner), tripId, draft.id);
    const fork = await forkDraft(human(member), tripId, draft.id, 1, 'fork-race');
    const louvreOp = async (actor: string, draftId: string) =>
      (await previewDraft(human(actor), tripId, draftId)).diff.operations.find((op) => op.ref === 'itm_louvre')!;
    const [a, b] = await Promise.all([louvreOp(owner, draft.id), louvreOp(member, fork.draft.id)]);
    const results = await Promise.allSettled([
      applyDraft(human(owner), tripId, draft.id, { revision: 1, operationIds: [a.id], operationKey: 'race-a' }),
      applyDraft(human(member), tripId, fork.draft.id, { revision: 1, operationIds: [b.id], operationKey: 'race-b' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(['ALREADY_APPLIED_ELSEWHERE', 'OPERATIONS_STALE']).toContain(rejected.reason.code);
    expect(await louvreRows(tripId)).toHaveLength(1);
    // Afterwards both branches see the item as already applied.
    expect(await louvreOp(owner, draft.id)).toBeUndefined();
    expect(await louvreOp(member, fork.draft.id)).toBeUndefined();
  });

  it('keeps fork evidence when the source revisions are pruned', async () => {
    const tripId = await newTrip();
    const { draft } = await createDraft(human(owner), tripId, { payload: { ...fixture.payload, tripId }, source: { kind: 'import' } });
    await shareDraft(human(owner), tripId, draft.id);
    const fork = await forkDraft(human(member), tripId, draft.id, 1, 'fork-prune');
    for (let rev = 1; rev <= 52; rev += 1) await addRevision(human(owner), tripId, draft.id, { ...fixture.payload, tripId, basedOnRevision: rev });
    expect(await pruneDraftRevisions(draft.id)).toBeGreaterThan(0);
    expect(await db.itineraryDraftStore().getItineraryDraftRevision(draft.id, 1)).toBeNull();
    const view = await previewDraft(human(member), tripId, fork.draft.id);
    expect(view.draft.forkedFrom).toEqual({ draftId: draft.id, revision: 1 });
    expect(view.diff.operations.length).toBeGreaterThan(0);
  });
});
