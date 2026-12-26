import { isFeatureEnabled } from '../services/entitlementService';
import { isUntouchedFragment } from './generatedFragment';
import { writeSummaryStory, type LegacySummaryDay } from './legacySummaryPostgres';
import { storyPlainText, summaryHtml } from './legacySummary';
import { placeNameOf } from './placeName';
import { candidateAudiences, canViewItem, listIdsOf, type BlogViewer } from './viewerAccess';
import { evaluateBlogVisibility } from '../services/blogVisibilityService';
import { createHash, randomUUID } from 'crypto';
import { ensureUserCanReadTrip, ensureUserInTrip } from '../db';
import { queryBlog, withBlogTransaction } from '../db.postgres';
import { BlogAudience, BlogCapabilities, BlogDocument, BlogDay, BlogTextCreateHooks, BlogTextInput, BlogTextItem, BlogTextPatch, BlogTextUpdateResult, BlogActivity, BlogGalleryCaptionResult, BlogGalleryItem, BlogDayMetaPatch, BlogDayMetaUpdateResult, BlogMastheadPatch } from './types';
import { BlogContributor } from './engagementTypes';
import { displayNameFromRow } from './postgresEngagementRepository';
import { buildNarrativeBlogBody } from './narrative';
import { logError } from '../logger';
import { markSynced, shouldSkipSync, runBlogSyncForTrip } from './syncCoordination';
import { normalizeBlogTags } from './tags';
import { clearPostgresDeletedTarget } from './deletedTargetCleanup';
import { defaultMosaicCaption } from './mediaTypes';

type BlogRow = {
  id: string;
  trip_id: string;
  title: string;
  subtitle: string | null;
  introduction: string | null;
  content_revision: string | number;
  visibility_state: BlogDocument['visibilityState'];
  visibility_epoch: string | number;
  photo_location_enabled?: boolean;
  day_photo_reminders_enabled?: boolean;
  shared_map_enabled?: boolean;
  public_opt_out?: boolean;
};

