import { orderBlogDayItems, publicDayOrder } from '../blog/dayOrder';
import { isUntouchedFragment } from '../blog/generatedFragment';
import { dayExcerpt } from '../blog/legacySummary';
import { projectJournalDetails } from '../services/blogJournalService';
import { isSaveToTripEnabled } from '../services/savedPlaceService';
import { placeNameOf } from '../blog/placeName';
import { attachPublicBlogMainPicture } from '../services/blogMainPictureService';
import { evaluateBlogVisibility } from '../services/blogVisibilityService';
import { readBlogMaps } from '../services/blogMapService';
import { Router } from 'express';
import { queryBlog } from '../db.postgres';
import { getCurrentDbProvider } from '../db';
import { getPublicBlogFirebase, loadPublicBlogDocumentFirebase, resolvePublicTripIdFirebase, resolveBlogAliasTripIdFirebase } from '../blog/firebasePublicationRepository';
import { isFeatureEnabled } from '../services/entitlementService';
import { HttpRateLimitExceededError, reserveHttpRateLimitOrThrow } from '../services/httpRateLimitService';
import { getApiCacheSetting } from '../config/apiLimits';
import { blogEngagementRepository } from '../blog/engagementRepository';
import { BlogComment, BlogEngagementTargetKind, BLOG_REACTION_EMOJIS, BlogReactionEmoji } from '../blog/engagementTypes';
import { clearPublicReaction, getPublicVisitorReactions, setPublicReaction } from '../blog/publicReactionRepository';
import { createBlogReadUrl, blogRenditionKey } from '../services/blogStorageClient';
import { verifyCurrentToken } from '../auth';
import { isFollowerCommentingEnabled, resolveActorMembership } from '../services/blogEngagementService';
import { listPublicTravelers } from '../services/blogFollowService';
import { optionalViewerId } from './blogFollowRoutes';

const router = Router();
router.use('/:username/:tripSlug', async (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const tripId = getCurrentDbProvider() === 'firebase'
      ? await resolveBlogAliasTripIdFirebase(req.params.username, req.params.tripSlug)
      : (await queryBlog<{ trip_id: string }>('SELECT trip_id FROM blog_public_aliases WHERE username_slug=$1 AND trip_slug=$2 AND (redirect_until IS NULL OR redirect_until > NOW()::timestamp) ORDER BY canonical DESC LIMIT 1', [req.params.username.toLowerCase(), req.params.tripSlug.toLowerCase()])).rows[0]?.trip_id;
    if (!tripId || !(await evaluateBlogVisibility(String(tripId))).isPublic) return void res.status(404).json({ error: 'Public blog not found' });
    next();
  } catch { res.status(503).json({ error: 'Public blog temporarily unavailable' }); }
});


// Public-reader page media — mirrors attachMediaUrls in blogRoutes.ts exactly (same rendition
// naming, same signing), but only ever called on items whose audience is already 'public' (both
// query branches below filter to that before this runs), and strips uploaderUserId from the
// output afterward — the public page has no business exposing who a photo's uploader is, only
// where to fetch it from.
const attachPublicMediaUrls = async (days: Array<{ items: any[] }>): Promise<void> => {
  // Gallery posts carry their photos in `assets`; those are signed the same way as single media posts.
  const mediaOf = (day: { items: any[] }) => day.items.flatMap((item: any) => (item.kindKey === 'core.gallery' ? item.assets ?? [] : [item]));
  await Promise.all(days.flatMap((day) => mediaOf(day).map(async (item: any) => {
    if (!item.mediaKind || !item.uploaderUserId) return;
    const assetId = item.assetId;
    if (item.mediaKind === 'audio') {
      item.primaryUrl = await createBlogReadUrl(`trip-blog/${item.uploaderUserId}/${assetId}/source`);
    } else if (item.mediaKind === 'video') {
      item.primaryUrl = await createBlogReadUrl(blogRenditionKey(item.uploaderUserId, assetId, 'primary.mp4'));
    } else {
      const [primaryUrl, thumbnailUrl] = await Promise.all([
        createBlogReadUrl(blogRenditionKey(item.uploaderUserId, assetId, 'primary.jpg')),
        createBlogReadUrl(blogRenditionKey(item.uploaderUserId, assetId, 'thumb.jpg')),
      ]);
      item.primaryUrl = primaryUrl;
      item.thumbnailUrl = thumbnailUrl;
    }
    delete item.uploaderUserId;
    delete item.objectKey;
  })));
  // A legacy audio row may say ready even though no object was ever uploaded or
  // a read URL cannot be signed. It must not become a public post.
  for (const day of days) {
    day.items = day.items.filter((item: any) => item.mediaKind !== 'audio' || Boolean(item.primaryUrl));
    for (const item of day.items) if (item.kindKey === 'core.gallery') item.assets = (item.assets ?? []).filter((asset: any) => asset.mediaKind !== 'audio' || Boolean(asset.primaryUrl));
  }
};

