// Step 5 of docs/social-feed-and-stories-plan.md: the Home feed. The latest blog days, newest first,
// from trips the person is on, trips they are a Trip Follower of, and public blogs of people they
// blog-follow. Worked out when it is read; nothing is copied to followers.
//
// A blog follow gives no trip access: those cards hold public posts only, carry no trip id, and link
// to the public page. Whether each item may be shown is decided by viewerAccess, as everywhere else.
import { ensureUserFollowsTrip, ensureUserInTrip, listBlogFollowing, listFollowedTrips, listTrips, loadBlogVisibilityContext } from '../db';
import { homeFeedRepository } from '../blog/dayActivity';
import { blogEngagementRepository } from '../blog/engagementRepository';
import type { BlogEngagementSummary } from '../blog/engagementTypes';
import type { ActivityScope, DayEntry, FeedDay, FeedTrip } from '../blog/homeFeedTypes';
import { blogRepository } from '../blog/repository';
import { canViewItem, engagementAudiences, PUBLIC_VIEWER, viewerKey, viewerWithMembership, type BlogViewer } from '../blog/viewerAccess';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { getApiCacheSetting } from '../config/apiLimits';
import { logError, logInfo } from '../logger';
import { isBlogFollowingEnabled, listPublicTravelers } from './blogFollowService';
import { blogRenditionKey, createBlogReadUrl } from './blogStorageClient';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { isFeatureEnabled } from './entitlementService';
import { blockUser, getBlockedUserIds } from './userBlockService';
import { reportContent, isContentReportReason } from './contentReportService';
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
  contributionRef?: string;
};
export type FeedPage = { days: FeedCard[]; nextCursor: string | null };

const setting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('homeFeed', key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const scopeOf = (source: FeedSource): ActivityScope => source === 'blog' ? 'public' :
  source === 'follower' && getApiCacheSetting('homeFeed','useFollowersActivity') === 1 ? 'followers' : 'feed';
const DAY_MS = 86_400_000;
const EXCERPT_LENGTH = 220;

export const isHomeFeedEnabled = async (): Promise<boolean> => (await isFeatureEnabled('home_feed')) && (await isFeatureEnabled('trip_blog'));

// ---- Which trips ----------------------------------------------------------------------------

type SourceTrip = FeedTrip & { source: FeedSource; latest: string | null };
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
    .map((trip) => ({ ...trip, latest: trip.source === 'blog' ? trip.lastPublicPostAt : scopeOf(trip.source) === 'followers' ? trip.lastFollowersActivityAt : trip.lastActivityAt }))
    .filter(({ latest, startDate, endDate }) => latest && (latest >= since || Boolean(startDate && endDate && startDate <= today && today <= endDate)))
    .sort((a, b) => b.latest!.localeCompare(a.latest!))
    .slice(0, maxTrips);
};

// ---- Building cards -------------------------------------------------------------------------

type PublicTrip = { path: string; people: string[] };

/** Checked again for every page: the blog is public now, and someone the viewer follows is still on the trip. */
const publicTripFor = async (tripId: string, userId: string, followed: ReadonlySet<string>): Promise<PublicTrip | null> => {
  const context = await loadBlogVisibilityContext(tripId);
  if (!context?.members.some((member) => followed.has(member.userId))) return null;
  if (!(await evaluateBlogVisibility(tripId,new Date(),context)).isPublic) return null;
  const path = await blogRepository().getPublicPath(tripId);
  return path ? { path, people: (await listPublicTravelers(tripId, userId, context)).map((person) => person.displayName) } : null;
};

