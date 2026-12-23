// Queues "someone you follow posted" work (postAlertService.ts sends it). Kept apart so the blog
// repository can queue without importing the services that read the blog back.
import { createHash } from 'crypto';
import { isFeatureEnabled } from './entitlementService';
import { putNotificationWork } from './notificationWorkRepository';

const WINDOW_MS = 10 * 60_000;
/** Time to change or remove a post made by mistake, and for a batch of photos to finish. */
const SETTLE_MS = 5 * 60_000;

/** Alerts need the inbox to show them and the scheduler to send them. */
export const arePostAlertsAvailable = async (): Promise<boolean> =>
  (await Promise.all(['blog_following', 'notifications_in_app', 'planning_notifications'].map((flag) => isFeatureEnabled(flag)))).every(Boolean);

const key = (parts: unknown[]): string => createHash('sha256').update(JSON.stringify(['post-alert', ...parts])).digest('hex');
// A batch of photos queues the same work many times; skip the repeat writes on this server.
const queued = new Set<string>();
export const clearPostAlertQueueForTesting = (): void => queued.clear();

const queue = async (id: string, dueAt: number, data: Record<string, unknown>): Promise<void> => {
  if (queued.has(id) || !(await arePostAlertsAvailable())) return;
  await putNotificationWork({ id, kind: 'digest', dueAt, data: { ...data, postAlert: true } });
  if (queued.size >= 1000) queued.clear();
  queued.add(id);
};

/** Something public was posted to this day. Posts within the same ten minutes share one job. */
export const queuePostAlert = async (tripId: string, localDate: string, now = Date.now()): Promise<void> => {
  const start = Math.floor(now / WINDOW_MS) * WINDOW_MS;
  await queue(key([tripId, localDate, start]), start + WINDOW_MS + SETTLE_MS, { tripId, localDate, since: start });
};

/** The trip's blog has just become public, so posts already in it can be seen for the first time. */
export const queueBlogPublishedAlert = async (tripId: string, now = Date.now()): Promise<void> =>
  queue(key([tripId, 'published']), now + SETTLE_MS, { tripId, published: true, since: now });
