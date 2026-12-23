// What a trip's blog holds, day by day, as AI Draft needs it: which days already have someone's own
// words, and which photos exist. Who may see or use a photo is decided in blogAiDraftService.ts.
import { getCurrentDbProvider } from '../db';
import { getDb } from '../db.firebase';
import { queryBlog } from '../db.postgres';
import { blogDateOnly } from './visibilityTypes';

export interface DraftPhoto {
  id: string;
  localDate: string;
  uploaderUserId: string;
  /** Who made the post or mosaic the photo is in. */
  postAuthorUserId: string | null;
  /** The photo's caption, or its mosaic's. */
  caption: string | null;
  tags: string[];
  /** As the camera wrote it: the local time where the photo was taken, with no time zone. */
  capturedAt: string | null;
  /** The location kept for the trip's maps, if that setting was on. */
  savedLocation: { lat: number; lng: number } | null;
}
export interface BlogDraftContent {
  /** Days with text a person wrote. Notes the app copied from the itinerary don't count. */
  writtenDates: Set<string>;
  photos: DraftPhoto[];
}

const location = (lat: unknown, lng: unknown): DraftPhoto['savedLocation'] =>
  lat == null || lng == null || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng)) ? null : { lat: Number(lat), lng: Number(lng) };
const tagList = (value: unknown): string[] => {
  const list = typeof value === 'string' ? JSON.parse(value) : value;
  return Array.isArray(list) ? list.map(String) : [];
};

const fromFirebase = async (tripId: string, localDate?: string): Promise<BlogDraftContent> => {
  const db = getDb();
  let query: FirebaseFirestore.Query = db.collection('blog_items').where('tripId', '==', tripId);
  if (localDate) query = query.where('localDate', '==', localDate);
  const items = new Map((await query.select('localDate', 'kindKey', 'sourceType', 'sourceDetached', 'deletedAt', 'authorUserId', 'caption').get()).docs
    .filter((doc) => doc.data().deletedAt == null && doc.data().localDate).map((doc) => [doc.id, doc.data()]));
  const writtenDates = new Set([...items.values()]
    .filter((item) => item.kindKey === 'core.text' && !(item.sourceType === 'itinerary_detail' && item.sourceDetached !== true)).map((item) => String(item.localDate)));
  const assets = db.collection('blog_media_assets');
  const fields = ['blogItemId', 'uploaderUserId', 'mediaKind', 'state', 'moderationState', 'caption', 'tags', 'capturedAt', 'capturedLat', 'capturedLng'];
  let docs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  if (!localDate) docs = (await assets.where('tripId', '==', tripId).select(...fields).get()).docs;
  else {
    const ids = [...items].filter(([, item]) => item.kindKey !== 'core.text').map(([id]) => id);
    const pages = [];
    for (let i = 0; i < ids.length; i += 30) pages.push(assets.where('blogItemId', 'in', ids.slice(i, i + 30)).select(...fields).get());
    docs = (await Promise.all(pages)).flatMap((page) => page.docs);
  }
  const photos = docs.flatMap((doc): DraftPhoto[] => {
    const asset = doc.data(), item = items.get(String(asset.blogItemId));
    if (!item || asset.mediaKind !== 'photo' || asset.state !== 'ready' || asset.moderationState === 'blocked') return [];
    return [{ id: doc.id, localDate: String(item.localDate), uploaderUserId: String(asset.uploaderUserId), postAuthorUserId: item.authorUserId ? String(item.authorUserId) : null,
      caption: asset.caption || item.caption || null, tags: tagList(asset.tags), capturedAt: asset.capturedAt ? String(asset.capturedAt) : null,
      savedLocation: location(asset.capturedLat, asset.capturedLng) }];
  });
  return { writtenDates, photos };
};

