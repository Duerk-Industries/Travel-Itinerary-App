import { orderBlogDayItems } from '../blog/dayOrder';
import { MAX_REVIEW_NOTE, PlaceReviewError, reviewPlace } from '../services/blogPlaceReviewService';
import { dayExcerpt } from '../blog/legacySummary';
import { getFeatureFlag } from '../db';
import { Router } from 'express';
import multer from 'multer';
import { createHash, randomUUID } from 'crypto';
import { authenticate } from '../auth';
import { isFeatureEnabled } from '../services/entitlementService';
import { getApiLimitsConfig } from '../config/apiLimits';
import { getBlogItemDescriptor, listBlogItemDescriptors } from '../blog/registry';
import { blogMediaRepository, blogRepository } from '../blog/repository';
import { blogEngagementRepository } from '../blog/engagementRepository';
import { canViewItem, groupTargetsByAudience, isAudienceListsEnabled, presentItem, resolveBlogViewer, viewerKey, type AudienceItem } from '../blog/viewerAccess';
import { listPhotoSuggestions, PhotoAssistError, photoAssistantEnabled, photoEdits, requirePhotoAssistant, reviewPhotoSuggestion } from '../services/agentPhotoService';
import { readJournalDetails, projectJournalDetails } from '../services/blogJournalService';
import { ensureUserInTrip, getCurrentDbProvider, getTripById, loadBlogVisibilityContext } from '../db';
import { assertCanUseFeature, getUserTierKey } from '../services/entitlementService';
import { ApiLimitExceededError, commitCapacityReservation, releaseCapacityReservation, reserveApiUsageOrThrow, reserveCapacityOrThrow } from '../apis/usageLimiter';
import { validateVideoEnvelope } from '../services/blogVideoProcessingService';
import { processMediaUpload } from '../services/blogMediaProcessingService';
import { objectExists, createBlogReadUrl, blogRenditionKey } from '../services/blogStorageClient';
import { queryBlog } from '../db.postgres';
import { getCanonicalPublicPathFirebase } from '../blog/firebasePublicationRepository';
import { logError, logInfo } from '../logger';
import { isLocalEnv } from '../env';
import { evaluateBlogVisibility } from '../services/blogVisibilityService';
import { suggestBlogMediaCaption } from '../services/blogCaptionSuggestionService';
import { transcribeBlogRecording } from '../services/blogVoiceCaptionService';
import { normalizeBlogTags } from '../blog/tags';
import { MAX_BLOG_PHOTO_SELECTION, type MoveToGalleryResult } from '../blog/mediaTypes';
import { PhotoBatchError } from '../blog/photoBatch';
import { blogDateOnly } from '../blog/visibilityTypes';
import { z } from 'zod';
import { resolveBlogMainPicture } from '../services/blogMainPictureService';
import { notifyBlogPhotoFollowers } from '../services/blogPhotoNotificationService';
import { isAiDraftEnabled } from '../services/blogAiDraftService';
import { isDraftProviderReady } from '../services/blogAiDraftWriter';
import { HttpRateLimitExceededError } from '../services/httpRateLimitService';
import { assertCanPost, displayNameForUserId, UserSafetyError } from '../services/userBlockService';
import { AudienceListError, changeItemAudience, resolveAudienceEdit, resolveRequestedAudience } from '../services/audienceListService';

const router = Router();
router.use(authenticate);

