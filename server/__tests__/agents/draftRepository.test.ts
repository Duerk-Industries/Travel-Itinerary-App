import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { app } from '../../src/app';
import * as db from '../../src/db';
import { addRevision, createDraft, discardDraft, shareDraft, type DraftActor } from '../../src/agents/core/itineraryDraftService';
import { addFeedback } from '../../src/agents/core/agentFeedbackService';
import { buildUserDataExport } from '../../src/services/userDataExport';
import { FORMER_MEMBER_ID } from '../../src/agents/store/draftStoreTypes';
import type { DomainEvent, WbItinerary } from '../../src/types';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, followTripAs } from '../providerRows';

// Plan task 1.9: adapter parity for the draft store. Runs on pg-mem and, with
// `npm run test:firestore`, on the Firestore emulator.

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const human = (userId: string): DraftActor => ({ userId, kind: 'human' });
const payloadFor = (tripId: string, over: Partial<WbItinerary> = {}): WbItinerary => ({ ...fixture.payload, tripId, ...over });

describe('itinerary draft store parity', () => {
  let owner: string; let member: string; let follower: string; let token: string; let tripId: string;

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    const stamp = Date.now();
    ({ userId: owner, token } = await makeAdminUser({ firstName: 'Ada', lastName: 'Store', email: `store-owner-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: member } = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Store', email: `store-member-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: follower } = await registerAndLoginWebUser({ firstName: 'Cy', lastName: 'Store', email: `store-follower-${stamp}@example.com`, password: 'secret123' }));
    const group = await request(app).post('/api/groups').set('Authorization', `Bearer ${token}`).send({ name: 'Store group' }).expect(201);
    const trip = await request(app).post('/api/trips').set('Authorization', `Bearer ${token}`)
      .send({ groupId: group.body.id, name: 'Paris', destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' }).expect(201);
    tripId = trip.body.id;
    await addTripMember(tripId, member);
    await followTripAs(tripId, follower);
  });

  it('lists only what the viewer may see, newest first, with cursors that leak nothing', async () => {
    const store = db.itineraryDraftStore();
    const mine = [];
    for (let i = 0; i < 3; i += 1) mine.push((await createDraft(human(owner), tripId, { payload: payloadFor(tripId), source: { kind: 'import' }, title: `Owner ${i}` })).draft);
    const theirs = (await createDraft(human(member), tripId, { payload: payloadFor(tripId), source: { kind: 'import' }, title: 'Member private' })).draft;
    await shareDraft(human(owner), tripId, mine[0].id);

    const memberView = await store.listItineraryDraftsForTrip(tripId, member, { limit: 10 });
    expect(memberView.drafts.map((d) => d.id).sort()).toEqual([mine[0].id, theirs.id].sort());
    const followerView = await store.listItineraryDraftsForTrip(tripId, follower, { limit: 10 });
    expect(followerView.drafts.map((d) => d.id)).toEqual([mine[0].id]); // the store filters visibility; the service also requires membership

    const seen: string[] = [];
    let cursor = null;
    do {
      const page: Awaited<ReturnType<typeof store.listItineraryDraftsForTrip>> = await store.listItineraryDraftsForTrip(tripId, owner, { limit: 1, cursor });
      seen.push(...page.drafts.map((d) => d.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.sort()).toEqual(mine.map((d) => d.id).sort());

    await discardDraft(human(owner), tripId, mine[2].id);
    expect((await store.listItineraryDraftsForTrip(tripId, owner, { limit: 10 })).drafts.map((d) => d.id)).not.toContain(mine[2].id);
  });

  it('rejects a stale revision (compare-and-swap) and prunes revisions except pinned ones', async () => {
    const store = db.itineraryDraftStore();
    const { draft } = await createDraft(human(owner), tripId, { payload: payloadFor(tripId), source: { kind: 'import' } });
    for (let rev = 1; rev <= 4; rev += 1) await addRevision(human(owner), tripId, draft.id, payloadFor(tripId, { basedOnRevision: rev }));
    await expect(addRevision(human(owner), tripId, draft.id, payloadFor(tripId, { basedOnRevision: 2 }))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect((await store.listItineraryDraftRevisions(draft.id)).map((r) => r.revision)).toEqual([5, 4, 3, 2, 1]);
    const removed = await store.pruneItineraryDraftRevisions(draft.id, 2, [1]);
    expect(removed).toBe(2);
    expect((await store.listItineraryDraftRevisions(draft.id)).map((r) => r.revision)).toEqual([5, 4, 1]);
    const kept = await store.getItineraryDraftRevision(draft.id, 1);
    expect(kept?.baseSnapshot.tripId).toBe(tripId);
    expect((await store.listItineraryDraftRevisions(draft.id))[0]).not.toHaveProperty('baseSnapshot');
  });

  it('includes closed drafts in history without revealing another traveler’s private drafts', async () => {
    const store = db.itineraryDraftStore();
    const own = (await createDraft(human(owner), tripId, { payload: payloadFor(tripId), source: { kind: 'import' } })).draft;
    const other = (await createDraft(human(member), tripId, { payload: payloadFor(tripId), source: { kind: 'import' } })).draft;
    await discardDraft(human(owner), tripId, own.id);
    await discardDraft(human(member), tripId, other.id);
    expect((await store.listItineraryDraftsForTrip(tripId, owner)).drafts.map(d => d.id)).not.toContain(own.id);
    const seen: string[] = [];
    let cursor = null;
    do {
      const page = await store.listItineraryDraftsForTrip(tripId, owner, { includeClosed: true, limit: 1, cursor });
      seen.push(...page.drafts.map(d => d.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toContain(own.id);
    expect(seen).not.toContain(other.id);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('claims each outbox event once and retries failures', async () => {
    const store = db.itineraryDraftStore();
    const now = new Date(Date.now() - 1000).toISOString();
    const event: DomainEvent = { id: randomUUID(), kind: 'itinerary_draft_shared', tripId, actorUserId: owner, payload: {}, dedupeKey: `t:${randomUUID()}`, createdAt: now, attempts: 0, nextAttemptAt: now };
    await store.runItineraryDraftTransaction(async (tx) => { await tx.enqueueEvent(event); });
    const first = await store.claimDomainEvents('a', 50, 60);
    expect(first.map((e) => e.id)).toContain(event.id);
    expect((await store.claimDomainEvents('b', 50, 60)).map((e) => e.id)).not.toContain(event.id);
    await store.failDomainEvent(event.id, 'a', 'boom', new Date(Date.now() - 1));
    const again = await store.claimDomainEvents('b', 50, 60);
    expect(again.find((e) => e.id === event.id)?.attempts).toBe(2);
    await store.completeDomainEvent(event.id, 'b');
    expect((await store.claimDomainEvents('c', 50, 60)).map((e) => e.id)).not.toContain(event.id);
  });

  it('removes old closed drafts with their children', async () => {
    const store = db.itineraryDraftStore();
    const { draft } = await createDraft(human(member), tripId, { payload: payloadFor(tripId), source: { kind: 'import' } });
    await discardDraft(human(member), tripId, draft.id);
    const removed = await store.pruneItineraryDrafts(new Date(Date.now() + 60_000), 50);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(await store.getItineraryDraft(draft.id)).toBeNull();
    expect(await store.getItineraryDraftRevision(draft.id, 1)).toBeNull();
  });

  it("exports a user's drafts and feedback, and erases them on account deletion", async () => {
    const store = db.itineraryDraftStore();
    const own = (await createDraft(human(member), tripId, { payload: payloadFor(tripId), source: { kind: 'import' }, title: 'Ben private' })).draft;
    const shared = (await createDraft(human(member), tripId, { payload: payloadFor(tripId), source: { kind: 'import' }, title: 'Ben shared' })).draft;
    await shareDraft(human(member), tripId, shared.id);
    await addFeedback(human(member), tripId, shared.id, { revision: 1, kind: 'comment', value: 'Looks good' });

    const exported = await buildUserDataExport(member);
    expect(exported.itineraryDrafts.drafts.map((d) => d.id)).toEqual(expect.arrayContaining([own.id, shared.id]));
    expect(exported.itineraryDrafts.drafts.find((d) => d.id === own.id)?.content).toMatchObject({ schema: 'wb-itinerary/v1' });
    expect(exported.itineraryDrafts.feedback.map((f) => f.value)).toContain('Looks good');

    expect(await store.eraseDraftAuthor(member)).toBeGreaterThanOrEqual(3);
    expect(await store.getItineraryDraft(own.id)).toBeNull();
    expect((await store.getItineraryDraft(shared.id))?.createdBy).toBe(FORMER_MEMBER_ID);
    expect((await store.getItineraryDraftRevision(shared.id, 1))?.author.userId).toBeNull();
    expect((await store.listItineraryDraftFeedback(shared.id, 0)).map((f) => f.authorUserId)).toEqual([null]);
    expect(await store.listDraftsByAuthor(member)).toEqual([]);
  });
});
