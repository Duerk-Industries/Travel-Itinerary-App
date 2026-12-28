import { canViewItem, listIdsOf, resolveBlogViewer, type BlogViewer } from './viewerAccess';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { ensureUserInTrip } from '../db';
import { queryBlog, withBlogTransaction } from '../db.postgres';
import { getUserTierKey } from '../services/entitlementService';
import { createBlogUploadUrl } from '../services/blogStorageClient';
import { getApiCacheSetting } from '../config/apiLimits';
import { BlogMediaAsset, BlogMediaAuthoringContext, BlogMediaMetadataPatch, BlogMediaProcessingAsset, BlogStorageSummary, BlogUploadInitInput, BlogUploadInitResult, MoveToGalleryResult, defaultMosaicCaption, sameAudience, type OwnPhotoMetadata, type PhotoFileMetadata } from './mediaTypes';
import { cleanPhotoDetails } from '../utils/photoMetadata';
import { normalizeBlogTags } from './tags';
import { photoCaptureDay } from './photoCaptureDay';
import { clearPostgresDeletedTarget } from './deletedTargetCleanup';
import { PhotoBatchError, planPhotoBatch, type PhotoBatch, type PhotoBatchAsset, type PhotoBatchItem } from './photoBatch';

const tierConfig = (() => {
  try { return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../config/blog-storage-tiers.json'), 'utf8')); } catch { return { tiers: { free: { includedBytes: 2 * 1024 ** 3 } } }; }
})();

const includedForTier = (tier: string): number => Number(tierConfig.tiers?.[tier]?.includedBytes ?? tierConfig.tiers?.free?.includedBytes ?? 0);
const dateString = (value: unknown): string => value == null ? '' : new Date(String(value)).toISOString().slice(0, 10);
const mapSummary = (row: any): BlogStorageSummary => {
  const includedBytes = Number(row.included_bytes ?? 0);
  const purchasedBytes = Number(row.purchased_bytes ?? 0);
  const reservedBytes = Number(row.reserved_bytes ?? 0);
  const visibleCommittedBytes = Number(row.visible_committed_bytes ?? 0);
  return { userId: String(row.user_id), includedBytes, purchasedBytes, reservedBytes, visibleCommittedBytes, graceHiddenBytes: Number(row.grace_hidden_bytes ?? 0), availableBytes: Math.max(0, includedBytes + purchasedBytes - visibleCommittedBytes - reservedBytes), entitlementActive: Boolean(row.entitlement_active), graceStartedAt: row.grace_started_at ? new Date(row.grace_started_at).toISOString() : null };
};

export const getStorageSummary = async (userId: string): Promise<BlogStorageSummary> => {
  const tier = await getUserTierKey(userId);
  const targetIncluded = includedForTier(tier);
  await queryBlog(
    `INSERT INTO blog_storage_accounts (user_id, included_bytes) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET
       included_bytes = CASE WHEN $3 = 'test' THEN blog_storage_accounts.included_bytes ELSE EXCLUDED.included_bytes END,
       updated_at = NOW()`,
    [userId, targetIncluded, process.env.NODE_ENV]
  );
  const row = await queryBlog<any>('SELECT * FROM blog_storage_accounts WHERE user_id = $1', [userId]);
  return mapSummary(row.rows[0]);
};

export const updatePurchasedStorage = async (userId: string, purchasedBytes: number): Promise<void> => {
  await queryBlog(
    `INSERT INTO blog_storage_accounts (user_id, purchased_bytes) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET purchased_bytes = EXCLUDED.purchased_bytes, updated_at = NOW()`,
    [userId, purchasedBytes]
  );
};

export const setIncludedStorage = async (userId: string, includedBytes: number): Promise<void> => {
  await queryBlog(
    `INSERT INTO blog_storage_accounts (user_id, included_bytes) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET included_bytes = EXCLUDED.included_bytes, updated_at = NOW()`,
    [userId, includedBytes]
  );
};

const mapAsset = (row: any): BlogMediaAsset => ({ id: String(row.id), tripId: String(row.trip_id), blogItemId: String(row.blog_item_id ?? ''), dayDate: dateString(row.local_date), uploaderUserId: String(row.uploader_user_id), mediaKind: row.media_kind_key, state: String(row.state), sourceMimeType: String(row.source_mime_type ?? ''), physicalBytes: Number(row.physical_bytes ?? 0), billableBytes: Number(row.billable_bytes ?? 0), capturedAt: row.captured_at ? new Date(row.captured_at).toISOString() : null, capturedLat: row.captured_lat == null ? null : Number(row.captured_lat), capturedLng: row.captured_lng == null ? null : Number(row.captured_lng), photoDetails: row.photo_details ?? null, caption: row.caption ?? null, tags: normalizeBlogTags(row.tags ?? []), altText: row.alt_text ?? null, isDecorative: Boolean(row.is_decorative), sortKey: row.sort_key ?? undefined, createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined, isHighlight: Boolean(row.is_highlight), parentKindKey: row.kind_key ? String(row.kind_key) : undefined, position: row.position != null ? Number(row.position) : undefined,
  ...(row.item_audience ? { audience: row.item_audience, audienceListIds: listIdsOf({ audienceListIds: row.item_audience_list_ids }), authorUserId: row.item_author_user_id ? String(row.item_author_user_id) : null } : {}) });

export const getMediaAuthoringContext = async (userId: string, tripId: string, assetId: string): Promise<BlogMediaAuthoringContext | null> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  const result = await queryBlog<any>(
    `SELECT a.id, a.trip_id, a.media_kind_key, d.local_date, d.headline, a.caption, a.tags, a.alt_text, a.is_decorative
       FROM blog_media_assets a
       JOIN blog_item_assets ia ON ia.asset_id = a.id
       JOIN blog_items i ON i.id = ia.item_id
       LEFT JOIN blog_days d ON d.id = i.blog_day_id
      WHERE a.id = $1 AND a.trip_id = $2 AND a.state <> 'deleted' AND i.deleted_at IS NULL LIMIT 1`,
    [assetId, tripId]
  );
  const row = result.rows[0];
  return row ? { id: String(row.id), tripId, mediaKind: row.media_kind_key, dayDate: dateString(row.local_date), dayHeadline: row.headline ?? null, caption: row.caption ?? null, tags: normalizeBlogTags(row.tags ?? []), altText: row.alt_text ?? null, isDecorative: Boolean(row.is_decorative) } : null;
};