// Phase 4 of docs/trip-blog-social-implementation-plan.md, architecture §5.1/§14.7 — a route
// entirely separate from GET /:username/:tripSlug above, on its own cache key, flag and rate
// limit (NFR-6, threat S9). Never appended to the public blog document: engagement changes
// (a new reaction, a new comment) must not bust the CDN cache holding the day's prose and media.
//
// Public-only projection: counters are summed for audience='public' rows alone (never
// travelers/followers), and comments are stripped down to id/body/timestamps/replyCount/authorRole
// — no author id, name, email or any other identity, per architecture §5.1's explicit list.
const sanitizePublicComment = (comment: BlogComment) => ({
  id: comment.id,
  body: comment.deletedAt ? null : comment.body,
  authorRole: comment.authorRole,
  parentCommentId: comment.parentCommentId,
  replyCount: comment.replyCount,
  createdAt: comment.createdAt,
  editedAt: comment.editedAt,
  deletedAt: comment.deletedAt,
});

const clientIp = (req: any): string => String(req.ip || req.socket?.remoteAddress || 'unknown');

const publicPostTargets = async (tripId: string, username: string, tripSlug: string): Promise<Array<{ targetKind: 'item' | 'asset'; targetId: string }>> => {
  if (getCurrentDbProvider() === 'firebase') {
    const blog = await getPublicBlogFirebase(username, tripSlug);
    return (blog?.days ?? []).flatMap((day: any) => day.items ?? []).flatMap((item: any) =>
      item.kindKey === 'core.text' ? [{ targetKind: 'item' as const, targetId: String(item.id) }]
        : item.kindKey === 'core.gallery' ? [{ targetKind: 'item' as const, targetId: String(item.id) },
          ...(item.assets ?? []).map((asset: any) => ({ targetKind: 'asset' as const, targetId: String(asset.assetId) }))]
        : item.assetId && (item.mediaKind === 'photo' || item.mediaKind === 'video')
          ? [{ targetKind: 'asset' as const, targetId: String(item.assetId) }] : []);
  }
  const rows = await queryBlog<{ id: string; kind_key: string; asset_id: string | null }>(
    `SELECT i.id, i.kind_key, a.id AS asset_id FROM blog_items i
     LEFT JOIN blog_item_assets ia ON ia.item_id = i.id
     LEFT JOIN blog_media_assets a ON a.id = ia.asset_id AND a.state = 'ready' AND a.moderation_state <> 'blocked'
     WHERE i.trip_id = $1 AND i.deleted_at IS NULL AND i.audience = 'public'`, [tripId]
  );
  // A mosaic is one post and several photos: itself once, and each photo it still shows.
  const mosaics = new Set(rows.rows.filter((row) => row.kind_key === 'core.gallery' && row.asset_id).map((row) => String(row.id)));
  return [...mosaics].map((targetId): { targetKind: 'item' | 'asset'; targetId: string } => ({ targetKind: 'item', targetId })).concat(rows.rows.flatMap<{ targetKind: 'item' | 'asset'; targetId: string }>((row) => row.kind_key === 'core.text'
    ? [{ targetKind: 'item' as const, targetId: String(row.id) }]
    : row.asset_id && ['media.photo', 'media.video', 'core.gallery'].includes(row.kind_key)
      ? [{ targetKind: 'asset' as const, targetId: String(row.asset_id) }] : []));
};

