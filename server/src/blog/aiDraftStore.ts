// Storage for AI Draft on both databases. Only the drafting service and its traveler routes use it:
// the blog, feed, search, export, public page and assistants read other tables and never see a draft.
//
// Changes go through a function that receives the current record and returns the next one, so the rules
// (blogAiDraftService.ts) are written once. Each adapter makes that read and write atomic.
import type { PoolClient } from 'pg';
import { getCurrentDbProvider } from '../db';
import { getDb } from '../db.firebase';
import { queryBlog } from '../db.postgres';
import type { AiDayDraft, AiDraftConsent, AiDraftRun } from './aiDraftTypes';

const DRAFTS = 'blog_ai_day_drafts';
const RUNS = 'blog_ai_draft_runs';
const LOCATIONS = 'blog_photo_locations';
const firebase = () => getCurrentDbProvider() === 'firebase';
const draftId = (tripId: string, localDate: string) => `${tripId}_${localDate}`;
const parsed = <T>(value: unknown): T => (typeof value === 'string' ? JSON.parse(value) : value) as T;
/** Rare: two writers kept overlapping. The caller may try again. */
export class AiDraftConflictError extends Error {
  constructor() { super('This draft is being changed by someone else. Please try again.'); }
}

/** Return the next record, `undefined` to leave it as it is, or throw to stop. */
type Change<T> = (current: T | null) => T | undefined;

// --- Day drafts ---------------------------------------------------------------------------------

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
const pool: Queryable = { query: (sql, params) => queryBlog(sql, params) };

const toDraft = (row: any): AiDayDraft => ({ ...parsed<AiDayDraft>(row.payload), state: row.state,
  requestedBy: row.requested_by ?? null, editedBy: row.edited_by ?? null, itemId: row.item_id ?? null, version: Number(row.version) });

const changePostgresDraft = async (db: Queryable, tripId: string, localDate: string, change: Change<AiDayDraft>): Promise<{ saved: boolean; draft: AiDayDraft | null }> => {
  const row = (await db.query('SELECT * FROM blog_ai_day_drafts WHERE trip_id = $1 AND local_date = $2::date', [tripId, localDate])).rows[0];
  const current = row ? toDraft(row) : null;
  const next = change(current);
  if (!next) return { saved: true, draft: current };
  const values = [tripId, localDate, next.state, next.requestedBy, next.editedBy, next.itemId, next.version, next.purgeAt, JSON.stringify(next)];
  const written = row
    ? await db.query(`UPDATE blog_ai_day_drafts SET state = $3, requested_by = $4, edited_by = $5, item_id = $6, version = $7, purge_at = $8, payload = $9::jsonb, rev = rev + 1
        WHERE trip_id = $1 AND local_date = $2::date AND rev = $10 RETURNING rev`, [...values, row.rev])
    : await db.query(`INSERT INTO blog_ai_day_drafts (trip_id, local_date, state, requested_by, edited_by, item_id, version, purge_at, payload)
        VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9::jsonb) ON CONFLICT (trip_id, local_date) DO NOTHING RETURNING rev`, values);
  return { saved: written.rows.length > 0, draft: next };
};

const changeFirebaseDraft = async (tx: FirebaseFirestore.Transaction, tripId: string, localDate: string, change: Change<AiDayDraft>): Promise<AiDayDraft | null> => {
  const ref = getDb().collection(DRAFTS).doc(draftId(tripId, localDate));
  const current = ((await tx.get(ref)).data() as AiDayDraft | undefined) ?? null;
  const next = change(current);
  if (next) tx.set(ref, next);
  return next ?? current;
};

export const changeDraft = async (tripId: string, localDate: string, change: Change<AiDayDraft>): Promise<AiDayDraft | null> => {
  if (firebase()) return getDb().runTransaction((tx) => changeFirebaseDraft(tx, tripId, localDate, change));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = await changePostgresDraft(pool, tripId, localDate, change);
    if (result.saved) return result.draft;
  }
  throw new AiDraftConflictError();
};

