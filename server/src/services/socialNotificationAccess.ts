import { ensureUserCanReadTrip, ensureUserInTrip } from '../db';
import { resolveBlogPhotoNotification } from './blogPhotoNotificationService';
import { getBlockedUserIds } from './userBlockService';
import { isFeatureEnabled } from './entitlementService';

/**
 * list: showing the inbox. open: following one alert. deliver: about to send a push or an email.
 * A list holds up to 50 alerts, so it leaves out the checks that read a whole trip or feed; the texts
 * they would protect ("New photos have been added", "3 new days") name nobody and quote nothing.
 */
export type NotificationUse = 'list' | 'open' | 'deliver';

// Both repositories return native rows. Never trust a queued body as proof of current access.
export async function canReadNotification(row: Record<string, any>, userId: string, use: NotificationUse): Promise<boolean> {
  const fresh = use === 'deliver';
  const trip = row.tripId ?? row.trip_id;
  const actor = row.actorUserId ?? row.actor_user_id;
  if (trip && !(await ensureUserCanReadTrip(trip, userId))) return false;
  if (row.category === 'blog_visibility') {
    if (!trip || !(await ensureUserInTrip(trip, userId))) return false;
    if (!fresh) return true;
    const { evaluateBlogVisibility } = await import('./blogVisibilityService');
    const status = await evaluateBlogVisibility(trip);
    if (row.payload?.event === 'now_public') return status.isPublic;
    const tomorrow = new Date(Date.parse(`${status.localDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    return status.startDate === tomorrow && status.startDate === row.payload?.startDate
      && status.reasons.length === 1 && status.reasons[0] === 'TRIP_NOT_STARTED';
  }
  if (actor || row.category === 'feed_digest' || (fresh && ['blog_photos_added','blog_comment','blog_comment_reply','blog_mention'].includes(row.category))) {
    const blocks = await getBlockedUserIds(userId, fresh);
    if (actor && blocks.has(actor)) return false;
  }
  if (row.category === 'feed_digest') {
    const { countNewFollowedDays, isHomeFeedEnabled } = await import('./homeFeedService');
    if (!(await isHomeFeedEnabled())) return false;
    if (!fresh) return true;
    // Sent while at least one of the days can still be seen. The number may have changed since: a day
    // posted to again moves out of the period, and that is no reason to drop the summary.
    const { since, until } = row.payload ?? {};
    return Boolean(since && until && await countNewFollowedDays(userId, since, until));
  }
  if (row.category === 'new_follower') return isFeatureEnabled('blog_following');
  if (row.category === 'person_posted') {
    // The title only names someone this person chose to follow. Opening and sending check the blog itself.
    if (use === 'list') return isFeatureEnabled('blog_following');
    const { canReadPostAlert } = await import('./postAlertService');
    return Boolean(actor) && canReadPostAlert(row.payload ?? {}, userId, String(actor), fresh);
  }
  if (row.category === 'blog_photos_added') {
    if (use === 'list') return true;
    const ids = row.payload?.photoAssetIds;
    return Boolean(trip && Array.isArray(ids) && await resolveBlogPhotoNotification(userId, trip, ids));
  }
  if (['blog_mention','blog_comment','blog_comment_reply'].includes(row.category)) {
    const id = row.payload?.commentId ?? /[?&]comment=([\w-]+)/.exec(row.deepLink ?? row.deep_link ?? '')?.[1];
    if (!trip || !id) return false;
    const { canReadCommentAlert } = await import('./blogEngagementService');
    return canReadCommentAlert(trip, userId, id, actor);
  }
  return true;
}