const publicReactionRequest = async (req: any, res: any, clear: boolean, targetKind: BlogEngagementTargetKind): Promise<void> => {
  if (!(await isFeatureEnabled('trip_blog_social_layer')) || !(await isFeatureEnabled('trip_blog_reactions')) || !(await isFeatureEnabled('trip_blog_public_engagement'))) {
    res.status(404).json({ error: 'Public blog not found' });
    return;
  }
  const visitorId = String(req.body?.visitorId ?? req.get('X-Public-Visitor-Id') ?? '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(visitorId)) {
    res.status(400).json({ error: 'A browser session is required to react' });
    return;
  }
  const emoji = req.body?.emoji as BlogReactionEmoji;
  if (!clear && !BLOG_REACTION_EMOJIS.includes(emoji)) {
    res.status(400).json({ error: 'Invalid reaction' });
    return;
  }
  try {
    await reserveHttpRateLimitOrThrow({
      name: 'blog_public_reaction', identity: `ip:${clientIp(req)}`, limit: 30, windowMs: 60_000,
    });
    const username = String(req.params.username);
    const tripSlug = String(req.params.tripSlug);
    const dayDate = targetKind === 'day' ? String(req.params.dayDate) : null;
    const resolved = getCurrentDbProvider() === 'firebase'
      ? await resolvePublicTripIdFirebase(username, tripSlug)
      : await resolvePublicTripIdPostgres(username, tripSlug);
    const day = dayDate ? resolved?.days.find((candidate) => candidate.localDate === dayDate) : null;
    const targetId = targetKind === 'day' ? day?.id : String(req.params.targetId);
    if (!resolved || !targetId || (targetKind !== 'day' && !/^[0-9a-f-]{36}$/i.test(targetId))) {
      res.status(404).json({ error: 'Public blog not found' });
      return;
    }
    // The public page also renders days that have only a headline or legacy summary.
    const visible = targetKind === 'day'
      ? day?.hasPublicText || (getCurrentDbProvider() === 'firebase'
        ? Boolean((await getPublicBlogFirebase(username, tripSlug))?.days.find((candidate: any) => candidate.localDate === dayDate && candidate.items?.length))
        : Boolean((await queryBlog('SELECT id FROM blog_items WHERE blog_day_id = $1 AND audience = $2 AND deleted_at IS NULL LIMIT 1', [targetId, 'public'])).rows[0]))
      : (await publicPostTargets(resolved.tripId, username, tripSlug)).some((target) => target.targetKind === targetKind && target.targetId === targetId);
    if (!visible) {
      res.status(404).json({ error: 'Public blog not found' });
      return;
    }
    if (clear) await clearPublicReaction(resolved.tripId, targetKind, targetId, visitorId);
    else await setPublicReaction(resolved.tripId, targetKind, targetId, visitorId, emoji);
    const summaries = await blogEngagementRepository().getEngagementSummaries(null, [{ targetKind, targetId }], ['public']);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...(summaries[`${targetKind}:${targetId}`] ?? { reactionCounts: {}, reactionTotal: 0, commentCount: 0 }), userReaction: clear ? null : emoji });
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
      res.status(429).json({ error: error.message });
      return;
    }
    res.status(500).json({ error: 'Unable to save reaction' });
  }
};