export const updateMediaMetadata = async (userId: string, tripId: string, assetId: string, patch: BlogMediaMetadataPatch): Promise<BlogMediaAuthoringContext | null> => {
  const current = await getMediaAuthoringContext(userId, tripId, assetId);
  if (!current) return null;
  const nextAltText = patch.altText !== undefined ? patch.altText : current.altText;
  const nextDecorative = patch.isDecorative !== undefined ? patch.isDecorative : current.isDecorative;
  if (nextDecorative && String(nextAltText ?? '').trim()) throw new Error('Decorative photos cannot also have alt text');
  const result = await queryBlog<any>(
    `UPDATE blog_media_assets SET
       caption = CASE WHEN $3 THEN $4 ELSE caption END,
       alt_text = CASE WHEN $5 THEN $6 ELSE alt_text END,
       is_decorative = CASE WHEN $7 THEN $8 ELSE is_decorative END,
       tags = CASE WHEN $9 THEN $10::jsonb ELSE tags END,
       updated_at = NOW()
     WHERE id = $1 AND trip_id = $2 RETURNING *`,
    [assetId, tripId, patch.caption !== undefined, patch.caption ?? null, patch.altText !== undefined, patch.altText ?? null, patch.isDecorative !== undefined, patch.isDecorative ?? false, patch.tags !== undefined, JSON.stringify(normalizeBlogTags(patch.tags ?? []))]
  );
  await queryBlog('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
  const row = result.rows[0];
  return row ? { ...current, caption: row.caption ?? null, tags: normalizeBlogTags(row.tags ?? []), altText: row.alt_text ?? null, isDecorative: Boolean(row.is_decorative) } : null;
};

export const listPublicationAccessibilityIssues = async (userId: string, tripId: string): Promise<Array<{ assetId: string; dayDate: string }>> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  const result = await queryBlog<any>(
    `SELECT a.id, d.local_date FROM blog_media_assets a
       JOIN blog_item_assets ia ON ia.asset_id = a.id
       JOIN blog_items i ON i.id = ia.item_id
       LEFT JOIN blog_days d ON d.id = i.blog_day_id
      WHERE a.trip_id = $1 AND a.state = 'ready' AND a.media_kind_key = 'photo'
        AND i.deleted_at IS NULL AND i.audience = 'public'
        AND COALESCE(a.is_decorative, FALSE) = FALSE AND NULLIF(TRIM(COALESCE(a.alt_text, '')), '') IS NULL
        AND NULLIF(TRIM(COALESCE(a.caption, '')), '') IS NULL
      ORDER BY d.local_date, a.id`,
    [tripId]
  );
  return result.rows.map((row) => ({ assetId: String(row.id), dayDate: dateString(row.local_date) }));
};

// Phase 5 of docs/trip-blog-social-implementation-plan.md — PR-3: a geotag is only ever persisted
// when the trip's photo_location_enabled toggle is on *at upload time*; turning it on later does
// not backfill assets already uploaded while it was off (architecture §3.3). Range-validated so a
// malformed client payload can't wedge a bogus coordinate into the day-map/facts pipeline.
const isFiniteLat = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
const isFiniteLng = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;

const ensureMediaDays = async (tripId: string): Promise<void> => {
  const trip = await queryBlog<{ start_date: string | null; end_date: string | null }>('SELECT start_date, end_date FROM trips WHERE id = $1 LIMIT 1', [tripId]);
  if (!trip.rows[0]) throw new Error('Trip not found');
  const start = trip.rows[0].start_date ? dateString(trip.rows[0].start_date) : dateString(new Date());
  const end = trip.rows[0].end_date ? dateString(trip.rows[0].end_date) : start;
  for (let cursor = new Date(`${start}T00:00:00.000Z`); cursor <= new Date(`${end}T00:00:00.000Z`); cursor = new Date(cursor.getTime() + 86_400_000)) {
    await queryBlog('INSERT INTO blog_days (id, trip_id, local_date) VALUES ($1, $2, $3::date) ON CONFLICT (trip_id, local_date) DO NOTHING', [randomUUID(), tripId, cursor.toISOString().slice(0, 10)]);
  }
};

