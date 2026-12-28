import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { queryBlog, withBlogTransaction } from '../db.postgres';
import type { BlogReactionEmoji } from './engagementTypes';
import { storyBytes, type Story, type StoryPhoto, type StoryReaction, type StoryTrip } from './storyTypes';
import { listIdsOf } from './viewerAccess';
import { blogDateOnly } from './visibilityTypes';

// `- $2::bigint`: without the cast, the in-memory database used in tests subtracts the wrong way round.
const iso = (value: unknown): string => new Date(value as string).toISOString();
const marks = (count: number, from = 1) => Array.from({ length: count }, (_, i) => `$${from + i}`).join(',');
const map = (row: any): Story => ({
  id: String(row.id), authorUserId: String(row.author_user_id), tripId: String(row.trip_id), localDate: blogDateOnly(row.local_date)!, caption: row.caption ?? null,
  audience: String(row.audience), audienceListIds: listIdsOf({ audienceListIds: row.audience_list_ids }), photos: row.photos as StoryPhoto[], state: row.state, published: Boolean(row.published), hidden: Boolean(row.hidden),
  createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), keptAt: row.kept_at ? iso(row.kept_at) : null,
});

/** Reserves storage for the photos and saves the draft. False when the author has too little storage left. */
export const createDraft = (story: Story): Promise<boolean> => withBlogTransaction(async (client) => {
  const reserved = await client.query(
    `UPDATE blog_storage_accounts SET reserved_bytes = reserved_bytes + $2, updated_at = NOW()
     WHERE user_id = $1 AND entitlement_active = TRUE AND included_bytes + purchased_bytes - visible_committed_bytes - reserved_bytes >= $2 RETURNING user_id`,
    [story.authorUserId, storyBytes(story.photos)]);
  if (!reserved.rows[0]) return false;
  await client.query(
    `INSERT INTO stories (id, author_user_id, trip_id, local_date, caption, audience, audience_list_ids, photos, state, created_at, expires_at)
     VALUES ($1, $2, $3, $4::date, $5, $6, $7::jsonb, $8::jsonb, 'draft', $9, $10)`,
    [story.id, story.authorUserId, story.tripId, story.localDate, story.caption, story.audience, JSON.stringify(story.audienceListIds), JSON.stringify(story.photos), story.createdAt, story.expiresAt]);
  return true;
});

export const getStory = async (id: string): Promise<Story | null> => {
  const row = (await queryBlog('SELECT * FROM stories WHERE id = $1', [id])).rows[0];
  return row ? map(row) : null;
};

const listLive = async (column: 'trip_id' | 'author_user_id', ids: string[], now: string, limit: number): Promise<Story[]> => {
  if (!ids.length) return [];
  const { rows } = await queryBlog(`SELECT * FROM stories WHERE ${column} IN (${marks(ids.length, 3)}) AND expires_at > $1 AND state = 'live' ORDER BY expires_at DESC LIMIT $2`, [now, limit, ...ids]);
  return rows.map(map);
};
export const listLiveByTrips = (tripIds: string[], now: string, limit: number): Promise<Story[]> => listLive('trip_id', tripIds, now, limit);
export const listLiveByAuthors = (userIds: string[], now: string, limit: number): Promise<Story[]> => listLive('author_user_id', userIds, now, limit);

/** Claims a draft so its photos are prepared once. An unfinished claim can be taken again after `leaseUntil`. */
export const startPublishing = async (id: string, now: string, leaseUntil: string): Promise<boolean> =>
  (await queryBlog(
    `UPDATE stories SET state = 'processing', lease_until = $3
     WHERE id = $1 AND expires_at > $2 AND (state = 'draft' OR (state = 'processing' AND lease_until < $2)) RETURNING id`, [id, now, leaseUntil])).rows.length > 0;

export const cancelPublishing = async (id: string): Promise<void> => {
  await queryBlog("UPDATE stories SET state = 'draft', lease_until = NULL WHERE id = $1 AND state = 'processing'", [id]);
};

const lockStory = async (client: PoolClient, id: string): Promise<Story | null> => {
  const row = (await client.query<any>('SELECT * FROM stories WHERE id = $1 FOR UPDATE', [id])).rows[0];
  return row ? map(row) : null;
};