router.put('/:username/:tripSlug/engagement/day/:dayDate/reaction', (req, res) => {
  void publicReactionRequest(req, res, false, 'day').catch(() => {
    if (!res.headersSent) res.status(500).json({ error: 'Unable to save reaction' });
  });
});
router.delete('/:username/:tripSlug/engagement/day/:dayDate/reaction', (req, res) => {
  void publicReactionRequest(req, res, true, 'day').catch(() => {
    if (!res.headersSent) res.status(500).json({ error: 'Unable to save reaction' });
  });
});
router.post('/:username/:tripSlug/engagement/day/:dayDate/reaction', (req, res) => {
  if (req.body?.action !== 'set' && req.body?.action !== 'clear') return res.status(400).json({ error: 'Invalid reaction action' });
  void publicReactionRequest(req, res, req.body.action === 'clear', 'day').catch(() => {
    if (!res.headersSent) res.status(500).json({ error: 'Unable to save reaction' });
  });
});
for (const kind of ['item', 'asset'] as const) {
  router.put(`/:username/:tripSlug/engagement/${kind}/:targetId/reaction`, (req, res) => {
    void publicReactionRequest(req, res, false, kind).catch(() => {
      if (!res.headersSent) res.status(500).json({ error: 'Unable to save reaction' });
    });
  });
  router.delete(`/:username/:tripSlug/engagement/${kind}/:targetId/reaction`, (req, res) => {
    void publicReactionRequest(req, res, true, kind).catch(() => {
      if (!res.headersSent) res.status(500).json({ error: 'Unable to save reaction' });
    });
  });
  router.post(`/:username/:tripSlug/engagement/${kind}/:targetId/reaction`, (req, res) => {
    if (req.body?.action !== 'set' && req.body?.action !== 'clear') return res.status(400).json({ error: 'Invalid reaction action' });
    void publicReactionRequest(req, res, req.body.action === 'clear', kind).catch(() => {
      if (!res.headersSent) res.status(500).json({ error: 'Unable to save reaction' });
    });
  });
}

router.get('/:username/:tripSlug/engagement', async (req, res) => {
  if (!(await isFeatureEnabled('trip_blog_social_layer')) || !(await isFeatureEnabled('trip_blog_public_engagement'))) {
    return res.status(404).json({ error: 'Public blog not found' });
  }
  try {
    await reserveHttpRateLimitOrThrow({
      name: 'blog_public_engagement',
      identity: `ip:${clientIp(req)}`,
      limit: Number(getApiCacheSetting('tripBlog', 'publicEngagementReadsPerMinutePerIp') ?? 60),
      windowMs: 60_000,
    });
  } catch (err) {
    if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      return res.status(429).json({ error: err.message });
    }
    throw err;
  }

  const username = String(req.params.username);
  const tripSlug = String(req.params.tripSlug);
  const dayDate = req.query.dayDate != null ? String(req.query.dayDate) : null;
  const cursor = req.query.cursor != null ? String(req.query.cursor) : undefined;
  const limit = req.query.limit != null ? Number(req.query.limit) : undefined;

  const resolved = getCurrentDbProvider() === 'firebase'
    ? await resolvePublicTripIdFirebase(username, tripSlug)
    : await resolvePublicTripIdPostgres(username, tripSlug);
  if (!resolved) return res.status(404).json({ error: 'Public blog not found' });

  const visitorId = String(req.get('X-Public-Visitor-Id') ?? '');
  const hasVisitor = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(visitorId);
  res.setHeader('Cache-Control', 'private, no-store');

  if (!dayDate) {
    const postTargets = await publicPostTargets(resolved.tripId, username, tripSlug);
    const targets = [...resolved.days.map((day) => ({ targetKind: 'day' as const, targetId: day.id })), ...postTargets];
    const summaries = await blogEngagementRepository().getEngagementSummaries(null, targets, ['public']);
    const own = hasVisitor ? await getPublicVisitorReactions(resolved.tripId, targets, visitorId) : {};
    const zero = { reactionCounts: {}, reactionTotal: 0, commentCount: 0 };
    return res.json({
      reactionsEnabled: await isFeatureEnabled('trip_blog_reactions'),
      days: resolved.days.map((day) => {
        const s = summaries[`day:${day.id}`] ?? zero;
        return { localDate: day.localDate, reactionCounts: s.reactionCounts, reactionTotal: s.reactionTotal, commentCount: s.commentCount, ...(hasVisitor ? { userReaction: own[`day:${day.id}`] ?? null } : {}) };
      }),
      posts: postTargets.map((target) => {
        const s = summaries[`${target.targetKind}:${target.targetId}`] ?? zero;
        return { targetKind: target.targetKind, targetId: target.targetId, reactionCounts: s.reactionCounts, reactionTotal: s.reactionTotal, ...(hasVisitor ? { userReaction: own[`${target.targetKind}:${target.targetId}`] ?? null } : {}) };
      }),
    });
  }

  const day = resolved.days.find((d) => d.localDate === dayDate);
  if (!day) return res.status(404).json({ error: 'Day not found' });
  const summaries = await blogEngagementRepository().getEngagementSummaries(null, [{ targetKind: 'day', targetId: day.id }], ['public']);
  const zero = { reactionCounts: {}, reactionTotal: 0, commentCount: 0 };
  const summary = summaries[`day:${day.id}`] ?? zero;
  const comments = await blogEngagementRepository().listTopLevelCommentsForDay(resolved.tripId, day.id, ['public'], { cursor, limit });
  res.json({
    localDate: day.localDate,
    reactionCounts: summary.reactionCounts,
    reactionTotal: summary.reactionTotal,
    commentCount: summary.commentCount,
    comments: comments.map(sanitizePublicComment),
  });
});

