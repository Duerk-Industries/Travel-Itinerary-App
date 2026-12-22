import { emitToAuthorizedTripRoom } from '../socket/tripRoomAccess';
import { ensureUserInTrip, ensureUserFollowsTrip, getCurrentDbProvider } from '../db';
import { queryBlog } from '../db.postgres';
import { blogRepository } from '../blog/repository';
import {
  getBlogDayById,
  getBlogDayByDate,
  getBlogItemTarget,
  getBlogAssetTarget,
  getFollowerCommentsEnabled,
  getGroupMemberUserIdsForTrip,
} from '../blog/firebaseBlogDayData';
import { blogEngagementRepository } from '../blog/engagementRepository';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { checkSpam } from './blogModerationService';
import { notify } from './notificationService';
import { BlogAudience } from '../blog/types';
import { canViewItem, engagementAudiences, listIdsOf, presentComment, viewerWithMembership, type BlogViewer } from '../blog/viewerAccess';
import {
  BlogCommentAuthorRole,
  BlogComment,
  BlogEngagementSummary,
  BlogEngagementTargetKind,
  BlogReactionEmoji,
  ResolvedComment,
  ResolvedEngagementTarget,
} from '../blog/engagementTypes';
import { BlogEngagementUnauthorizedError, BlogTargetNotFoundError } from './blogEngagementErrors';
import { getIo } from '../socket';
import { logError } from '../logger';
import { isFeatureEnabled } from './entitlementService';
import { assertCanPost, displayNameForUserId, filterOutBlocked, getBlockedUserIds, isBlockedBetween } from './userBlockService';

export { BlogEngagementUnauthorizedError, BlogTargetNotFoundError };

export type EngagementMembership = 'traveler' | 'follower';

export const resolveActorMembership = async (tripId: string, userId: string): Promise<EngagementMembership> => {
  if (await ensureUserInTrip(tripId, userId)) return 'traveler';
  if (await ensureUserFollowsTrip(tripId, userId)) return 'follower';
  throw new BlogEngagementUnauthorizedError();
};

// itemAuthorUserId / audienceListIds: the blog item's own author and lists, which decide who sees it.
// For a photo, authorUserId is the uploader instead.
type TargetRow = { dayId: string; tripId: string; audience: BlogAudience | null; audienceListIds: string[]; ready: boolean; authorUserId: string | null; itemAuthorUserId: string | null };

const resolveDayTarget = async (tripId: string, dayId: string): Promise<TargetRow | null> => {
  if (getCurrentDbProvider() === 'firebase') {
    const row = await getBlogDayById(dayId);
    if (!row || row.tripId !== tripId) return null;
    return { dayId: row.id, tripId, audience: null, audienceListIds: [], ready: true, authorUserId: null, itemAuthorUserId: null };
  }
  const result = await queryBlog<{ id: string; trip_id: string }>('SELECT id, trip_id FROM blog_days WHERE id = $1', [dayId]);
  const row = result.rows[0];
  if (!row || String(row.trip_id) !== tripId) return null;
  return { dayId: String(row.id), tripId, audience: null, audienceListIds: [], ready: true, authorUserId: null, itemAuthorUserId: null };
};

const resolveItemTarget = async (tripId: string, itemId: string): Promise<TargetRow | null> => {
  if (getCurrentDbProvider() === 'firebase') {
    const row = await getBlogItemTarget(itemId);
    if (!row || row.tripId !== tripId) return null;
    return { dayId: row.blogDayId, tripId, audience: row.audience, audienceListIds: row.audienceListIds, ready: true, authorUserId: row.authorUserId, itemAuthorUserId: row.itemAuthorUserId };
  }
  const result = await queryBlog<{ id: string; trip_id: string; blog_day_id: string; audience: BlogAudience; audience_list_ids: unknown; author_user_id: string | null }>(
    'SELECT id, trip_id, blog_day_id, audience, audience_list_ids, author_user_id FROM blog_items WHERE id = $1 AND deleted_at IS NULL',
    [itemId]
  );
  const row = result.rows[0];
  if (!row || String(row.trip_id) !== tripId) return null;
  return { dayId: String(row.blog_day_id), tripId, audience: row.audience, audienceListIds: listIdsOf({ audienceListIds: row.audience_list_ids }), ready: true, authorUserId: row.author_user_id ? String(row.author_user_id) : null, itemAuthorUserId: row.author_user_id ? String(row.author_user_id) : null };
};

