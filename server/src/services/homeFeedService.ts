// Step 5 of docs/social-feed-and-stories-plan.md: the Home feed. The latest blog days, newest first,
// from trips the person is on, trips they are a Trip Follower of, and public blogs of people they
// blog-follow. Worked out when it is read; nothing is copied to followers.
//
// A blog follow gives no trip access: those cards hold public posts only, carry no trip id, and link
// to the public page. Whether each item may be shown is decided by viewerAccess, as everywhere else.
import { listBlogFollowing, listFollowedTrips, listTrips, loadBlogVisibilityContext } from '../db';
import { homeFeedRepository } from '../blog/dayActivity';
import { blogEngagementRepository } from '../blog/engagementRepository';
import type { BlogEngagementSummary } from '../blog/engagementTypes';
import type { ActivityScope, DayEntry, FeedDay, FeedTrip } from '../blog/homeFeedTypes';
import { blogRepository } from '../blog/repository';
import { canViewItem, engagementAudiences, PUBLIC_VIEWER, viewerKey, viewerWithMembership, type BlogViewer } from '../blog/viewerAccess';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { getApiCacheSetting } from '../config/apiLimits';
import { logError } from '../logger';
import { isBlogFollowingEnabled, listPublicTravelers, publicNameFor } from './blogFollowService';
import { blogRenditionKey, createBlogReadUrl } from './blogStorageClient';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { isFeatureEnabled } from './entitlementService';
import { reserveHomeFeedRateLimit } from './httpRateLimitService';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'crypto';
import { getAuthSecret } from '../authConfig';
import { compareFeedDays, type FeedPosition } from '../blog/homeFeedTypes';

export class HomeFeedError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'HomeFeedError';
  }
}

/** Why a card is in the feed: a trip I'm on, a trip I Trip-Follow, or a public blog of someone I follow. */
export type FeedSource = 'traveler' | 'follower' | 'blog';

export type FeedCard = {
  id: string;
  source: FeedSource;
  localDate: string;
  tripTitle: string;
  headline: string | null;
  excerpt: string | null;
  coverUrl: string | null;
  coverAlt: string | null;
  photoCount: number;
  people: string[];
  postedAt: string;
  /** For trips the person can open. Never set on a blog card. */
  tripId: string | null;
  dayId: string | null;
  /** For blog cards: the public page. */
  publicPath: string | null;
  engagement: BlogEngagementSummary | null;
};
export type FeedPage = { days: FeedCard[]; nextCursor: string | null };