const formatDate = (value: unknown): string => new Date(String(value)).toISOString().slice(0, 10);
const idForMutation = (userId: string, key?: string | null, kind: 'blog-text' | 'blog-gallery' = 'blog-text'): string => {
  if (!key) return randomUUID();
  const hex = createHash('sha256').update(`${kind}:${userId}:${key}`).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const ensureBlog = async (tripId: string): Promise<BlogRow> => {
  const existing = await queryBlog<BlogRow>('SELECT * FROM trip_blogs WHERE trip_id = $1 LIMIT 1', [tripId]);
  if (existing.rows[0]) return existing.rows[0];
  // Deliberately not `INSERT ... SELECT ... FROM trips`, and an explicit client-generated id
  // rather than the trip_blogs.id DEFAULT uuid_generate_v4(): the pg-mem test adapter's DEFAULT
  // UUID generator can repeat a value already used by an earlier row in this table within one
  // test run, producing a spurious primary-key collision a real Postgres server would not hit.
  const trip = await queryBlog<{ name: string | null }>('SELECT name FROM trips WHERE id = $1', [tripId]);
  if (!trip.rows[0]) throw new Error('Trip not found');
  const title = trip.rows[0].name?.trim() || 'Trip Blog';
  try {
    const created = await queryBlog<BlogRow>(
      `INSERT INTO trip_blogs (id, trip_id, title) VALUES ($1, $2, $3) RETURNING *`,
      [randomUUID(), tripId, title]
    );
    if (created.rows[0]) return created.rows[0];
  } catch {
    // Lost the race to a concurrent creator.
  }
  const retry = await queryBlog<BlogRow>('SELECT * FROM trip_blogs WHERE trip_id = $1 LIMIT 1', [tripId]);
  if (retry.rows[0]) return retry.rows[0];
  throw new Error('Trip not found');
};

const ensureDays = async (tripId: string): Promise<void> => {
  const trip = await queryBlog<{ start_date: string | null; end_date: string | null }>(
    'SELECT start_date, end_date FROM trips WHERE id = $1 LIMIT 1',
    [tripId]
  );
  if (!trip.rows[0]) throw new Error('Trip not found');
  let start = trip.rows[0].start_date ? formatDate(trip.rows[0].start_date) : '';
  let end = trip.rows[0].end_date ? formatDate(trip.rows[0].end_date) : '';
  if (!start || !end) {
    const activityDates = await queryBlog<{ date: string }>('SELECT date FROM tours WHERE trip_id = $1 AND date IS NOT NULL ORDER BY date ASC', [tripId]);
    const dates = activityDates.rows.map((row) => formatDate(row.date));
    if (!start && dates.length) start = dates[0];
    if (!end && dates.length) end = dates[dates.length - 1];
  }
  const hasTripDates = Boolean(trip.rows[0].start_date && trip.rows[0].end_date);
  start = start || formatDate(new Date());
  end = end || start;
  const startDate = new Date(`${start}T00:00:00.000Z`);
  const endDate = new Date(`${end}T00:00:00.000Z`);
  for (let cursor = startDate; cursor <= endDate; cursor = new Date(cursor.getTime() + 86_400_000)) {
    await queryBlog(
      `INSERT INTO blog_days (id, trip_id, local_date) VALUES ($1, $2, $3::date) ON CONFLICT (trip_id, local_date) DO NOTHING`,
      [randomUUID(), tripId, cursor.toISOString().slice(0, 10)]
    );
  }
  if (hasTripDates) await removeDaysOutsideTripDates(tripId, start, end);
};

// The blog follows the trip's dates: when they change, days left outside the new range are removed.
// A leftover day that still has posts stays, so changing dates never deletes anything a traveler
// wrote (blog_items cascade on a day's delete, so this check is what protects them). Only runs when
// the trip has explicit dates; an undated trip's range is a guess and must not prune anything.
const removeDaysOutsideTripDates = async (tripId: string, start: string, end: string): Promise<void> => {
  const outside = await queryBlog<{ id: string }>(
    'SELECT id FROM blog_days WHERE trip_id = $1 AND (local_date < $2::date OR local_date > $3::date)',
    [tripId, start, end]
  );
  for (const day of outside.rows) {
    const posts = await queryBlog<{ id: string }>(
      'SELECT id FROM blog_items WHERE blog_day_id = $1 AND deleted_at IS NULL LIMIT 1',
      [day.id]
    );
    if (posts.rows.length) continue;
    await queryBlog('DELETE FROM blog_days WHERE id = $1', [day.id]);
  }
};

/** The stop's name, from the copy of the itinerary entry kept with the note. */
const linkedPlaceName = (snapshot: any): string | null => {
  const data = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
  return data?.kind === 'place' && data.activity ? String(data.activity) : null;
};

const mapItem = (row: any): BlogTextItem => ({
  id: String(row.id),
  tripId: String(row.trip_id),
  blogDayId: String(row.blog_day_id),
  localDate: formatDate(row.local_date),
  kindKey: 'core.text',
  schemaVersion: Number(row.schema_version ?? 1),
  audience: row.audience as BlogAudience,
  audienceListIds: listIdsOf({ audienceListIds: row.audience_list_ids }),
  sortKey: String(row.sort_key),
  authorUserId: String(row.author_user_id),
  lastEditorUserId: String(row.last_editor_user_id),
  version: Number(row.version ?? 1),
  journalDetails: row.journal_details ?? null,
  body: String(row.body ?? ''),
  tags: normalizeBlogTags(row.tags ?? []),
  languageTag: row.language_tag == null ? null : String(row.language_tag),
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
  sourceType: row.source_type == null ? null : String(row.source_type) as BlogTextItem['sourceType'],
  sourceId: row.source_id == null ? null : String(row.source_id),
  sourceDetached: Boolean(row.source_detached),
  placeName: placeNameOf({ sourceType: row.source_type, placeName: row.source_place_name, body: row.body }),
  plannedActivityRef: row.planned_activity_ref == null ? null : String(row.planned_activity_ref),
});

const sourceBody = (row: any): string => buildNarrativeBlogBody({
  activity: row.activity,
  kind: row.kind,
  noteBody: row.note_body,
});

const sourceSnapshot = (row: any, body: string): string => JSON.stringify({ body, day: Number(row.day), activity: String(row.activity ?? ''), kind: String(row.kind ?? 'activity'), placeId: row.place_id == null ? null : String(row.place_id), noteBody: row.note_body == null ? null : String(row.note_body) });

// Processes one itinerary_details row's blog link independently of every other row —
// nothing here reads another row's outcome — so the caller runs these concurrently via
// Promise.all rather than one row at a time. The `content_revision = content_revision + 1`
// increments stay correct under that concurrency because each is a single atomic SQL
// UPDATE; Postgres row-locks the trip_blogs row for the instant of each statement, so
// concurrent increments from parallel connections still all land (no lost updates) —
// this is not the read-then-write race the Firestore adapter has to guard against with
// FieldValue.increment.
const syncOneItineraryDetail = async (
  row: any,
  tripId: string,
  userId: string,
  daysByIndex: Array<{ id: string; local_date: string }>
): Promise<void> => {
  const body = sourceBody(row);
  if (!body.trim()) return;
  const snapshot = sourceSnapshot(row, body);
  const day = daysByIndex[Math.max(0, Number(row.day) - 1)] ?? daysByIndex[0];
  if (!day) return;
  const linked = await queryBlog<any>(`SELECT l.item_id, l.source_snapshot, l.detached, i.version FROM blog_item_source_links l JOIN blog_items i ON i.id = l.item_id WHERE l.source_type = 'itinerary_detail' AND l.source_id = $1 LIMIT 1`, [row.id]);
  if (!linked.rows[0]) {
    const itemId = randomUUID();
    await queryBlog(`INSERT INTO blog_items (id, trip_id, blog_day_id, kind_key, schema_version, audience, sort_key, author_user_id, last_editor_user_id, planned_activity_ref) VALUES ($1, $2, $3, 'core.text', 1, 'public', $4, $5, $5, $6)`, [itemId, tripId, day.id, `${String(Date.now()).padStart(16, '0')}-${itemId}`, userId, row.id]);
    await queryBlog('INSERT INTO blog_text_contents (item_id, body, language_tag) VALUES ($1, $2, NULL)', [itemId, body]);
    await queryBlog(`INSERT INTO blog_item_versions (id, item_id, version, editor_user_id, change_kind, content_snapshot) VALUES ($1, $2, 1, $3, 'source_sync', $4::jsonb)`, [randomUUID(), itemId, userId, JSON.stringify({ body, sourceId: row.id })]);
    await queryBlog(`INSERT INTO blog_item_source_links (item_id, source_type, source_id, source_snapshot) VALUES ($1, 'itinerary_detail', $2, $3::jsonb)`, [itemId, row.id, snapshot]);
    await queryBlog('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
    return;
  }
  if (linked.rows[0].detached) return;
  const previous = typeof linked.rows[0].source_snapshot === 'string' ? linked.rows[0].source_snapshot : JSON.stringify(linked.rows[0].source_snapshot ?? {});
  if (previous === snapshot) return;
  const nextVersion = Number(linked.rows[0].version ?? 1) + 1;
  await queryBlog('UPDATE blog_items SET blog_day_id = $2, version = $3, last_editor_user_id = $4, updated_at = NOW() WHERE id = $1', [linked.rows[0].item_id, day.id, nextVersion, userId]);
  await queryBlog('UPDATE blog_text_contents SET body = $2 WHERE item_id = $1', [linked.rows[0].item_id, body]);
  await queryBlog(`INSERT INTO blog_item_versions (id, item_id, version, editor_user_id, change_kind, content_snapshot) VALUES ($1, $2, $3, $4, 'source_sync', $5::jsonb)`, [randomUUID(), linked.rows[0].item_id, nextVersion, userId, JSON.stringify({ body, sourceId: row.id })]);
  await queryBlog('UPDATE blog_item_source_links SET source_snapshot = $2::jsonb, updated_at = NOW() WHERE item_id = $1', [linked.rows[0].item_id, snapshot]);
  await queryBlog('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
};

const syncLinkedItineraryItems = (tripId: string, userId: string): Promise<void> => runBlogSyncForTrip(tripId, async () => {
  // The day editor offers a draft instead of copying the itinerary into the story.
  if (await isFeatureEnabled('trip_blog_day_editor')) return;
  const [sources, days] = await Promise.all([
    queryBlog<any>(
      `SELECT d.id, d.day, d.activity, d.kind, d.place_id, d.note_body, t.start_date
       FROM itinerary_details d JOIN itineraries i ON i.id = d.itinerary_id JOIN trips t ON t.id = i.trip_id
       WHERE i.trip_id = $1 AND d.kind IN ('note', 'place') ORDER BY d.day ASC, d.position ASC, d.created_at ASC`,
      [tripId]
    ),
    queryBlog<{ id: string; local_date: string }>('SELECT id, local_date FROM blog_days WHERE trip_id = $1 ORDER BY local_date ASC', [tripId]),
  ]);
  const sourceIds = new Set(sources.rows.map((row) => String(row.id)));
  await Promise.all(sources.rows.map((row) => syncOneItineraryDetail(row, tripId, userId, days.rows)));

  const staleLinks = await queryBlog<{ item_id: string; source_id: string }>(`SELECT l.item_id, l.source_id FROM blog_item_source_links l JOIN blog_items i ON i.id = l.item_id WHERE i.trip_id = $1 AND l.source_type = 'itinerary_detail' AND i.deleted_at IS NULL`, [tripId]);
  await Promise.all(
    staleLinks.rows
      .filter((link) => !sourceIds.has(String(link.source_id)))
      .map((link) => withBlogTransaction(async (client) => {
        // Another itinerary write may have happened after this sync took its source snapshot.
        const source = await client.query('SELECT id FROM itinerary_details WHERE id = $1', [link.source_id]);
        if (source.rowCount) return;
        const deleted = await client.query(
          "UPDATE blog_items SET deleted_at = NOW(), tags = '[]'::jsonb, version = version + 1, last_editor_user_id = $2, updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL",
          [link.item_id, userId]
        );
        if (!deleted.rowCount) return;
        await clearPostgresDeletedTarget(client, 'item', link.item_id);
        await client.query('UPDATE blog_item_source_links SET detached = TRUE, updated_at = NOW() WHERE item_id = $1', [link.item_id]);
        await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
      }))
  );
  markSynced(tripId);
});

// Public entry point for the write-path trigger (itineraryDataRoutes.ts,
// itineraryAsyncService.ts): fire this in the background right after an
// itinerary_details mutation, so the blog is already caught up before the
// next GET /blog arrives instead of that GET paying the sync cost itself.
// Errors are logged, not thrown — a failed background sync must never surface
// as a failure of the itinerary edit/generation request that triggered it;
// the read-path sync in getBlog remains as a defensive fallback either way.
export const syncItineraryToBlog = async (tripId: string, userId: string): Promise<void> => {
  try {
    // Unlike getBlog, this can be the *first* thing that ever touches this trip's blog
    // (e.g. AI itinerary generation firing this immediately after trip creation, before
    // the traveler has ever opened the Trip Blog tab) — so trip_blogs/blog_days can't be
    // assumed to exist yet the way getBlog's caller-already-visited-the-tab assumption
    // gets to. Without this, syncOneItineraryDetail's `daysByIndex[...]` lookup finds
    // nothing, every row hits its `if (!day) return`, and the sync silently links zero
    // items — not an error, just quietly does nothing.
    await ensureBlog(tripId);
    await ensureDays(tripId);
    await syncLinkedItineraryItems(tripId, userId);
  } catch (err) {
    logError(`[blog] background itinerary sync failed for trip ${tripId}`, err);
  }
};

export const getBlog = async (userId: string, tripId: string, options: { date?: string; cursor?: string; limit?: number } = {}): Promise<BlogDocument> => {
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  // Pre-existing gap: `ensureBlog` (below) lazily creates the trip_blogs row, but this function
  // used to read it with a plain SELECT and never called ensureBlog — so on Postgres/pg-mem (the
  // memory/test adapter runs this same module) a trip's first-ever GET /blog left no trip_blogs
  // row behind, `content_revision`/`visibilityEpoch` silently stayed pinned at the `?? 0` default
  // forever, and the ETag never changed no matter how many mutations happened. The Firebase
  // repository's getBlog already calls ensureBlog (line ~104 of firebaseRepository.ts); this
  // brings Postgres in line with it.
  const blog = await ensureBlog(tripId);
  await ensureDays(tripId);
  // The write-path trigger (see syncItineraryToBlog) is the primary sync mechanism now;
  // this stays as a defensive fallback for any mutation path that isn't hooked into it,
  // so the read path doesn't need to re-run a full sync on every single GET — skip if one
  // completed recently (see syncCoordination.ts for why this is always safe to skip, never
  // stale: mutations invalidate the debounce window synchronously before returning).
  if (!shouldSkipSync(tripId) && (await ensureUserInTrip(tripId, userId))) {
    await syncLinkedItineraryItems(tripId, userId);
  }

  const limit = Math.min(100, Math.max(1, options.limit ?? 7));
  const dateFilter = options.date ? 'AND local_date = $2::date' : '';
  const cursorFilter = options.cursor ? 'AND local_date > $2::date' : '';
  const filterParams = [tripId];
  if (options.date) filterParams.push(options.date);
  else if (options.cursor) filterParams.push(options.cursor);

  const daysResult = await queryBlog<any>(
    `SELECT id, trip_id, local_date, headline, summary, summary_converted_at, manual_order, cover_asset_id, update_version
     FROM blog_days WHERE trip_id = $1 ${dateFilter} ${cursorFilter}
     ORDER BY local_date ASC LIMIT $${filterParams.length + 1}`,
    [...filterParams, limit]
  );

  const dayIds = daysResult.rows.map(r => String(r.id));
  const placeholders = dayIds.map((_, i) => `$${i + 2}`).join(',');
  const itemsResult = dayIds.length ? await queryBlog<any>(
    `SELECT i.*, t.body, t.language_tag, d.local_date,
            COALESCE(sl.source_type, i.origin_source_type) AS source_type, sl.source_id, sl.detached AS source_detached, sl.source_snapshot
     FROM blog_items i
     JOIN blog_days d ON d.id = i.blog_day_id
     LEFT JOIN blog_text_contents t ON t.item_id = i.id
     LEFT JOIN blog_item_source_links sl ON sl.item_id = i.id
     WHERE i.trip_id = $1 AND i.blog_day_id IN (${placeholders}) AND i.deleted_at IS NULL
    ORDER BY d.local_date ASC, i.sort_key ASC, i.created_at ASC`,
    [tripId, ...dayIds]
  ) : { rows: [] };
  const activitiesResult = dayIds.length ? await queryBlog<any>(
    `SELECT id, to_char(date, 'YYYY-MM-DD') AS local_date, name, activity_type, start_time, duration, status, start_location, notes
     FROM tours WHERE trip_id = $1 AND date IS NOT NULL AND date >= $2::date AND date <= $3::date
     ORDER BY date ASC, start_time ASC NULLS LAST, created_at ASC`,
    [tripId, formatDate(daysResult.rows[0].local_date), formatDate(daysResult.rows[daysResult.rows.length - 1].local_date)]
  ) : { rows: [] };
  const activitiesByDate = new Map<string, BlogActivity[]>();
  for (const row of activitiesResult.rows) {
    const date = String(row.local_date);
    const activity: BlogActivity = { id: String(row.id), name: String(row.name ?? 'Activity'), activityType: String(row.activity_type ?? 'Tour'), date, startTime: row.start_time == null ? null : String(row.start_time), duration: row.duration == null ? null : String(row.duration), status: row.status == null ? null : String(row.status), startLocation: row.start_location == null ? null : String(row.start_location), notes: row.notes == null ? null : String(row.notes) };
    activitiesByDate.set(date, [...(activitiesByDate.get(date) ?? []), activity]);
  }

  const hideFragments = await isFeatureEnabled('trip_blog_day_editor');
  const byDay = new Map<string, BlogTextItem[]>();
  for (const row of itemsResult.rows) {
    if (row.kind_key !== 'core.text') continue;
    const key = String(row.blog_day_id);
    const list = byDay.get(key) ?? [];
    const item = mapItem({ ...row, source_place_name: linkedPlaceName(row.source_snapshot) });
    if (hideFragments && isUntouchedFragment(item)) continue;
    list.push(item);
    byDay.set(key, list);
  }

  // Weather is deliberately not fetched here: it needed external HTTP calls that blocked the whole blog load,
  // and the blog UI reads weather from the per-day facts endpoint (blogDayFactsService) instead.
  const days: BlogDay[] = daysResult.rows.map((row) => {
    const date = formatDate(row.local_date);
    return {
      id: String(row.id),
      tripId: String(row.trip_id),
      localDate: date,
      headline: row.headline == null ? null : String(row.headline),
      summary: row.summary_converted_at || row.summary == null ? null : String(row.summary),
      manualOrder: Boolean(row.manual_order) || itemsResult.rows.some(item => String(item.blog_day_id) === String(row.id) && /^\d{12}$/.test(item.sort_key)),
      coverAssetId: row.cover_asset_id == null ? null : String(row.cover_asset_id),
      updateVersion: Number(row.update_version ?? 1),
      items: byDay.get(String(row.id)) ?? [],
      activities: activitiesByDate.get(date) ?? []
    };
  });

  return {
    id: blog ? String(blog.id) : '',
    tripId,
    title: blog?.title ?? '',
    subtitle: blog?.subtitle ?? null,
    introduction: blog?.introduction ?? null,
    contentRevision: Number(blog?.content_revision ?? 0),
    visibilityState: blog?.visibility_state ?? 'private',
    visibilityEpoch: Number(blog?.visibility_epoch ?? 0),
    photoLocationEnabled: Boolean(blog?.photo_location_enabled),
    dayPhotoRemindersEnabled: Boolean(blog?.day_photo_reminders_enabled),
    sharedMapEnabled: Boolean(blog?.shared_map_enabled),
    publicOptOut: Boolean(blog?.public_opt_out),
    days,
  };
};

export const getBlogCapabilities = async (userId: string, tripId: string, capabilities: BlogCapabilities): Promise<BlogCapabilities> => {
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  return capabilities;
};

const getDay = async (tripId: string, dayDate: string): Promise<{ id: string; headline: string | null }> => {
  await ensureDays(tripId);
  const day = await queryBlog<{ id: string; headline: string | null }>('SELECT id, headline FROM blog_days WHERE trip_id = $1 AND local_date = $2::date LIMIT 1', [tripId, dayDate]);
  if (!day.rows[0]) throw new Error('The selected day is outside the trip range');
  return day.rows[0];
};

export const createBlogTextItem = async (userId: string, tripId: string, input: BlogTextInput, hooks?: BlogTextCreateHooks): Promise<BlogTextItem> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  const body = String(input.body ?? '');
  if (body.length > 100_000) throw new Error('Text block is too large');
  const { id: dayId } = await getDay(tripId, input.dayDate);
  const id = hooks?.itemId ?? idForMutation(userId, input.idempotencyKey);
  return withBlogTransaction(async client => {
    const readExisting = async () => (await client.query(
      `SELECT i.*, i.origin_source_type AS source_type, t.body, t.language_tag, d.local_date FROM blog_items i
       JOIN blog_days d ON d.id = i.blog_day_id JOIN blog_text_contents t ON t.item_id = i.id
       WHERE i.id = $1 AND i.trip_id = $2${hooks ? '' : ' AND i.author_user_id = $3'}`,
      hooks ? [id, tripId] : [id, tripId, userId]
    )).rows[0];
    if (hooks || input.idempotencyKey) {
      const existing = await readExisting();
      if (existing) return mapItem(existing);
    }
    const sortKey = `${Date.now().toString().padStart(16, '0')}-${id}`;
    const inserted = await client.query(
      `INSERT INTO blog_items (id, trip_id, blog_day_id, kind_key, schema_version, audience, sort_key, author_user_id, last_editor_user_id, origin_source_type, tags, audience_list_ids, journal_details, planned_activity_ref)
       VALUES ($1, $2, $3, 'core.text', 1, $4, $5, $6, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [id, tripId, dayId, input.audience ?? 'public', sortKey, userId, input.sourceType ?? null, JSON.stringify(normalizeBlogTags(input.tags ?? [])), JSON.stringify(input.audienceListIds ?? []), JSON.stringify(input.journalDetails ?? null), input.plannedActivityRef ?? null]
    );
    if (!inserted.rows.length) {
      const existing = await readExisting();
      if (existing) return mapItem(existing);
      throw new Error('Idempotency key conflict');
    }
    await hooks?.before(client);
    await client.query(
      `INSERT INTO blog_text_contents (item_id, body, language_tag) VALUES ($1, $2, $3)`,
      [id, body, input.languageTag ?? null]
    );
    await client.query(
      `INSERT INTO blog_item_versions (id, item_id, version, editor_user_id, change_kind, content_snapshot)
       VALUES ($1, $2, 1, $3, 'create', $4::jsonb)`,
      [randomUUID(), id, userId, JSON.stringify({ body, languageTag: input.languageTag ?? null, tags: normalizeBlogTags(input.tags ?? []) })]
    );
    await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
    return mapItem(await readExisting());
  });
};

export const createGalleryItem = async (userId: string, tripId: string, input: { dayDate: string; caption?: string | null; audience?: BlogAudience; audienceListIds?: string[]; idempotencyKey?: string | null }): Promise<BlogGalleryItem> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  const { id: dayId, headline } = await getDay(tripId, input.dayDate);
  const caption = input.caption?.trim() || defaultMosaicCaption(input.dayDate, headline);
  const id = idForMutation(userId, input.idempotencyKey, 'blog-gallery');
  return withBlogTransaction(async (client) => {
    const read = async () => (await client.query<any>(
      `SELECT i.*, d.local_date, p.payload FROM blog_items i JOIN blog_days d ON d.id = i.blog_day_id LEFT JOIN blog_item_payloads p ON p.item_id = i.id
       WHERE i.id = $1 AND i.trip_id = $2 AND i.author_user_id = $3 AND i.deleted_at IS NULL`, [id, tripId, userId])).rows[0];
    // Sending the same mosaic again (a retry after a lost connection) finds the first one.
    let item = input.idempotencyKey ? await read() : null;
    if (!item) {
      const inserted = await client.query(
        `INSERT INTO blog_items (id, trip_id, blog_day_id, kind_key, schema_version, audience, sort_key, author_user_id, last_editor_user_id, audience_list_ids)
         VALUES ($1, $2, $3, 'core.gallery', 1, $4, $5, $6, $6, $7::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [id, tripId, dayId, input.audience ?? 'public', `${Date.now().toString().padStart(16, '0')}-${id}`, userId, JSON.stringify(input.audienceListIds ?? [])]
      );
      if (inserted.rows.length) {
        await client.query('INSERT INTO blog_item_payloads (item_id, payload) VALUES ($1, $2::jsonb)', [id, JSON.stringify({ caption })]);
        await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
      }
      item = await read();
    }
    if (!item) throw new Error('Mosaic not found');
    return {
      id, tripId, blogDayId: String(item.blog_day_id), localDate: formatDate(item.local_date), kindKey: 'core.gallery', schemaVersion: 1,
      audience: item.audience as BlogAudience, audienceListIds: listIdsOf({ audienceListIds: item.audience_list_ids }), sortKey: String(item.sort_key),
      authorUserId: userId, lastEditorUserId: String(item.last_editor_user_id), version: Number(item.version),
      caption: item.payload?.caption ?? null, createdAt: new Date(item.created_at).toISOString(), updatedAt: new Date(item.updated_at).toISOString(), assets: [],
    };
  });
};

export const updateGalleryCaption = async (userId: string, tripId: string, itemId: string, patch: { version: number; caption: string | null }): Promise<BlogGalleryCaptionResult> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  return withBlogTransaction(async (client) => {
    const updated = (await client.query<any>(
      `UPDATE blog_items SET version = version + 1, last_editor_user_id = $4, updated_at = NOW()
       WHERE id = $1 AND trip_id = $2 AND version = $3 AND kind_key = 'core.gallery' AND deleted_at IS NULL RETURNING version, updated_at`,
      [itemId, tripId, patch.version, userId])).rows[0];
    if (!updated) {
      const row = (await client.query<any>(
        `SELECT i.version, i.updated_at, i.last_editor_user_id, p.payload FROM blog_items i LEFT JOIN blog_item_payloads p ON p.item_id = i.id
         WHERE i.id = $1 AND i.trip_id = $2 AND i.kind_key = 'core.gallery' AND i.deleted_at IS NULL`, [itemId, tripId])).rows[0];
      return row ? { conflict: true as const, latest: { id: itemId, version: Number(row.version), caption: row.payload?.caption ?? null, updatedAt: new Date(row.updated_at).toISOString(), lastEditorUserId: String(row.last_editor_user_id) } } : null;
    }
    await client.query(
      `INSERT INTO blog_item_payloads (item_id, payload) VALUES ($1, $2::jsonb)
       ON CONFLICT (item_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`, [itemId, JSON.stringify({ caption: patch.caption })]);
    await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
    return { id: itemId, version: Number(updated.version), caption: patch.caption, updatedAt: new Date(updated.updated_at).toISOString(), lastEditorUserId: userId };
  });
};

export const getGalleryItemsMeta = async (tripId: string, itemIds: string[]): Promise<Record<string, { blogDayId: string; sortKey: string; audience: BlogAudience; audienceListIds: string[]; authorUserId: string; lastEditorUserId: string; version: number; caption: string | null; createdAt: string; updatedAt: string }>> => {
  if (!itemIds.length) return {};
  const placeholders = itemIds.map((_, i) => `$${i + 2}`).join(',');
  const rows = await queryBlog<any>(
    `SELECT i.id, i.blog_day_id, i.sort_key, i.audience, i.audience_list_ids, i.author_user_id, i.last_editor_user_id, i.version, i.created_at, i.updated_at, p.payload
     FROM blog_items i LEFT JOIN blog_item_payloads p ON p.item_id = i.id
     WHERE i.trip_id = $1 AND i.id IN (${placeholders}) AND i.deleted_at IS NULL AND i.kind_key = 'core.gallery'`,
    [tripId, ...itemIds]
  );
  const out: Record<string, any> = {};
  for (const row of rows.rows) {
    out[String(row.id)] = {
      blogDayId: String(row.blog_day_id), sortKey: String(row.sort_key), audience: row.audience as BlogAudience,
      audienceListIds: listIdsOf({ audienceListIds: row.audience_list_ids }), authorUserId: String(row.author_user_id), lastEditorUserId: String(row.last_editor_user_id), version: Number(row.version ?? 1),
      caption: row.payload?.caption ?? null, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
    };
  }
  return out;
};

export const updateBlogTextItem = async (userId: string, itemId: string, patch: BlogTextPatch): Promise<BlogTextUpdateResult> => {
  const current = await queryBlog<any>(
    `SELECT i.*, t.body, t.language_tag, d.local_date FROM blog_items i
     JOIN blog_days d ON d.id = i.blog_day_id JOIN blog_text_contents t ON t.item_id = i.id
     WHERE i.id = $1 AND i.deleted_at IS NULL`,
    [itemId]
  );
  if (!current.rows[0]) return null;
  const access = await ensureUserInTrip(String(current.rows[0].trip_id), userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  const row = current.rows[0];
  return withBlogTransaction(async client => {
    const body = patch.body === undefined ? String(row.body ?? '') : String(patch.body);
    const tags = patch.tags === undefined ? normalizeBlogTags(row.tags ?? []) : normalizeBlogTags(patch.tags);
    if (body.length > 100_000) throw new Error('Text block is too large');
    const nextVersion = Number(row.version) + 1;
    const updated = await client.query<any>(
      `UPDATE blog_items SET audience = COALESCE($3, audience), audience_list_ids = COALESCE($7::jsonb, audience_list_ids), journal_details = $8::jsonb, tags = $6::jsonb, last_editor_user_id = $4, version = $2, updated_at = NOW()
       WHERE id = $1 AND version = $5 AND deleted_at IS NULL RETURNING *`,
      [itemId, nextVersion, patch.audience ?? null, userId, patch.version, JSON.stringify(tags),
        patch.audience === undefined ? null : JSON.stringify(patch.audienceListIds ?? []),
        JSON.stringify(patch.journalDetails === undefined ? row.journal_details ?? null : patch.journalDetails)]
    );
    if (!updated.rows[0]) {
      // Version mismatch, not a missing item (already ruled out above). Architecture §5.5's
      // autosave conflict contract requires the 409 to carry the latest authorized state so the
      // client's conflict banner can offer "Keep mine" (retry against this exact version) and
      // "Use theirs" (adopt it) without a second round-trip. Re-select rather than trust `row`,
      // which is now stale by definition.
      const latestRow = await client.query<any>(
        `SELECT i.*, t.body, t.language_tag, d.local_date FROM blog_items i
         JOIN blog_days d ON d.id = i.blog_day_id JOIN blog_text_contents t ON t.item_id = i.id
         WHERE i.id = $1 AND i.deleted_at IS NULL`,
        [itemId]
      );
      return { conflict: true, latest: latestRow.rows[0] ? mapItem(latestRow.rows[0]) : null };
    }
    if (patch.body !== undefined) await client.query('UPDATE blog_item_source_links SET detached = TRUE, updated_at = NOW() WHERE item_id = $1', [itemId]);
    await client.query('UPDATE blog_text_contents SET body = $2, language_tag = $3 WHERE item_id = $1', [itemId, body, patch.languageTag ?? row.language_tag ?? null]);
    await client.query(
      `INSERT INTO blog_item_versions (id, item_id, version, editor_user_id, change_kind, content_snapshot)
       VALUES ($1, $2, $3, $4, 'update', $5::jsonb)`,
      [randomUUID(), itemId, nextVersion, userId, JSON.stringify({ body, languageTag: patch.languageTag ?? row.language_tag ?? null, tags })]
    );
    await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [row.trip_id]);
    const result = await client.query<any>(
      `SELECT i.*, t.body, t.language_tag, d.local_date FROM blog_items i JOIN blog_days d ON d.id = i.blog_day_id JOIN blog_text_contents t ON t.item_id = i.id WHERE i.id = $1`,
      [itemId]
    );
    return mapItem(result.rows[0]);
  });
};

// `asModerator`: an admin removing reported content from the review queue, who is not on the trip.
// The admin route checks the role; this only skips the trip-membership check.
export const deleteBlogItem = async (userId: string, itemId: string, version?: number, options: { asModerator?: boolean } = {}): Promise<boolean> => {
  return withBlogTransaction(async (client) => {
    const current = await client.query<{ trip_id: string }>('SELECT trip_id FROM blog_items WHERE id = $1 AND deleted_at IS NULL', [itemId]);
    if (!current.rows[0]) return false;
    if (!options.asModerator && !(await ensureUserInTrip(String(current.rows[0].trip_id), userId))) throw new Error('Not authorized to edit this trip');
    const updated = await client.query(
      "UPDATE blog_items SET deleted_at = NOW(), tags = '[]'::jsonb, version = version + 1, last_editor_user_id = $2, updated_at = NOW() WHERE id = $1 AND ($3::int IS NULL OR version = $3) AND deleted_at IS NULL",
      [itemId, userId, version ?? null]
    );
    if (!updated.rowCount) return false;

    const assets = await client.query<{ id: string; storage_account_user_id: string; billable_bytes: number; state: string; source_ref: string }>(
      `SELECT a.id, a.storage_account_user_id, a.billable_bytes, a.state, a.source_ref
       FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id
       WHERE ia.item_id = $1 FOR UPDATE`, [itemId]
    );
    for (const asset of assets.rows) {
      if (asset.state !== 'deleted') {
        const bytesColumn = asset.state === 'ready' ? 'visible_committed_bytes' : asset.state === 'grace_hidden' ? 'grace_hidden_bytes' : 'reserved_bytes';
        await client.query(`UPDATE blog_storage_accounts SET ${bytesColumn} = GREATEST(0, ${bytesColumn} - $2), updated_at = NOW() WHERE user_id = $1`, [asset.storage_account_user_id, Number(asset.billable_bytes)]);
        if (asset.state === 'uploading' || asset.state === 'quarantined') {
          await client.query("UPDATE blog_storage_reservations SET state = 'released' WHERE user_id = $1 AND idempotency_key = $2 AND state = 'reserved'", [asset.storage_account_user_id, asset.source_ref]);
        }
      }
      await client.query("UPDATE blog_media_assets SET state = 'deleted', tags = '[]'::jsonb, updated_at = NOW() WHERE id = $1", [asset.id]);
      await client.query('DELETE FROM blog_photo_locations WHERE asset_id = $1', [asset.id]);
      await clearPostgresDeletedTarget(client, 'asset', asset.id);
    }
    await clearPostgresDeletedTarget(client, 'item', itemId);
    await client.query('UPDATE blog_item_source_links SET detached = TRUE, updated_at = NOW() WHERE item_id = $1', [itemId]);
    await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [current.rows[0].trip_id]);
    return true;
  });
};