/** The same, inside the transaction that creates the posted entry (createBlogTextItem). */
export const changeDraftWithin = async (transaction: unknown, tripId: string, localDate: string, change: Change<AiDayDraft>): Promise<void> => {
  if (firebase()) { await changeFirebaseDraft(transaction as FirebaseFirestore.Transaction, tripId, localDate, change); return; }
  if (!(await changePostgresDraft(transaction as PoolClient, tripId, localDate, change)).saved) throw new AiDraftConflictError();
};

export const listDrafts = async (tripId: string): Promise<AiDayDraft[]> => {
  const drafts = firebase()
    ? (await getDb().collection(DRAFTS).where('tripId', '==', tripId).get()).docs.map((doc) => doc.data() as AiDayDraft)
    : (await queryBlog('SELECT * FROM blog_ai_day_drafts WHERE trip_id = $1', [tripId])).rows.map(toDraft);
  return drafts.sort((a, b) => a.localDate.localeCompare(b.localDate));
};

export const getDraft = async (tripId: string, localDate: string): Promise<AiDayDraft | null> => {
  if (firebase()) return ((await getDb().collection(DRAFTS).doc(draftId(tripId, localDate)).get()).data() as AiDayDraft | undefined) ?? null;
  const row = (await queryBlog('SELECT * FROM blog_ai_day_drafts WHERE trip_id = $1 AND local_date = $2::date', [tripId, localDate])).rows[0];
  return row ? toDraft(row) : null;
};

/** Unposted drafts written with this person's photos. */
export const listDraftsWithPhotosOf = async (userId: string): Promise<AiDayDraft[]> => {
  if (firebase()) {
    const drafts = getDb().collection(DRAFTS);
    const pages = await Promise.all(['uploaderIds', 'locationUploaderIds'].map(field => drafts.where(field, 'array-contains', userId).get()));
    return [...new Map(pages.flatMap(page => page.docs.map(doc => [doc.id, doc.data() as AiDayDraft] as const))).values()];
  }
  return (await queryBlog('SELECT * FROM blog_ai_day_drafts WHERE purge_at IS NOT NULL', [])).rows.map(toDraft).filter(draft => draft.uploaderIds.includes(userId) || draft.locationUploaderIds.includes(userId));
};

export const listDraftsToPurge = async (now: number, limit: number): Promise<AiDayDraft[]> => {
  if (firebase()) return (await getDb().collection(DRAFTS).where('purgeAt', '<=', now).limit(limit).get()).docs.map((doc) => doc.data() as AiDayDraft);
  return (await queryBlog('SELECT * FROM blog_ai_day_drafts WHERE purge_at <= $1 LIMIT $2', [now, limit])).rows.map(toDraft);
};

/** Removes a deleted account from the records it asked for or edited. Postgres clears these with the user row. */
export const forgetDraftPerson = async (userId: string): Promise<number> => {
  if (!firebase()) return 0;
  let changed = 0;
  for (const field of ['requestedBy', 'editedBy'] as const) {
    for (;;) {
      const page = await getDb().collection(DRAFTS).where(field, '==', userId).limit(400).get();
      if (page.empty) break;
      const batch = getDb().batch();
      page.docs.forEach((doc) => batch.update(doc.ref, { [field]: null }));
      await batch.commit();
      changed += page.size;
    }
  }
  return changed;
};

// --- Runs ---------------------------------------------------------------------------------------

export const changeRun = async (tripId: string, change: Change<AiDraftRun>): Promise<AiDraftRun | null> => {
  if (firebase()) {
    const ref = getDb().collection(RUNS).doc(tripId);
    return getDb().runTransaction(async (tx) => {
      const current = ((await tx.get(ref)).data() as AiDraftRun | undefined) ?? null;
      const next = change(current);
      if (next) tx.set(ref, next);
      return next ?? current;
    });
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const row = (await queryBlog('SELECT * FROM blog_ai_draft_runs WHERE trip_id = $1', [tripId])).rows[0];
    const current = row ? parsed<AiDraftRun>(row.payload) : null;
    const next = change(current);
    if (!next) return current;
    const values = [tripId, next.state, next.updatedAt, JSON.stringify(next)];
    const written = row
      ? await queryBlog('UPDATE blog_ai_draft_runs SET state = $2, updated_at = $3, payload = $4::jsonb, rev = rev + 1 WHERE trip_id = $1 AND rev = $5 RETURNING rev', [...values, row.rev])
      : await queryBlog('INSERT INTO blog_ai_draft_runs (trip_id, state, updated_at, payload) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (trip_id) DO NOTHING RETURNING rev', values);
    if (written.rows.length) return next;
  }
  throw new AiDraftConflictError();
};