export const initUpload = async (userId: string, input: BlogUploadInitInput): Promise<BlogUploadInitResult> => {
  const access = await ensureUserInTrip(input.tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (input.tripCover && (input.mediaKind !== 'photo' || input.galleryItemId)) throw new Error('Trip covers must be standalone photos');
  const existing = await queryBlog<any>('SELECT * FROM blog_media_assets WHERE source_ref = $1 AND uploader_user_id = $2 LIMIT 1', [input.idempotencyKey, userId]);
  if (existing.rows[0]) {
    const existingObjectKey = String(existing.rows[0].object_key ?? '');
    const stillUploading = ['uploading', 'quarantined'].includes(String(existing.rows[0].state));
    const retryUploadUrl = stillUploading ? await createBlogUploadUrl(existingObjectKey, String(existing.rows[0].source_mime_type ?? '')) : null;
    if (input.mediaKind === 'audio' && stillUploading && !retryUploadUrl) throw new Error('VOICE_STORAGE_UNAVAILABLE');
    return { asset: mapAsset(existing.rows[0]), uploadUrl: retryUploadUrl, objectKey: existingObjectKey, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), storageMode: retryUploadUrl ? 'gcs' : 'managed' };
  }
  const allowedMime = input.mediaKind === 'photo'
    ? ['image/jpeg', 'image/png']
    : input.mediaKind === 'audio'
      ? ['audio/mpeg', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/wav', 'audio/webm']
      : ['video/mp4', 'video/quicktime', 'video/webm'];
  if (!allowedMime.includes(input.mimeType.toLowerCase())) throw new Error('Unsupported media type');
  const maxBytes = input.mediaKind === 'photo' ? 20 * 1024 * 1024 : input.mediaKind === 'audio' ? Number(getApiCacheSetting('tripBlog', 'audioMaxBytes') ?? 25 * 1024 * 1024) : 1024 * 1024 * 1024;
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > maxBytes) throw new Error('Media exceeds the configured size limit');

  // When joining an existing gallery, the gallery item's own day is authoritative — a stale or
  // mismatched client-supplied dayDate must not be able to desync an asset from its gallery.
  let galleryDay: { id: string; localDate: string } | null = null;
  let galleryAssetCount = 0;
  let nextPosition = 0;
  if (input.galleryItemId) {
    const gallery = await queryBlog<any>(
      `SELECT i.blog_day_id, i.deleted_at, i.kind_key, i.author_user_id, d.local_date
       FROM blog_items i LEFT JOIN blog_days d ON d.id = i.blog_day_id
       WHERE i.id = $1 AND i.trip_id = $2`,
      [input.galleryItemId, input.tripId]
    );
    const galleryRow = gallery.rows[0];
    if (!galleryRow || galleryRow.deleted_at != null || galleryRow.kind_key !== 'core.gallery') {
      throw new Error('A valid galleryItemId is required to add photos to a gallery');
    }
    if (String(galleryRow.author_user_id) !== userId) throw new Error('Not authorized: only the person who made this mosaic can add to it');
    const members = await queryBlog<{ position: number }>('SELECT position FROM blog_item_assets WHERE item_id = $1', [input.galleryItemId]);
    galleryAssetCount = members.rows.length;
    nextPosition = Math.max(-1, ...members.rows.map((member) => Number(member.position))) + 1;
    const maxAssets = getApiCacheSetting('tripBlog', 'maxAssetsPerGallery') ?? 30;
    if (galleryAssetCount >= maxAssets) throw new Error('Gallery exceeds the maximum number of photos allowed');
    galleryDay = { id: String(galleryRow.blog_day_id), localDate: dateString(galleryRow.local_date) };
  }

  const summary = await getStorageSummary(userId);
  if (!summary.entitlementActive || input.byteSize > summary.availableBytes) throw new Error('QUOTA_EXCEEDED');
  const assetId = randomUUID();
  const blogItemId = input.galleryItemId ?? randomUUID();
  let day: { id: string } | undefined = galleryDay ?? undefined;
  const captureDay = input.mediaKind === 'photo' && !input.useSelectedDay ? photoCaptureDay(input.capturedAt) : null;
  if (!input.tripCover && (!galleryDay || (captureDay && captureDay !== galleryDay.localDate))) {
    if (!galleryDay) await ensureMediaDays(input.tripId);
    const { rows } = await queryBlog<{ id: string; local_date: string }>(
      'SELECT id, local_date FROM blog_days WHERE trip_id = $1 ORDER BY local_date ASC', [input.tripId],
    );
    const capturedDay = rows.find((row) => dateString(row.local_date) === captureDay);
    if (galleryDay && capturedDay) throw new Error('The mosaic must be on the day the photo was taken');
    day = day ?? capturedDay ?? rows.find((row) => dateString(row.local_date) === input.dayDate);
    if (!day) throw new Error('The selected day is outside the trip range');
  }
  const objectKey = `trip-blog/${userId}/${assetId}/source`;
  // Audio cannot use the simulated path: that would reserve storage and create a
  // note without ever receiving the recording. Sign before writing any rows.
  const audioUploadUrl = input.mediaKind === 'audio' ? await createBlogUploadUrl(objectKey, input.mimeType.toLowerCase()) : null;
  if (input.mediaKind === 'audio' && !audioUploadUrl) throw new Error('VOICE_STORAGE_UNAVAILABLE');
  const locationToggle = await queryBlog<{ photo_location_enabled: boolean }>('SELECT photo_location_enabled FROM trip_blogs WHERE trip_id = $1', [input.tripId]);
  const locationEnabled = Boolean(locationToggle.rows[0]?.photo_location_enabled);
  const capturedLat = locationEnabled && isFiniteLat(input.capturedLat) ? input.capturedLat : null;
  const capturedLng = locationEnabled && isFiniteLng(input.capturedLng) ? input.capturedLng : null;
  const reservation = await queryBlog<any>(
    `UPDATE blog_storage_accounts SET reserved_bytes = reserved_bytes + $2, updated_at = NOW()
     WHERE user_id = $1 AND entitlement_active = TRUE AND included_bytes + purchased_bytes - visible_committed_bytes - reserved_bytes >= $2
     RETURNING *`,
    [userId, input.byteSize]
  );
  if (!reservation.rows[0]) throw new Error('QUOTA_EXCEEDED');
  await queryBlog(
    `INSERT INTO blog_storage_reservations (id, user_id, idempotency_key, reserved_bytes, state, expires_at)
     VALUES ($1, $2, $3, $4, 'reserved', NOW() + INTERVAL '15 minutes')`,
    [randomUUID(), userId, input.idempotencyKey, input.byteSize]
  );
  if (!input.galleryItemId) {
    await queryBlog(
      `INSERT INTO blog_items (id, trip_id, blog_day_id, kind_key, schema_version, audience, sort_key, author_user_id, last_editor_user_id, audience_list_ids)
       VALUES ($1, $2, $3, $4, 1, $7, $5, $6, $6, $8::jsonb)`,
      [blogItemId, input.tripId, day?.id ?? null, `media.${input.mediaKind}`, `${Date.now().toString().padStart(16, '0')}-${blogItemId}`, userId, input.audience ?? 'public', JSON.stringify(input.audienceListIds ?? [])]
    );
  }
  await queryBlog(
    `INSERT INTO blog_media_assets (id, trip_id, uploader_user_id, storage_account_user_id, media_kind_key, state, physical_bytes, billable_bytes, source_mime_type, captured_at, captured_lat, captured_lng, caption, tags, alt_text, source_ref, object_key, photo_details, created_at, updated_at)
     VALUES ($1, $2, $3, $3, $4, 'uploading', $5, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15::jsonb, NOW(), NOW())`,
    [assetId, input.tripId, userId, input.mediaKind, input.byteSize, input.mimeType.toLowerCase(), input.capturedAt ?? null, capturedLat, capturedLng, input.caption ?? null, JSON.stringify(normalizeBlogTags(input.tags ?? [])), input.altText ?? null, input.idempotencyKey, objectKey, JSON.stringify(cleanPhotoDetails(input.photoDetails) ?? null)]
  );
  const position = nextPosition;
  const role = input.galleryItemId ? 'gallery_member' : 'primary';
  await queryBlog('INSERT INTO blog_item_assets (item_id, asset_id, position, role) VALUES ($1, $2, $3, $4)', [blogItemId, assetId, position, role]);
  const row = await queryBlog<any>(
    `SELECT a.*, i.id AS blog_item_id, i.kind_key, ia.position, d.local_date, FALSE AS is_highlight
     FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id JOIN blog_items i ON i.id = ia.item_id LEFT JOIN blog_days d ON d.id = i.blog_day_id WHERE a.id = $1`,
    [assetId]
  );
  const uploadUrl = audioUploadUrl ?? await createBlogUploadUrl(objectKey, input.mimeType.toLowerCase());
  return {
    asset: mapAsset(row.rows[0]),
    uploadUrl,
    objectKey,
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    // 'gcs' when a real signed PUT URL was issued (client uploads real bytes there); 'managed'
    // only as a fallback when signing fails (e.g. no GCS credentials in this environment), in
    // which case the client-reported byte count is trusted at /complete instead.
    storageMode: uploadUrl ? 'gcs' : 'managed',
  };
};

