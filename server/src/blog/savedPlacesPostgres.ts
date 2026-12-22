import { queryBlog } from '../db.postgres';
import type { ActivityType, AttractionCatalogEntry, SavedPlace } from '../types';
import { catalogRecord } from '../services/planningOperations';
import { placeNameOf } from './placeName';

const fromRow = (row: any): SavedPlace => ({ id: String(row.id), userId: String(row.user_id), placeId: row.place_id ?? null, name: String(row.name), address: String(row.address ?? ''), activityType: row.activity_type as ActivityType, savedAt: new Date(row.saved_at).toISOString() });

/** The place a blog note was written from. Does not check who is asking. */
export const getItemPlace = async (itemId: string): Promise<{ name: string; placeId: string | null } | null> => {
  const row = (await queryBlog<any>(
    `SELECT l.source_type, l.source_snapshot, t.body FROM blog_items i
     JOIN blog_item_source_links l ON l.item_id = i.id JOIN blog_text_contents t ON t.item_id = i.id
     WHERE i.id = $1 AND i.deleted_at IS NULL`, [itemId])).rows[0];
  if (!row) return null;
  const snapshot = typeof row.source_snapshot === 'string' ? JSON.parse(row.source_snapshot) : row.source_snapshot ?? {};
  const name = snapshot.kind === 'place' ? placeNameOf({ sourceType: row.source_type, placeName: snapshot.activity, body: row.body }) : null;
  return name ? { name, placeId: snapshot.placeId ? String(snapshot.placeId) : null } : null;
};

export const getCatalogPlace = async (id: string): Promise<AttractionCatalogEntry | null> => {
  const row = (await queryBlog<any>("SELECT id, name, payload FROM locations WHERE id = $1 AND source_type = 'attraction'", [id])).rows[0];
  return row ? catalogRecord(row) : null;
};

export const listTripActivityNames = async (tripId: string): Promise<Array<{ id: string; name: string; activityType: string; startLocation: string; status: string }>> =>
  (await queryBlog<any>('SELECT id, name, activity_type, start_location, status FROM tours WHERE trip_id = $1', [tripId])).rows
    .map((row) => ({ id: String(row.id), name: String(row.name ?? ''), activityType: String(row.activity_type ?? ''), startLocation: String(row.start_location ?? ''), status: String(row.status ?? '') }));

export const addSavedPlace = async (place: SavedPlace, max: number): Promise<'added' | 'exists' | 'limit'> => {
  if (await getSavedPlace(place.userId, place.id)) return 'exists';
  if (Number((await queryBlog<any>('SELECT COUNT(*) AS total FROM saved_places WHERE user_id = $1', [place.userId])).rows[0].total) >= max) return 'limit';
  await queryBlog('INSERT INTO saved_places (id, user_id, place_id, name, address, activity_type, saved_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING',
    [place.id, place.userId, place.placeId, place.name, place.address, place.activityType, place.savedAt]);
  return 'added';
};

/** Newest first. */
export const listSavedPlaces = async (userId: string, before: string | null, limit: number): Promise<SavedPlace[]> =>
  (await queryBlog<any>(`SELECT * FROM saved_places WHERE user_id = $1 ${before ? 'AND saved_at < $3' : ''} ORDER BY saved_at DESC LIMIT $2`,
    before ? [userId, limit, before] : [userId, limit])).rows.map(fromRow);

export const getSavedPlace = async (userId: string, id: string): Promise<SavedPlace | null> => {
  const row = (await queryBlog<any>('SELECT * FROM saved_places WHERE id = $1 AND user_id = $2', [id, userId])).rows[0];
  return row ? fromRow(row) : null;
};

export const removeSavedPlace = async (userId: string, id: string): Promise<void> => {
  await queryBlog('DELETE FROM saved_places WHERE id = $1 AND user_id = $2', [id, userId]);
};