export type BlogItemAccess = { tripId: string; blogDayId: string; authorUserId: string | null; audience: BlogAudience; audienceListIds: string[] };

/** What decides who may see an item. null when it does not exist or was deleted. */
export const getItemAccess = async (itemId: string): Promise<BlogItemAccess | null> => {
  const { rows } = await queryBlog<{ trip_id: string; blog_day_id: string; author_user_id: string | null; audience: BlogAudience; audience_list_ids: unknown }>(
    'SELECT trip_id, blog_day_id, author_user_id, audience, audience_list_ids FROM blog_items WHERE id = $1 AND deleted_at IS NULL', [itemId]);
  const row = rows[0];
  return row ? { tripId: String(row.trip_id), blogDayId: String(row.blog_day_id), authorUserId: row.author_user_id ? String(row.author_user_id) : null, audience: row.audience, audienceListIds: listIdsOf({ audienceListIds: row.audience_list_ids }) } : null;
};

/** Changes who sees any kind of item. The caller checks that the person may (audienceListService). */
export const setItemAudience = async (tripId: string, itemId: string, audience: BlogAudience, audienceListIds: string[]): Promise<void> => {
  // Not a new version: the text did not change, so a draft being edited elsewhere stays valid.
  await queryBlog('UPDATE blog_items SET audience = $3, audience_list_ids = $4::jsonb, updated_at = NOW() WHERE id = $1 AND trip_id = $2 AND deleted_at IS NULL',
    [itemId, tripId, audience, JSON.stringify(audienceListIds)]);
  await queryBlog('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
};

/** For the admin report queue: who wrote an item and what it says. Includes deleted items. */
export const getItemForModeration = async (itemId: string): Promise<{ id: string; tripId: string; authorUserId: string | null; kindKey: string; body: string | null; deleted: boolean } | null> => {
  const result = await queryBlog<{ id: string; trip_id: string; author_user_id: string | null; kind_key: string; deleted_at: Date | null; body: string | null; payload: { caption?: string | null } | null }>(
    `SELECT i.id, i.trip_id, i.author_user_id, i.kind_key, i.deleted_at, t.body, p.payload
     FROM blog_items i LEFT JOIN blog_text_contents t ON t.item_id = i.id LEFT JOIN blog_item_payloads p ON p.item_id = i.id
     WHERE i.id = $1`,
    [itemId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return { id: String(row.id), tripId: String(row.trip_id), authorUserId: row.author_user_id ? String(row.author_user_id) : null, kindKey: String(row.kind_key), body: row.body ?? row.payload?.caption ?? null, deleted: row.deleted_at != null };
};

export const setDayCover = async (userId: string, tripId: string, dayDate: string, assetId: string | null): Promise<void> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  const { id: dayId } = await getDay(tripId, dayDate);
  if (assetId) {
    // Plain JOIN, not NOT EXISTS/ANY(uuid[]) — pg-mem (the memory/test adapter) can't run either.
    const match = await queryBlog<{ id: string }>(
      `SELECT a.id FROM blog_media_assets a
       JOIN blog_item_assets ia ON ia.asset_id = a.id
       JOIN blog_items i ON i.id = ia.item_id
       WHERE a.id = $1 AND a.trip_id = $2 AND a.state = 'ready' AND i.blog_day_id = $3
       LIMIT 1`,
      [assetId, tripId, dayId]
    );
    if (!match.rows[0]) throw new Error('That photo or video must belong to this day and be ready before it can be set as the cover');
  }
  await queryBlog(
    'UPDATE blog_days SET cover_asset_id = $2, cover_set_by_user_id = $3, cover_set_at = NOW(), updated_at = NOW() WHERE id = $1',
    [dayId, assetId, userId]
  );
  await queryBlog('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
};

// Called only after a photo has finalized successfully. The conditional UPDATE makes concurrent
// uploads race-safe: exactly one ready photo can claim an unassigned day, and an existing cover
// (whether automatic or traveler-selected) is never overwritten.
export const setDayCoverIfUnset = async (userId: string, tripId: string, dayDate: string, assetId: string): Promise<boolean> =>
  withBlogTransaction(async (client) => {
    const match = await client.query<{ day_id: string }>(
      `SELECT d.id AS day_id
       FROM blog_media_assets a
       JOIN blog_item_assets ia ON ia.asset_id = a.id
       JOIN blog_items i ON i.id = ia.item_id
       JOIN blog_days d ON d.id = i.blog_day_id
       WHERE a.id = $1 AND a.uploader_user_id = $2 AND a.trip_id = $3
         AND a.media_kind_key = 'photo' AND a.state = 'ready' AND d.local_date = $4::date
       LIMIT 1`,
      [assetId, userId, tripId, dayDate]
    );
    if (!match.rows[0]) return false;

    const updated = await client.query(
      `UPDATE blog_days
       SET cover_asset_id = $2, cover_set_by_user_id = $3, cover_set_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND cover_asset_id IS NULL AND cover_set_at IS NULL
       RETURNING id`,
      [match.rows[0].day_id, assetId, userId]
    );
    if (!updated.rows[0]) return false;
    await client.query(
      'UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1',
      [tripId]
    );
    return true;
  });

// Minimal BlogDay projection for the day-meta update path: only the fields the conflict banner
// and the headline-editing UI actually need (architecture §5.5, §4.05). `items`/`activities`
// are intentionally empty rather than re-running the full getBlog joins — a day-meta PATCH
// response is not the place to reconstruct the whole day.
const mapDayMeta = (row: any): BlogDay => ({
  id: String(row.id),
  tripId: String(row.trip_id),
  localDate: formatDate(row.local_date),
  headline: row.headline == null ? null : String(row.headline),
  summary: row.summary_converted_at || row.summary == null ? null : String(row.summary),
  items: [],
  updateVersion: Number(row.update_version ?? 1),
});

// A6, FR-A3.1: caller-facing display length. Enforced here (not only client-side) because this
// is the same route both the app and any future integration will call.
const MAX_DAY_HEADLINE_LENGTH = 120;
const MAX_DAY_SUMMARY_LENGTH = 500;

export const updateBlogDayMeta = async (
  userId: string,
  tripId: string,
  dayDate: string,
  patch: BlogDayMetaPatch
): Promise<BlogDayMetaUpdateResult> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (patch.headline != null && patch.headline.length > MAX_DAY_HEADLINE_LENGTH) {
    throw new Error(`Headline must be ${MAX_DAY_HEADLINE_LENGTH} characters or fewer`);
  }
  if (patch.summary != null && patch.summary.length > MAX_DAY_SUMMARY_LENGTH) {
    throw new Error(`Summary must be ${MAX_DAY_SUMMARY_LENGTH} characters or fewer`);
  }
  const { id: dayId } = await getDay(tripId, dayDate);
  return withBlogTransaction(async client => {
    const current = (await client.query<LegacySummaryDay & { update_version: number }>(
      'SELECT * FROM blog_days WHERE id=$1 FOR UPDATE', [dayId])).rows[0];
    if (!current) return null;
    if (current.update_version !== patch.updateVersion) return { conflict: true, latest: mapDayMeta(current) };
    const convert = patch.convertSummary || Boolean(current.summary_converted_at);
    if (convert && !current.summary_converted_at) {
      const outcome = await writeSummaryStory(client, current, current.summary, current.summary_author_user_id ?? null);
      if (outcome === 'missingAuthor') throw new Error('Trip owner is required to convert the previous summary');
    }
    if (convert && patch.summary &&
        // An older app resends the summary it loaded with every headline edit; only a different one is new text.
        storyPlainText(summaryHtml(patch.summary)) !== storyPlainText(summaryHtml(current.summary ?? ''))) {
      await writeSummaryStory(client, current, patch.summary, userId);
    }
    const updated = await client.query(
      `UPDATE blog_days SET headline=CASE WHEN $2 THEN $3 ELSE headline END,
        summary=CASE WHEN $4 THEN $5 ELSE summary END,
        summary_converted_at=CASE WHEN $6 THEN COALESCE(summary_converted_at,NOW()) ELSE summary_converted_at END,
        update_version=update_version+1, updated_at=NOW() WHERE id=$1 RETURNING *`,
      [dayId, patch.headline !== undefined, patch.headline ?? null, !convert && patch.summary !== undefined, patch.summary ?? null, Boolean(convert)]);
    await client.query('UPDATE trip_blogs SET content_revision=content_revision+1, updated_at=NOW() WHERE trip_id=$1', [tripId]);
    return mapDayMeta(updated.rows[0]);
  });
};

// A4: blog masthead (title/subtitle/introduction). No optimistic concurrency here — unlike a
// day's headline, which several travelers edit in parallel while actively writing that day, the
// masthead is edited rarely and by whoever happens to be curating the trip; the architecture and
// PRD documents specify a version contract only for §4.05's day metadata, not the masthead.
const MAX_BLOG_TITLE_LENGTH = 200;
const MAX_BLOG_SUBTITLE_LENGTH = 300;
const MAX_BLOG_INTRODUCTION_LENGTH = 5000;

export const updateBlogMeta = async (userId: string, tripId: string, patch: BlogMastheadPatch): Promise<BlogDocument> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (patch.title != null && patch.title.length > MAX_BLOG_TITLE_LENGTH) {
    throw new Error(`Title must be ${MAX_BLOG_TITLE_LENGTH} characters or fewer`);
  }
  if (patch.subtitle != null && patch.subtitle.length > MAX_BLOG_SUBTITLE_LENGTH) {
    throw new Error(`Subtitle must be ${MAX_BLOG_SUBTITLE_LENGTH} characters or fewer`);
  }
  if (patch.introduction != null && patch.introduction.length > MAX_BLOG_INTRODUCTION_LENGTH) {
    throw new Error(`Introduction must be ${MAX_BLOG_INTRODUCTION_LENGTH} characters or fewer`);
  }
  await ensureBlog(tripId);
  const updated = await queryBlog<BlogRow>(
    `UPDATE trip_blogs
     SET title = CASE WHEN $2 THEN $3 ELSE title END,
         subtitle = CASE WHEN $4 THEN $5 ELSE subtitle END,
         introduction = CASE WHEN $6 THEN $7 ELSE introduction END,
         photo_location_enabled = CASE WHEN $8 THEN $9 ELSE photo_location_enabled END,
         day_photo_reminders_enabled = CASE WHEN $10 THEN $11 ELSE day_photo_reminders_enabled END,
         public_opt_out = CASE WHEN $12 THEN $13 ELSE public_opt_out END,
         shared_map_enabled = CASE WHEN $14 THEN $15 ELSE shared_map_enabled END,
         updated_at = NOW()
     WHERE trip_id = $1
     RETURNING *`,
    [
      tripId,
      patch.title !== undefined, patch.title ?? '',
      patch.subtitle !== undefined, patch.subtitle ?? null,
      patch.introduction !== undefined, patch.introduction ?? null,
      patch.photoLocationEnabled !== undefined, patch.photoLocationEnabled ?? false,
      patch.dayPhotoRemindersEnabled !== undefined, patch.dayPhotoRemindersEnabled ?? false,
      patch.publicOptOut !== undefined, patch.publicOptOut ?? false,
      patch.sharedMapEnabled !== undefined, patch.sharedMapEnabled ?? false,
    ]
  );
  const row = updated.rows[0];
  return {
    id: String(row.id),
    tripId,
    title: String(row.title ?? ''),
    subtitle: row.subtitle == null ? null : String(row.subtitle),
    introduction: row.introduction == null ? null : String(row.introduction),
    contentRevision: Number(row.content_revision ?? 0),
    visibilityState: row.visibility_state,
    visibilityEpoch: Number(row.visibility_epoch ?? 0),
    photoLocationEnabled: Boolean(row.photo_location_enabled),
    dayPhotoRemindersEnabled: Boolean(row.day_photo_reminders_enabled),
    sharedMapEnabled: Boolean(row.shared_map_enabled),
    publicOptOut: Boolean(row.public_opt_out),
    days: [],
  };
};

export const reorderBlogItems = async (userId: string, tripId: string, itemIds: string[]): Promise<void> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (!itemIds.length) return;
  await withBlogTransaction(async client => {
    const params = itemIds.map((_, index) => '$' + (index + 2)).join(',');
    const rows = (await client.query<{ id: string; blog_day_id: string }>(
      `SELECT id,blog_day_id FROM blog_items WHERE trip_id=$1 AND id IN (${params}) AND deleted_at IS NULL FOR UPDATE`,
      [tripId, ...itemIds])).rows;
    const dayId = rows[0]?.blog_day_id;
    if (!dayId || rows.length !== itemIds.length || rows.some(row => row.blog_day_id !== dayId)) {
      throw new Error('All items must belong to the same blog day');
    }
    for (const [index, id] of itemIds.entries()) {
      await client.query('UPDATE blog_items SET sort_key=$2,updated_at=NOW(),last_editor_user_id=$3 WHERE id=$1',
        [id, String(index).padStart(12, '0'), userId]);
    }
    await client.query('UPDATE blog_days SET manual_order=TRUE WHERE id=$1', [dayId]);
    await client.query('UPDATE trip_blogs SET content_revision=content_revision+1, updated_at=NOW() WHERE trip_id=$1', [tripId]);
  });
};