/** Adds what the uploaded file itself says, where the app sent nothing. */
export const addPhotoFileMetadata = async (userId: string, assetId: string, found: PhotoFileMetadata): Promise<void> => {
  const { rows: [row] } = await queryBlog<any>(
    `SELECT a.captured_at, a.captured_lat, a.captured_lng, a.photo_details, b.photo_location_enabled
     FROM blog_media_assets a LEFT JOIN trip_blogs b ON b.trip_id = a.trip_id WHERE a.id = $1 AND a.uploader_user_id = $2`, [assetId, userId]);
  if (!row) return;
  const place = row.captured_lat == null && row.photo_location_enabled && isFiniteLat(found.capturedLat) && isFiniteLng(found.capturedLng);
  const details = cleanPhotoDetails({ ...row.photo_details, ...found.photoDetails }) ?? null;
  await queryBlog(
    `UPDATE blog_media_assets SET captured_at = $3, captured_lat = $4, captured_lng = $5, photo_details = $6::jsonb, updated_at = NOW()
     WHERE id = $1 AND uploader_user_id = $2`,
    [assetId, userId, row.captured_at ?? found.capturedAt ?? null, place ? found.capturedLat : row.captured_lat, place ? found.capturedLng : row.captured_lng, JSON.stringify(details)]);
};

