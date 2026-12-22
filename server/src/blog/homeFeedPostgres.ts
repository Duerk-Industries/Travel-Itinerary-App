import { randomUUID } from 'crypto';
import { queryBlog } from '../db.postgres';
import { listIdsOf } from './viewerAccess';
import { blogDateOnly } from './visibilityTypes';
import type { ActivityScope, DayActivity, DayEntry, FeedDay, FeedPosition, FeedTrip } from './homeFeedTypes';

const activityColumn = (scope: ActivityScope) => (scope === 'public' ? 'public_activity_at' : 'feed_activity_at');
const iso = (value: unknown): string | null => (value ? new Date(value as string).toISOString() : null);
const marks = (count: number, from = 1) => Array.from({ length: count }, (_, i) => `$${from + i}`).join(',');

export const getItemDay = async (itemId: string): Promise<{ tripId: string; localDate: string; audience: string } | null> => {
  const row = (await queryBlog<any>('SELECT i.trip_id, i.audience, d.local_date FROM blog_items i JOIN blog_days d ON d.id = i.blog_day_id WHERE i.id = $1', [itemId])).rows[0];
  return row ? { tripId: String(row.trip_id), localDate: blogDateOnly(row.local_date)!, audience: String(row.audience) } : null;
};

export const getAssetItemId = async (assetId: string): Promise<string | null> => {
  const row = (await queryBlog<any>('SELECT item_id FROM blog_item_assets WHERE asset_id = $1 LIMIT 1', [assetId])).rows[0];
  return row ? String(row.item_id) : null;
};

const latestFor = async (tripId: string, scope: ActivityScope): Promise<string | null> =>
  iso((await queryBlog<any>(`SELECT MAX(${activityColumn(scope)}) AS latest FROM blog_days WHERE trip_id = $1`, [tripId])).rows[0]?.latest);

/** Someone can post before anyone has opened the blog, so its row may not exist yet. */
const ensureBlogRow = async (tripId: string): Promise<void> => {
  const missing = (await queryBlog<any>('SELECT t.name FROM trips t LEFT JOIN trip_blogs b ON b.trip_id = t.id WHERE t.id = $1 AND b.trip_id IS NULL', [tripId])).rows[0];
  if (missing) await queryBlog('INSERT INTO trip_blogs (id, trip_id, title) VALUES ($1, $2, $3) ON CONFLICT (trip_id) DO NOTHING', [randomUUID(), tripId, missing.name || 'Trip Blog']);
};

/** Something new was posted: moves the dates forward, never back. */
export const recordActivity = async (tripId: string, localDate: string, at: string, isPublic: boolean): Promise<void> => {
  const move = async (table: 'blog_days' | 'trip_blogs', column: string) => {
    const day = table === 'blog_days';
    await queryBlog(`UPDATE ${table} SET ${column} = $2 WHERE trip_id = $1 AND (${column} IS NULL OR ${column} < $2)${day ? ' AND local_date = $3::date' : ''}`, day ? [tripId, at, localDate] : [tripId, at]);
  };
  await ensureBlogRow(tripId);
  await move('blog_days', 'feed_activity_at');
  await move('trip_blogs', 'last_activity_at');
  if (!isPublic) return;
  await move('blog_days', 'public_activity_at');
  await move('trip_blogs', 'last_public_post_at');
};

/** Something was removed or shown to different people: writes the dates worked out from what is left. */
export const setActivity = async (tripId: string, localDate: string, activity: DayActivity): Promise<void> => {
  await queryBlog('UPDATE blog_days SET feed_activity_at = $3, public_activity_at = $4 WHERE trip_id = $1 AND local_date = $2::date', [tripId, localDate, activity.feedActivityAt, activity.publicActivityAt]);
  await ensureBlogRow(tripId);
  await queryBlog('UPDATE trip_blogs SET last_activity_at = $2, last_public_post_at = $3 WHERE trip_id = $1', [tripId, await latestFor(tripId, 'feed'), await latestFor(tripId, 'public')]);
};

export const listDayDates = async (tripId: string): Promise<string[]> =>
  (await queryBlog<any>('SELECT local_date FROM blog_days WHERE trip_id = $1', [tripId])).rows.map((row) => blogDateOnly(row.local_date)!);

/** Newest first. */
export const listFeedDays = async (tripIds: string[], scope: ActivityScope, before: FeedPosition, limit: number): Promise<FeedDay[]> => {
  if (!tripIds.length) return [];
  const column = activityColumn(scope);
  const { rows } = await queryBlog<any>(
    `SELECT id, trip_id, local_date, headline, cover_asset_id, ${column} AS activity_at FROM blog_days
     WHERE (${column} < $1${before.id ? ` OR (${column} = $1 AND id < $3)` : ''})
       AND trip_id IN (${marks(tripIds.length, before.id ? 4 : 3)}) ORDER BY ${column} DESC, id DESC LIMIT $2`,
    [before.activityAt, limit, ...(before.id ? [before.id] : []), ...tripIds]);
  return rows.map((row) => ({ id: String(row.id), tripId: String(row.trip_id), localDate: blogDateOnly(row.local_date)!, headline: row.headline ?? null, coverAssetId: row.cover_asset_id ? String(row.cover_asset_id) : null, activityAt: iso(row.activity_at)! }));
};