const resolveAssetTarget = async (tripId: string, assetId: string): Promise<TargetRow | null> => {
  if (getCurrentDbProvider() === 'firebase') {
    const row = await getBlogAssetTarget(assetId);
    if (!row || row.tripId !== tripId) return null;
    return { dayId: row.blogDayId, tripId, audience: row.audience, audienceListIds: row.audienceListIds, ready: true, authorUserId: row.authorUserId, itemAuthorUserId: row.itemAuthorUserId };
  }
  const result = await queryBlog<{ id: string; trip_id: string; blog_day_id: string; audience: BlogAudience; audience_list_ids: unknown; author_user_id: string | null; uploader_user_id: string | null }>(
    `SELECT a.id, a.trip_id, i.blog_day_id, i.audience, i.audience_list_ids, i.author_user_id, a.uploader_user_id
     FROM blog_media_assets a
     JOIN blog_item_assets ia ON ia.asset_id = a.id
     JOIN blog_items i ON i.id = ia.item_id AND i.deleted_at IS NULL
     WHERE a.id = $1 AND a.state = 'ready' AND (a.moderation_state IS NULL OR a.moderation_state <> 'blocked')`,
    [assetId]
  );
  const row = result.rows[0];
  if (!row || String(row.trip_id) !== tripId) return null;
  return { dayId: String(row.blog_day_id), tripId, audience: row.audience, audienceListIds: listIdsOf({ audienceListIds: row.audience_list_ids }), ready: true, authorUserId: row.uploader_user_id ? String(row.uploader_user_id) : null, itemAuthorUserId: row.author_user_id ? String(row.author_user_id) : null };
};

const loadTarget = (tripId: string, targetKind: BlogEngagementTargetKind, targetId: string): Promise<TargetRow | null> =>
  targetKind === 'day' ? resolveDayTarget(tripId, targetId)
    : targetKind === 'item' ? resolveItemTarget(tripId, targetId)
    : resolveAssetTarget(tripId, targetId);

const asItem = (row: TargetRow) => ({ audience: row.audience, audienceListIds: row.audienceListIds, authorUserId: row.itemAuthorUserId });
const NO_BLOCKS: ReadonlySet<string> = new Set();

// Blocks are checked by the callers that need them: someone can still take back a reaction to, or
// report, a post by a person they have since blocked.
const mayViewTarget = async (viewer: BlogViewer | (() => Promise<BlogViewer>), row: TargetRow): Promise<boolean> => {
  if (row.audience == null) return true;
  const loaded = typeof viewer === 'function' ? await viewer() : viewer;
  return canViewItem({ ...loaded, blockedIds: NO_BLOCKS }, asItem(row));
};

export const resolveEngagementTarget = async (
  tripId: string,
  actorUserId: string,
  membership: EngagementMembership,
  targetKind: BlogEngagementTargetKind,
  targetId: string
): Promise<ResolvedEngagementTarget | null> => {
  const row = await loadTarget(tripId, targetKind, targetId);
  if (!row) return null;

  let effectiveAudience: BlogAudience;
  if (targetKind === 'day') {
    const isPublic = await blogRepository().isBlogPublic(tripId);
    effectiveAudience = isPublic ? 'public' : membership === 'traveler' ? 'travelers' : 'followers';
  } else {
    effectiveAudience = row.audience ?? 'public';
    if (membership === 'follower' && !(await mayViewTarget(() => viewerWithMembership(actorUserId, membership), row))) return null;
  }

  return { tripId, targetKind, targetId, dayId: row.dayId, effectiveAudience, authorUserId: row.authorUserId };
};

/**
 * Whether this person sees a comment: they must see what it is on, and the comment itself must have
 * been posted to an audience they are in.
 */