/** For the uploader's own data export. */
export const listOwnPhotoMetadata = async (userId: string): Promise<OwnPhotoMetadata[]> =>
  (await queryBlog<any>("SELECT id, trip_id, captured_at, captured_lat, captured_lng, photo_details FROM blog_media_assets WHERE uploader_user_id = $1 AND media_kind_key = 'photo' AND state <> 'deleted'", [userId])).rows
    .map((row) => ({ assetId: String(row.id), tripId: String(row.trip_id), capturedAt: row.captured_at ? new Date(row.captured_at).toISOString() : null,
      lat: row.captured_lat == null ? null : Number(row.captured_lat), lng: row.captured_lng == null ? null : Number(row.captured_lng), details: row.photo_details ?? null }));

export const completeUpload = async (userId: string, assetId: string, physicalBytes: number, checksum?: string): Promise<BlogMediaAsset> => {
  if (!Number.isSafeInteger(physicalBytes) || physicalBytes <= 0) throw new Error('Uploaded bytes do not match the reservation');

  return withBlogTransaction(async (client) => {
    const readAsset = async () => {
      const updated = await client.query<any>(
        `SELECT a.*, i.id AS blog_item_id, i.kind_key, ia.position, d.local_date, FALSE AS is_highlight
         FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id JOIN blog_items i ON i.id = ia.item_id LEFT JOIN blog_days d ON d.id = i.blog_day_id WHERE a.id = $1`,
        [assetId]
      );
      return mapAsset(updated.rows[0]);
    };
    const current = await client.query<any>(
      `SELECT * FROM blog_media_assets
       WHERE id = $1 AND uploader_user_id = $2 AND state IN ('uploading', 'quarantined', 'ready')
       FOR UPDATE`,
      [assetId, userId]
    );
    if (!current.rows[0]) throw new Error('Media upload not found');
    const row = current.rows[0];
    if (row.state === 'ready') return readAsset();
    const reservedBytes = Number(row.physical_bytes);
    const additionalBytes = Math.max(0, physicalBytes - reservedBytes);

    // The account row update both serializes concurrent finalizations and checks only the
    // processing overhead against capacity that was not already reserved for this upload.
    const account = await client.query(
      `UPDATE blog_storage_accounts
       SET reserved_bytes = GREATEST(0, reserved_bytes - $2),
           visible_committed_bytes = visible_committed_bytes + $3,
           updated_at = NOW()
       WHERE user_id = $1
         AND GREATEST(0, included_bytes + purchased_bytes - visible_committed_bytes - reserved_bytes) >= $4
       RETURNING user_id`,
      [userId, reservedBytes, physicalBytes, additionalBytes]
    );
    if (!account.rows[0]) throw new Error('QUOTA_EXCEEDED');

    await client.query(
      `UPDATE blog_media_assets
       SET state = 'ready', physical_bytes = $2, billable_bytes = $2, source_checksum = $3, updated_at = NOW()
       WHERE id = $1`,
      [assetId, physicalBytes, checksum ?? null]
    );
    await client.query(
      `UPDATE blog_storage_reservations SET state = 'committed'
       WHERE user_id = $1 AND idempotency_key = $2`,
      [userId, row.source_ref]
    );
    return readAsset();
  });
};

// Internal worker lookup only (called from internalBlogWorkerRoutes.ts, which is already gated by a
// shared-secret check) — the media processing pipeline needs to know mediaKind to pick the
// image (sharp) vs video (ffmpeg) branch instead of assuming every upload is a photo.
export const getAssetForProcessing = async (assetId: string): Promise<BlogMediaProcessingAsset | null> => {
  const result = await queryBlog<any>('SELECT id, trip_id, uploader_user_id, media_kind_key, state, physical_bytes, object_key FROM blog_media_assets WHERE id = $1', [assetId]);
  const row = result.rows[0];
  if (!row) return null;
  return { id: String(row.id), tripId: String(row.trip_id), uploaderUserId: String(row.uploader_user_id), mediaKind: row.media_kind_key,
    state: String(row.state), physicalBytes: Number(row.physical_bytes), objectKey: String(row.object_key ?? '') };
};

/** The trip's photos, videos and voice notes this person may see. `known` saves looking the viewer up again. */
export const listMedia = async (userId: string, tripId: string, known?: BlogViewer): Promise<BlogMediaAsset[]> => {
  const viewer = known ?? await resolveBlogViewer(tripId, userId);
  if (viewer.membership === 'public') throw new Error('Not authorized to view this trip');
  const rows = await queryBlog<any>(
    `SELECT a.*, i.id AS blog_item_id, i.kind_key, i.sort_key, i.audience AS item_audience, i.audience_list_ids AS item_audience_list_ids, i.author_user_id AS item_author_user_id,
            ia.position, d.local_date, FALSE AS is_highlight
     FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id JOIN blog_items i ON i.id = ia.item_id LEFT JOIN blog_days d ON d.id = i.blog_day_id
     WHERE a.trip_id = $1 AND a.state <> 'deleted' AND i.deleted_at IS NULL ${viewer.membership === 'traveler' ? '' : "AND a.state='ready' AND a.moderation_state <> 'blocked'"} ORDER BY d.local_date ASC, i.sort_key ASC, ia.position ASC`,
    [tripId]
  );
  return rows.rows.map(mapAsset).filter((asset) => canViewItem(viewer, asset, asset.uploaderUserId));
};

