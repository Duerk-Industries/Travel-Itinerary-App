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

type TargetRow = { dayId: string; tripId: string; audience: BlogAudience | null; ready: boolean; authorUserId: string | null };

const resolveDayTarget = async (tripId: string, dayId: string): Promise<TargetRow | null> => {
  if (getCurrentDbProvider() === 'firebase') {
    const row = await getBlogDayById(dayId);
    if (!row || row.tripId !== tripId) return null;
    return { dayId: row.id, tripId, audience: null, ready: true, authorUserId: null };
  }
  const result = await queryBlog<{ id: string; trip_id: string }>('SELECT id, trip_id FROM blog_days WHERE id = $1', [dayId]);
  const row = result.rows[0];
  if (!row || String(row.trip_id) !== tripId) return null;
  return { dayId: String(row.id), tripId, audience: null, ready: true, authorUserId: null };
};

const resolveItemTarget = async (tripId: string, itemId: string): Promise<TargetRow | null> => {
  if (getCurrentDbProvider() === 'firebase') {
    const row = await getBlogItemTarget(itemId);
    if (!row || row.tripId !== tripId) return null;
    return { dayId: row.blogDayId, tripId, audience: row.audience, ready: true, authorUserId: row.authorUserId };
  }
  const result = await queryBlog<{ id: string; trip_id: string; blog_day_id: string; audience: BlogAudience; author_user_id: string | null }>(
    'SELECT id, trip_id, blog_day_id, audience, author_user_id FROM blog_items WHERE id = $1 AND deleted_at IS NULL',
    [itemId]
  );
  const row = result.rows[0];
  if (!row || String(row.trip_id) !== tripId) return null;
  return { dayId: String(row.blog_day_id), tripId, audience: row.audience, ready: true, authorUserId: row.author_user_id ? String(row.author_user_id) : null };
};

const resolveAssetTarget = async (tripId: string, assetId: string): Promise<TargetRow | null> => {
  if (getCurrentDbProvider() === 'firebase') {
    const row = await getBlogAssetTarget(assetId);
    if (!row || row.tripId !== tripId) return null;
    return { dayId: row.blogDayId, tripId, audience: row.audience, ready: true, authorUserId: row.authorUserId };
  }
  const result = await queryBlog<{ id: string; trip_id: string; blog_day_id: string; audience: BlogAudience; uploader_user_id: string | null }>(
    `SELECT a.id, a.trip_id, i.blog_day_id, i.audience, a.uploader_user_id
     FROM blog_media_assets a
     JOIN blog_item_assets ia ON ia.asset_id = a.id
     JOIN blog_items i ON i.id = ia.item_id AND i.deleted_at IS NULL
     WHERE a.id = $1 AND a.state = 'ready'`,
    [assetId]
  );
  const row = result.rows[0];
  if (!row || String(row.trip_id) !== tripId) return null;
  return { dayId: String(row.blog_day_id), tripId, audience: row.audience, ready: true, authorUserId: row.uploader_user_id ? String(row.uploader_user_id) : null };
};

export const resolveEngagementTarget = async (
  tripId: string,
  actorUserId: string,
  membership: EngagementMembership,
  targetKind: BlogEngagementTargetKind,
  targetId: string
): Promise<ResolvedEngagementTarget | null> => {
  const row = targetKind === 'day' ? await resolveDayTarget(tripId, targetId)
    : targetKind === 'item' ? await resolveItemTarget(tripId, targetId)
    : await resolveAssetTarget(tripId, targetId);
  if (!row) return null;

  let effectiveAudience: BlogAudience;
  if (targetKind === 'day') {
    const isPublic = await blogRepository().isBlogPublic(tripId);
    effectiveAudience = isPublic ? 'public' : membership === 'traveler' ? 'travelers' : 'followers';
  } else {
    effectiveAudience = row.audience ?? 'public';
    if (membership === 'follower' && effectiveAudience === 'travelers') return null;
  }

  return { tripId, targetKind, targetId, dayId: row.dayId, effectiveAudience, authorUserId: row.authorUserId };
};