/** Shows the Story and turns its storage reservation into real use. */
export const finishPublishing = (id: string, photos: StoryPhoto[], createdAt: string, expiresAt: string): Promise<'ok' | 'quota' | 'gone'> => withBlogTransaction(async (client) => {
  const story = await lockStory(client, id);
  if (story?.state !== 'processing') return 'gone';
  const reserved = storyBytes(story.photos), used = storyBytes(photos);
  const account = await client.query(
    `UPDATE blog_storage_accounts SET reserved_bytes = GREATEST(0, reserved_bytes - $2::bigint), visible_committed_bytes = visible_committed_bytes + $3, updated_at = NOW()
     WHERE user_id = $1 AND GREATEST(0, included_bytes + purchased_bytes - visible_committed_bytes - reserved_bytes) >= $4 RETURNING user_id`,
    [story.authorUserId, reserved, used, Math.max(0, used - reserved)]);
  if (!account.rows[0]) return 'quota';
  await client.query("UPDATE stories SET state = 'live', published = TRUE, photos = $2::jsonb, created_at = $3, expires_at = $4, lease_until = NULL WHERE id = $1", [id, JSON.stringify(photos), createdAt, expiresAt]);
  return 'ok';
});

export const setHidden = async (id: string, hidden: boolean): Promise<void> => {
  await queryBlog('UPDATE stories SET hidden = $2 WHERE id = $1', [id, hidden]);
};

/** Makes each photo a blog post on the Story's day, seen by the same people. The storage they use moves with them. */
export const keepStory = (id: string, now: string): Promise<{ story: Story; itemIds: string[] } | null> => withBlogTransaction(async (client) => {
  const story = await lockStory(client, id);
  if (!story || story.state !== 'live' || story.hidden || story.keptAt || story.expiresAt <= now) return null;
  const findDay = async () => (await client.query<any>('SELECT id FROM blog_days WHERE trip_id = $1 AND local_date = $2::date', [story.tripId, story.localDate])).rows[0];
  if (!(await findDay())) await client.query('INSERT INTO blog_days (id, trip_id, local_date) VALUES ($1, $2, $3::date) ON CONFLICT (trip_id, local_date) DO NOTHING', [randomUUID(), story.tripId, story.localDate]);
  const dayId = String((await findDay()).id);
  const itemIds: string[] = [];
  for (const [i, photo] of story.photos.entries()) {
    const itemId = randomUUID();
    await client.query(
      `INSERT INTO blog_items (id, trip_id, blog_day_id, kind_key, schema_version, audience, sort_key, author_user_id, last_editor_user_id, audience_list_ids)
       VALUES ($1, $2, $3, 'media.photo', 1, $4, $5, $6, $6, $7::jsonb)`,
      [itemId, story.tripId, dayId, story.audience, `${String(Date.parse(now) + i).padStart(16, '0')}-${itemId}`, story.authorUserId, JSON.stringify(story.audienceListIds)]);
    await client.query(
      `INSERT INTO blog_media_assets (id, trip_id, uploader_user_id, storage_account_user_id, media_kind_key, state, physical_bytes, billable_bytes, source_mime_type, caption, tags, alt_text, source_ref, object_key, created_at, updated_at, kept_story_id, captured_at, captured_lat, captured_lng, photo_details)
       VALUES ($1, $2, $3, $3, 'photo', 'ready', $4, $4, $5, $6, '[]'::jsonb, $7, $8, $9, $10, $10, $11, $12, $13, $14, $15::jsonb)`,
      [photo.id, story.tripId, story.authorUserId, photo.bytes, photo.mimeType, i === 0 ? story.caption : null, photo.altText, `story:${photo.id}`, `trip-blog/${story.authorUserId}/${photo.id}/source`, now, story.id,
        photo.captured?.capturedAt ?? null, photo.captured?.capturedLat ?? null, photo.captured?.capturedLng ?? null, JSON.stringify(photo.captured?.photoDetails ?? null)]);
    await client.query("INSERT INTO blog_item_assets (item_id, asset_id, position, role) VALUES ($1, $2, 0, 'primary')", [itemId, photo.id]);
    itemIds.push(itemId);
  }
  await client.query('UPDATE stories SET kept_at = $2 WHERE id = $1', [id, now]);
  await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [story.tripId]);
  return { story, itemIds };
});