// Removes a single asset from a gallery (not for standalone media.photo/media.video items — those
// are removed whole via DELETE /blog/items/:itemId). If it was the last asset in its gallery, the
// now-empty gallery item is soft-deleted too so it doesn't linger as an invisible post.
export const deleteMediaAsset = async (userId: string, assetId: string): Promise<{ deleted: boolean }> => {
  return withBlogTransaction(async (client) => {
    const current = await client.query<any>(
      `SELECT a.id, a.trip_id, a.storage_account_user_id, a.billable_bytes, a.state, a.source_ref, ia.item_id, i.kind_key
       FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id JOIN blog_items i ON i.id = ia.item_id
       WHERE a.id = $1 AND a.state <> 'deleted' AND i.deleted_at IS NULL FOR UPDATE`, [assetId]
    );
    const asset = current.rows[0];
    if (!asset) return { deleted: false };
    if (asset.kind_key !== 'core.gallery') throw new Error('This asset must be part of a gallery to remove individually; use DELETE /blog/items/:itemId for standalone photos or videos instead');
    if (!(await ensureUserInTrip(String(asset.trip_id), userId))) throw new Error('Not authorized to edit this trip');
    const bytesColumn = asset.state === 'ready' ? 'visible_committed_bytes' : asset.state === 'grace_hidden' ? 'grace_hidden_bytes' : 'reserved_bytes';
    await client.query(`UPDATE blog_storage_accounts SET ${bytesColumn} = GREATEST(0, ${bytesColumn} - $2), updated_at = NOW() WHERE user_id = $1`, [asset.storage_account_user_id, Number(asset.billable_bytes)]);
    if (asset.state === 'uploading' || asset.state === 'quarantined') {
      await client.query("UPDATE blog_storage_reservations SET state = 'released' WHERE user_id = $1 AND idempotency_key = $2 AND state = 'reserved'", [asset.storage_account_user_id, asset.source_ref]);
    }
    await client.query("UPDATE blog_media_assets SET state = 'deleted', tags = '[]'::jsonb, updated_at = NOW() WHERE id = $1", [assetId]);
    await client.query('DELETE FROM blog_photo_locations WHERE asset_id = $1', [assetId]);
    await clearPostgresDeletedTarget(client, 'asset', assetId);
    await client.query('DELETE FROM blog_item_assets WHERE asset_id = $1', [assetId]);
    const remaining = await client.query<{ count: string }>('SELECT COUNT(*)::int AS count FROM blog_item_assets WHERE item_id = $1', [asset.item_id]);
    if (Number(remaining.rows[0].count) === 0) {
      await client.query("UPDATE blog_items SET deleted_at = NOW(), tags = '[]'::jsonb, version = version + 1, last_editor_user_id = $2, updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL", [asset.item_id, userId]);
      await clearPostgresDeletedTarget(client, 'item', asset.item_id);
    }
    await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [asset.trip_id]);
    return { deleted: true };
  });
};

/**
 * Puts a photo or video that is already on the blog into one of its uploader's mosaics for the same day.
 * It must already be shared with the same people, so moving it never changes who can see it.
 */
export const moveMediaToGallery = async (userId: string, tripId: string, assetId: string, galleryId: string): Promise<MoveToGalleryResult> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  return withBlogTransaction<MoveToGalleryResult>(async (client) => {
    const gallery = (await client.query<any>(
      "SELECT id, blog_day_id, audience, audience_list_ids, author_user_id FROM blog_items WHERE id = $1 AND trip_id = $2 AND kind_key = 'core.gallery' AND deleted_at IS NULL FOR UPDATE", [galleryId, tripId])).rows[0];
    const asset = (await client.query<any>(
      `SELECT a.id, a.uploader_user_id, ia.item_id, i.blog_day_id, i.audience, i.audience_list_ids
       FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id JOIN blog_items i ON i.id = ia.item_id
       WHERE a.id = $1 AND a.trip_id = $2 AND a.state = 'ready' AND a.media_kind_key IN ('photo', 'video') AND i.deleted_at IS NULL`, [assetId, tripId])).rows[0];
    if (!asset) return 'photo_not_found';
    if (!gallery) return 'gallery_not_found';
    if (String(asset.uploader_user_id) !== userId || String(gallery.author_user_id) !== userId) return 'not_yours';
    if (String(asset.item_id) === galleryId) return 'moved';
    if (String(asset.blog_day_id) !== String(gallery.blog_day_id)) return 'other_day';
    const audienceOf = (row: any) => ({ audience: String(row.audience), lists: listIdsOf({ audienceListIds: row.audience_list_ids }) });
    if (!sameAudience(audienceOf(asset), audienceOf(gallery))) return 'other_audience';
    const members = (await client.query<{ position: number }>('SELECT position FROM blog_item_assets WHERE item_id = $1', [galleryId])).rows;
    if (members.length >= Number(getApiCacheSetting('tripBlog', 'maxAssetsPerGallery') ?? 30)) return 'full';
    await client.query("UPDATE blog_item_assets SET item_id = $2, position = $3, role = 'gallery_member' WHERE asset_id = $1",
      [assetId, galleryId, Math.max(-1, ...members.map((member) => Number(member.position))) + 1]);
    const left = await client.query('SELECT asset_id FROM blog_item_assets WHERE item_id = $1', [asset.item_id]);
    if (!left.rows.length) {
      await client.query("UPDATE blog_items SET deleted_at = NOW(), tags = '[]'::jsonb, version = version + 1, last_editor_user_id = $2, updated_at = NOW() WHERE id = $1", [asset.item_id, userId]);
      await clearPostgresDeletedTarget(client, 'item', asset.item_id);
    }
    await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
    return 'moved';
  });
};