// Phase 3 of docs/trip-blog-social-implementation-plan.md (B5 contributor strip): distinct
// authors of non-deleted items + assets per day, ordered by total contribution count. Two
// queries (item authorship, asset uploads), each bounded by the caller's day-id list — not a
// query per day, matching the "fixed query count" requirement in architecture §5.4. `IN (…)`
// with expanded placeholders, not `= ANY($1::uuid[])`, per the pg-mem compatibility notes
// elsewhere in this codebase.
export const getContributorsForDays = async (dayIds: string[]): Promise<Record<string, BlogContributor[]>> => {
  const result: Record<string, BlogContributor[]> = {};
  if (!dayIds.length) return result;
  const placeholders = dayIds.map((_, i) => `$${i + 1}`).join(',');

  const itemCounts = await queryBlog<{ blog_day_id: string; author_user_id: string; count: number }>(
    `SELECT blog_day_id, author_user_id, COUNT(*)::int AS count
     FROM blog_items
     WHERE blog_day_id IN (${placeholders}) AND deleted_at IS NULL AND kind_key = 'core.text' AND COALESCE(origin_source_type, '') <> 'legacy_summary'
     GROUP BY blog_day_id, author_user_id`,
    dayIds
  );
  const assetCounts = await queryBlog<{ blog_day_id: string; uploader_user_id: string; count: number }>(
    `SELECT i.blog_day_id, a.uploader_user_id, COUNT(*)::int AS count
     FROM blog_media_assets a
     JOIN blog_item_assets ia ON ia.asset_id = a.id
     JOIN blog_items i ON i.id = ia.item_id
     WHERE i.blog_day_id IN (${placeholders}) AND a.state = 'ready'
     GROUP BY i.blog_day_id, a.uploader_user_id`,
    dayIds
  );

  // dayId -> userId -> { itemCount, assetCount }
  const byDay = new Map<string, Map<string, { itemCount: number; assetCount: number }>>();
  const userIds = new Set<string>();
  for (const row of itemCounts.rows) {
    const day = byDay.get(row.blog_day_id) ?? new Map();
    const entry = day.get(row.author_user_id) ?? { itemCount: 0, assetCount: 0 };
    entry.itemCount += Number(row.count);
    day.set(row.author_user_id, entry);
    byDay.set(row.blog_day_id, day);
    userIds.add(row.author_user_id);
  }
  for (const row of assetCounts.rows) {
    const day = byDay.get(row.blog_day_id) ?? new Map();
    const entry = day.get(row.uploader_user_id) ?? { itemCount: 0, assetCount: 0 };
    entry.assetCount += Number(row.count);
    day.set(row.uploader_user_id, entry);
    byDay.set(row.blog_day_id, day);
    userIds.add(row.uploader_user_id);
  }
  if (!userIds.size) return result;

  const userIdList = Array.from(userIds);
  const userPlaceholders = userIdList.map((_, i) => `$${i + 1}`).join(',');
  const users = await queryBlog<{ id: string; first_name: string | null; last_name: string | null; email: string | null }>(
    `SELECT id, first_name, last_name, email FROM users WHERE id IN (${userPlaceholders})`,
    userIdList
  );
  const displayNames = new Map(users.rows.map((u) => [String(u.id), displayNameFromRow(u)]));

  for (const [dayId, contributors] of byDay) {
    result[dayId] = Array.from(contributors.entries())
      .map(([userId, counts]) => ({ userId, displayName: displayNames.get(userId) ?? 'A traveler', ...counts }))
      .sort((a, b) => (b.itemCount + b.assetCount) - (a.itemCount + a.assetCount));
  }
  return result;
};