// Mirrors SUPPORTED_AUDIO_MIME_TYPES in app/utils/blogUpload.ts and the allowedMime audio list in
// blog/postgresMediaRepository.ts — a dictated caption recording never becomes a persisted media
// asset, so it doesn't go through either of those, but it should still only accept the same clip
// formats the app records/uploads.
const voiceCaptionUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});
const ALLOWED_VOICE_CAPTION_MIME_TYPES = new Set(['audio/mpeg', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/wav', 'audio/webm']);

const looksLikeAudio = (buffer: Buffer, mimeType: string): boolean => {
  if (!buffer || buffer.length < 4) return false;
  const mime = mimeType.toLowerCase();
  if (mime === 'audio/wav') {
    return buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WAVE';
  }
  if (mime === 'audio/mpeg') {
    return (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  }
  if (mime === 'audio/mp4' || mime === 'audio/m4a' || mime === 'audio/x-m4a') {
    return buffer.length >= 8 && buffer.slice(4, 8).toString('ascii') === 'ftyp';
  }
  if (mime === 'audio/webm') {
    return buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
  }
  return false;
};

const tripBlogLimits = (): Record<string, any> => {
  try {
    return (getApiLimitsConfig() as any)?.caching?.tripBlog ?? {};
  } catch {
    return {};
  }
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const userIdOf = (req: any): string => String(req.user?.userId ?? '');
const textMutationId = (userId: string, key: string): string => {
  const hex = createHash('sha256').update(`blog-text:${userId}:${key}`).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
// Every item in a response goes through this: who a post is limited to is only for its author to know.
const forReader = async <T extends AudienceItem>(userId: string, item: T): Promise<T> => presentItem(item, userId, await isAudienceListsEnabled());
// Signed read URLs are short-lived and specific to a rendition object, so they're computed at
// response time rather than stored — only ready assets have anything to render.
// Only state === 'ready' assets get here, so their renditions exist; skip the per-object existence round trip.
const READY_ASSET_URL = { verifyExists: false } as const;
const attachMediaUrls = async (assets: any[]): Promise<any[]> => Promise.all(assets.map(async (asset) => {
  if (asset.state !== 'ready') return asset;
  if (asset.mediaKind === 'audio') {
    const primaryUrl = await createBlogReadUrl(`trip-blog/${asset.uploaderUserId}/${asset.assetId ?? asset.id}/source`, READY_ASSET_URL);
    return { ...asset, primaryUrl };
  }
  if (asset.mediaKind === 'video') {
    const primaryUrl = await createBlogReadUrl(blogRenditionKey(asset.uploaderUserId, asset.assetId ?? asset.id, 'primary.mp4'), READY_ASSET_URL);
    return { ...asset, primaryUrl };
  }
  const [primaryUrl, thumbnailUrl] = await Promise.all([
    createBlogReadUrl(blogRenditionKey(asset.uploaderUserId, asset.assetId ?? asset.id, 'primary.jpg'), READY_ASSET_URL),
    createBlogReadUrl(blogRenditionKey(asset.uploaderUserId, asset.assetId ?? asset.id, 'thumb.jpg'), READY_ASSET_URL),
  ]);
  return { ...asset, primaryUrl, thumbnailUrl };
}));

// A photo mosaic's own caption: blank means none.
const readMosaicCaption = (value: unknown): string | null => {
  const caption = value == null ? '' : String(value).trim();
  if (caption.length > 2000) throw new AudienceListError('A mosaic caption can be up to 2,000 characters', 400);
  return caption || null;
};
const MOVE_ERRORS: Record<Exclude<MoveToGalleryResult, 'moved'>, [number, string]> = {
  photo_not_found: [404, 'That photo was not found'],
  gallery_not_found: [404, 'That mosaic was not found'],
  not_yours: [403, 'You can only move your own photos into a mosaic you made'],
  other_day: [400, 'A photo can only join a mosaic from the same day'],
  other_audience: [409, 'This photo and the mosaic are shared with different people. Change who can see one of them first.'],
  full: [400, 'This mosaic is full'],
};

const errorResponse = (res: any, err: any): void => {
  if (err instanceof PhotoAssistError) { res.status(err.status).json({ error: err.message }); return; }
  if (err instanceof AudienceListError) { res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) }); return; }
  if (err instanceof UserSafetyError) { res.status(err.status).json({ error: err.message }); return; }
  if (err instanceof HttpRateLimitExceededError) { res.status(429).json({ error: 'Please wait before notifying followers again.' }); return; }
  const message = String(err?.message ?? 'Unable to process blog request');
  if (err instanceof ApiLimitExceededError) { res.status(429).json({ error: 'Trip blog is at capacity right now — please try again shortly' }); return; }
  if (/not authorized/i.test(message)) res.status(403).json({ error: message });
  else if (/outside|too large|must be|required|unsupported|exceeds|decorative|alt text|bytes do not match|tags?/i.test(message)) res.status(400).json({ error: message });
  else if (/not found/i.test(message)) res.status(404).json({ error: message });
  else { logError('[blog] request failed', err); res.status(500).json({ error: 'Unable to process blog request' }); }
};

router.get('/:tripId/blog/capabilities', async (req, res) => {
  try {
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DOCUMENT_READ', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: 2, requireConfiguredLimit: true });
    const master = await isFeatureEnabled('trip_blog');
    const descriptors = listBlogItemDescriptors();
    const kinds = await Promise.all(descriptors.map(async (descriptor) => ({ ...descriptor, enabled: master && await isFeatureEnabled(descriptor.featureFlag) })));
    const limits = tripBlogLimits();
    const writable = Boolean(await ensureUserInTrip(req.params.tripId, userIdOf(req)));
    const featureKeys = ['planning_native_map', 'trip_blog_authoring_assist', 'trip_blog_day_starter', 'trip_blog_day_editor', 'trip_blog_photo_composer', 'trip_blog_galleries', 'trip_blog_ai_highlights', 'trip_blog_ai_drafts', 'trip_blog_reactions', 'trip_blog_spend_summary', 'trip_blog_recap', 'trip_blog_alt_text', 'trip_blog_caption_ai', 'trip_blog_audio', 'trip_blog_audio_transcription', 'trip_blog_search', 'trip_blog_places', 'trip_blog_offline_queue', 'trip_blog_trip_awards', 'trip_blog_keepsake_export', 'trip_blog_mobile_share_ios', 'trip_blog_mobile_share_android', 'activity_recap', 'blog_audience_lists', 'save_to_trip'] as const;
    const featureValues = await Promise.all(featureKeys.map((key) => isFeatureEnabled(key)));
    const features = Object.fromEntries(featureKeys.map((key, index) => [key, master && featureValues[index]]));
    features.agent_blog_photos = writable && await photoAssistantEnabled();
    // Stricter than the flag alone: a traveler, in the rollout group, with a provider set up.
    features.trip_blog_ai_drafts = writable && await isAiDraftEnabled(userIdOf(req)) && await isDraftProviderReady();
    features.planning_native_map = master && (await getFeatureFlag('planning_native_map'))?.enabled === true;
    res.json({ enabled: master, writable, kinds, features, limits: { maxTextBlocksPerDay: Number(limits.maxTextBlocksPerDay ?? 10), maxMediaItemsPerDay: Number(limits.maxMediaItemsPerDay ?? 50), videoMaxDurationSeconds: Number(limits.videoMaxDurationSeconds ?? 300), maxAssetsPerGallery: Number(limits.maxAssetsPerGallery ?? 30), offlineQueueMaxEntries: Number(limits.offlineQueueMaxEntries ?? 25), offlineQueueRetentionDays: Number(limits.offlineQueueRetentionDays ?? 7), audioMaxBytes: Number(limits.audioMaxBytes ?? 26214400) } });
  } catch (err) {
    errorResponse(res, err);
  }
});

router.get('/:tripId/blog', async (req, res) => {
  try {
    const startedAt = Date.now();
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DOCUMENT_READ', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: 8, requireConfiguredLimit: true });
    const options = {
      date: typeof req.query.date === 'string' ? req.query.date : undefined,
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    };
    // These lookups don't depend on each other, so run them together instead of one round trip after another.
    const viewerPromise = resolveBlogViewer(req.params.tripId, userIdOf(req));
    const [blog, visibility, context, viewer, allMedia, listsEnabled] = await Promise.all([
      blogRepository().getBlog(userIdOf(req), req.params.tripId, options),
      evaluateBlogVisibility(req.params.tripId),
      loadBlogVisibilityContext(req.params.tripId),
      viewerPromise,
      viewerPromise.then((loaded) => blogMediaRepository().listMedia(userIdOf(req), req.params.tripId, loaded)),
      isAudienceListsEnabled(),
    ]);
    // Only what this reader may see: their access to the trip, the author's lists, and blocks either
    // way (viewerAccess.ts). The trip's plans are not part of this page and stay shared.
    for (const day of blog.days) (day as any).items = (day.items as any[]).filter((item) => canViewItem(viewer, item));
    for (const day of blog.days) day.excerpt = dayExcerpt(day.items, day.headline);
    blog.visibilityState = visibility.isPublic ? 'public' : 'private';
    blog.publicOptOut = context?.members.find(m => m.userId === userIdOf(req))?.optOut === true;
    // Only media for the days in this page (plus undated trip photos) is ever returned, so don't sign URLs for the rest.
    const pageDays = new Set(blog.days.map((day) => day.localDate));
    const media = allMedia.filter((asset: any) => !asset.dayDate || pageDays.has(asset.dayDate));
    const withUrls = await attachMediaUrls(media);
    // `id` must be the underlying blog_items row id (asset.blogItemId), not the media asset's own
    // id — PATCH/DELETE /blog/items/:itemId operate on blog_items, so shipping the asset id as
    // `id` makes every client action against a photo/video item target a row that doesn't exist
    // there, silently failing (404/409) no matter what the client tries.
    // Assets whose parent blog_items row is a core.gallery are grouped into one item with an
    // `assets` array; everything else (standalone media.photo/media.video items) keeps the
    // one-asset-per-item shape. The client flattens both shapes back into one combined per-day
    // set (see DayMediaGallery/DayMediaLightbox usage in tripBlog.tsx) — this grouping exists so
    // a batch of photos uploaded together stays associated as one unit (shared audience/version,
    // deletable as a whole via DELETE /blog/items/:itemId) without preventing the day view from
    // treating every traveler's media as one browsable collection.
    const galleryAssetsByItem = new Map<string, any[]>();
    const mediaItems: any[] = [];
    for (const asset of withUrls as any[]) {
      if (asset.parentKindKey === 'core.gallery') {
        const list = galleryAssetsByItem.get(asset.blogItemId) ?? [];
        list.push(asset);
        galleryAssetsByItem.set(asset.blogItemId, list);
      } else {
        mediaItems.push({ ...asset, id: asset.blogItemId, assetId: asset.id, kindKey: `media.${asset.mediaKind}`, version: 1, sortKey: asset.sortKey ?? `media-${asset.id}` });
      }
    }
    if (galleryAssetsByItem.size) {
      const galleryMeta = await blogRepository().getGalleryItemsMeta(req.params.tripId, Array.from(galleryAssetsByItem.keys()));
      for (const [itemId, assets] of galleryAssetsByItem) {
        const meta = (galleryMeta as any)[itemId];
        if (!meta) continue; // defensive: gallery item itself was deleted/missing between queries
        const sortedAssets = [...assets].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map((a) => ({ ...a, assetId: a.id, kindKey: `media.${a.mediaKind}` }));
        mediaItems.push({
          id: itemId, tripId: req.params.tripId, kindKey: 'core.gallery', schemaVersion: 1,
          audience: meta.audience, audienceListIds: meta.audienceListIds, sortKey: meta.sortKey, authorUserId: meta.authorUserId, lastEditorUserId: meta.lastEditorUserId,
          version: meta.version, caption: meta.caption, dayDate: sortedAssets[0].dayDate,
          createdAt: meta.createdAt, updatedAt: meta.updatedAt, assets: sortedAssets,
        });
      }
    }
    // Cover resolution below needs one flat entry per *asset* (matching what the client's own
    // flattening of core.gallery items produces — see the allMedia flatMap in tripBlog.tsx), not
    // one entry per blog_item — otherwise a traveler picking a gallery photo as the day's cover
    // could never match here, since only the gallery wrapper item is pushed into day.items and it
    // has no assetId of its own (only its nested assets do).
    const mediaByDay = new Map<string, any[]>();
    for (const item of mediaItems) {
      const day = blog.days.find((candidate) => candidate.localDate === item.dayDate);
      if (!day) continue;
      (day.items as any[]).push(item);
      const flatEntries = item.kindKey === 'core.gallery' ? (item.assets ?? []) : [item];
      mediaByDay.set(day.localDate, [...(mediaByDay.get(day.localDate) ?? []), ...flatEntries]);
    }
    const dayEditor = await isFeatureEnabled('trip_blog_day_editor');
    if (dayEditor) {
      for (const day of blog.days) day.items = orderBlogDayItems(day.items, Boolean(day.manualOrder));
    }
    // Resolve each day's cover: prefer the traveler's explicit pick (if that asset is still
    // present — a hidden/deleted asset silently falls through to the fallback below, same as an
    // unset cover) else the most-recently-uploaded media item for that day, so a day with photos
    // always has *something* to show as its default even before anyone picks one.
    for (const day of blog.days) {
      const dayMedia = (mediaByDay.get(day.localDate) ?? []).filter((item) => item.state === 'ready');
      const explicit = (day as any).coverAssetId ? dayMedia.find((item) => item.assetId === (day as any).coverAssetId) : null;
      if (explicit) {
        (day as any).coverItemId = explicit.id;
        (day as any).coverIsExplicit = true;
      } else if (dayMedia.length) {
        const mostRecent = [...dayMedia].sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())[0];
        (day as any).coverItemId = mostRecent.id;
        (day as any).coverIsExplicit = false;
      } else {
        (day as any).coverItemId = null;
        (day as any).coverIsExplicit = false;
      }
      delete (day as any).coverAssetId;
    }
    // Phase 3 of docs/trip-blog-social-implementation-plan.md — batched engagement + contributors
    // (architecture §5.4). One counter/own-reaction batch and one contributor batch for every
    // target/day on the page, not a query per item. Additive only: with the reactions flag off,
    // no `engagement`/`contributors` field appears at all, so a client that ignores them behaves
    // exactly as it did before this phase — the NFR-1 compatibility guarantee in §5.4.
    if (await isFeatureEnabled('trip_blog_social_layer') && await isFeatureEnabled('trip_blog_reactions')) {
      const contributorsByDay = await blogRepository().getContributorsForDays(blog.days.map((day) => (day as any).id));
      // Credits are read by followers too. The stored name can be missing for web accounts and fall back to the
      // person's email address, so use the name from their profile, which never does.
      const contributorIds = [...new Set(Object.values(contributorsByDay).flatMap((people: any) => people.map((person: any) => String(person.userId))))];
      const contributorNames = new Map(await Promise.all(contributorIds.map(async (id) => [id, (await displayNameForUserId(id)) ?? 'A traveler'] as const)));

      const targets: { targetKind: 'day' | 'item' | 'asset'; targetId: string; audience?: string | null }[] = [];
      for (const day of blog.days) {
        targets.push({ targetKind: 'day', targetId: (day as any).id });
        for (const item of (day.items as any[])) {
          if (item.kindKey === 'core.text' || item.kindKey === 'core.gallery') targets.push({ targetKind: 'item', targetId: item.id, audience: item.audience });
        }
        for (const entry of mediaByDay.get(day.localDate) ?? []) {
          targets.push({ targetKind: 'asset', targetId: entry.assetId, audience: entry.audience });
        }
      }
      const summaries = Object.assign({}, ...await Promise.all(groupTargetsByAudience(viewer.membership, targets)
        .map((group) => blogEngagementRepository().getEngagementSummaries(userIdOf(req), group.targets, group.audiences))));
      const zeroSummary = { reactionCounts: {}, reactionTotal: 0, commentCount: 0, userReaction: null };

      for (const day of blog.days) {
        (day as any).engagement = summaries[`day:${(day as any).id}`] ?? zeroSummary;
        const contributors = ((contributorsByDay[(day as any).id] ?? []) as any[]).filter((contributor) => !viewer.blockedIds.has(String(contributor.userId)))
          .map((contributor) => ({ ...contributor, displayName: contributorNames.get(String(contributor.userId)) }));
        // The stored counts cover the whole day. A follower gets counts of what is on their page, so
        // they can't tell that someone posted something they aren't shown.
        (day as any).contributors = viewer.membership === 'traveler' ? contributors : contributors
          .map((contributor) => ({
            ...contributor,
            itemCount: (day.items as any[]).filter((item) => item.kindKey === 'core.text' && item.sourceType !== 'legacy_summary' && item.authorUserId === contributor.userId).length,
            assetCount: (mediaByDay.get(day.localDate) ?? []).filter((entry) => entry.uploaderUserId === contributor.userId).length,
          }))
          .filter((contributor) => contributor.itemCount + contributor.assetCount > 0);
        for (const item of (day.items as any[])) {
          if (item.kindKey === 'core.text' || item.kindKey === 'core.gallery') item.engagement = summaries[`item:${item.id}`] ?? zeroSummary;
        }
        for (const entry of mediaByDay.get(day.localDate) ?? []) {
          entry.engagement = summaries[`asset:${entry.assetId}`] ?? zeroSummary;
        }
      }
    }
    // Return the canonical public path only after publication has completed. The alias is
    // generated during the publication/consent flow, so deriving it from the display name in
    // the client could produce a link that does not resolve.
    const publicPath = blog.visibilityState === 'public'
      ? await blogRepository().getPublicPath(req.params.tripId)
      : null;
    // Reactions change independently of contentRevision. Include their summaries so a
    // conditional GET cannot return 304 with a pre-reaction body from the browser cache.
    // Blocks and audience lists are part of the digest too: both change this page without changing
    // the blog's content revision.
    const engagementDigest = createHash('sha256').update(JSON.stringify([blog.days.map((day: any) => [
      day.engagement,
      day.items?.map((item: any) => [item.id, item.engagement, item.assets?.map((asset: any) => [asset.id, asset.engagement])]),
    ]), viewerKey(viewer), listsEnabled, dayEditor])).digest('hex').slice(0, 16);
    const etag = `W/"blog-${blog.contentRevision}-${blog.visibilityEpoch}-${engagementDigest}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    const tripPhotos = mediaItems.filter((item) => !item.dayDate && item.mediaKind === 'photo' && item.state === 'ready').sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
    const selection = await blogRepository().getMainPicture(req.params.tripId);
    const selectedMedia = await attachMediaUrls(allMedia.filter(asset => asset.id === selection && asset.state === 'ready' && asset.mediaKind === 'photo'));
    const mainPicture = await resolveBlogMainPicture(req.params.tripId, [...mediaItems, ...selectedMedia], tripPhotos, selection);
    await projectJournalDetails(req.params.tripId, blog.days.flatMap(day => day.items), viewer.membership === 'traveler');
    const shown = (item: any) => ({
      ...presentItem(item, userIdOf(req), listsEnabled),
      ...(item.assets ? { assets: item.assets.map((asset: any) => presentItem(asset, userIdOf(req), listsEnabled)) } : {}),
    });
    const shownTripPhotos = tripPhotos.map(shown);
    res.json({ ...blog, days: blog.days.map((day) => ({ ...day, items: (day.items as any[]).map(shown) })), tripPhotos: shownTripPhotos, tripCover: shownTripPhotos[0] ?? null, publicPath, ...mainPicture });
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs > 1500) logInfo(`[blog] slow blog load trip=${req.params.tripId} elapsedMs=${elapsedMs} days=${blog.days.length} mediaSigned=${media.length}`);
  } catch (err) {
    errorResponse(res, err);
  }
});

router.post('/:tripId/blog/items', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    const kind = String(req.body?.kindKey ?? 'core.text');
    const descriptor = getBlogItemDescriptor(kind);
    if (!descriptor || !(await isFeatureEnabled(descriptor.featureFlag))) {
      res.status(404).json({ error: 'Blog item type is not enabled' });
      return;
    }
    await assertCanPost(userIdOf(req));
    if (kind === 'core.gallery') {
      const dayDate = String(req.body?.dayDate ?? '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dayDate)) {
        res.status(400).json({ error: 'dayDate is required' });
        return;
      }
      const caption = readMosaicCaption(req.body?.caption);
      const idempotencyKey = String(req.header('Idempotency-Key') ?? '').trim();
      if (idempotencyKey.length > 200) return void res.status(400).json({ error: 'Idempotency-Key is too long' });
      await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
      await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: 2, requireConfiguredLimit: true });
      const item = await blogRepository().createGalleryItem(userIdOf(req), req.params.tripId, { dayDate, caption, idempotencyKey, ...await resolveRequestedAudience(userIdOf(req), req.body ?? {}) });
      res.status(201).json(await forReader(userIdOf(req), item));
      return;
    }
    if (kind !== 'core.text') {
      res.status(501).json({ error: 'This modality is enabled for capability discovery but not yet writable' });
      return;
    }
    const dayDate = String(req.body?.dayDate ?? '').trim();
    const body = String(req.body?.body ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayDate) || body.length > 100_000) {
      res.status(400).json({ error: 'dayDate and a text body up to 100,000 characters are required' });
      return;
    }
    const chosen = await resolveRequestedAudience(userIdOf(req), req.body ?? {});
    const journalDetails = await readJournalDetails(req.params.tripId, userIdOf(req), req.body?.journalDetails);
    const idempotencyKey = String(req.header('Idempotency-Key') ?? '').trim();
    if (idempotencyKey.length > 200) return res.status(400).json({ error: 'Idempotency-Key is too long' });
    const effectiveIdempotencyKey = idempotencyKey || randomUUID();
    const retainedReservationId = textMutationId(userIdOf(req), effectiveIdempotencyKey);
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: 3, requireConfiguredLimit: true });
    await reserveCapacityOrThrow({ provider: 'TRIP_BLOG_SOCIAL_CAPACITY', caller: 'TEXT_RETAINED_KIB', units: 128, idempotencyKey: retainedReservationId });
    let item;
    try {
      item = await blogRepository().createBlogTextItem(userIdOf(req), req.params.tripId, { dayDate, body, journalDetails, languageTag: req.body?.languageTag ?? null, ...chosen, tags: normalizeBlogTags(req.body?.tags), idempotencyKey: effectiveIdempotencyKey });
      await commitCapacityReservation(retainedReservationId, Math.max(1, Math.ceil(Buffer.byteLength(String(item.body ?? ''), 'utf8') / 1024) + 4));
    } catch (err) {
      await releaseCapacityReservation(retainedReservationId).catch(() => undefined);
      throw err;
    }
    res.status(201).json(await forReader(userIdOf(req), item));
  } catch (err) {
    errorResponse(res, err);
  }
});

// "Rate a place" in the day editor: saves the stars with the activity and the review on the day.
router.post('/:tripId/blog/days/:dayDate/ratings', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog')) || !(await isFeatureEnabled('trip_blog_day_editor'))) {
      res.status(404).json({ error: 'Rating from the blog is not enabled' });
      return;
    }
    const activityId = String(req.body?.activityId ?? '');
    const stars = Number(req.body?.stars);
    const note = String(req.body?.note ?? '').replace(/\s+/g, ' ').trim();
    if (!UUID.test(activityId) || !Number.isInteger(stars) || stars < 1 || stars > 5) {
      res.status(400).json({ error: 'Choose an activity and a rating of 1 to 5 stars' });
      return;
    }
    if (note.length > MAX_REVIEW_NOTE) {
      res.status(400).json({ error: `Your opinion must be ${MAX_REVIEW_NOTE} characters or fewer` });
      return;
    }
    if (!(await ensureUserInTrip(req.params.tripId, userIdOf(req)))) {
      res.status(403).json({ error: 'Not authorized to edit this trip' });
      return;
    }
    await assertCanPost(userIdOf(req));
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: 4, requireConfiguredLimit: true });
    const idempotencyKey = String(req.header('Idempotency-Key') ?? '').trim().slice(0, 200) || randomUUID();
    const item = await reviewPlace(userIdOf(req), req.params.tripId, req.params.dayDate, { activityId, stars, note, idempotencyKey });
    res.status(201).json(await forReader(userIdOf(req), item));
  } catch (err) {
    if (err instanceof PlaceReviewError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    errorResponse(res, err);
  }
});

router.patch('/:tripId/blog/items/:itemId', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    await assertCanPost(userIdOf(req));
    const version = Number(req.body?.version ?? req.header('If-Match')?.replace(/\D/g, ''));
    if (!Number.isInteger(version) || version < 1) {
      res.status(428).json({ error: 'version or If-Match is required' });
      return;
    }
    if (req.body?.journalDetails !== undefined) {
      const item = await blogRepository().getItemAccess(req.params.itemId);
      if (!item || item.tripId !== req.params.tripId) return void res.status(404).json({ error: 'Blog item not found' });
    }
    const journalDetails = await readJournalDetails(req.params.tripId, userIdOf(req), req.body?.journalDetails);
    const patch = { version, journalDetails, body: req.body?.body === undefined ? undefined : String(req.body.body), languageTag: req.body?.languageTag, ...await resolveAudienceEdit(userIdOf(req), req.params.itemId, req.body ?? {}), tags: req.body?.tags === undefined ? undefined : normalizeBlogTags(req.body.tags) };
    const result = await blogRepository().updateBlogTextItem(userIdOf(req), req.params.itemId, patch);
    if (!result) {
      // Item not found or already deleted — distinct from a version conflict, but the client's
      // conflict banner (architecture §5.5) has no useful "latest" to show either way, so this
      // stays a plain 409 as before.
      res.status(409).json({ error: 'The blog item changed; reload and resolve the conflict', code: 'VERSION_CONFLICT' });
      return;
    }
    if ('conflict' in result) {
      // §5.5's autosave conflict contract: the 409 body carries the latest authorized
      // { version, body, updatedAt, lastEditor } so the client can offer Keep mine / Use theirs /
      // Show both without a second round-trip. Never logs either body (errorResponse's own
      // console.error path is not hit on this branch).
      res.status(409).json({
        error: 'Someone else edited this while you were writing',
        code: 'VERSION_CONFLICT',
        latest: result.latest ? {
          version: result.latest.version,
          body: result.latest.body,
          updatedAt: result.latest.updatedAt,
          lastEditorUserId: result.latest.lastEditorUserId,
        } : null,
      });
      return;
    }
    res.json(await forReader(userIdOf(req), result));
  } catch (err) {
    errorResponse(res, err);
  }
});

router.put('/:tripId/blog/items/:itemId/caption', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog')) || !(await isFeatureEnabled('trip_blog_galleries'))) {
      res.status(404).json({ error: 'Galleries are not enabled' });
      return;
    }
    await assertCanPost(userIdOf(req));
    const version = Number(req.body?.version);
    if (!Number.isInteger(version) || version < 1) return void res.status(428).json({ error: 'version is required' });
    const caption = readMosaicCaption(req.body?.caption);
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: 2, requireConfiguredLimit: true });
    const result = UUID.test(req.params.itemId) ? await blogRepository().updateGalleryCaption(userIdOf(req), req.params.tripId, req.params.itemId, { version, caption }) : null;
    if (!result) return void res.status(404).json({ error: 'That mosaic was not found' });
    if ('conflict' in result) return void res.status(409).json({ error: 'Someone else changed this caption while you were writing', code: 'VERSION_CONFLICT', latest: result.latest });
    res.json(result);
  } catch (err) {
    errorResponse(res, err);
  }
});

// Who sees a post, photo, video or voice note. Its author only; text posts can also change it in PATCH.
router.put('/:tripId/blog/items/:itemId/audience', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    const userId = userIdOf(req);
    if (!(await ensureUserInTrip(req.params.tripId, userId))) {
      res.status(403).json({ error: 'Not authorized to edit this trip' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: 2, requireConfiguredLimit: true });
    const next = await changeItemAudience(req.params.tripId, userId, req.params.itemId, req.body ?? {});
    res.json(await forReader(userId, { ...next, authorUserId: userId }));
  } catch (err) {
    errorResponse(res, err);
  }
});

router.delete('/:tripId/blog/items/:itemId', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    const version = req.body?.version === undefined ? undefined : Number(req.body.version);
    const deleted = await blogRepository().deleteBlogItem(userIdOf(req), req.params.itemId, version);
    if (!deleted) {
      res.status(409).json({ error: 'The blog item changed or was already deleted' });
      return;
    }
    await releaseCapacityReservation(req.params.itemId).catch(() => undefined);
    res.status(204).end();
  } catch (err) {
    errorResponse(res, err);
  }
});

router.post('/:tripId/blog/days/:dayDate/cover', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    const assetId = req.body?.assetId == null ? null : String(req.body.assetId);
    await blogRepository().setDayCover(userIdOf(req), req.params.tripId, req.params.dayDate, assetId);
    res.status(204).end();
  } catch (err) {
    errorResponse(res, err);
  }
});

router.post('/:tripId/blog/items/reorder', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    const ids = Array.isArray(req.body?.itemIds) ? req.body.itemIds.map((value: unknown) => String(value)).filter(Boolean) : [];
    if (new Set(ids).size !== ids.length || ids.some((id: string) => !UUID.test(id))) {
      res.status(400).json({ error: 'Reordering requires distinct blog item IDs' });
      return;
    }
    if (ids.length > 200) {
      res.status(400).json({ error: 'Too many items to reorder in one request' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: Math.max(1, ids.length), requireConfiguredLimit: true });
    await blogRepository().reorderBlogItems(userIdOf(req), req.params.tripId, ids);
    res.status(204).end();
  } catch (err) {
    errorResponse(res, err);
  }
});

router.post('/:tripId/blog/media/upload-init', async (req, res) => {
  try {
    await assertCanPost(userIdOf(req));
    const requestedKind = String(req.body?.mediaKind ?? 'photo');
    const mediaKind = requestedKind === 'video' ? 'video' : requestedKind === 'audio' ? 'audio' : 'photo';
    if (mediaKind === 'photo' && !(await isFeatureEnabled('trip_blog_photo_uploads'))) {
      res.status(404).json({ error: 'Photo uploads are not enabled' });
      return;
    }
    if (mediaKind === 'video') {
      const tier = await getUserTierKey(userIdOf(req));
      if (!['premium', 'pro'].includes(tier)) {
        res.status(402).json({ error: 'Video uploads require Premium', code: 'PREMIUM_REQUIRED' });
        return;
      }
      if (!(await isFeatureEnabled('trip_blog_video_uploads'))) {
        res.status(404).json({ error: 'Video uploads are not enabled' });
        return;
      }
    }
    if (mediaKind === 'audio' && !(await isFeatureEnabled('trip_blog_audio'))) {
      res.status(404).json({ error: 'Voice notes are not enabled' });
      return;
    }
    await assertCanUseFeature(userIdOf(req), 'trip_blog', (req as any).user.role);
    await reserveApiUsageOrThrow({ provider: 'GCS', caller: 'BLOG_UPLOAD_INIT' });
    const idempotencyKey = String(req.header('Idempotency-Key') ?? '').trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key is required' });
      return;
    }
    const chosen = await resolveRequestedAudience(userIdOf(req), req.body ?? {});
    const result = await blogMediaRepository().initUpload(userIdOf(req), {
      tripId: req.params.tripId,
      dayDate: String(req.body?.dayDate ?? ''),
      tripCover: req.body?.tripCover === true,
      useSelectedDay: req.body?.useSelectedDay === true,
      mediaKind,
      mimeType: String(req.body?.mimeType ?? ''),
      byteSize: Number(req.body?.byteSize),
      // Client-read EXIF (web) or expo-image-picker exif (native), naive local wall-clock. Accept
      // only a parseable timestamp — a garbage value must not reach the timestamp column.
      capturedAt: (typeof req.body?.capturedAt === 'string' && !Number.isNaN(Date.parse(req.body.capturedAt))) ? req.body.capturedAt : null,
      // Phase 5 (C2, PR-3) — client-supplied EXIF geotag; the repository decides whether to
      // actually persist it (only when the trip's photo_location_enabled toggle is on). Server
      // never parses EXIF itself.
      capturedLat: typeof req.body?.capturedLat === 'number' ? req.body.capturedLat : null,
      capturedLng: typeof req.body?.capturedLng === 'number' ? req.body.capturedLng : null,
      caption: req.body?.caption ?? null,
      tags: normalizeBlogTags(req.body?.tags),
      altText: req.body?.altText ?? null,
      idempotencyKey,
      galleryItemId: req.body?.galleryItemId ? String(req.body.galleryItemId) : null,
      ...chosen,
    });
    res.status(201).json(result);
  } catch (err) {
    const message = String((err as any)?.message ?? 'Unable to initialize upload');
    if (message === 'QUOTA_EXCEEDED') { res.status(413).json({ error: message, code: message }); return; }
    if (message === 'VOICE_STORAGE_UNAVAILABLE') { res.status(503).json({ error: isLocalEnv() ? 'Voice-note storage is unavailable on this dev server: it cannot sign upload URLs. Run scripts/setup-local-blog-media.ps1, then restart the server.' : 'Voice-note storage is unavailable. Please try again later.' }); return; }
    errorResponse(res, err);
  }
});

router.post('/:tripId/blog/media/:assetId/complete', async (req, res) => {
  try {
    await reserveApiUsageOrThrow({ provider: 'GCS', caller: 'BLOG_OBJECT_FINALIZE' });
    if (req.body?.videoProbe) validateVideoEnvelope(req.body.videoProbe);
    const userId = userIdOf(req);
    const media = blogMediaRepository();
    const pending = await media.getAssetForProcessing(req.params.assetId);
    if (!pending || pending.uploaderUserId !== userId || pending.tripId !== req.params.tripId ||
        !['ready', 'uploading', 'quarantined'].includes(pending.state) || !(await ensureUserInTrip(req.params.tripId, userId))) {
      res.status(404).json({ error: 'Media upload not found' });
      return;
    }
    const recovering = req.body?.recover === true;
    const ready = pending.state === 'ready';
    const reallyUploaded = !ready && pending.objectKey ? await objectExists(pending.objectKey) : false;
    if (!ready && recovering && !reallyUploaded) {
      res.status(409).json({ error: 'The original file could not be found in storage. Retry, or remove this upload and add the file again.', code: 'UPLOAD_SOURCE_MISSING' });
      return;
    }
    if (!ready && pending.mediaKind === 'audio' && !reallyUploaded) {
      res.status(503).json({ error: 'Voice-note audio is missing from storage. Please upload it again.' });
      return;
    }
    // A real object landed in the bucket (the client PUT to the signed URL from upload-init): run
    // the actual normalization/thumbnail pipeline and trust the real processed byte count instead
    // of whatever the client claims. Otherwise (no GCS configured, so upload-init fell back to the
    // simulated path) keep the old client-trusted behavior — there's no real file to process.
    const bytes = ready || recovering ? pending.physicalBytes : Number(req.body?.physicalBytes);
    const asset = reallyUploaded && pending.mediaKind !== 'audio'
      ? await processMediaUpload(userId, pending.id)
      : await media.completeUpload(userId, pending.id, bytes, req.body?.checksum);
    if (asset.mediaKind === 'photo' && asset.dayDate) {
      await blogRepository().setDayCoverIfUnset(userId, asset.tripId, asset.dayDate, asset.id).catch((err) => {
        // The media is already committed at this point. Do not turn a cover-selection failure into
        // a failed upload response that encourages the client to retry an already-finalized asset.
        logError(`[blog] unable to automatically set first photo as cover assetId=${asset.id}`, err);
      });
    }
    const [withUrls] = await attachMediaUrls([asset]);
    res.status(200).json(withUrls);
  } catch (err) {
    const message = String((err as any)?.message ?? 'Unable to finalize upload');
    if (message === 'QUOTA_EXCEEDED') { res.status(413).json({ error: message, code: message }); return; }
    errorResponse(res, err);
  }
});

router.patch('/:tripId/blog/media/:assetId/metadata', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_alt_text'))) {
      res.status(404).json({ error: 'Media descriptions are not enabled' });
      return;
    }
    const caption = req.body?.caption === undefined ? undefined : req.body.caption === null ? null : String(req.body.caption).trim();
    const altText = req.body?.altText === undefined ? undefined : req.body.altText === null ? null : String(req.body.altText).trim();
    const tags = req.body?.tags === undefined ? undefined : normalizeBlogTags(req.body.tags);
    const isDecorative = req.body?.isDecorative === undefined ? undefined : req.body.isDecorative;
    if (caption !== undefined && caption !== null && caption.length > 500) return res.status(400).json({ error: 'Caption must be 500 characters or fewer' });
    if (altText !== undefined && altText !== null && altText.length > 1000) return res.status(400).json({ error: 'Alt text must be 1000 characters or fewer' });
    if (isDecorative !== undefined && typeof isDecorative !== 'boolean') return res.status(400).json({ error: 'isDecorative must be a boolean' });
    if (isDecorative === true && altText) return res.status(400).json({ error: 'Decorative photos cannot also have alt text' });
    if (caption === undefined && altText === undefined && isDecorative === undefined && tags === undefined) return res.status(400).json({ error: 'At least one media field is required' });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', requireConfiguredLimit: true });
    const updated = await blogMediaRepository().updateMediaMetadata(userIdOf(req), req.params.tripId, req.params.assetId, { caption, tags, altText: isDecorative === true ? null : altText, isDecorative });
    if (!updated) return res.status(404).json({ error: 'Photo not found' });
    res.json(updated);
  } catch (err) {
    errorResponse(res, err);
  }
});

router.post('/:tripId/blog/media/:assetId/suggest-caption', async (req, res) => {
  try {
    await assertCanUseFeature(userIdOf(req), 'trip_blog_caption_ai', (req as any).user.role);
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_CAPTION_REQUEST', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', requireConfiguredLimit: true });
    const suggestion = await suggestBlogMediaCaption({ userId: userIdOf(req), role: (req as any).user.role, tripId: req.params.tripId, assetId: req.params.assetId });
    res.json(suggestion);
  } catch (err) {
    const message = String((err as any)?.message ?? 'Unable to suggest a caption');
    if (/premium|daily|monthly|limit reached/i.test(message)) return res.status(402).json({ error: message, code: 'CAPTION_QUOTA_OR_TIER' });
    if (/not found/i.test(message)) return res.status(404).json({ error: message });
    errorResponse(res, err);
  }
});

router.post([
  '/:tripId/blog/media/:assetId/transcribe-caption',
  '/:tripId/blog/media/:assetId/transcribe',
  '/:tripId/blog/transcribe',
], voiceCaptionUpload.single('audio'), async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_audio_transcription'))) {
      res.status(404).json({ error: 'Voice captions are not enabled' });
      return;
    }
    await assertCanUseFeature(userIdOf(req), 'trip_blog_audio_transcription', (req as any).user.role);
    const file = (req as any).file as Express.Multer.File | undefined;
    if (!file) { res.status(400).json({ error: 'An audio recording is required' }); return; }
    const mimeType = String(file.mimetype).toLowerCase();
    if (!ALLOWED_VOICE_CAPTION_MIME_TYPES.has(mimeType) || !looksLikeAudio(file.buffer, mimeType)) {
      res.status(400).json({ error: 'Unsupported audio format' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_VOICE_CAPTION_REQUEST', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', requireConfiguredLimit: true });
    const result = await transcribeBlogRecording({
      userId: userIdOf(req),
      role: (req as any).user.role,
      tripId: req.params.tripId,
      assetId: req.params.assetId,
      saveVoiceTranscript: Boolean(req.params.assetId) && req.path.endsWith('/transcribe'),
      audio: file.buffer,
      mimeType,
    });
    res.json(result);
  } catch (err) {
    const message = String((err as any)?.message ?? 'Unable to transcribe the recording');
    if (/premium|daily|monthly|limit reached/i.test(message)) return res.status(402).json({ error: message, code: 'VOICE_CAPTION_QUOTA_OR_TIER' });
    if (/not found/i.test(message)) return res.status(404).json({ error: message });
    if (message === 'No speech was detected in the recording') return res.status(422).json({ error: message });
    errorResponse(res, err);
  }
});


router.get('/:tripId/blog/media', async (req, res) => {
  try {
    const [media, listsEnabled] = await Promise.all([blogMediaRepository().listMedia(userIdOf(req), req.params.tripId), isAudienceListsEnabled()]);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ media: await attachMediaUrls(media.map((asset) => presentItem(asset, userIdOf(req), listsEnabled))) });
  } catch (err) { errorResponse(res, err); }
});

const photoSelection = z.object({
  sourceDate: z.string().date(),
  photos: z.array(z.object({ id: z.string().regex(UUID), itemId: z.string().regex(UUID) })).min(1).max(MAX_BLOG_PHOTO_SELECTION),
});
const organizePhotosBody = z.discriminatedUnion('action', [
  photoSelection.extend({ action: z.literal('delete') }),
  photoSelection.extend({
    action: z.literal('move'), date: z.string().date(), destination: z.enum(['day', 'new_mosaic', 'mosaic']),
    mosaicId: z.string().regex(UUID).optional(),
  }),
]).refine((value) => new Set(value.photos.map(({ id }) => id)).size === value.photos.length &&
  (value.action === 'delete' || (value.destination === 'mosaic') === Boolean(value.mosaicId)));

router.post('/:tripId/blog/media/organize', async (req, res) => {
  try {
    const parsed = organizePhotosBody.safeParse(req.body);
    if (!parsed.success || !UUID.test(req.params.tripId)) {
      res.status(400).json({ error: 'Choose valid photos and a destination.' });
      return;
    }
    const batch = parsed.data, tripId = req.params.tripId, userId = userIdOf(req);
    await assertCanUseFeature(userId, 'trip_blog', (req as any).user.role);
    if (!(await ensureUserInTrip(tripId, userId))) throw new PhotoBatchError('Not authorized to edit this trip.', 403);
    if (batch.action === 'move') {
      await assertCanPost(userId);
      if (batch.destination !== 'day' && !(await isFeatureEnabled('trip_blog_galleries'))) throw new PhotoBatchError('Mosaics are not enabled.', 404);
      if (batch.date !== batch.sourceDate) {
        const trip = await getTripById(tripId);
        const start = blogDateOnly(trip?.startDate), end = blogDateOnly(trip?.endDate);
        if (!start || !end || batch.date < start || batch.date > end) throw new PhotoBatchError('Choose a day within this trip’s dates.');
      }
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({
      provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: batch.photos.length * 4 + 2, requireConfiguredLimit: true,
    });
    await blogMediaRepository().organizeBlogPhotos(userId, tripId, batch);
    res.status(204).end();
  } catch (err) {
    if (err instanceof PhotoBatchError) { res.status(err.status).json({ error: err.message }); return; }
    errorResponse(res, err);
  }
});

router.put('/:tripId/blog/media/:assetId/gallery', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog')) || !(await isFeatureEnabled('trip_blog_galleries'))) {
      res.status(404).json({ error: 'Galleries are not enabled' });
      return;
    }
    const userId = userIdOf(req), galleryId = String(req.body?.galleryItemId ?? '');
    await assertCanPost(userId);
    if (!UUID.test(galleryId) || !UUID.test(req.params.assetId)) return void res.status(400).json({ error: 'A valid galleryItemId is required' });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_WRITE_UNIT', units: 3, requireConfiguredLimit: true });
    const result = await blogMediaRepository().moveMediaToGallery(userId, req.params.tripId, req.params.assetId, galleryId);
    if (result !== 'moved') return void res.status(MOVE_ERRORS[result][0]).json({ error: MOVE_ERRORS[result][1], code: result.toUpperCase() });
    res.status(204).end();
  } catch (err) {
    errorResponse(res, err);
  }
});

router.delete('/:tripId/blog/media/:assetId', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_galleries'))) {
      res.status(404).json({ error: 'Galleries are not enabled' });
      return;
    }
    const result = await blogMediaRepository().deleteMediaAsset(userIdOf(req), req.params.assetId);
    if (!result.deleted) {
      res.status(404).json({ error: 'Media asset not found' });
      return;
    }
    res.status(204).end();
  } catch (err) {
    errorResponse(res, err);
  }
});

router.post('/:tripId/blog/items/:itemId/highlight', async (req, res) => {
  try {
    await blogMediaRepository().setHighlight(userIdOf(req), req.params.itemId, req.body?.highlighted !== false);
    res.status(204).end();
  } catch (err) { errorResponse(res, err); }
});

// Multer's file-size/count errors surface through Express's error-handling middleware, not the
// route handler's own try/catch (they're thrown by voiceCaptionUpload.single(...) before the
// handler above even runs) — mirrors the same pattern in expenseRoutes.ts.
router.use((err: any, _req: any, res: any, next: any) => {
  if (err instanceof multer.MulterError) {
    res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Recording is too large' : err.message });
    return;
  }
  next(err);
});


router.put('/:tripId/blog/main-picture', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) { res.status(404).json({ error: 'Trip blog is not enabled' }); return; }
    if (!(await ensureUserInTrip(req.params.tripId, userIdOf(req)))) { res.status(403).json({ error: 'Not authorized to edit this trip' }); return; }
    const input = z.object({ assetId: z.string().uuid().nullable() }).strict().safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: 'Choose a photo or the itinerary picture.' }); return; }
    if (input.data.assetId) {
      const media = await blogMediaRepository().listMedia(userIdOf(req), req.params.tripId);
      if (!media.some(asset => asset.id === input.data.assetId && asset.state === 'ready' && asset.mediaKind === 'photo')) { res.status(400).json({ error: 'Choose a ready photo from this trip.' }); return; }
    }
    await blogRepository().setMainPicture(userIdOf(req), req.params.tripId, input.data.assetId);
    res.status(204).end();
  } catch (error) { errorResponse(res, error); }
});

router.post('/:tripId/blog/photo-updates', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) { res.status(404).json({ error: 'Trip blog is not enabled' }); return; }
    const input = z.object({ assetIds: z.array(z.string().uuid()).min(1).max(100) }).strict().safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: 'Choose up to 100 newly uploaded photos.' }); return; }
    res.json(await notifyBlogPhotoFollowers(userIdOf(req), req.params.tripId, input.data.assetIds));
  } catch (error) { errorResponse(res, error); }
});


router.get('/:tripId/blog/photo-suggestions', async (req,res) => {
  res.setHeader('Cache-Control','private, no-store');
  try {
    await requirePhotoAssistant(userIdOf(req),req.params.tripId);
    const suggestions = await listPhotoSuggestions(userIdOf(req),req.params.tripId);
    res.json({ suggestions });
  } catch (error) { errorResponse(res,error); }
});
const reviewSchema = z.discriminatedUnion('action',[
  z.object({action:z.literal('apply'), edits:photoEdits}).strict(),
  z.object({action:z.literal('discard')}).strict(),
]);
router.post('/:tripId/blog/photo-suggestions/:id', async (req,res) => {
  res.setHeader('Cache-Control','private, no-store');
  try {
    const userId = userIdOf(req);
    await requirePhotoAssistant(userId,req.params.tripId);
    const input = reviewSchema.safeParse(req.body);
    if (!input.success) return void res.status(400).json({error:'Choose Apply or Discard and check the caption and tags.'});
    if (input.data.action==='apply') await assertCanPost(userId);
    await reviewPhotoSuggestion(userId,req.params.tripId,req.params.id,input.data.action==='apply' ? input.data.edits : null);
    res.status(204).end();
  } catch (error) { errorResponse(res,error); }
});

export default router;