const commentFilter = async (tripId: string, userId: string, membership: EngagementMembership) => {
  const viewer = await viewerWithMembership(userId, membership);
  return (comment: BlogComment, target: TargetRow | null): boolean => {
    if (!target || target.tripId !== tripId) return false;
    if (!canViewItem(viewer, asItem(target), target.authorUserId)) return false;
    return engagementAudiences(membership, target.audience).includes(comment.audience);
  };
};

/** Drops comments this person may not see. A blocked target hides the thread even when a third person wrote a reply. */
const onlyVisibleComments = async (tripId: string, userId: string, membership: EngagementMembership, comments: BlogComment[]): Promise<BlogComment[]> => {
  if (!comments.length) return comments;
  const canSee = await commentFilter(tripId, userId, membership);
  const targets = new Map<string, Promise<TargetRow | null>>();
  for (const comment of comments) {
    const key = `${comment.targetKind}:${comment.targetId}`;
    if (!targets.has(key)) targets.set(key, loadTarget(tripId, comment.targetKind, comment.targetId));
  }
  const visible = await Promise.all(comments.map(async (comment) => canSee(comment, await targets.get(`${comment.targetKind}:${comment.targetId}`)!)));
  return comments.filter((_, index) => visible[index]);
};

export const resolveComment = async (
  tripId: string,
  actorUserId: string,
  membership: EngagementMembership,
  commentId: string
): Promise<ResolvedComment | null> => {
  const comment = await blogEngagementRepository().getCommentById(commentId);
  if (!comment || comment.tripId !== tripId || comment.deletedAt) return null;
  // Authors can always reach their own comment, for example to delete it from a post they no longer see.
  if (comment.authorUserId !== actorUserId
    && !(await commentFilter(tripId, actorUserId, membership))(comment, await loadTarget(tripId, comment.targetKind, comment.targetId))) return null;
  return {
    comment,
    target: { tripId, targetKind: comment.targetKind, targetId: comment.targetId, dayId: '', effectiveAudience: comment.audience },
  };
};

export const isFollowerCommentingEnabled = async (tripId: string): Promise<boolean> => {
  if (getCurrentDbProvider() === 'firebase') return getFollowerCommentsEnabled(tripId);
  const result = await queryBlog<{ follower_comments_enabled: boolean }>(
    'SELECT follower_comments_enabled FROM trip_blogs WHERE trip_id = $1',
    [tripId]
  );
  return result.rows[0]?.follower_comments_enabled !== false;
};

const assertNotStrikeBlocked = async (tripId: string, userId: string): Promise<void> => {
  const state = await blogEngagementRepository().getStrikeState(tripId, userId);
  if (state.blockedAt) throw new BlogEngagementUnauthorizedError('Commenting is blocked on this trip for this account');
};

/**
 * Live updates. Travelers get all of them. A follower gets one only if they could load the same thing
 * from the blog: checked per person, because a list-limited post is visible to some followers only.
 * Neither goes to anyone with a block with the person who acted.
 */
const broadcastEngagement = (
  tripId: string, audience: BlogAudience, event: string, payload: any,
  source: { targetKind: BlogEngagementTargetKind; targetId: string; actorUserId: string }
) => {
  const io = getIo();
  if (!io) return;
  const notBlocked = async (userId: string) => !(await isBlockedBetween(userId, source.actorUserId));
  void emitToAuthorizedTripRoom(io, tripId, event, payload, 'travelers', notBlocked);
  if (audience === 'travelers') return;
  let target: Promise<TargetRow | null> | null = null;
  void emitToAuthorizedTripRoom(io, tripId, event, payload, 'followers', async (userId) => {
    if (!(await notBlocked(userId))) return false;
    target ??= loadTarget(tripId, source.targetKind, source.targetId);
    const row = await target;
    if (!row) return false;
    const viewer = await viewerWithMembership(userId, 'follower');
    return (row.audience == null || canViewItem(viewer, asItem(row), row.authorUserId))
      && engagementAudiences('follower', row.audience).includes(audience);
  });
};

const MILESTONE_THRESHOLDS = [10, 50, 100, 500];