export const getRun = async (tripId: string): Promise<AiDraftRun | null> => {
  if (firebase()) return ((await getDb().collection(RUNS).doc(tripId).get()).data() as AiDraftRun | undefined) ?? null;
  const row = (await queryBlog('SELECT payload FROM blog_ai_draft_runs WHERE trip_id = $1', [tripId])).rows[0];
  return row ? parsed<AiDraftRun>(row.payload) : null;
};

export const listActiveRunTripIds = async (limit = 50): Promise<string[]> => firebase()
  ? (await getDb().collection(RUNS).where('state', '==', 'active').limit(limit).get()).docs.map((doc) => doc.id)
  : (await queryBlog("SELECT trip_id FROM blog_ai_draft_runs WHERE state = 'active' LIMIT $1", [limit])).rows.map((row) => String(row.trip_id));

const deleteFirebaseQuery = async (query: FirebaseFirestore.Query): Promise<number> => {
  let deleted = 0;
  for (;;) {
    const page = await query.limit(400).get();
    if (page.empty) return deleted;
    const batch = getDb().batch();
    page.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += page.size;
    if (page.size < 400) return deleted;
  }
};

/** Runs are progress only. The day records are what stop a day being drafted twice. */
export const pruneRuns = async (before: number): Promise<number> => firebase()
  ? deleteFirebaseQuery(getDb().collection(RUNS).where('updatedAt', '<', before))
  : (await queryBlog('DELETE FROM blog_ai_draft_runs WHERE updated_at < $1', [before])).rowCount;

export const deleteRunsOf = async (userId: string): Promise<number> => {
  if (firebase()) return deleteFirebaseQuery(getDb().collection(RUNS).where('requesterIds', 'array-contains', userId));
  const rows = (await queryBlog('SELECT trip_id, payload FROM blog_ai_draft_runs', [])).rows.filter((row) => parsed<AiDraftRun>(row.payload).requesterIds.includes(userId));
  for (const row of rows) await queryBlog('DELETE FROM blog_ai_draft_runs WHERE trip_id = $1', [row.trip_id]);
  return rows.length;
};

// --- Permission ---------------------------------------------------------------------------------

export const getConsents = async (userIds: string[]): Promise<Map<string, AiDraftConsent>> => {
  const ids = [...new Set(userIds)];
  const consents = new Map<string, AiDraftConsent>();
  if (!ids.length) return consents;
  if (firebase()) {
    const users = await getDb().getAll(...ids.map((id) => getDb().collection('users').doc(id)));
    for (const user of users) { const value = user.data()?.blogAiDraft; if (value) consents.set(user.id, value as AiDraftConsent); }
    return consents;
  }
  for (const id of ids) {
    const value = (await queryBlog('SELECT blog_ai_draft FROM users WHERE id = $1', [id])).rows[0]?.blog_ai_draft;
    if (value) consents.set(id, parsed<AiDraftConsent>(value));
  }
  return consents;
};

export const saveConsent = async (userId: string, consent: AiDraftConsent | null): Promise<void> => {
  if (firebase()) {
    const ref = getDb().collection('users').doc(userId);
    if (consent) await ref.set({ blogAiDraft: consent }, { merge: true });
    else await ref.update({ blogAiDraft: null }).catch((error: { code?: number | string }) => {
      if (error?.code !== 5 && error?.code !== 'not-found') throw error;
    });
  } else {
    await queryBlog('UPDATE users SET blog_ai_draft = $2::jsonb WHERE id = $1', [userId, consent ? JSON.stringify(consent) : null]);
  }
};

