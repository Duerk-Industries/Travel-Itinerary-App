// Step 1 of docs/social-feed-and-stories-plan.md — reporting, the admin review queue, and posting
// suspension (App Store guideline 1.2: a way to report content, timely action, and a way to
// remove people who abuse it).
//
// Reports never hide anything by themselves. That follows the blog's threat model (FR-B11.2 /
// threat S8): a group could otherwise silence someone by reporting them together. Instead the
// queue lists the most-reported content first, and an admin decides.
import {
  createContentReport,
  getUserPostingSuspendedAt,
  listContentReports,
  resolveContentReports,
  setUserPostingSuspended,
  writeAuditLog,
} from '../db';
import type { ContentReport, ContentReportReason, ContentReportState, ContentReportTargetKind } from '../types';
import { getApiCacheSetting } from '../config/apiLimits';
import { blogMediaRepository, blogRepository } from '../blog/repository';
import { blogEngagementRepository } from '../blog/engagementRepository';
import { blogRenditionKey, createBlogReadUrl } from './blogStorageClient';
import { hideCommentAsModerator, unhideCommentAsModerator } from './blogModerationService';
import { isFeatureEnabled } from './entitlementService';
import { reserveContentReportRateLimit } from './httpRateLimitService';
import { resolveActorMembership, resolveComment, resolveEngagementTarget } from './blogEngagementService';
import { keptStoryPhotos, getStoryForModeration, getVisibleStory, setStoryHidden, StoryError } from './storyService';
import { displayNameForUserId, findUserForSafety, UserSafetyError } from './userBlockService';

export const CONTENT_REPORT_TARGET_KINDS: ContentReportTargetKind[] = ['comment', 'item', 'asset', 'story', 'user'];
export const CONTENT_REPORT_REASONS: ContentReportReason[] = ['spam', 'harassment', 'inappropriate', 'private_info', 'other'];

export const isContentReportReason = (value: unknown): value is ContentReportReason =>
  CONTENT_REPORT_REASONS.includes(value as ContentReportReason);

const TARGET_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type ReportInput = {
  targetKind: ContentReportTargetKind;
  targetId: string;
  tripId?: string | null;
  reason: ContentReportReason;
  detail?: string | null;
};

type ResolvedReportTarget = { tripId: string | null; targetUserId: string | null };

/** Something anyone can see: on a public blog, and either a day or a public item. */
const isPublicTarget = async (tripId: string, userId: string, kind: 'day' | 'item' | 'asset', targetId: string): Promise<boolean> => {
  if (!(await blogRepository().isBlogPublic(tripId))) return false;
  return (await resolveEngagementTarget(tripId, userId, 'follower', kind, targetId))?.effectiveAudience === 'public';
};

// The reporter must be able to see what they report: as a traveler or follower of the trip, or
// because it is public on a public blog. Anything else answers "not found", so reporting can't be
// used to learn that private content exists.
const resolveBlogTarget = async (reporterUserId: string, input: ReportInput): Promise<ResolvedReportTarget> => {
  const tripId = String(input.tripId ?? '');
  if (!TARGET_ID_PATTERN.test(tripId)) throw new UserSafetyError('tripId is required', 400);
  let membership: 'traveler' | 'follower' | null = null;
  try {
    membership = await resolveActorMembership(tripId, reporterUserId);
  } catch {
    membership = null;
  }
  if (input.targetKind === 'comment') {
    const comment = await blogEngagementRepository().getCommentById(input.targetId);
    const visible = comment && comment.tripId === tripId && !comment.deletedAt && (membership
      ? await resolveComment(tripId, reporterUserId, membership, input.targetId)
      : comment.audience === 'public' && await isPublicTarget(tripId, reporterUserId, comment.targetKind, comment.targetId));
    if (!comment || !visible) throw new UserSafetyError('That comment was not found', 404);
    return { tripId, targetUserId: comment.authorUserId };
  }
  const kind = input.targetKind === 'item' ? 'item' : 'asset';
  const target = await resolveEngagementTarget(tripId, reporterUserId, membership ?? 'follower', kind, input.targetId);
  const visible = target && (membership !== null || await isPublicTarget(tripId, reporterUserId, kind, input.targetId));
  if (!target || !visible) throw new UserSafetyError(kind === 'item' ? 'That post was not found' : 'That photo was not found', 404);
  return { tripId, targetUserId: target.authorUserId ?? null };
};