export const organizeBlogPhotos = async (userId: string, tripId: string, batch: PhotoBatch): Promise<void> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new PhotoBatchError('Not authorized to edit this trip.', 403);
  const targetDate = batch.action === 'move' ? batch.date : batch.sourceDate;
  const itemIds = [...new Set([...batch.photos.map(({ itemId }) => itemId), ...(batch.action === 'move' && batch.mosaicId ? [batch.mosaicId] : [])])];
  const placeholders = (ids: string[]) => ids.map((_, index) => `$${index + 2}`).join(', ');
  const itemParams = placeholders(itemIds);
  await withBlogTransaction(async (client) => {
    const days = (await client.query<{ id: string; local_date: string; headline: string | null }>(
      'SELECT id, local_date, headline FROM blog_days WHERE trip_id = $1 AND local_date IN ($2::date, $3::date)', [tripId, batch.sourceDate, targetDate],
    )).rows;
    const sourceDayId = days.find((day) => dateString(day.local_date) === batch.sourceDate)?.id;
    const targetDay = days.find((day) => dateString(day.local_date) === targetDate);
    if (!sourceDayId || !targetDay) throw new PhotoBatchError('Choose a day on this trip.');
    const targetDayId = targetDay.id;
    const itemRows = (await client.query(
      `SELECT id, kind_key, blog_day_id, author_user_id, audience, audience_list_ids FROM blog_items WHERE trip_id = $1 AND id IN (${itemParams}) AND deleted_at IS NULL ORDER BY id FOR UPDATE`,
      [tripId, ...itemIds],
    )).rows;
    const items: PhotoBatchItem[] = itemRows.map((row) => ({
      id: row.id, dayId: row.blog_day_id, author: row.author_user_id, kind: row.kind_key, audience: row.audience,
      lists: listIdsOf({ audienceListIds: row.audience_list_ids }),
    }));
    const assetRows = (await client.query(
      `SELECT a.id, a.uploader_user_id, a.media_kind_key, a.state, a.moderation_state, a.storage_account_user_id, a.billable_bytes, ia.item_id, ia.position
       FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id
       WHERE a.trip_id = $1 AND ia.item_id IN (${itemParams}) AND a.state <> 'deleted' ORDER BY a.id FOR UPDATE`,
      [tripId, ...itemIds],
    )).rows;
    const members: PhotoBatchAsset[] = assetRows.map((row) => ({
      id: row.id, itemId: row.item_id, uploader: row.uploader_user_id, state: row.state, kind: row.media_kind_key,
      position: Number(row.position), storageAccount: row.storage_account_user_id, billableBytes: Number(row.billable_bytes),
      blocked: row.moderation_state === 'blocked',
    }));
    const plan = planPhotoBatch({ batch, sourceDayId, targetDayId, userId, items, members });
    for (const item of plan.created) {
      await client.query(
        `INSERT INTO blog_items (id, trip_id, blog_day_id, kind_key, audience, audience_list_ids, sort_key, author_user_id, last_editor_user_id)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $8)`,
        [item.id, tripId, item.dayId, item.kind, item.audience, JSON.stringify(item.lists), `${Date.now().toString().padStart(16, '0')}-${item.id}`, userId],
      );
      if (item.kind === 'core.gallery') {
        const caption = defaultMosaicCaption(targetDate, targetDay.headline);
        await client.query('INSERT INTO blog_item_payloads (item_id, payload) VALUES ($1, $2::jsonb)', [item.id, JSON.stringify({ caption })]);
      }
    }
    for (const id of plan.movedItems) {
      await client.query('UPDATE blog_items SET blog_day_id = $2, version = version + 1, last_editor_user_id = $3, updated_at = NOW() WHERE id = $1', [id, targetDayId, userId]);
    }
    for (const link of plan.links) {
      await client.query('UPDATE blog_item_assets SET item_id = $2, position = $3, role = $4 WHERE asset_id = $1',
        [link.assetId, link.itemId, link.position, link.kind === 'core.gallery' ? 'gallery_member' : 'primary']);
    }
    for (const [account, bytes] of plan.storageDeductions) {
      await client.query('UPDATE blog_storage_accounts SET visible_committed_bytes = GREATEST(0, visible_committed_bytes - $2), updated_at = NOW() WHERE user_id = $1', [account, bytes]);
    }
    for (const photo of plan.removed) {
      await client.query("UPDATE blog_media_assets SET state = 'deleted', tags = '[]'::jsonb, updated_at = NOW() WHERE id = $1", [photo.id]);
      await client.query('DELETE FROM blog_item_assets WHERE asset_id = $1', [photo.id]);
      await client.query('DELETE FROM blog_photo_locations WHERE asset_id = $1', [photo.id]);
      await clearPostgresDeletedTarget(client, 'asset', photo.id);
    }
    for (const id of plan.emptied) {
      await client.query("UPDATE blog_items SET deleted_at = NOW(), tags = '[]'::jsonb, version = version + 1, last_editor_user_id = $2, updated_at = NOW() WHERE id = $1", [id, userId]);
      await clearPostgresDeletedTarget(client, 'item', id);
    }
    if (plan.clearSourceCover.length) {
      await client.query(`UPDATE blog_days SET cover_asset_id = NULL, cover_set_by_user_id = NULL, cover_set_at = NULL, updated_at = NOW()
        WHERE id = $1 AND cover_asset_id IN (${placeholders(plan.clearSourceCover)})`, [sourceDayId, ...plan.clearSourceCover]);
    }
    await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
  });
};

