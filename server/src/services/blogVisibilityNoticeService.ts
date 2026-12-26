import { clearBlogPublicNotice, getTripById, loadBlogVisibilityContext } from '../db';
import { blogRepository } from '../blog/repository';
import type { BlogVisibilityContext } from '../blog/visibilityTypes';
import { getEnvValue } from '../env';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { notify } from './notificationService';
import { notificationRepository } from './notificationRepository';

// R5: travelers hear about the blog going public before it happens and when it does. Visibility itself is decided by
// evaluateBlogVisibility (R1); this only reads that result. Each notice carries a dedupe key, and the notification table
// is unique on (user, dedupe key), so a traveler gets each event at most once however often the hourly job runs.

const DAY_MS = 86_400_000;
const dayNumber = (date: string): number => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

export type BlogNoticeKind = 'tomorrow' | 'public';

const send = async (kind: BlogNoticeKind, tripId: string, userIds: string[], startDate: string | null, now: Date): Promise<boolean> => {
  if (!userIds.length) return true;
  const name = (await getTripById(tripId))?.name || 'your trip';
  const deepLink = `/trips/${tripId}/blog`;
  if (kind === 'tomorrow') {
    await notify({
      userIds, category: 'blog_visibility', tripId, deepLink,
      title: `Your blog for ${name} goes public tomorrow`,
      body: 'Anyone with the link can read it from tomorrow. Open the blog to preview it as the public will see it, or make it private first.',
      payload: { event: 'public_tomorrow', tripId, startDate, actions: ['preview_as_public', 'make_private'] },
      dedupeKey: `blog_public_tomorrow:${tripId}`, requireDurable: true,
    });
    return true;
  }
  const publicPath = await blogRepository().getPublicPath(tripId, now);
  if (!publicPath) return false;
  const publicUrl = new URL(publicPath, getEnvValue('WEB_URL') || 'https://wander-bunnies.com').href;
  await notify({
    userIds, category: 'blog_visibility', tripId, deepLink,
    title: `Your blog for ${name} is now public`,
    body: `Anyone can read it at ${publicUrl}. You can make it private at any time from the blog.`,
    payload: { event: 'now_public', tripId, publicPath },
    dedupeKey: `blog_now_public:${tripId}`, requireDurable: true,
  });
  return true;
};

/**
 * The recorded transition cohort survives restarts and delivery errors.
 * A later joiner gets their notice on visit, even if the worker is retrying.
 */
export const sendBlogVisibilityNotices = async (tripId: string, now: Date, loaded?: BlogVisibilityContext): Promise<BlogNoticeKind | null> => {
  const context = loaded ?? await loadBlogVisibilityContext(tripId);
  if (!context?.members.length) return null;
  const result = await evaluateBlogVisibility(tripId, now, context);
  const userIds = new Set(context.members.map(m => m.userId));
  if (!result.isPublic) {
    const onlyTheDateIsMissing = result.reasons.length === 1 && result.reasons[0] === 'TRIP_NOT_STARTED';
    if (!onlyTheDateIsMissing || !result.startDate || dayNumber(result.startDate) - dayNumber(result.localDate) !== 1) return null;
    // Previous versions included the start date in the dedupe key.
    const notified = new Set(await notificationRepository().getBlogTomorrowRecipients(tripId));
    await send('tomorrow', tripId, [...userIds].filter(userId => !notified.has(userId)), result.startDate, now);
    return 'tomorrow';
  }
  const pending = context.pendingPublicNotice;
  if (!pending) return null;
  if (!await send('public', tripId, pending.userIds.filter(userId => userIds.has(userId)), result.startDate, now)) return null;
  await clearBlogPublicNotice(tripId, pending.epoch);
  return 'public';
};

/**
 * Called when a traveler opens the blog. Someone who joined after the blog went public never received the transition
 * notice, so they get the same one now. A traveler who already has it is unaffected (same dedupe key).
 */
export const ensureBlogPublicNotice = async (tripId: string, userId: string, now = new Date()): Promise<boolean> => {
  const context = await loadBlogVisibilityContext(tripId);
  if (!context?.members.some(m => m.userId === userId)) return false;
  const result = await evaluateBlogVisibility(tripId, now, context);
  if (!result.isPublic) return false;
  return send('public', tripId, [userId], result.startDate, now);
};