const checkEngagementMilestones = async (tripId: string, targetKind: string, targetId: string, total: number): Promise<void> => {
  try {
    const threshold = MILESTONE_THRESHOLDS.find(t => total >= t && total < t + 5);
    if (!threshold) return;

    const userIds = getCurrentDbProvider() === 'firebase'
      ? await getGroupMemberUserIdsForTrip(tripId)
      : (await queryBlog<{ user_id: string }>(
          `SELECT user_id FROM group_members gm
           JOIN trips t ON t.group_id = gm.group_id
           WHERE t.id = $1 AND gm.removed_at IS NULL`,
          [tripId]
        )).rows.map(r => r.user_id);

    if (userIds.length > 0) {
      await notify({
        userIds,
        category: 'blog_milestone',
        tripId,
        title: 'Engagement Milestone!',
        body: `This trip just hit ${threshold} reactions!`,
        dedupeKey: `trip:${tripId}:milestone:${threshold}`,
      });
    }
  } catch (err) {
    logError('[blog-engagement] failed to check engagement milestones', err);
  }
};

export const reactToTarget = async (
  tripId: string,
  actorUserId: string,
  targetKind: BlogEngagementTargetKind,
  targetId: string,
  emoji: BlogReactionEmoji
): Promise<{ target: ResolvedEngagementTarget; summary: BlogEngagementSummary }> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const target = await resolveEngagementTarget(tripId, actorUserId, membership, targetKind, targetId);
  // Blocked people can't see each other's posts, so to them the post doesn't exist.
  if (!target || await isBlockedBetween(actorUserId, target.authorUserId)) throw new BlogTargetNotFoundError();
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_REACTION_WRITE', requireConfiguredLimit: true });
  await blogEngagementRepository().upsertReaction(tripId, actorUserId, targetKind, targetId, emoji, target.effectiveAudience);
  const summaries = await blogEngagementRepository().getEngagementSummaries(actorUserId, [{ targetKind, targetId }], engagementAudiences(membership, targetKind === 'day' ? null : target.effectiveAudience));
  const summary = summaries[`${targetKind}:${targetId}`];

  broadcastEngagement(tripId, target.effectiveAudience, 'BLOG_REACTION_UPDATE', { targetKind, targetId, summary }, { targetKind, targetId, actorUserId });

  if (summary && await isFeatureEnabled('trip_blog_milestones')) {
    void checkEngagementMilestones(tripId, targetKind, targetId, summary.reactionTotal);
  }

  return { target, summary };
};

export const clearReactionOnTarget = async (
  tripId: string,
  actorUserId: string,
  targetKind: BlogEngagementTargetKind,
  targetId: string
): Promise<{ target: ResolvedEngagementTarget; summary: BlogEngagementSummary }> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const target = await resolveEngagementTarget(tripId, actorUserId, membership, targetKind, targetId);
  if (!target) throw new BlogTargetNotFoundError();
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_REACTION_WRITE', requireConfiguredLimit: true });
  await blogEngagementRepository().clearReaction(tripId, actorUserId, targetKind, targetId, target.effectiveAudience);
  const summaries = await blogEngagementRepository().getEngagementSummaries(actorUserId, [{ targetKind, targetId }], engagementAudiences(membership, targetKind === 'day' ? null : target.effectiveAudience));
  const summary = summaries[`${targetKind}:${targetId}`];
  broadcastEngagement(tripId, target.effectiveAudience, 'BLOG_REACTION_UPDATE', { targetKind, targetId, summary }, { targetKind, targetId, actorUserId });
  return { target, summary };
};

export const listReactorsForTarget = async (
  tripId: string,
  actorUserId: string,
  targetKind: BlogEngagementTargetKind,
  targetId: string,
  options: { cursor?: string; limit?: number } = {}
) => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const target = await resolveEngagementTarget(tripId, actorUserId, membership, targetKind, targetId);
  if (!target || await isBlockedBetween(actorUserId, target.authorUserId)) throw new BlogTargetNotFoundError();
  const reactors = await blogEngagementRepository().listReactors(targetKind, targetId, {
    ...options, audiences: engagementAudiences(membership, targetKind === 'day' ? null : target.effectiveAudience),
  });
  return filterOutBlocked(actorUserId, reactors, (reactor) => reactor.userId);
};