export const reportContent = async (reporterUserId: string, input: ReportInput): Promise<{ created: boolean }> => {
  if (!(await isFeatureEnabled('content_reports'))) throw new UserSafetyError('Reporting is not available', 404);
  if (!CONTENT_REPORT_TARGET_KINDS.includes(input.targetKind)) throw new UserSafetyError(`targetKind must be one of ${CONTENT_REPORT_TARGET_KINDS.join(', ')}`, 400);
  if (!isContentReportReason(input.reason)) throw new UserSafetyError(`reason must be one of ${CONTENT_REPORT_REASONS.join(', ')}`, 400);
  if (!TARGET_ID_PATTERN.test(String(input.targetId ?? ''))) throw new UserSafetyError('targetId is required', 400);
  const detail = input.detail == null || String(input.detail).trim() === '' ? null : String(input.detail).trim().slice(0, 1000);

  let resolved: ResolvedReportTarget;
  if (input.targetKind === 'user') {
    const person = await findUserForSafety(input.targetId);
    if (!person) throw new UserSafetyError('That person was not found', 404);
    resolved = { tripId: null, targetUserId: input.targetId };
  } else if (input.targetKind === 'story') {
    const story = await getVisibleStory(reporterUserId, input.targetId).catch((err) => {
      if (err instanceof StoryError) throw new UserSafetyError('That Story was not found', 404);
      throw err;
    });
    resolved = { tripId: story.tripId, targetUserId: story.authorUserId };
  } else {
    resolved = await resolveBlogTarget(reporterUserId, input);
  }
  if (resolved.targetUserId === reporterUserId) {
    throw new UserSafetyError(input.targetKind === 'user' ? "You can't report yourself" : "You can't report your own post", 403);
  }

  await reserveContentReportRateLimit(reporterUserId);
  const created = await createContentReport({
    targetKind: input.targetKind,
    targetId: input.targetId,
    tripId: resolved.tripId,
    targetUserId: resolved.targetUserId,
    reporterUserId,
    reason: input.reason,
    detail,
  });
  return { created };
};

// ---- Posting suspension ------------------------------------------------------------------------

type AdminActor = { userId: string; ipAddress?: string | null; userAgent?: string | null };

export const setPostingSuspension = async (admin: AdminActor, userId: string, suspended: boolean, reason: string): Promise<{ suspendedAt: string | null }> => {
  const person = await findUserForSafety(userId);
  if (!person) throw new UserSafetyError('That person was not found', 404);
  if (userId === admin.userId && suspended) throw new UserSafetyError("You can't suspend your own account", 400);
  const before = await getUserPostingSuspendedAt(userId);
  await setUserPostingSuspended(userId, suspended);
  const after = await getUserPostingSuspendedAt(userId);
  await writeAuditLog({
    actorUserId: admin.userId,
    targetUserId: userId,
    action: suspended ? 'USER_POSTING_SUSPENDED' : 'USER_POSTING_RESTORED',
    beforeState: { postingSuspendedAt: before },
    afterState: { postingSuspendedAt: after },
    reason,
    ipAddress: admin.ipAddress ?? null,
    userAgent: admin.userAgent ?? null,
  });
  return { suspendedAt: after };
};

// ---- Admin review queue ------------------------------------------------------------------------

export type ReportQueueEntry = {
  targetKind: ContentReportTargetKind;
  targetId: string;
  tripId: string | null;
  targetUserId: string | null;
  targetUserName: string | null;
  targetUserPostingSuspended: boolean;
  reportCount: number;
  reasons: Partial<Record<ContentReportReason, number>>;
  details: string[];
  firstReportedAt: string;
  lastReportedAt: string;
  resolution: string | null;
  preview: {
    text: string | null;
    imageUrl: string | null;
    /** A Story's other photos. */
    moreImageUrls?: string[];
    /** visible: still shown; hidden: hidden by a moderator; removed: deleted; missing: not found. */
    status: 'visible' | 'hidden' | 'removed' | 'missing';
  };
};

const queuePageSize = (): number => {
  const value = Number(getApiCacheSetting('userSafety', 'reportQueuePageSize'));
  return Number.isFinite(value) && value > 0 ? Math.min(value, 1000) : 200;
};