const plainText = (body: string): string =>
  body.replace(/<[^>]*>/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_#`>]+/g, '').replace(/\s+/g, ' ').trim();
const excerptOf = (entries: DayEntry[]): string | null => {
  const text = entries.map((entry) => (entry.kind === 'text' ? plainText(entry.body ?? '') : '')).find(Boolean) ?? '';
  return !text ? null : text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH).trimEnd()}…` : text;
};

type Draft = Omit<FeedCard, 'coverUrl' | 'people' | 'engagement'> & { day: FeedDay; cover: DayEntry | null; actionable: boolean; authorIds: string[]; publicTrip: PublicTrip | null };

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
    actionable: posted.some(entry => (entry.kind === 'text' || entry.mediaKind === 'photo') && Boolean(entry.uploaderUserId ?? entry.authorUserId) && (entry.uploaderUserId ?? entry.authorUserId) !== viewer.userId),
    authorIds: [...new Set(posted.map((entry) => entry.uploaderUserId ?? entry.authorUserId).filter((id): id is string => Boolean(id)))],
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
  const ids = [...new Set(drafts.filter(d => !d.publicTrip).flatMap(d => d.authorIds))];
  const [reports, blocking] = await Promise.all([isFeatureEnabled('content_reports'), isFeatureEnabled('user_blocking')]);
  const [engagement, coverUrls, names] = await Promise.all([
    engagementFor(userId, drafts),
    Promise.all(drafts.map(({ cover }) => (cover?.assetId && cover.uploaderUserId ? createBlogReadUrl(blogRenditionKey(cover.uploaderUserId, cover.assetId, 'thumb.jpg')) : null))),
    homeFeedRepository().authorNames(ids),
  ]);
  return drafts.map(({ day: _day, actionable, cover: _cover, authorIds: _authorIds, publicTrip: _publicTrip, ...card }, i) => ({
    ...card, coverUrl: coverUrls[i], people: _publicTrip?.people ?? _authorIds.map(id => names.get(id) ?? 'A traveler'),
    contributionRef: (reports || blocking) && actionable
      ? seal(userId,{v:3,exp:Date.now()+3600000,day:_day.id}) : undefined, engagement: engagement.get(card.id) ?? null,
  }));
};

const MAX_CACHED = 1000;
const firstPages = new Map<string, { expiresAt: number; days: FeedDay[] }>();
export const clearHomeFeedCacheForTesting = (): void => firstPages.clear();

const reserveReads = (units: number) => reserveApiUsageOrThrow({
  provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units, requireConfiguredLimit: true,
});

type Continuation = { v: 2; exp: number; b: FeedPosition | null; h: [string, number][] };
type Reference = { v: 3; exp: number; day: string; author?: string; kind?: 'item' | 'asset'; target?: string };
const cursorKey = (userId: string) => createHmac('sha256', getAuthSecret()).update('home-feed:' + userId).digest();
const seal = (userId: string, value: Continuation | Reference): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cursorKey(userId), iv);
  const body = cipher.update(JSON.stringify(value));
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString('base64url');
};

const unseal = (userId: string, token: string): Continuation | Reference | (FeedPosition & { v?: undefined }) => {
  if (token.length > 4096) throw Error('Too long');
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.toString('base64url') !== token) throw Error('Invalid encoding');
  const decipher = createDecipheriv('aes-256-gcm', cursorKey(userId), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(-16));
  const value = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
  if (value.v && !(value.exp > Date.now())) throw Error('Expired');
  return value;
};

const parseCursor = (userId: string, token: string | undefined | null, now: Date): Continuation => {
  const start: Continuation = { v: 2, exp: now.getTime()+DAY_MS, b: {activityAt: new Date(now.getTime()+60000).toISOString()}, h: [] };
  if (!token) return start;
  try {
    if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(token)) return {...start,b:{activityAt:new Date(token).toISOString()}};
    const value = unseal(userId, token);
    if (value.v === 2) return value;
    if (!value.v && value.activityAt) return {...start,b:value};
  } catch { /* A malformed or stale cursor requires a fresh page. */ }
  throw new HomeFeedError('Invalid cursor',400,'INVALID_CURSOR');
};

const listCandidates = async (trips: SourceTrip[], before: FeedPosition, limit: number, key?: string): Promise<FeedDay[]> => {
  const cached = key && firstPages.get(key);
  if (key && cached && cached.expiresAt > Date.now()) {
    firstPages.delete(key);
    firstPages.set(key,cached);
    return cached.days;
  }
  const days = async (scope: ActivityScope) => {
    const ids = trips.filter(t => scopeOf(t.source) === scope).map(t => t.tripId);
    return ids.length ? homeFeedRepository().listFeedDays(ids, scope, before, limit) : [];
  };
  const page = (await Promise.all([days('feed'), days('followers'), days('public')])).flat().sort(compareFeedDays).slice(0,limit);
  if (key) {
    if (firstPages.size >= MAX_CACHED) {
      for (const [id, row] of firstPages) if (row.expiresAt <= Date.now()) firstPages.delete(id);
      if (firstPages.size >= MAX_CACHED) firstPages.delete(firstPages.keys().next().value!);
    }
    firstPages.set(key,{expiresAt:Date.now()+setting('firstPageCacheSeconds',60)*1000,days:page});
  }
  return page;
};

const rank = (draft: Draft): FeedDay => ({ ...draft.day, activityAt: draft.postedAt });
const ordered = (a: Draft,b: Draft) => compareFeedDays(rank(a),rank(b));

async function scan(userId: string, now: Date, cursor: Continuation, options: { first?: boolean; refresh?: boolean; since?: string } = {}) {
  const digest = Boolean(options.since);
  await reserveReads(60);
  const viewers = await loadViewers(userId);
  const followed = await followedPeople(userId,viewers.traveler.blockedIds);
  const trips = (await activeTrips(userId,followed,now)).filter(t => !digest || t.source !== 'traveler');
  const byId = new Map(trips.map(t => [t.tripId,t]));
  const limit = digest ? 20 : setting('daysPerPage',20);
  const cap = setting('maxDaysCheckedPerRequest',60);
  // The latest activity is part of the key, so a day's first visible post is not missed until the page expires.
  const key = options.first ? JSON.stringify([userId,limit,cap,viewerKey(viewers.follower),trips.map(t=>[t.tripId,scopeOf(t.source),t.latest]).sort()]) : undefined;
  if (key && options.refresh) firstPages.delete(key);
  const pending = new Map<string,Draft>();
  const known = new Map<string,Promise<PublicTrip|null>>();
  const read = async (days: FeedDay[]) => {
    await Promise.all(days.map(day => (async () => {
      const trip = byId.get(day.tripId);
      if (!trip) return;
      let publicTrip: PublicTrip|null = null;
      if (trip.source === 'blog') {
        if (!known.has(day.tripId)) known.set(day.tripId,publicTripFor(day.tripId,userId,followed));
        publicTrip = await known.get(day.tripId)!;
        if (!publicTrip) return;
      }
      const draft = await draftCard(day,trip,viewers[trip.source],publicTrip);
      pending.delete(day.id);
      if (draft && (!options.since || draft.postedAt >= options.since)) pending.set(day.id,draft);
    })().catch(err => {
      // One unreadable day must not take the whole feed down. It is left out, never shown unchecked.
      pending.delete(day.id);
      logError(`[home-feed] could not read day ${day.id}`,err);
    })));
  };
  let before = cursor.b;
  let scanned = cursor.h.length;
  await reserveReads(2*followed.size + 8*trips.length + 8*scanned + 1);
  if (scanned) await read(await homeFeedRepository().daysById(cursor.h.map(([id])=>id)));
  let sorted = [...pending.values()].sort(ordered);
  let batch = 0;
  while (before && scanned < cap) {
    // No unread day can have a visible time later than its stored upper bound.
    if (sorted.length >= limit && (digest || compareFeedDays(rank(sorted[limit-1]),{...sorted[limit-1].day,...before}) <= 0)) break;
    const size = Math.min(Math.max(limit, 5),cap-scanned,40+limit-sorted.length);
    if (size <= 0) break;
    await reserveReads(size*9);
    const days = await listCandidates(trips,before,size,batch++ === 0 ? key : undefined);
    scanned += days.length;
    await read(days);
    const last = days[days.length-1];
    before = days.length < size || (options.since && last.activityAt < options.since) ? null : {activityAt:last.activityAt,id:last.id};
    sorted = [...pending.values()].sort(ordered);
  }
  if (digest) return {drafts:sorted.slice(0,limit), nextCursor:null};
  const safe = before ? sorted.filter(d=>compareFeedDays(rank(d),{...d.day,...before})<=0).length : sorted.length;
  const maxHeld = Math.min(40, Math.max(0,cap-1));
  const emit = Math.min(limit, Math.max(safe, sorted.length-maxHeld));
  if (emit > safe) logInfo('[home-feed] held day overflow');
  const held = sorted.slice(emit);
  const nextCursor = before || held.length ? seal(userId,{...cursor,b:before,h:held.map(d=>[d.day.id,Date.parse(d.postedAt)])}) : null;
  if (!emit && nextCursor) logInfo('[home-feed] empty page with continuation');
  return {drafts:sorted.slice(0,emit),nextCursor};
}

export const getHomeFeed = async (userId: string, options: { cursor?: string | null; refresh?: boolean } = {}): Promise<FeedPage> => {
  if (!(await isHomeFeedEnabled())) throw new HomeFeedError('Not found',404,'FEATURE_DISABLED');
  const now = new Date();
  const cursor = parseCursor(userId,options.cursor,now);
  await reserveHomeFeedRateLimit(userId);
  await reserveApiUsageOrThrow({provider:'TRIP_BLOG_SOCIAL_API',caller:'BLOG_DOCUMENT_READ',requireConfiguredLimit:true});
  const result = await scan(userId,now,cursor,{first:!options.cursor,refresh:options.refresh});
  return {days:await finishCards(userId,result.drafts),nextCursor:result.nextCursor};
};

export const countNewFollowedDays = async (userId: string, since: string, until: string): Promise<number> => {
  const now = new Date(until);
  const result = await scan(userId,now,{v:2,exp:now.getTime(),b:{activityAt:until},h:[]},{since});
  return result.drafts.length;
};

const unavailable = () => new HomeFeedError('This contribution is no longer available.',404);
const contributionAuthor = (entry: DayEntry) => entry.uploaderUserId ?? entry.authorUserId;

// Resolve again on every tap and mutation. A reference identifies content, never grants access.
async function contributions(userId: string, token: unknown, action: boolean) {
  if (typeof token !== 'string' || !(await isHomeFeedEnabled())) throw unavailable();
  let ref: Reference;
  try {
    const value = unseal(userId, token);
    if (value.v !== 3 || Boolean(value.target) !== action) throw unavailable();
    ref = value;
  } catch { throw unavailable(); }
  await reserveHomeFeedRateLimit(userId);
  await reserveApiUsageOrThrow({provider:'TRIP_BLOG_SOCIAL_API',caller:'BLOG_DOCUMENT_READ',requireConfiguredLimit:true});
  await reserveReads(20);
  const [day] = await homeFeedRepository().daysById([ref.day]);
  if (!day) throw unavailable();
  const blocked = await getBlockedUserIds(userId,true);
  let source: FeedSource | null = null;
  if (await ensureUserInTrip(day.tripId, userId)) source = 'traveler';
  else if (await ensureUserFollowsTrip(day.tripId, userId)) source = 'follower';
  else {
    const followed = await followedPeople(userId,blocked);
    if (followed.size) {
      await reserveReads(2*followed.size + 10);
      if (await publicTripFor(day.tripId,userId,followed)) source = 'blog';
    }
  }
  if (!source) throw unavailable();
  const viewer = source === 'blog'
    ? { ...PUBLIC_VIEWER, userId, blockedIds: blocked }
    : await viewerWithMembership(userId, source);
  const entries = (await homeFeedRepository().loadDayEntries(day)).filter(entry => {
    const author = contributionAuthor(entry);
    return author && author !== userId && !entry.fromItinerary &&
      (entry.mediaKind === 'photo' || (entry.kind === 'text' && plainText(entry.body ?? ''))) &&
      (source !== 'blog' || entry.audience === 'public') && canViewItem(viewer,entry,entry.uploaderUserId);
  });
  if (!entries.length) throw unavailable();
  return {entries,ref,tripId:day.tripId};
}

export async function getContributions(userId: string, token: unknown) {
  const [blocking,reporting] = await Promise.all([isFeatureEnabled('user_blocking'),isFeatureEnabled('content_reports')]);
  if (!blocking && !reporting) throw unavailable();
  const {entries,ref} = await contributions(userId,token,false);
  const authors = [...new Set(entries.map(entry => contributionAuthor(entry)!))];
  const names = await homeFeedRepository().authorNames(authors);
  const people = await Promise.all(authors.map(async author => ({
    name: names.get(author) ?? 'A traveler',
    posts: await Promise.all(entries.filter(entry => contributionAuthor(entry)===author).map(async entry => ({
      ref: seal(userId,{...ref,author,kind:entry.assetId ? 'asset':'item',target:entry.assetId ?? entry.itemId}),
      photo: Boolean(entry.assetId),
      label: entry.assetId ? entry.altText || 'Photo' : excerptOf([entry]),
      thumbnail: entry.assetId ? await createBlogReadUrl(blogRenditionKey(author,entry.assetId,'thumb.jpg')) : null,
    }))),
  })));
  return {people,blocking,reporting};
}

export async function actOnContribution(userId: string, token: unknown, action: 'block'|'report', reason: unknown, detail?: unknown) {
  const {entries,ref,tripId} = await contributions(userId,token,true);
  if (!ref.kind || !ref.author || !ref.target || !entries.some(entry =>
    contributionAuthor(entry)===ref.author && (ref.kind === 'asset' ? entry.assetId : entry.itemId)===ref.target)) throw unavailable();
  if (action === 'block') {
    await blockUser(userId,ref.author);
    return {blocked:true};
  }
  if (!isContentReportReason(reason)) throw new HomeFeedError('Choose a reason',400);
  await reportContent(userId,{tripId,targetId:ref.target,targetKind:ref.kind,reason,detail:detail == null ? null : String(detail)});
  return {reported:true};
}