export const setHighlight = async (userId: string, itemId: string, highlighted: boolean): Promise<void> => {
  const item = await queryBlog<{ trip_id: string }>('SELECT trip_id FROM blog_items WHERE id = $1 AND deleted_at IS NULL', [itemId]);
  if (!item.rows[0]) throw new Error('Blog item not found');
  const access = await ensureUserInTrip(item.rows[0].trip_id, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (highlighted) await queryBlog('INSERT INTO blog_item_highlights (item_id, starred_by_user_id) VALUES ($1, $2) ON CONFLICT (item_id) DO UPDATE SET starred_by_user_id = EXCLUDED.starred_by_user_id', [itemId, userId]);
  else await queryBlog('DELETE FROM blog_item_highlights WHERE item_id = $1', [itemId]);
};

export const hideExpiredMediaForUser = async (userId: string, inactiveAt = new Date()): Promise<number> => {
  const summary = await getStorageSummary(userId);
  const limit = summary.includedBytes + summary.purchasedBytes;
  let hidden = 0;
  while (summary.visibleCommittedBytes > limit) {
    const oldest = await queryBlog<any>(`SELECT id, billable_bytes FROM blog_media_assets WHERE storage_account_user_id = $1 AND state = 'ready' ORDER BY created_at ASC LIMIT 1`, [userId]);
    if (!oldest.rows[0]) break;
    await queryBlog(`UPDATE blog_media_assets SET state = 'grace_hidden', hidden_at = $2, delete_after = $2::timestamptz + INTERVAL '30 days', updated_at = NOW() WHERE id = $1`, [oldest.rows[0].id, inactiveAt]);
    await queryBlog(`UPDATE blog_storage_accounts SET visible_committed_bytes = GREATEST(0, visible_committed_bytes - $2), grace_hidden_bytes = grace_hidden_bytes + $2, grace_started_at = COALESCE(grace_started_at, $3), updated_at = NOW() WHERE user_id = $1`, [userId, oldest.rows[0].billable_bytes, inactiveAt]);
    summary.visibleCommittedBytes -= Number(oldest.rows[0].billable_bytes);
    hidden += 1;
  }
  return hidden;
};

export const listGraceMedia = async (userId: string): Promise<BlogMediaAsset[]> => {
  const rows = await queryBlog<any>(
    `SELECT a.*, i.id AS blog_item_id, d.local_date, FALSE AS is_highlight
     FROM blog_media_assets a JOIN blog_item_assets ia ON ia.asset_id = a.id JOIN blog_items i ON i.id = ia.item_id LEFT JOIN blog_days d ON d.id = i.blog_day_id
     WHERE a.storage_account_user_id = $1 AND a.state = 'grace_hidden' ORDER BY a.hidden_at ASC`,
    [userId]
  );
  return rows.rows.map(mapAsset);
};

export const listStorageAccountUserIds = async (): Promise<string[]> => {
  const rows = await queryBlog<{ user_id: string }>('SELECT user_id FROM blog_storage_accounts');
  return rows.rows.map((r) => String(r.user_id));
};

/** For the admin report queue. Includes hidden and deleted photos. */
export const getAssetForModeration = async (assetId: string): Promise<{ id: string; tripId: string; uploaderUserId: string; mediaKind: string; state: string; moderationState: string } | null> => {
  const result = await queryBlog<{ id: string; trip_id: string; uploader_user_id: string; media_kind_key: string; state: string; moderation_state: string }>(
    'SELECT id, trip_id, uploader_user_id, media_kind_key, state, moderation_state FROM blog_media_assets WHERE id = $1',
    [assetId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return { id: String(row.id), tripId: String(row.trip_id), uploaderUserId: String(row.uploader_user_id), mediaKind: String(row.media_kind_key), state: String(row.state), moderationState: String(row.moderation_state ?? 'pending') };
};

/**
 * Hides ('blocked') or restores ('pending') a photo or video after review. Hidden media is left out
 * for followers and public readers wherever moderation_state is already checked. Returns the trip
 * id, or null when the asset doesn't exist.
 */
export const setAssetModerationState = async (assetId: string, state: 'blocked' | 'pending'): Promise<string | null> => {
  const updated = await queryBlog<{ trip_id: string }>(
    'UPDATE blog_media_assets SET moderation_state = $2, updated_at = NOW() WHERE id = $1 RETURNING trip_id',
    [assetId, state]
  );
  const tripId = updated.rows[0]?.trip_id ? String(updated.rows[0].trip_id) : null;
  if (tripId) await queryBlog('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
  return tripId;
};