// --- Private photo locations ----------------------------------------------------------------------

export type PhotoLocation = { assetId: string; tripId: string; uploaderUserId: string; lat: number; lng: number };

/** Saved when the upload starts, but not used until `confirmPhotoLocation` says the photo arrived. */
export const savePhotoLocation = async (location: PhotoLocation): Promise<void> => {
  const { assetId, tripId, uploaderUserId, lat, lng } = location;
  if (firebase()) {
    await getDb().collection(LOCATIONS).doc(assetId).set({ tripId, uploaderUserId, lat, lng, confirmed: false, createdAt: Date.now() });
    return;
  }
  await queryBlog(`INSERT INTO blog_photo_locations (asset_id, trip_id, uploader_user_id, lat, lng, created_at) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (asset_id) DO NOTHING`, [assetId, tripId, uploaderUserId, lat, lng, Date.now()]);
};

export const confirmPhotoLocation = async (assetId: string): Promise<void> => {
  if (!firebase()) { await queryBlog('UPDATE blog_photo_locations SET confirmed = TRUE WHERE asset_id = $1', [assetId]); return; }
  const ref = getDb().collection(LOCATIONS).doc(assetId);
  // In a transaction, so permission withdrawn at the same moment isn't undone by writing the record back.
  await getDb().runTransaction(async (tx) => { if ((await tx.get(ref)).exists) tx.update(ref, { confirmed: true }); });
};

export const getPhotoLocations = async (assetIds: string[]): Promise<Map<string, { lat: number; lng: number }>> => {
  const found = new Map<string, { lat: number; lng: number }>();
  if (!assetIds.length) return found;
  if (firebase()) {
    for (const doc of await getDb().getAll(...assetIds.map((id) => getDb().collection(LOCATIONS).doc(id)))) {
      const data = doc.data();
      if (data?.confirmed === true) found.set(doc.id, { lat: Number(data.lat), lng: Number(data.lng) });
    }
    return found;
  }
  const places = assetIds.map((_, index) => `$${index + 1}`).join(',');
  for (const row of (await queryBlog(`SELECT asset_id, lat, lng FROM blog_photo_locations WHERE confirmed = TRUE AND asset_id IN (${places})`, assetIds)).rows) {
    found.set(String(row.asset_id), { lat: Number(row.lat), lng: Number(row.lng) });
  }
  return found;
};

export const listPhotoLocationsOf = async (userId: string): Promise<PhotoLocation[]> => firebase()
  ? (await getDb().collection(LOCATIONS).where('uploaderUserId', '==', userId).get()).docs.map((doc) => { const data = doc.data(); return { assetId: doc.id, tripId: String(data.tripId), uploaderUserId: userId, lat: Number(data.lat), lng: Number(data.lng) }; })
  : (await queryBlog('SELECT asset_id, trip_id, lat, lng FROM blog_photo_locations WHERE uploader_user_id = $1', [userId])).rows
    .map((row: any) => ({ assetId: String(row.asset_id), tripId: String(row.trip_id), uploaderUserId: userId, lat: Number(row.lat), lng: Number(row.lng) }));

export const deletePhotoLocationsOf = async (userId: string): Promise<number> => firebase()
  ? deleteFirebaseQuery(getDb().collection(LOCATIONS).where('uploaderUserId', '==', userId))
  : (await queryBlog('DELETE FROM blog_photo_locations WHERE uploader_user_id = $1', [userId])).rowCount;

/** Locations of uploads that never finished. */
export const pruneUnconfirmedPhotoLocations = async (before: number): Promise<number> => {
  if (!firebase()) return (await queryBlog('DELETE FROM blog_photo_locations WHERE confirmed = FALSE AND created_at < $1', [before])).rowCount;
  return deleteFirebaseQuery(getDb().collection(LOCATIONS).where('confirmed', '==', false).where('createdAt', '<', before));
};