const setting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('homeFeed', key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const DAY_MS = 86_400_000;
const EXCERPT_LENGTH = 220;

export const isHomeFeedEnabled = async (): Promise<boolean> => (await isFeatureEnabled('home_feed')) && (await isFeatureEnabled('trip_blog'));

// ---- Which trips ----------------------------------------------------------------------------

type SourceTrip = FeedTrip & { source: FeedSource };
type Viewers = Record<'traveler' | 'follower' | 'blog', BlogViewer>;

const loadViewers = async (userId: string): Promise<Viewers> => {
  const [traveler, follower] = await Promise.all([viewerWithMembership(userId, 'traveler'), viewerWithMembership(userId, 'follower')]);
  // Used only on trips whose blog has just been checked as public.
  return { traveler, follower, blog: { ...PUBLIC_VIEWER, userId, blockedIds: traveler.blockedIds } };
};

const followedPeople = async (userId: string, blockedIds: ReadonlySet<string>): Promise<Set<string>> =>
  (await isBlogFollowingEnabled())
    ? new Set((await listBlogFollowing(userId, setting('maxFollowedPeople', 300))).map((row) => row.followedUserId).filter((id) => !blockedIds.has(id)))
    : new Set();

/** The trips worth reading: under way, or posted to within the window. Most recently posted to first. */
const activeTrips = async (userId: string, followed: ReadonlySet<string>, now: Date): Promise<SourceTrip[]> => {
  const maxTrips = setting('maxActiveTrips', 60), maxChecked = setting('maxTripsChecked', 200);
  const [mine, following, publicTrips] = await Promise.all([
    listTrips(userId),
    listFollowedTrips(userId),
    followed.size ? homeFeedRepository().listPublicTripsOf([...followed], maxTrips) : Promise.resolve([]),
  ]);
  const sources = new Map<string, FeedSource>();
  // Latest trips first, so the cap on trips looked at drops the oldest.
  for (const trip of [...mine].sort((a, b) => String(b.startDate ?? '').localeCompare(String(a.startDate ?? '')))) sources.set(String(trip.id), 'traveler');
  for (const trip of following) if (!sources.has(trip.tripId)) sources.set(trip.tripId, 'follower');
  const withAccess = [...sources.keys()].slice(0, maxChecked);
  const blogOnly = publicTrips.filter((tripId) => !sources.has(tripId));
  for (const tripId of blogOnly) sources.set(tripId, 'blog');

  const today = now.toISOString().slice(0, 10);
  const since = new Date(now.getTime() - setting('activeWindowDays', 30) * DAY_MS).toISOString();
  return (await homeFeedRepository().listFeedTrips([...withAccess, ...blogOnly]))
    .map((trip) => ({ ...trip, source: sources.get(trip.tripId)! }))
    .map((trip) => ({ trip, latest: trip.source === 'blog' ? trip.lastPublicPostAt : trip.lastActivityAt }))
    .filter(({ trip, latest }) => latest && (latest >= since || Boolean(trip.startDate && trip.endDate && trip.startDate <= today && today <= trip.endDate)))
    .sort((a, b) => b.latest!.localeCompare(a.latest!))
    .slice(0, maxTrips)
    .map(({ trip }) => trip);
};

// ---- Building cards -------------------------------------------------------------------------

type PublicTrip = { path: string; people: string[] };

/** Checked again for every page: the blog is public now, and someone the viewer follows is still on the trip. */
const publicTripFor = async (tripId: string, userId: string, followed: ReadonlySet<string>): Promise<PublicTrip | null> => {
  const context = await loadBlogVisibilityContext(tripId);
  if (!context?.members.some((member) => followed.has(member.userId))) return null;
  if (!(await evaluateBlogVisibility(tripId)).isPublic) return null;
  const path = await blogRepository().getPublicPath(tripId);
  return path ? { path, people: (await listPublicTravelers(tripId, userId)).map((person) => person.displayName) } : null;
};

const plainText = (body: string): string =>
  body.replace(/<[^>]*>/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_#`>]+/g, '').replace(/\s+/g, ' ').trim();
const excerptOf = (entries: DayEntry[]): string | null => {
  const text = entries.map((entry) => (entry.kind === 'text' ? plainText(entry.body ?? '') : '')).find(Boolean) ?? '';
  return !text ? null : text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH).trimEnd()}…` : text;
};

type Draft = Omit<FeedCard, 'coverUrl' | 'people' | 'engagement'> & { day: FeedDay; cover: DayEntry | null; authorIds: string[]; publicTrip: PublicTrip | null };

const draftCard = async (day: FeedDay, trip: SourceTrip, viewer: BlogViewer, publicTrip: PublicTrip | null): Promise<Draft | null> => {
  const isBlog = trip.source === 'blog';
  const visible = (await homeFeedRepository().loadDayEntries(day))
    // The public page leaves out old items with no stored audience, so blog cards do too.
    .filter((entry) => (!isBlog || entry.audience === 'public') && canViewItem(viewer, entry, entry.uploaderUserId));
  const posted = visible.filter((entry) => !entry.fromItinerary && (entry.kind === 'media' || Boolean(plainText(entry.body ?? ''))));
  // Nothing here was posted for this viewer. Leaving the day out also avoids hinting at a hidden post.
  if (!posted.length) return null;
  const photos = visible.filter((entry) => entry.mediaKind === 'photo');
  const cover = photos.find((photo) => photo.assetId === day.coverAssetId) ?? photos[0] ?? null;
  return {
    day, cover, publicTrip,
    id: `${isBlog ? 'blog' : 'trip'}:${isBlog ? `${publicTrip!.path}/${day.localDate}` : day.id}`,
    source: trip.source,
    localDate: day.localDate,
    tripTitle: (isBlog ? trip.blogTitle : null) ?? trip.name,
    headline: day.headline,
    excerpt: excerptOf(posted) ?? excerptOf(visible),
    coverAlt: cover?.altText ?? null,
    photoCount: photos.length,
    authorIds: [...new Set(posted.map((entry) => entry.authorUserId).filter((id): id is string => Boolean(id)))],
    // Of what this viewer can see, not of the day: a later hidden post must not show in the time.
    postedAt: posted.reduce((latest, entry) => (entry.postedAt > latest ? entry.postedAt : latest), ''),
    tripId: isBlog ? null : trip.tripId,
    dayId: isBlog ? null : day.id,
    publicPath: publicTrip?.path ?? null,
  };
};

const engagementFor = async (userId: string, drafts: Draft[]): Promise<Map<string, BlogEngagementSummary>> => {
  const found = new Map<string, BlogEngagementSummary>();
  if (!(await isFeatureEnabled('trip_blog_social_layer')) || !(await isFeatureEnabled('trip_blog_reactions'))) return found;
  const publicEngagement = await isFeatureEnabled('trip_blog_public_engagement');
  const target = (draft: Draft) => ({ targetKind: 'day' as const, targetId: draft.day.id });
  await Promise.all((['traveler', 'follower', 'blog'] as const).map(async (source) => {
    const group = drafts.filter((draft) => draft.source === source);
    if (!group.length || (source === 'blog' && !publicEngagement)) return;
    const membership = source === 'blog' ? 'public' : source;
    // A reaction on a public page belongs to a browser, not an account. The app marks this browser's own.
    const summaries = await blogEngagementRepository().getEngagementSummaries(source === 'blog' ? null : userId, group.map(target), engagementAudiences(membership, null));
    for (const draft of group) found.set(draft.id, summaries[`day:${draft.day.id}`]);
  }));
  return found;
};

const finishCards = async (userId: string, drafts: Draft[]): Promise<FeedCard[]> => {
  const names = new Map<string, Promise<string>>();
  const nameOf = (id: string) => {
    if (!names.has(id)) names.set(id, publicNameFor(id, 'A traveler'));
    return names.get(id)!;
  };
  const [engagement, coverUrls, people] = await Promise.all([
    engagementFor(userId, drafts),
    Promise.all(drafts.map(({ cover }) => (cover?.assetId && cover.uploaderUserId ? createBlogReadUrl(blogRenditionKey(cover.uploaderUserId, cover.assetId, 'thumb.jpg')) : null))),
    Promise.all(drafts.map((draft) => draft.publicTrip?.people ?? Promise.all(draft.authorIds.map(nameOf)))),
  ]);
  return drafts.map(({ day: _day, cover: _cover, authorIds: _authorIds, publicTrip: _publicTrip, ...card }, i) => ({
    ...card, coverUrl: coverUrls[i], people: people[i], engagement: engagement.get(card.id) ?? null,
  }));
};

/** Reads one page of days and keeps the ones this viewer may see. */
const readDrafts = async (userId: string, trips: SourceTrip[], viewers: Viewers, followed: ReadonlySet<string>, before: FeedPosition, limit: number,
  publicTrips: Map<string, Promise<PublicTrip | null>>, cacheKey?: string): Promise<{ drafts: Draft[]; nextBefore: FeedPosition | null }> => {
  const byId = new Map(trips.map((trip) => [trip.tripId, trip]));
  const days = (scope: ActivityScope) => {
    const ids = trips.filter((trip) => (trip.source === 'blog') === (scope === 'public')).map((trip) => trip.tripId);
    return ids.length ? homeFeedRepository().listFeedDays(ids, scope, before, limit) : Promise.resolve([]);
  };
  // Cache only day candidates. Never reuse a previous authorization decision or excerpt.
  const cached = cacheKey ? firstPages.get(cacheKey) : undefined;
  let page: FeedDay[];
  if (cached && cached.expiresAt > Date.now()) {
    page = cached.days;
  } else {
    page = (await Promise.all([days('feed'), days('public')])).flat().sort(compareFeedDays).slice(0, limit);
    if (cacheKey) {
      if (firstPages.size >= MAX_CACHED) firstPages.clear();
      firstPages.set(cacheKey, { expiresAt: Date.now() + setting('firstPageCacheSeconds', 60) * 1000, days: page });
    }
  }
  const drafts = await Promise.all(page.map(async (day) => {
    const trip = byId.get(day.tripId)!;
    try {
      let publicTrip: PublicTrip | null = null;
      if (trip.source === 'blog') {
        if (!publicTrips.has(day.tripId)) publicTrips.set(day.tripId, publicTripFor(day.tripId, userId, followed));
        publicTrip = await publicTrips.get(day.tripId)!;
        if (!publicTrip) return null;
      }
      return await draftCard(day, trip, viewers[trip.source], publicTrip);
    } catch (err) {
      logError(`[home-feed] could not read day ${day.id}`, err);
      return null;
    }
  }));
  return { drafts: drafts.filter((draft): draft is Draft => Boolean(draft)), nextBefore: page.length >= limit ? page[page.length - 1] : null };
};

// ---- Pages ----------------------------------------------------------------------------------

const MAX_CACHED = 1000;
const firstPages = new Map<string, { expiresAt: number; days: FeedDay[] }>();
export const clearHomeFeedCacheForTesting = (): void => firstPages.clear();

// The boundary may belong to a private day. Keep both its timestamp and id opaque.
const cursorKey = (userId: string) => createHmac('sha256', getAuthSecret()).update('home-feed:' + userId).digest();
const encodeCursor = (userId: string, { activityAt, id }: FeedPosition): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cursorKey(userId), iv);
  const body = cipher.update(JSON.stringify({ activityAt, id }));
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString('base64url');
};

const parseCursor = (userId: string, cursor?: string | null): FeedPosition | null => {
  if (!cursor) return null;
  // Accept timestamp-only cursors from older clients.
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(cursor) && Number.isFinite(Date.parse(cursor))) {
    return { activityAt: new Date(cursor).toISOString() };
  }
  try {
    const bytes = Buffer.from(cursor, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', cursorKey(userId), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
  } catch {
    throw new HomeFeedError('Invalid cursor', 400);
  }
};

export const getHomeFeed = async (userId: string, options: { cursor?: string | null; refresh?: boolean } = {}): Promise<FeedPage> => {
  if (!(await isHomeFeedEnabled())) throw new HomeFeedError('Not found', 404, 'FEATURE_DISABLED');
  const cursor = parseCursor(userId, options.cursor);
  await reserveHomeFeedRateLimit(userId);
  const now = new Date();
  const viewers = await loadViewers(userId);

  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DOCUMENT_READ', requireConfiguredLimit: true });
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: 20, requireConfiguredLimit: true });
  const followed = await followedPeople(userId, viewers.traveler.blockedIds);
  const trips = await activeTrips(userId, followed, now);
  const limit = setting('daysPerPage', 20);
  const cacheKey = JSON.stringify([userId, limit, viewerKey(viewers.follower), trips.map(t => [t.tripId, t.source]).sort()]);
  if (options.refresh) firstPages.delete(cacheKey);
  const drafts: Draft[] = [];
  const publicTrips = new Map<string, Promise<PublicTrip | null>>();
  // Just ahead of now: a post saved in this same millisecond still belongs on the first page.
  let before: FeedPosition | null = cursor ?? { activityAt: new Date(now.getTime() + 60_000).toISOString() };
  // Days the viewer can't see leave gaps, so read a little further, but never without a limit.
  for (let read = 0; read < 3 && before && drafts.length < limit / 2; read += 1) {
    const result = await readDrafts(userId, trips, viewers, followed, before, limit - drafts.length, publicTrips, !cursor && !read ? cacheKey : undefined);
    drafts.push(...result.drafts);
    before = result.nextBefore;
  }
  drafts.sort((a, b) => b.postedAt.localeCompare(a.postedAt));
  return { days: await finishCards(userId, drafts), nextCursor: before ? encodeCursor(userId, before) : null };
};

/** For the daily summary: days with something new for this person, on trips and blogs they follow (not their own trips). Stops at 20. */
export const countNewFollowedDays = async (userId: string, since: string, until: string): Promise<number> => {
  const viewers = await loadViewers(userId);
  const followed = await followedPeople(userId, viewers.traveler.blockedIds);
  const trips = (await activeTrips(userId, followed, new Date(until))).filter((trip) => trip.source !== 'traveler');
  // A day posted to again after `until` is left for the next summary.
  const { drafts } = await readDrafts(userId, trips, viewers, followed, { activityAt: until }, 20, new Map());
  return drafts.filter((draft) => draft.postedAt >= since).length;
};