/** Postgres stores camera capture time in a naive TIMESTAMP column; formatting with to_char preserves wall-clock fields on both Postgres and pg-mem. */
const naiveTimestamp = (value: unknown): string | null => {
  if (value == null) return null;
  if (typeof value === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(value.trim());
    if (match) return `${match[1]}T${match[2]}`;
  }
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19) : null;
};

const fromPostgres = async (tripId: string, localDate?: string): Promise<BlogDraftContent> => {
  const day = localDate ? ' AND d.local_date = $2::date' : '';
  const params = localDate ? [tripId, localDate] : [tripId];
  const texts = await queryBlog(`SELECT d.local_date, l.source_type, l.detached FROM blog_items i JOIN blog_days d ON d.id = i.blog_day_id
    LEFT JOIN blog_item_source_links l ON l.item_id = i.id
    WHERE i.trip_id = $1 AND i.kind_key = 'core.text' AND i.deleted_at IS NULL${day}`, params);
  const rows = await queryBlog(`SELECT a.id, a.uploader_user_id, a.caption, a.tags, to_char(a.captured_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS captured_at, a.captured_lat, a.captured_lng, i.author_user_id, d.local_date, p.payload
    FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id JOIN blog_items i ON i.id = ia.item_id JOIN blog_days d ON d.id = i.blog_day_id
    LEFT JOIN blog_item_payloads p ON p.item_id = i.id
    WHERE i.trip_id = $1 AND i.deleted_at IS NULL AND a.media_kind_key = 'photo' AND a.state = 'ready' AND a.moderation_state <> 'blocked'${day}`, params);
  return {
    writtenDates: new Set(texts.rows.filter((row) => !(row.source_type === 'itinerary_detail' && row.detached !== true)).map((row) => blogDateOnly(row.local_date)!)),
    photos: rows.rows.map((row) => ({ id: String(row.id), localDate: blogDateOnly(row.local_date)!, uploaderUserId: String(row.uploader_user_id), postAuthorUserId: row.author_user_id ?? null,
      caption: row.caption || row.payload?.caption || null, tags: tagList(row.tags), capturedAt: naiveTimestamp(row.captured_at),
      savedLocation: location(row.captured_lat, row.captured_lng) })),
  };
};

/** The whole trip, or one day. */
export const loadBlogDraftContent = (tripId: string, localDate?: string): Promise<BlogDraftContent> =>
  getCurrentDbProvider() === 'firebase' ? fromFirebase(tripId, localDate) : fromPostgres(tripId, localDate);

export interface DraftTripFrame { groupId: string; startDate: string | null; endDate: string | null; destinations: string[] }

export const loadDraftTripFrame = async (tripId: string): Promise<DraftTripFrame | null> => {
  let trip: any, places: string[];
  if (getCurrentDbProvider() === 'firebase') {
    const db = getDb();
    trip = (await db.collection('trips').doc(tripId).get()).data();
    const ids = ((trip?.locationIds ?? []) as unknown[]).map(String).filter(Boolean).slice(0, 10);
    places = ids.length ? (await db.getAll(...ids.map((id) => db.collection('locations').doc(id)))).map((doc) => String(doc.data()?.name ?? '')) : [];
  } else {
    trip = (await queryBlog('SELECT group_id AS "groupId", start_date AS "startDate", end_date AS "endDate", destination, location_ids AS "locationIds" FROM trips WHERE id = $1', [tripId])).rows[0];
    places = [];
    for (const id of ((trip?.locationIds ?? []) as unknown[]).slice(0, 10)) places.push(String((await queryBlog('SELECT name FROM locations WHERE id = $1', [String(id)])).rows[0]?.name ?? ''));
  }
  if (!trip) return null;
  return { groupId: String(trip.groupId ?? ''), startDate: blogDateOnly(trip.startDate), endDate: blogDateOnly(trip.endDate),
    destinations: [...new Set([...places, String(trip.destination ?? '')].map((name) => name.trim()).filter(Boolean))].slice(0, 10) };
};