const buildPreview = async (kind: ContentReportTargetKind, targetId: string, targetUserId: string | null): Promise<ReportQueueEntry['preview']> => {
  try {
    if (kind === 'comment') {
      const comment = await blogEngagementRepository().getCommentById(targetId);
      if (!comment) return { text: null, imageUrl: null, status: 'missing' };
      return { text: comment.body, imageUrl: null, status: comment.deletedAt ? 'removed' : comment.hiddenAt ? 'hidden' : 'visible' };
    }
    if (kind === 'item') {
      const item = await blogRepository().getItemForModeration(targetId);
      if (!item) return { text: null, imageUrl: null, status: 'missing' };
      return { text: item.body ? item.body.slice(0, 600) : null, imageUrl: null, status: item.deleted ? 'removed' : 'visible' };
    }
    if (kind === 'asset') {
      const asset = await blogMediaRepository().getAssetForModeration(targetId);
      if (!asset) return { text: null, imageUrl: null, status: 'missing' };
      const status = asset.state === 'deleted' ? 'removed' : asset.moderationState === 'blocked' ? 'hidden' : 'visible';
      const imageUrl = asset.mediaKind === 'photo' && asset.state === 'ready'
        ? await createBlogReadUrl(blogRenditionKey(asset.uploaderUserId, asset.id, 'thumb.jpg'), { verifyExists: false })
        : null;
      return { text: asset.mediaKind === 'photo' ? null : `A ${asset.mediaKind} file`, imageUrl, status };
    }
    if (kind === 'story') {
      const found = await getStoryForModeration(targetId);
      if (!found) {
        const copies = await keptStoryPhotos(targetId);
        if (!copies.length) return { text: null, imageUrl: null, status: 'missing' };
        const urls = await Promise.all(copies.map(photo => createBlogReadUrl(blogRenditionKey(photo.authorUserId, photo.id, 'thumb.jpg'), { verifyExists: false })));
        return { text: 'Photos kept in the trip blog', imageUrl: urls[0], moreImageUrls: urls.slice(1).filter((url): url is string => !!url), status: copies.every(photo => photo.hidden) ? 'hidden' : 'visible' };
      }
      const count = found.story.photos.length;
      return { text: [found.story.caption, count > 1 ? `${count} photos` : null].filter(Boolean).join(' · ') || null, imageUrl: found.imageUrls[0] ?? null, moreImageUrls: found.imageUrls.slice(1), status: found.story.hidden ? 'hidden' : 'visible' };
    }
    const name = await displayNameForUserId(targetUserId);
    return { text: name, imageUrl: null, status: name ? 'visible' : 'missing' };
  } catch {
    return { text: null, imageUrl: null, status: 'missing' };
  }
};

/** Reports grouped by what was reported, most-reported first. */
export const listReportQueue = async (state: ContentReportState = 'open'): Promise<ReportQueueEntry[]> => {
  const reports = await listContentReports({ state, limit: queuePageSize() });
  const groups = new Map<string, ContentReport[]>();
  for (const report of reports) {
    const key = `${report.targetKind}:${report.targetId}`;
    groups.set(key, [...(groups.get(key) ?? []), report]);
  }
  const entries = await Promise.all(Array.from(groups.values()).map(async (group): Promise<ReportQueueEntry> => {
    const first = group[0];
    const reasons: Partial<Record<ContentReportReason, number>> = {};
    for (const report of group) reasons[report.reason] = (reasons[report.reason] ?? 0) + 1;
    const times = group.map((report) => report.createdAt).sort();
    const targetUserName = await displayNameForUserId(first.targetUserId);
    return {
      targetKind: first.targetKind,
      targetId: first.targetId,
      tripId: first.tripId,
      targetUserId: first.targetUserId,
      targetUserName,
      targetUserPostingSuspended: first.targetUserId ? Boolean(await getUserPostingSuspendedAt(first.targetUserId)) : false,
      reportCount: group.length,
      reasons,
      details: group.map((report) => report.detail).filter((detail): detail is string => Boolean(detail)).slice(0, 5),
      firstReportedAt: times[0],
      lastReportedAt: times[times.length - 1],
      resolution: group.find((report) => report.resolution)?.resolution ?? null,
      preview: await buildPreview(first.targetKind, first.targetId, first.targetUserId),
    };
  }));
  return entries.sort((a, b) => b.reportCount - a.reportCount || b.lastReportedAt.localeCompare(a.lastReportedAt));
};

export type ReportAction = 'hide' | 'restore' | 'remove' | 'dismiss';