export const postComment = async (
  tripId: string,
  actorUserId: string,
  targetKind: BlogEngagementTargetKind,
  targetId: string,
  body: string,
  parentCommentId?: string | null,
  idempotencyKey?: string | null,
  mentions?: string[] | null
): Promise<BlogComment> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const target = await resolveEngagementTarget(tripId, actorUserId, membership, targetKind, targetId);
  if (!target || await isBlockedBetween(actorUserId, target.authorUserId)) throw new BlogTargetNotFoundError();
  if (parentCommentId) {
    const parent = await blogEngagementRepository().getCommentById(parentCommentId);
    if (parent && await isBlockedBetween(actorUserId, parent.authorUserId)) throw new BlogTargetNotFoundError('Comment not found');
  }
  await assertCanPost(actorUserId);
  if (membership === 'follower' && !(await isFollowerCommentingEnabled(tripId))) {
    throw new BlogEngagementUnauthorizedError('Follower comments are disabled on this trip');
  }
  await assertNotStrikeBlocked(tripId, actorUserId);
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_COMMENT_WRITE', requireConfiguredLimit: true });
  const authorRole: BlogCommentAuthorRole = membership;
  const shouldCheckSpam = authorRole === 'follower' && target.effectiveAudience === 'public';
  const spamResult = shouldCheckSpam ? checkSpam(body) : { isSpam: false, reason: null };
  const comment = await blogEngagementRepository().createComment({
    tripId, targetKind, targetId, audience: target.effectiveAudience,
    authorUserId: actorUserId, authorRole, body, parentCommentId: parentCommentId ?? null,
    idempotencyKey: idempotencyKey ?? null,
    autoHiddenReason: spamResult.isSpam ? spamResult.reason : null,
  });

  if (comment && !spamResult.isSpam) {
    broadcastEngagement(tripId, target.effectiveAudience, 'BLOG_COMMENT_NEW', { comment: presentComment(comment) }, { targetKind, targetId, actorUserId });
    void mentionableRecipients(comment, mentions ?? [])
      .then((recipients) => dispatchCommentNotifications(comment, recipients, target.authorUserId ?? null))
      .catch((err) => logError('[blog-engagement] failed to resolve mentions', err));
  }

  return presentComment(comment);
};

// Mentions come from the client, so only people on the trip (travelers or followers) can be
// notified, never the author, never someone with a block either way, and never a follower who can't
// see the comment.
export const canReadCommentAlert = async (tripId: string, userId: string, id: string, actor?: string): Promise<boolean> => {
  const comment = await blogEngagementRepository().getCommentById(id);
  if (!comment || comment.tripId !== tripId || comment.hiddenAt || comment.deletedAt || (actor && comment.authorUserId !== actor)) return false;
  const membership = await ensureUserInTrip(tripId, userId) ? 'traveler' : await ensureUserFollowsTrip(tripId, userId) ? 'follower' : null;
  if (!membership) return false;
  const viewer = await viewerWithMembership(userId, membership);
  if (comment.authorUserId && viewer.blockedIds.has(comment.authorUserId)) return false;
  if (comment.parentCommentId) {
    const parent = await blogEngagementRepository().getCommentById(comment.parentCommentId);
    if (!parent || parent.hiddenAt || parent.deletedAt || (parent.authorUserId && viewer.blockedIds.has(parent.authorUserId))) return false;
  }
  const target = await loadTarget(tripId, comment.targetKind, comment.targetId);
  return Boolean(target && canViewItem(viewer, asItem(target), target.authorUserId)
    && engagementAudiences(membership, target.audience).includes(comment.audience));
};

const canStillSeeComment = async (comment: BlogComment, userId: string): Promise<boolean> => {
  const membership = await resolveActorMembership(comment.tripId, userId);
  return (await onlyVisibleComments(comment.tripId, userId, membership, [comment])).length > 0;
};

const mentionableRecipients = async (comment: BlogComment, mentions: string[]): Promise<string[]> => {
  const tripId = comment.tripId;
  const actorUserId = String(comment.authorUserId ?? '');
  const candidates = Array.from(new Set(mentions.map((id) => String(id ?? '').trim()).filter((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id) && id !== actorUserId))).slice(0, 10);
  if (!candidates.length) return [];
  const blocked = await getBlockedUserIds(actorUserId);
  const allowed: string[] = [];
  for (const userId of candidates) {
    if (blocked.has(userId)) continue;
    try {
      if (await canStillSeeComment(comment, userId)) allowed.push(userId);
    } catch {
      // An id the database can't parse is simply not a member.
    }
  }
  return allowed;
};