export const getPublicPath = async (tripId: string): Promise<string | null> => {
  const alias = await queryBlog<{ username_slug: string; trip_slug: string }>(
    'SELECT username_slug, trip_slug FROM blog_public_aliases WHERE trip_id = $1 AND canonical = TRUE ORDER BY created_at DESC LIMIT 1',
    [tripId]
  );
  if (alias.rows[0]) return `/${alias.rows[0].username_slug}/${alias.rows[0].trip_slug}`;
  return null;
};

export const isBlogPublic = async (tripId: string): Promise<boolean> => (await evaluateBlogVisibility(tripId)).isPublic;

export const createModalityItem = async (
  userId: string,
  tripId: string,
  kindKey: string,
  schemaVersion: number,
  audience: string,
  payload: any,
  dayDate: string
): Promise<{ itemId: string; payload: any }> => {
  const day = await queryBlog<any>(
    'SELECT id FROM blog_days WHERE trip_id = $1 AND local_date = $2::date LIMIT 1',
    [tripId, dayDate]
  );
  if (!day.rows[0]) throw new Error('The selected day is outside the trip range');

  const itemId = randomUUID();
  await queryBlog(
    `INSERT INTO blog_items (id, trip_id, blog_day_id, kind_key, schema_version, audience, sort_key, author_user_id, last_editor_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
    [itemId, tripId, day.rows[0].id, kindKey, schemaVersion, audience, `${Date.now()}-${itemId}`, userId]
  );

  const cleanPayload = payload && typeof payload === 'object' ? payload : {};
  await queryBlog('INSERT INTO blog_item_payloads (item_id, payload) VALUES ($1, $2::jsonb)', [
    itemId,
    JSON.stringify(cleanPayload),
  ]);

  return { itemId, payload: cleanPayload };
};

export const searchBlog = async (
  tripId: string,
  query: string,
  viewer: BlogViewer,
  options: { cursor?: string | null; limit?: number; scanLimit?: number } = {}
): Promise<any[]> => {
  const limit = Math.min(50, Math.max(1, Number(options.limit ?? 20)));
  const found: any[] = [];
  let cursor = options.cursor ?? null;
  // Lists and blocks are checked row by row, so keep reading until the page is full or nothing is left.
  for (let page = 0; page < 20 && found.length <= limit; page += 1) {
    const rows = await searchBlogRows(tripId, query, candidateAudiences(viewer), cursor, limit + 1);
    for (const row of rows) {
      if (canViewItem(viewer, { audience: row.audience, audienceListIds: row.audience_list_ids, authorUserId: row.author_user_id })) found.push(row);
    }
    if (rows.length <= limit) break;
    cursor = `${rows[rows.length - 1].local_date}|${rows[rows.length - 1].id}`;
  }
  return found.slice(0, limit + 1).map((row) => ({ id: String(row.id), localDate: String(row.local_date), snippet: String(row.body ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240) }));
};

const searchBlogRows = async (tripId: string, query: string, audiences: BlogAudience[], cursor: string | null, limit: number): Promise<any[]> => {
  const q = `%${query.slice(0, 100)}%`;
  const [cursorDate, cursorId] = String(cursor ?? '').split('|', 2);
  const hasCursor = /^\d{4}-\d{2}-\d{2}$/.test(cursorDate ?? '') && /^[0-9a-f-]{36}$/i.test(cursorId ?? '');
  const cursorFilter = hasCursor ? 'AND (d.local_date > $4::date OR (d.local_date = $4::date AND i.id > $5::uuid))' : '';
  const params = hasCursor ? [tripId, q, audiences, cursorDate, cursorId, limit] : [tripId, q, audiences, limit];
  const result = await queryBlog<any>(
    `SELECT i.id, to_char(d.local_date, 'YYYY-MM-DD') AS local_date, COALESCE(t.body, '') AS body, i.audience, i.audience_list_ids, i.author_user_id
     FROM blog_items i
     JOIN blog_days d ON d.id = i.blog_day_id
     LEFT JOIN blog_text_contents t ON t.item_id = i.id
     LEFT JOIN (
       SELECT DISTINCT ia.item_id
       FROM blog_item_assets ia
       JOIN blog_media_assets a ON a.id = ia.asset_id
       WHERE a.trip_id = $1 AND a.state <> 'deleted' AND a.tags::text ILIKE $2
     ) matching_media ON matching_media.item_id = i.id
     WHERE i.trip_id = $1 AND i.deleted_at IS NULL
       AND (COALESCE(t.body, '') ILIKE $2 OR i.tags::text ILIKE $2 OR matching_media.item_id IS NOT NULL)
       AND i.audience = ANY($3::text[])
       ${cursorFilter}
     ORDER BY d.local_date, i.id LIMIT $${hasCursor ? 6 : 4}`,
    params
  );
  return result.rows;
};


export const getMainPicture = async (tripId: string): Promise<string | null> => {
  const row = await queryBlog<{ cover_asset_id: string | null }>('SELECT cover_asset_id FROM trip_blogs WHERE trip_id = $1', [tripId]);
  return row.rows[0]?.cover_asset_id ?? null;
};
export const setMainPicture = async (userId: string, tripId: string, assetId: string | null): Promise<void> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  await ensureBlog(tripId);
  await queryBlog('UPDATE trip_blogs SET cover_asset_id=$2, content_revision=content_revision+1, updated_at=NOW() WHERE trip_id=$1', [tripId, assetId]);
};
export const getFollowerUserIds = async (tripId: string): Promise<string[]> => {
  const result = await queryBlog<{ follower_user_id: string }>('SELECT follower_user_id FROM trip_followers WHERE trip_id=$1', [tripId]);
  return result.rows.map(row => row.follower_user_id);
};