/** Everything posted to one day, before anyone's access is checked. Media only once it is ready. */
export const loadDayEntries = async (day: { tripId: string; localDate: string }): Promise<DayEntry[]> => {
  const { rows } = await queryBlog<any>(
    `SELECT i.id, i.kind_key, i.audience, i.audience_list_ids, i.author_user_id, i.sort_key, i.created_at, t.body,
            l.item_id AS linked_item_id, l.detached, ia.position,
            a.id AS asset_id, a.state, a.moderation_state, a.media_kind_key, a.alt_text, a.uploader_user_id, a.created_at AS asset_created_at
     FROM blog_items i
     JOIN blog_days d ON d.id = i.blog_day_id
     LEFT JOIN blog_text_contents t ON t.item_id = i.id
     LEFT JOIN blog_item_source_links l ON l.item_id = i.id
     LEFT JOIN blog_item_assets ia ON ia.item_id = i.id
     LEFT JOIN blog_media_assets a ON a.id = ia.asset_id
     WHERE d.trip_id = $1 AND d.local_date = $2::date AND i.deleted_at IS NULL
     ORDER BY i.sort_key, ia.position`, [day.tripId, day.localDate]);
  const entries: DayEntry[] = [];
  for (const row of rows) {
    const base = { itemId: String(row.id), audience: row.audience ?? null, audienceListIds: listIdsOf({ audienceListIds: row.audience_list_ids }), authorUserId: row.author_user_id ? String(row.author_user_id) : null, sortKey: String(row.sort_key ?? '') };
    if (row.kind_key === 'core.text') {
      entries.push({ ...base, kind: 'text', uploaderUserId: null, postedAt: iso(row.created_at)!, body: String(row.body ?? ''), assetId: null, mediaKind: null, altText: null, fromItinerary: Boolean(row.linked_item_id) && row.detached !== true });
    } else if (row.asset_id && row.state === 'ready' && row.moderation_state !== 'blocked') {
      entries.push({ ...base, kind: 'media', uploaderUserId: row.uploader_user_id ? String(row.uploader_user_id) : null, postedAt: iso(row.asset_created_at ?? row.created_at)!, body: null, assetId: String(row.asset_id), mediaKind: String(row.media_kind_key), altText: row.alt_text ?? null, fromItinerary: false });
    }
  }
  return entries;
};

/** Public blogs these people travel on, most recent public post first. Joined to memberships, so no copy of the travellers is stored. */
export const listPublicTripsOf = async (userIds: string[], limit: number): Promise<string[]> => {
  if (!userIds.length) return [];
  const { rows } = await queryBlog<any>(
    `SELECT DISTINCT b.trip_id, b.last_public_post_at FROM trip_blogs b
     JOIN trips t ON t.id = b.trip_id
     JOIN group_members gm ON gm.group_id = t.group_id
     WHERE b.r1_visibility_public = TRUE AND b.last_public_post_at > '2000-01-01' AND gm.removed_at IS NULL AND gm.user_id IN (${marks(userIds.length, 2)})
     ORDER BY b.last_public_post_at DESC LIMIT $1`, [limit, ...userIds]);
  return rows.map((row) => String(row.trip_id));
};

export const listFeedTrips = async (tripIds: string[]): Promise<FeedTrip[]> => {
  if (!tripIds.length) return [];
  const { rows } = await queryBlog<any>(
    `SELECT t.id, t.name, t.start_date, t.end_date, b.title, b.last_activity_at, b.last_public_post_at
     FROM trips t JOIN trip_blogs b ON b.trip_id = t.id WHERE t.id IN (${marks(tripIds.length)})`, tripIds);
  return rows.map((row) => ({ tripId: String(row.id), name: String(row.name ?? 'Trip'), blogTitle: row.title || null, startDate: blogDateOnly(row.start_date), endDate: blogDateOnly(row.end_date), lastActivityAt: iso(row.last_activity_at), lastPublicPostAt: iso(row.last_public_post_at) }));
};

/** People who switched on a notification that is off by default. */
export const listNotificationSubscribers = async (category: string, cursor: string, limit: number): Promise<{ userIds: string[]; nextCursor: string }> => {
  const { rows } = await queryBlog<any>('SELECT user_id, in_app, push, email FROM notification_preferences WHERE category = $1 AND user_id::text > $2 ORDER BY user_id LIMIT $3', [category, cursor, limit]);
  return {
    userIds: rows.filter((row) => row.in_app || row.push || row.email).map((row) => String(row.user_id)),
    nextCursor: rows.length === limit ? String(rows[rows.length - 1].user_id) : '',
  };
};