/** Takes a Story down at once. Its files go when claimRemoval and finishRemoval run. */
export const takeDown = async (id: string, now: string): Promise<void> => {
  await queryBlog("UPDATE stories SET state = 'removing', expires_at = $2 WHERE id = $1 AND state = 'live'", [id, now]);
};

export const listExpiredIds = async (now: string, limit: number): Promise<string[]> =>
  (await queryBlog('SELECT id FROM stories WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2', [now, limit])).rows.map((row) => String(row.id));

/** One server at a time removes a Story. Null when it is not due, already gone, or claimed elsewhere. */
export const claimRemoval = async (id: string, now: string, leaseUntil: string): Promise<Story | null> => {
  const row = (await queryBlog("UPDATE stories SET state = 'removing', lease_until = $3 WHERE id = $1 AND expires_at <= $2 AND (lease_until IS NULL OR lease_until < $2) RETURNING *", [id, now, leaseUntil])).rows[0];
  return row ? map(row) : null;
};

/** Deletes the record and frees its storage, once: a second run finds no record. */
export const finishRemoval = (id: string): Promise<void> => withBlogTransaction(async (client) => {
  const story = await lockStory(client, id);
  if (!story) return;
  await client.query('DELETE FROM story_reactions WHERE story_id = $1', [id]);
  await client.query('DELETE FROM stories WHERE id = $1', [id]);
  if (story.keptAt) return;
  const column = story.published ? 'visible_committed_bytes' : 'reserved_bytes';
  await client.query(`UPDATE blog_storage_accounts SET ${column} = GREATEST(0, ${column} - $2::bigint), updated_at = NOW() WHERE user_id = $1`, [story.authorUserId, storyBytes(story.photos)]);
});

export const setReaction = async (storyId: string, userId: string, emoji: BlogReactionEmoji | null, now: string): Promise<void> => {
  if (!emoji) await queryBlog('DELETE FROM story_reactions WHERE story_id = $1 AND user_id = $2', [storyId, userId]);
  else await queryBlog('INSERT INTO story_reactions (story_id, user_id, emoji, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (story_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji', [storyId, userId, emoji, now]);
};

const reaction = (row: any): StoryReaction => ({ storyId: String(row.story_id), userId: String(row.user_id), emoji: row.emoji });
export const listReactions = async (storyId: string, limit: number): Promise<StoryReaction[]> =>
  (await queryBlog('SELECT * FROM story_reactions WHERE story_id = $1 LIMIT $2', [storyId, limit])).rows.map(reaction);
export const listMyReactions = async (storyIds: string[], userId: string): Promise<StoryReaction[]> =>
  storyIds.length ? (await queryBlog(`SELECT * FROM story_reactions WHERE user_id = $1 AND story_id IN (${marks(storyIds.length, 2)})`, [userId, ...storyIds])).rows.map(reaction) : [];

export const listStoryTrips = async (tripIds: string[]): Promise<StoryTrip[]> => {
  if (!tripIds.length) return [];
  const { rows } = await queryBlog(`SELECT t.id, t.name, t.start_date, t.end_date, b.title, b.photo_location_enabled FROM trips t LEFT JOIN trip_blogs b ON b.trip_id = t.id WHERE t.id IN (${marks(tripIds.length)})`, tripIds);
  return rows.map((row) => ({ tripId: String(row.id), name: String(row.name ?? 'Trip'), blogTitle: row.title || null, startDate: blogDateOnly(row.start_date), endDate: blogDateOnly(row.end_date), keepLocations: Boolean(row.photo_location_enabled) }));
};

export const keptPhotos = async (id: string) => {
  const { rows } = await queryBlog<{id:string; trip_id:string; uploader_user_id:string; moderation_state:string}>(
    "SELECT id, trip_id, uploader_user_id, moderation_state FROM blog_media_assets WHERE kept_story_id = $1 AND state = 'ready'", [id]);
  return rows.map(row => ({ id: row.id, tripId: row.trip_id, authorUserId: row.uploader_user_id, hidden: row.moderation_state === 'blocked' }));
};