export const resolveComment = async (
  tripId: string,
  actorUserId: string,
  membership: EngagementMembership,
  commentId: string
): Promise<ResolvedComment | null> => {
  const comment = await blogEngagementRepository().getCommentById(commentId);
  if (!comment || comment.tripId !== tripId || comment.deletedAt) return null;
  if (membership === 'follower' && comment.audience === 'travelers') return null;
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

export const visibleAudiencesForMembership = (membership: EngagementMembership): BlogAudience[] =>
  membership === 'traveler' ? ['travelers', 'followers', 'public'] : ['followers', 'public'];

const broadcastEngagement = (tripId: string, audience: BlogAudience, event: string, payload: any) => {
  const io = getIo();
  if (!io) return;
  void emitToAuthorizedTripRoom(io, tripId, event, payload, 'travelers');
  if (audience === 'followers' || audience === 'public') {
    void emitToAuthorizedTripRoom(io, tripId, event, payload, 'followers');
  }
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
  const summaries = await blogEngagementRepository().getEngagementSummaries(actorUserId, [{ targetKind, targetId }], visibleAudiencesForMembership(membership));
  const summary = summaries[`${targetKind}:${targetId}`];

  broadcastEngagement(tripId, target.effectiveAudience, 'BLOG_REACTION_UPDATE', { targetKind, targetId, summary });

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
  const summaries = await blogEngagementRepository().getEngagementSummaries(actorUserId, [{ targetKind, targetId }], visibleAudiencesForMembership(membership));
  const summary = summaries[`${targetKind}:${targetId}`];
  broadcastEngagement(tripId, target.effectiveAudience, 'BLOG_REACTION_UPDATE', { targetKind, targetId, summary });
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
  const reactors = await blogEngagementRepository().listReactors(targetKind, targetId, options);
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
    broadcastEngagement(tripId, target.effectiveAudience, 'BLOG_COMMENT_NEW', { comment });
    void mentionableRecipients(tripId, actorUserId, mentions ?? [])
      .then((recipients) => dispatchCommentNotifications(comment, recipients, target.authorUserId ?? null))
      .catch((err) => logError('[blog-engagement] failed to resolve mentions', err));
  }

  return comment;
};

// Mentions come from the client, so only people on the trip (travelers or followers) can be
// notified, never the author, and never someone with a block either way.
const mentionableRecipients = async (tripId: string, actorUserId: string, mentions: string[]): Promise<string[]> => {
  const candidates = Array.from(new Set(mentions.map((id) => String(id ?? '').trim()).filter((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id) && id !== actorUserId))).slice(0, 10);
  if (!candidates.length) return [];
  const blocked = await getBlockedUserIds(actorUserId);
  const allowed: string[] = [];
  for (const userId of candidates) {
    if (blocked.has(userId)) continue;
    try {
      if (await ensureUserInTrip(tripId, userId) || await ensureUserFollowsTrip(tripId, userId)) allowed.push(userId);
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
      if (parent?.authorUserId && parent.authorUserId !== comment.authorUserId) {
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
  broadcastEngagement(tripId, comment.audience, 'BLOG_COMMENT_UPDATE', { comment });
  return comment;
};

export const deleteComment = async (tripId: string, actorUserId: string, commentId: string): Promise<void> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const resolved = await resolveComment(tripId, actorUserId, membership, commentId);
  if (!resolved) throw new BlogTargetNotFoundError('Comment not found');
  const deleted = await blogEngagementRepository().softDeleteComment(commentId, actorUserId);
  if (!deleted) throw new BlogTargetNotFoundError('Comment not found');
  const comment = await blogEngagementRepository().getCommentById(commentId);
  if (comment) {
    broadcastEngagement(tripId, comment.audience, 'BLOG_COMMENT_UPDATE', { comment });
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
  broadcastEngagement(tripId, 'travelers', 'BLOG_STAR_UPDATE', { targetKind, targetId, starred: true, userId: actorUserId });
};

export const unstarTarget = async (tripId: string, actorUserId: string, targetKind: 'item' | 'asset', targetId: string): Promise<void> => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  if (membership !== 'traveler') throw new BlogEngagementUnauthorizedError('Only travelers can unstar items');
  const target = await resolveEngagementTarget(tripId, actorUserId, membership, targetKind, targetId);
  if (!target) throw new BlogTargetNotFoundError();
  await blogEngagementRepository().clearStar(tripId, actorUserId, targetKind, targetId);
  broadcastEngagement(tripId, 'travelers', 'BLOG_STAR_UPDATE', { targetKind, targetId, starred: false, userId: actorUserId });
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
  const visibleAudiences = visibleAudiencesForMembership(membership);
  const comments = await filterOutBlocked(
    actorUserId,
    await blogEngagementRepository().listTopLevelCommentsForDay(tripId, dayId, visibleAudiences, options),
    (comment) => comment.authorUserId
  );
  return Promise.all(comments.map(async (c) => ({
    ...c,
    replies: await filterOutBlocked(actorUserId, await blogEngagementRepository().listReplies(c.id, visibleAudiences, { limit: 3 }), (reply) => reply.authorUserId),
  })));
};

export const listRepliesForComment = async (tripId: string, actorUserId: string, commentId: string, options: { cursor?: string; limit?: number } = {}) => {
  const membership = await resolveActorMembership(tripId, actorUserId);
  const resolved = await resolveComment(tripId, actorUserId, membership, commentId);
  if (!resolved || await isBlockedBetween(actorUserId, resolved.comment.authorUserId)) throw new BlogTargetNotFoundError();
  const replies = await blogEngagementRepository().listReplies(commentId, visibleAudiencesForMembership(membership), options);
  return filterOutBlocked(actorUserId, replies, (reply) => reply.authorUserId);
};

export const editComment = updateCommentBody;
export const reportCommentByActor = reportComment;
