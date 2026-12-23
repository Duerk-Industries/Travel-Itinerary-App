// "Notify me about new posts": tells people who blog-follow someone, and asked for it, that the person
// posted publicly. At most one alert per followed person per UTC day, whatever the number of posts.
import { getBlogFollow, listPostAlertFollowerIds, loadBlogVisibilityContext } from '../db';
import { homeFeedRepository } from '../blog/dayActivity';
import { blogRepository } from '../blog/repository';
import { publicNameFor } from './blogFollowService';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { notify } from './notificationService';
import { finishNotificationWork, type NotificationWork } from './notificationWorkRepository';
import { arePostAlertsAvailable } from './postAlertQueue';

const DAY_MS = 86_400_000;
const FOLLOWERS_PER_RUN = 25;
// A photo keeps the time its upload began, which can be before the ten minutes it finished in.
const UPLOAD_SLACK_MS = 60 * 60_000;

/** The public address of the trip's blog, while it is public and the person is still on the trip. */
export const publicPathForPost = async (tripId: string, authorUserId: string): Promise<string | null> => {
  const context = await loadBlogVisibilityContext(tripId);
  if (!context?.members.some((member) => member.userId === authorUserId)) return null;
  if (!(await evaluateBlogVisibility(tripId, new Date(), context)).isPublic) return null;
  return blogRepository().getPublicPath(tripId);
};

const publicAuthorsOf = async (tripId: string, localDate: string, since: number): Promise<string[]> => {
  const from = new Date(since - UPLOAD_SLACK_MS).toISOString();
  const entries = (await homeFeedRepository().loadDayEntries({ tripId, localDate }))
    .filter((entry) => entry.audience === 'public' && !entry.fromItinerary && entry.postedAt >= from);
  return [...new Set(entries.map((entry) => entry.uploaderUserId ?? entry.authorUserId).filter((id): id is string => Boolean(id)))];
};

/** Whether an alert already created may still be shown, opened or sent. */
export const canReadPostAlert = async (payload: Record<string, any>, userId: string, authorUserId: string, sending: boolean): Promise<boolean> => {
  if (!payload?.blogTripId || !(await arePostAlertsAvailable())) return false;
  const follow = await getBlogFollow(userId, authorUserId);
  if (!follow || (sending && !follow.postAlerts)) return false;
  if (!(await publicPathForPost(String(payload.blogTripId), authorUserId))) return false;
  if (!sending || payload.published) return true;
  return (await publicAuthorsOf(String(payload.blogTripId), String(payload.localDate), Number(payload.since))).includes(authorUserId);
};

export const deliverPostAlert = async (job: NotificationWork, now: number): Promise<void> => {
  const tripId = String(job.data.tripId), since = Number(job.data.since), published = job.data.published === true;
  const context = now > since + 2 * DAY_MS || !(await arePostAlertsAvailable()) ? null : await loadBlogVisibilityContext(tripId);
  const [trip] = context && (await evaluateBlogVisibility(tripId, new Date(), context)).isPublic ? await homeFeedRepository().listFeedTrips([tripId]) : [];
  if (!context || !trip || (published && !trip.lastPublicPostAt)) { await finishNotificationWork(job); return; }

  const onTrip = new Set(context.members.map((member) => member.userId));
  const authors = ((job.data.authors as string[] | undefined) ?? (published ? [...onTrip] : await publicAuthorsOf(tripId, String(job.data.localDate), since)))
    .filter((id) => onTrip.has(id));
  const [author, ...rest] = authors;
  if (!author) { await finishNotificationWork(job); return; }

  const followers = await listPostAlertFollowerIds(author, String(job.data.cursor ?? ''), FOLLOWERS_PER_RUN);
  // Someone on the same trip already knows.
  const userIds = followers.filter((id) => !onTrip.has(id));
  if (userIds.length) {
    const name = await publicNameFor(author, 'Someone you follow');
    const title = trip.blogTitle ?? trip.name;
    // No tripId on the notification: a blog follower has no access to the trip itself.
    await notify({
      userIds, category: 'person_posted', actorUserId: author,
      title: published ? `${name} has a new public trip blog` : `${name} posted`,
      body: published ? `“${title}” is now public.` : `See what's new in “${title}”.`,
      payload: { blogTripId: tripId, localDate: job.data.localDate ?? null, since, published },
      dedupeKey: `person_posted:${author}:${new Date(since).toISOString().slice(0, 10)}`, requireDurable: true,
    });
  }
  const more = followers.length === FOLLOWERS_PER_RUN;
  if (!more && !rest.length) { await finishNotificationWork(job); return; }
  await finishNotificationWork(job, { dueAt: now + 1000, data: { ...job.data, authors: more ? authors : rest, cursor: more ? followers[followers.length - 1] : '' } });
};