const dispatchCommentNotifications = async (comment: BlogComment, mentions: string[], contentOwnerUserId: string | null = null): Promise<void> => {
  try {
    // Profile names first: web accounts keep their name there, not on the users row.
    const actorName = (await displayNameForUserId(comment.authorUserId)) ?? 'A traveler';

    if (mentions.length > 0) {
      await notify({
        userIds: mentions.slice(0, 10),
        category: 'blog_mention',
        tripId: comment.tripId,
        actorUserId: comment.authorUserId,
        title: 'New mention',
        body: `${actorName} mentioned you in a comment`,
        deepLink: `trip/${comment.tripId}/blog?comment=${comment.id}`,
        dedupeKey: `comment:${comment.id}:mention`,
      });
    }

    // The owner of a photo, video or post hears about a new top-level comment on it. Replies go to
    // the parent comment's author instead, and someone who was @mentioned already heard about it.
    if (!comment.parentCommentId && (comment.targetKind === 'asset' || comment.targetKind === 'item')
      && contentOwnerUserId && contentOwnerUserId !== comment.authorUserId && !mentions.includes(contentOwnerUserId)) {
      await notify({
        userIds: [contentOwnerUserId],
        category: 'blog_comment',
        tripId: comment.tripId,
        actorUserId: comment.authorUserId,
        title: 'New comment',
        body: `${actorName} commented on your ${comment.targetKind === 'asset' ? 'photo' : 'post'}`,
        deepLink: `trip/${comment.tripId}/blog?comment=${comment.id}`,
        dedupeKey: `comment:${comment.id}:owner`,
        threadKey: `${comment.targetKind}:${comment.targetId}`,
      });
    }

    if (comment.parentCommentId) {
      const parent = await blogEngagementRepository().getCommentById(comment.parentCommentId);
      if (parent?.authorUserId && parent.authorUserId !== comment.authorUserId
        && await canStillSeeComment(comment, parent.authorUserId).catch(() => false)) {
        await notify({
          userIds: [parent.authorUserId],
          category: 'blog_comment_reply',
          tripId: comment.tripId,
          actorUserId: comment.authorUserId,
          title: 'New reply',
          body: `${actorName} replied to your comment`,
          deepLink: `trip/${comment.tripId}/blog?comment=${comment.id}`,
          dedupeKey: `comment:${comment.id}:reply`,
          threadKey: `comment:${comment.parentCommentId}`,
        });
      }
    }
  } catch (err) {
    logError('[blog-engagement] failed to dispatch comment notifications', err);
  }
};

export const updateCommentBody = async (tripId: string, actorUserId: string, commentId: string, body: string): Promise<BlogComment> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const resolved = await resolveComment(tripId, actorUserId, membership, commentId);
  if (!resolved) throw new BlogTargetNotFoundError('Comment not found');
  const comment = await blogEngagementRepository().updateCommentBody(commentId, actorUserId, body);
  if (!comment) throw new BlogTargetNotFoundError('Comment not found');
  broadcastEngagement(tripId, comment.audience, 'BLOG_COMMENT_UPDATE', { comment: presentComment(comment) }, { ...comment, actorUserId });
  return presentComment(comment);
};

export const deleteComment = async (tripId: string, actorUserId: string, commentId: string): Promise<void> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const resolved = await resolveComment(tripId, actorUserId, membership, commentId);
  if (!resolved) throw new BlogTargetNotFoundError('Comment not found');
  const deleted = await blogEngagementRepository().softDeleteComment(commentId, actorUserId);
  if (!deleted) throw new BlogTargetNotFoundError('Comment not found');
  const comment = await blogEngagementRepository().getCommentById(commentId);
  if (comment) {
    broadcastEngagement(tripId, comment.audience, 'BLOG_COMMENT_UPDATE', { comment: presentComment(comment) }, { ...comment, actorUserId });
  }
};

