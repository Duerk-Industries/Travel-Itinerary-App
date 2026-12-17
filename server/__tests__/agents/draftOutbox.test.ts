import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app } from '../../src/app';
import * as db from '../../src/db';
import { applyDraft, createDraft, previewDraft, shareDraft, type DraftActor } from '../../src/agents/core/itineraryDraftService';
import { deliverDraftEvent, dispatchDraftEvents } from '../../src/agents/core/draftOutboxDispatcher';
import { notificationRepository } from '../../src/services/notificationRepository';
import { getNotificationPreference } from '../../src/services/notificationService';
import { makeAdminUser, registerAndLoginWebUser, seedTiersForTest } from '../helpers';
import { addTripMember, docs, firestore, groupIdForTrip, isFirebase, sql } from '../providerRows';

// Plan task 1.21: the domain-event outbox and draft notifications.

// Blog sync is fire-and-forget; here we only check that applying asks for it.
jest.mock('../../src/blog/triggerSync', () => ({ triggerBlogSyncForTrip: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { triggerBlogSyncForTrip } = require('../../src/blog/triggerSync') as { triggerBlogSyncForTrip: jest.Mock };

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/agents/wb-itinerary-dated.json'), 'utf8'));
const human = (userId: string): DraftActor => ({ userId, kind: 'human' });

const removeMember = async (tripId: string, userId: string) => {
  const groupId = await groupIdForTrip(tripId);
  if (isFirebase()) {
    const rows = await docs('group_members', [['groupId', groupId], ['userId', userId]]);
    for (const row of rows) await firestore().collection('group_members').doc(row._id).update({ removedAt: new Date().toISOString() });
    await (require('../../src/db.firebase') as typeof import('../../src/db.firebase')).rebuildTripAccessForTrip(tripId);
  } else {
    await sql('UPDATE group_members SET removed_at = NOW() WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
  }
};
const inbox = (userId: string) => notificationRepository().listNotifications(userId, { limit: 50 });
const feedRows = async (tripId: string) => isFirebase()
  ? docs('trip_activity', [['tripId', tripId]])
  : (await sql('SELECT summary FROM trip_activity WHERE trip_id = $1', [tripId])).rows;
const drainAll = async () => { for (let i = 0; i < 5 && (await dispatchDraftEvents({ limit: 100 })) > 0; i += 1) { /* drain */ } };

describe('itinerary draft outbox and notifications', () => {
  let owner: string; let member: string; let leaver: string; let token: string; let tripId: string;

  beforeAll(async () => {
    await db.initDb();
    await seedTiersForTest();
    const stamp = Date.now();
    ({ userId: owner, token } = await makeAdminUser({ firstName: 'Ada', lastName: 'Outbox', email: `outbox-owner-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: member } = await registerAndLoginWebUser({ firstName: 'Ben', lastName: 'Outbox', email: `outbox-member-${stamp}@example.com`, password: 'secret123' }));
    ({ userId: leaver } = await registerAndLoginWebUser({ firstName: 'Lee', lastName: 'Outbox', email: `outbox-leaver-${stamp}@example.com`, password: 'secret123' }));
    const group = await request(app).post('/api/groups').set('Authorization', `Bearer ${token}`).send({ name: 'Outbox group' }).expect(201);
    const trip = await request(app).post('/api/trips').set('Authorization', `Bearer ${token}`)
      .send({ groupId: group.body.id, name: 'Paris', destination: 'Paris', startDate: '2027-04-12', endDate: '2027-04-14' }).expect(201);
    tripId = trip.body.id;
    await addTripMember(tripId, member);
    await addTripMember(tripId, leaver);
    await drainAll();
  });

  it('creates a private draft with no feed entry and no notification', async () => {
    const before = (await feedRows(tripId)).length;
    await createDraft(human(owner), tripId, { payload: { ...fixture.payload, tripId }, source: { kind: 'import' }, title: 'Secret plan' });
    await drainAll();
    expect((await feedRows(tripId)).length).toBe(before);
    expect((await inbox(member)).some((row: any) => row.category?.startsWith('itinerary_draft'))).toBe(false);
  });

  it('notifies current members once when a draft is shared, even if delivery runs twice', async () => {
    const { draft } = await createDraft(human(owner), tripId, { payload: { ...fixture.payload, tripId }, source: { kind: 'import' }, title: 'Shared plan' });
    await shareDraft(human(owner), tripId, draft.id);
    await removeMember(tripId, leaver);
    const store = db.itineraryDraftStore();
    const [event] = (await store.claimDomainEvents('test', 100, 60)).filter((e) => e.kind === 'itinerary_draft_shared' && e.payload.draftId === draft.id);
    expect(event).toBeDefined();
    // A crash after delivery but before completion: the event is delivered again.
    await deliverDraftEvent(event);
    await deliverDraftEvent(event);
    await store.completeDomainEvent(event.id, 'test');
    const rows = (await inbox(member)).filter((row: any) => row.category === 'itinerary_draft_shared');
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toContain('Shared plan');
    expect((await inbox(leaver)).some((row: any) => row.category === 'itinerary_draft_shared')).toBe(false);
    expect((await inbox(owner)).some((row: any) => row.category === 'itinerary_draft_shared')).toBe(false);
  });

  it('tells the group about an applied private draft without any draft content', async () => {
    const { draft } = await createDraft(human(owner), tripId, { payload: { ...fixture.payload, tripId }, source: { kind: 'import' }, title: 'Private ideas' });
    const ops = (await previewDraft(human(owner), tripId, draft.id)).diff.operations.filter((op) => op.kind === 'add').slice(0, 2);
    await applyDraft(human(owner), tripId, draft.id, { revision: 1, operationIds: ops.map((op) => op.id), operationKey: 'outbox-apply' });
    await drainAll();
    const rows = (await inbox(member)).filter((row: any) => row.category === 'itinerary_draft_applied');
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain('Private ideas');
    expect(text).not.toContain('Louvre');
    expect(text).not.toContain(draft.id);
    expect(rows[0].body).toBe('2 changes were applied to the trip itinerary.');
    expect(triggerBlogSyncForTrip).toHaveBeenCalledWith(tripId, owner);
  });

  it('keeps revision notifications in-app only whatever the saved preference says', async () => {
    await notificationRepository().updatePreferences(member, [{ category: 'itinerary_draft_revised', inApp: true, push: true, email: true }]);
    const pref = await getNotificationPreference(member, 'itinerary_draft_revised');
    expect(pref).toMatchObject({ inApp: true, push: false, email: false });
  });
});