const resolvePublicTripIdPostgres = async (
  username: string,
  tripSlug: string
): Promise<{ tripId: string; days: Array<{ id: string; localDate: string; hasPublicText: boolean }> } | null> => {
  const alias = await queryBlog<{ trip_id: string }>(
    `SELECT a.trip_id FROM blog_public_aliases a
     WHERE a.username_slug = $1 AND a.trip_slug = $2 AND (a.redirect_until IS NULL OR a.redirect_until > NOW()::timestamp)
     ORDER BY a.canonical DESC LIMIT 1`,
    [username.toLowerCase(), tripSlug.toLowerCase()]
  );
  if (!alias.rows[0]) return null;
  const tripId = String(alias.rows[0].trip_id);
  const days = await queryBlog<{ id: string; local_date: string; has_public_text: boolean }>(
    `SELECT id, local_date,
       (COALESCE(headline, '') <> '' OR (summary_converted_at IS NULL AND COALESCE(summary, '') <> '')) AS has_public_text
     FROM blog_days WHERE trip_id = $1 ORDER BY local_date ASC`,
    [tripId]
  );
  return { tripId, days: days.rows.map((d) => ({
    id: String(d.id), localDate: new Date(d.local_date).toISOString().slice(0, 10), hasPublicText: d.has_public_text,
  })) };
};

// Who is looking, for the public page to offer comments to signed-in followers and moderation to
// travelers. Separate from the cached document and never cached itself. Anyone who is not a
// traveler or follower of this trip gets nothing but the fact that they are not one: the trip id and
// day ids are only handed to people who already have access to the trip.
router.get('/:username/:tripSlug/viewer', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const anonymous = { signedIn: false, role: null };
  const header = req.headers.authorization;
  if (!header) return res.json(anonymous);
  let userId: string;
  try {
    userId = String((await verifyCurrentToken(String(header).split(' ')[1] ?? '')).userId);
  } catch {
    return res.json(anonymous);
  }
  try {
    const resolved = getCurrentDbProvider() === 'firebase'
      ? await resolvePublicTripIdFirebase(String(req.params.username), String(req.params.tripSlug))
      : await resolvePublicTripIdPostgres(String(req.params.username), String(req.params.tripSlug));
    if (!resolved) return res.status(404).json({ error: 'Public blog not found' });
    const saving = (await isSaveToTripEnabled()) ? { canSavePlaces: true } : {};
    let role: 'traveler' | 'follower';
    try {
      role = await resolveActorMembership(resolved.tripId, userId);
    } catch {
      return res.json({ signedIn: true, role: null, ...saving });
    }
    const commentsOn = (await isFeatureEnabled('trip_blog_social_layer')) && (await isFeatureEnabled('trip_blog_comments'));
    const canComment = commentsOn && (role === 'traveler' || (await isFollowerCommentingEnabled(resolved.tripId)));
    return res.json({
      signedIn: true,
      ...saving,
      role,
      tripId: resolved.tripId,
      canComment,
      canModerate: commentsOn && role === 'traveler',
      days: resolved.days.map((day) => ({ localDate: day.localDate, id: day.id })),
    });
  } catch {
    return res.json({ signedIn: true, role: null });
  }
});