const ACTIONS_BY_KIND: Record<ContentReportTargetKind, ReportAction[]> = {
  comment: ['hide', 'restore', 'dismiss'],
  asset: ['hide', 'restore', 'dismiss'],
  item: ['remove', 'dismiss'],
  story: ['hide', 'restore', 'dismiss'],
  user: ['dismiss'],
};

export const allowedReportActions = (kind: ContentReportTargetKind): ReportAction[] => ACTIONS_BY_KIND[kind] ?? [];

/**
 * Applies an admin decision to one reported target and closes its open reports. `restore` reverses
 * an earlier hide and leaves the reports as they were.
 */
export const resolveReportedTarget = async (
  admin: AdminActor,
  input: { targetKind: ContentReportTargetKind; targetId: string; tripId?: string | null; action: ReportAction; reason: string }
): Promise<{ closedReports: number }> => {
  const { targetKind, targetId, action } = input;
  if (!CONTENT_REPORT_TARGET_KINDS.includes(targetKind)) throw new UserSafetyError('Unknown targetKind', 400);
  if (!TARGET_ID_PATTERN.test(String(targetId ?? ''))) throw new UserSafetyError('targetId is required', 400);
  if (!allowedReportActions(targetKind).includes(action)) {
    throw new UserSafetyError(`For a ${targetKind}, action must be one of ${allowedReportActions(targetKind).join(', ')}`, 400);
  }

  if (targetKind === 'comment' && action !== 'dismiss') {
    const comment = await blogEngagementRepository().getCommentById(targetId);
    if (!comment) throw new UserSafetyError('That comment was not found', 404);
    // These write their own audit entries (BLOG_COMMENT_HIDDEN / BLOG_COMMENT_UNHIDDEN).
    if (action === 'hide') await hideCommentAsModerator(comment.tripId, admin.userId, 'admin', targetId, admin.ipAddress ?? null);
    else await unhideCommentAsModerator(comment.tripId, admin.userId, 'admin', targetId, admin.ipAddress ?? null);
  }

  if (targetKind === 'asset' && action !== 'dismiss') {
    const asset = await blogMediaRepository().getAssetForModeration(targetId);
    if (!asset) throw new UserSafetyError('That photo was not found', 404);
    await blogMediaRepository().setAssetModerationState(targetId, action === 'hide' ? 'blocked' : 'pending');
    await writeAuditLog({
      actorUserId: admin.userId,
      targetUserId: asset.uploaderUserId,
      action: action === 'hide' ? 'BLOG_ASSET_HIDDEN' : 'BLOG_ASSET_UNHIDDEN',
      beforeState: { moderationState: asset.moderationState },
      afterState: { moderationState: action === 'hide' ? 'blocked' : 'pending', assetId: targetId, tripId: asset.tripId },
      reason: input.reason,
      ipAddress: admin.ipAddress ?? null,
      userAgent: admin.userAgent ?? null,
    });
  }

  if (targetKind === 'story' && action !== 'dismiss' && !(await setStoryHidden(admin, targetId, action === 'hide', input.reason))) {
    throw new UserSafetyError('That Story has expired, so there is nothing left to hide. Dismiss the report, or suspend the person\'s posting.', 404);
  }

  if (targetKind === 'item' && action === 'remove') {
    const item = await blogRepository().getItemForModeration(targetId);
    if (!item) throw new UserSafetyError('That post was not found', 404);
    if (!item.deleted) await blogRepository().deleteBlogItem(admin.userId, targetId, undefined, { asModerator: true });
    await writeAuditLog({
      actorUserId: admin.userId,
      targetUserId: item.authorUserId,
      action: 'BLOG_ITEM_REMOVED_BY_ADMIN',
      beforeState: { deleted: item.deleted },
      afterState: { deleted: true, itemId: targetId, tripId: item.tripId },
      reason: input.reason,
      ipAddress: admin.ipAddress ?? null,
      userAgent: admin.userAgent ?? null,
    });
  }

  const closedReports = action === 'restore'
    ? 0
    : await resolveContentReports(targetKind, targetId, {
      state: action === 'dismiss' ? 'dismissed' : 'actioned',
      resolvedByUserId: admin.userId,
      resolution: action,
    });
  await writeAuditLog({
    actorUserId: admin.userId,
    action: 'CONTENT_REPORT_RESOLVED',
    afterState: { targetKind, targetId, action, closedReports },
    reason: input.reason,
    ipAddress: admin.ipAddress ?? null,
    userAgent: admin.userAgent ?? null,
  });
  return { closedReports };
};