// Writes to content_reports (contentReportService), the one queue admins review. Loaded lazily:
// contentReportService itself imports this module.
export const reportComment = async (tripId: string, actorUserId: string, commentId: string, reason: string, detail?: string | null): Promise<void> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const resolved = await resolveComment(tripId, actorUserId, membership, commentId);
  if (!resolved) throw new BlogTargetNotFoundError('Comment not found');
  if (resolved.comment.authorUserId === actorUserId) throw new BlogEngagementUnauthorizedError('Cannot report your own comment');
  const { reportContent } = await import('./contentReportService');
  await reportContent(actorUserId, { targetKind: 'comment', targetId: commentId, tripId, reason: reason as any, detail: detail ?? null });
};

export const starTarget = async (tripId: string, actorUserId: string, targetKind: 'item' | 'asset', targetId: string): Promise<void> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  if (membership !== 'traveler') throw new BlogEngagementUnauthorizedError('Only travelers can star items');
  const target = await resolveEngagementTarget(tripId, actorUserId, membership, targetKind, targetId);
  if (!target) throw new BlogTargetNotFoundError();
  await blogEngagementRepository().upsertStar(tripId, actorUserId, targetKind, targetId);
  broadcastEngagement(tripId, 'travelers', 'BLOG_STAR_UPDATE', { targetKind, targetId, starred: true, userId: actorUserId }, { targetKind, targetId, actorUserId });
};

export const unstarTarget = async (tripId: string, actorUserId: string, targetKind: 'item' | 'asset', targetId: string): Promise<void> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  if (membership !== 'traveler') throw new BlogEngagementUnauthorizedError('Only travelers can unstar items');
  const target = await resolveEngagementTarget(tripId, actorUserId, membership, targetKind, targetId);
  if (!target) throw new BlogTargetNotFoundError();
  await blogEngagementRepository().clearStar(tripId, actorUserId, targetKind, targetId);
  broadcastEngagement(tripId, 'travelers', 'BLOG_STAR_UPDATE', { targetKind, targetId, starred: false, userId: actorUserId }, { targetKind, targetId, actorUserId });
};

export const listCommentsForDay = async (tripId: string, actorUserId: string, dayDate: string, options: { cursor?: string; limit?: number } = {}) => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  let dayId: string;
  if (getCurrentDbProvider() === 'firebase') {
    const day = await getBlogDayByDate(tripId, dayDate);
    if (!day) throw new BlogTargetNotFoundError();
    dayId = day.id;
  } else {
    const dayRow = await queryBlog<{ id: string }>('SELECT id FROM blog_days WHERE trip_id = $1 AND local_date = $2::date', [tripId, dayDate]);
    if (!dayRow.rows[0]) throw new BlogTargetNotFoundError();
    dayId = dayRow.rows[0].id;
  }
  // Load every audience this person could be in, then keep only comments on things they can see.
  const audiences = engagementAudiences(membership, 'lists');
  const visible = async (rows: BlogComment[]) => filterOutBlocked(
    actorUserId, await onlyVisibleComments(tripId, actorUserId, membership, rows), (comment) => comment.authorUserId);
  const comments = await visible(await blogEngagementRepository().listTopLevelCommentsForDay(tripId, dayId, audiences, options));
  return Promise.all(comments.map(async (c) => ({
    ...presentComment(c),
    replies: (await visible(await blogEngagementRepository().listReplies(c.id, audiences, { limit: 3 }))).map(presentComment),
  })));
};

export const listRepliesForComment = async (tripId: string, actorUserId: string, commentId: string, options: { cursor?: string; limit?: number } = {}) => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const resolved = await resolveComment(tripId, actorUserId, membership, commentId);
  if (!resolved || await isBlockedBetween(actorUserId, resolved.comment.authorUserId)) throw new BlogTargetNotFoundError();
  const replies = await onlyVisibleComments(tripId, actorUserId, membership,
    await blogEngagementRepository().listReplies(commentId, engagementAudiences(membership, 'lists'), options));
  return (await filterOutBlocked(actorUserId, replies, (reply) => reply.authorUserId)).map(presentComment);
};

export const editComment = updateCommentBody;
export const reportCommentByActor = reportComment;