// The travellers on a public trip blog, each with a Follow button (step 3 of
// docs/social-feed-and-stories-plan.md, decisions 1 and 2). Empty while blog_following is off.
// The router middleware above has already checked that this blog is public.
router.get('/:username/:tripSlug/travelers', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await reserveHttpRateLimitOrThrow({ name: 'blog_public_travelers', identity: `ip:${clientIp(req)}`, limit: 30, windowMs: 60_000 });
    const resolved = getCurrentDbProvider() === 'firebase'
      ? await resolvePublicTripIdFirebase(String(req.params.username), String(req.params.tripSlug))
      : await resolvePublicTripIdPostgres(String(req.params.username), String(req.params.tripSlug));
    if (!resolved) return res.status(404).json({ error: 'Public blog not found' });
    return res.json({ travelers: await listPublicTravelers(resolved.tripId, await optionalViewerId(req)) });
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) return res.status(429).json({ error: 'Please try again shortly' });
    return res.status(503).json({ error: 'Travelers are unavailable' });
  }
});

// Locations have a separate uncached response so withdrawing consent never leaves
// coordinates in the public document cache. Resolve publication again after reads.
router.get('/:username/:tripSlug/maps', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await reserveHttpRateLimitOrThrow({ name: 'blog_public_maps', identity: `ip:${clientIp(req)}`, limit: 15, windowMs: 60_000 });
    const resolve = () => getCurrentDbProvider() === 'firebase'
      ? resolvePublicTripIdFirebase(String(req.params.username), String(req.params.tripSlug))
      : resolvePublicTripIdPostgres(String(req.params.username), String(req.params.tripSlug));
    const blog = await resolve();
    if (!blog) return res.status(404).json({ error: 'Public blog not found' });
    const days = await readBlogMaps(blog.tripId, blog.days.map(d => d.localDate));
    const current = await resolve();
    if (!current || current.tripId !== blog.tripId) return res.status(404).json({ error: 'Public blog not found' });
    return res.json({ days });
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) return res.status(429).json({ error: 'Please try again shortly' });
    return res.status(503).json({ error: 'Maps are unavailable' });
  }
});

type PublicBlogMeta = { title: string | null; subtitle: string | null; introduction: string | null; contentRevision?: unknown; visibilityEpoch?: unknown };

// The public projection of a trip's blog (audience 'public' only). The public page calls it after
// resolving a published alias; the traveler-only preview calls it for a blog that may not be published.
const loadPostgresPublicDocument = async (tripId: string, meta: PublicBlogMeta): Promise<any> => {
  const days = await queryBlog<any>('SELECT id, local_date, headline, summary, summary_converted_at, manual_order, cover_asset_id FROM blog_days WHERE trip_id = $1 ORDER BY local_date ASC', [tripId]);
  const items = await queryBlog<any>(
    `SELECT i.id, i.blog_day_id, i.kind_key, i.schema_version, i.audience, i.sort_key, i.journal_details, i.tags, sl.detached, t.body, t.language_tag,
            a.id AS asset_id, a.media_kind_key, a.caption, a.alt_text, a.object_key, a.uploader_user_id, a.captured_at, COALESCE(a.created_at,i.created_at) AS created_at,
            p.payload ->> 'caption' AS gallery_caption,
            i.origin_source_type, sl.source_type, sl.source_snapshot ->> 'activity' AS place_name, sl.source_snapshot ->> 'kind' AS place_kind
     FROM blog_items i
     LEFT JOIN blog_text_contents t ON t.item_id = i.id
     LEFT JOIN blog_item_payloads p ON p.item_id = i.id
     LEFT JOIN blog_item_source_links sl ON sl.item_id = i.id
     LEFT JOIN blog_item_assets ia ON ia.item_id = i.id
     LEFT JOIN blog_media_assets a ON a.id = ia.asset_id AND a.state = 'ready' AND a.moderation_state <> 'blocked'
     WHERE i.trip_id = $1 AND i.deleted_at IS NULL AND i.audience = 'public'
     ORDER BY i.sort_key, ia.position`,
    [tripId]
  );
  const simplified = await isFeatureEnabled('trip_blog_day_editor');
  const byDay = new Map<string, any[]>();
  const galleries = new Map<string, any>();
  for (const item of items.rows) {
    if (simplified && isUntouchedFragment({ sourceType: item.source_type, sourceDetached: item.detached, audience: item.audience, tags: item.tags, journalDetails: item.journal_details })) continue;
    const list = byDay.get(String(item.blog_day_id)) ?? [];
    const base = { id: item.id, createdAt: item.created_at, kindKey: item.kind_key, schemaVersion: item.schema_version, audience: item.audience, sortKey: item.sort_key };
    const asset = item.asset_id ? { id: item.asset_id, assetId: item.asset_id, capturedAt: item.captured_at, createdAt: item.created_at, mediaKind: item.media_kind_key, caption: item.caption, altText: item.alt_text, objectKey: item.object_key, uploaderUserId: item.uploader_user_id } : null;
    if (item.kind_key === 'core.text') {
      list.push({ ...base, ...(item.journal_details ? { journalDetails: item.journal_details } : {}), ...(['ai_draft', 'place_rating'].includes(item.origin_source_type) ? { sourceType: item.origin_source_type } : {}), body: item.body ?? '', languageTag: item.language_tag ?? null,
        placeName: item.place_kind === 'place' ? placeNameOf({ sourceType: item.source_type, placeName: item.place_name, body: item.body }) : null });
    } else if (item.kind_key === 'core.gallery') {
      // A gallery is one post holding several photos, one row per photo here.
      let gallery = galleries.get(String(item.id));
      if (!gallery) {
        gallery = { ...base, caption: item.gallery_caption ?? null, assets: [] };
        galleries.set(String(item.id), gallery);
        list.push(gallery);
      }
      if (asset) gallery.assets.push(asset);
    } else if (item.kind_key.startsWith('media.') && asset) {
      list.push({ ...base, ...asset });
    }
    byDay.set(String(item.blog_day_id), list);
  }
  for (const [day, list] of byDay) byDay.set(day, list.filter((entry) => entry.kindKey !== 'core.gallery' || entry.assets.length > 0));
  const responseDays = days.rows.map((d) => {
    const entries = byDay.get(String(d.id)) ?? [];
    const items = publicDayOrder(simplified ? orderBlogDayItems(entries, Boolean(d.manual_order)) : entries);
    return { localDate: new Date(d.local_date).toISOString().slice(0, 10), headline: d.headline,
      simplified, summary: d.summary_converted_at ? null : d.summary, excerpt: dayExcerpt(items, d.headline),
      coverAssetId: items.some(item => item.assetId === d.cover_asset_id || item.assets?.some((asset: any) => asset.assetId === d.cover_asset_id))
        ? d.cover_asset_id : null, items };
  });
  await projectJournalDetails(tripId, responseDays.flatMap(day => day.items));
  const tripPhotos = publicDayOrder((byDay.get('null') ?? []).filter((item) => item.mediaKind === 'photo').reverse());
  await attachPublicMediaUrls([...responseDays, { items: tripPhotos }]);
  return attachPublicBlogMainPicture(tripId, { tripPhotos, title: meta.title, subtitle: meta.subtitle, introduction: meta.introduction, contentRevision: Number(meta.contentRevision ?? 0), visibilityEpoch: Number(meta.visibilityEpoch ?? 0), days: responseDays });
};

/** The document the public would see, for a traveler previewing before (or after) publication. */
export const loadPublicBlogDocument = async (tripId: string): Promise<any | null> => {
  if (getCurrentDbProvider() === 'firebase') {
    const blog = await loadPublicBlogDocumentFirebase(tripId);
    if (!blog) return null;
    await attachPublicMediaUrls([...blog.days, { items: blog.tripPhotos ?? [] }]);
    return attachPublicBlogMainPicture(tripId, blog);
  }
  const [blog, trip] = await Promise.all([
    queryBlog<any>('SELECT title, subtitle, introduction, content_revision, visibility_epoch FROM trip_blogs WHERE trip_id = $1 LIMIT 1', [tripId]),
    queryBlog<{ name: string | null }>('SELECT name FROM trips WHERE id = $1', [tripId]),
  ]);
  if (!blog.rows[0] && !trip.rows[0]) return null;
  const row = blog.rows[0];
  return loadPostgresPublicDocument(tripId, { title: row?.title ?? trip.rows[0]?.name ?? 'Trip Blog', subtitle: row?.subtitle ?? null, introduction: row?.introduction ?? null, contentRevision: row?.content_revision, visibilityEpoch: row?.visibility_epoch });
};

router.get('/:username/:tripSlug', async (req, res) => {
  // The public-reader page (unlike everything else in this router) is a full document fetch, not
  // a lightweight counts poll — same rate-limit pattern as the engagement route above, own budget.
  try {
    await reserveHttpRateLimitOrThrow({
      name: 'blog_public_document',
      identity: `ip:${clientIp(req)}`,
      limit: Number(getApiCacheSetting('tripBlog', 'publicDocumentReadsPerMinutePerIp') ?? 30),
      windowMs: 60_000,
    });
  } catch (err) {
    if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      return res.status(429).json({ error: err.message });
    }
    throw err;
  }

  if (getCurrentDbProvider() === 'firebase') {
    const blog = await getPublicBlogFirebase(String(req.params.username), String(req.params.tripSlug));
    if (!blog) return res.status(404).json({ error: 'Public blog not found' });
    await attachPublicMediaUrls([...blog.days, { items: blog.tripPhotos ?? [] }]);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Robots-Tag', blog.indexingEnabled ? 'index,follow' : 'noindex');
    const resolved = await resolvePublicTripIdFirebase(String(req.params.username), String(req.params.tripSlug));
    if (!resolved) return res.status(404).json({ error: 'Public blog not found' });
    return res.json(await attachPublicBlogMainPicture(resolved.tripId, blog));
  }
  const alias = await queryBlog<any>(`SELECT a.trip_id, a.username_slug, a.trip_slug, b.title, b.subtitle, b.introduction, b.content_revision, b.visibility_epoch, b.indexing_enabled FROM blog_public_aliases a JOIN trip_blogs b ON b.trip_id = a.trip_id WHERE a.username_slug = $1 AND a.trip_slug = $2 AND (a.redirect_until IS NULL OR a.redirect_until > NOW()::timestamp) ORDER BY a.canonical DESC LIMIT 1`, [String(req.params.username).toLowerCase(), String(req.params.tripSlug).toLowerCase()]);
  if (!alias.rows[0]) return res.status(404).json({ error: 'Public blog not found' });
  const row = alias.rows[0];
  const document = await loadPostgresPublicDocument(row.trip_id, { title: row.title, subtitle: row.subtitle, introduction: row.introduction, contentRevision: row.content_revision, visibilityEpoch: row.visibility_epoch });
  res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Robots-Tag', row.indexing_enabled ? 'index,follow' : 'noindex');
  res.json(document);
});
export default router;
