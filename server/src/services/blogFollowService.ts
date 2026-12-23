// Step 3 of docs/social-feed-and-stories-plan.md: following a person's public trip blogs, and the
// public profile page that lists them.
//
// A blog follow is not a Trip Follower. It never gives access to a trip: everything shown here is
// already public under the trip blog visibility rules (blogVisibilityService). People under 16, or
// whose age we don't know, have no profile and can't be followed.
import {
  countBlogFollowing,
  createBlogFollow,
  deleteBlogFollow,
  findUserByIdentifier,
  getBlogFollow,
  getUserAgeVerificationRecord,
  getUserById,
  getWebUserProfile,
  isBlogFollowing,
  listBlogFollowers,
  listBlogFollowing,
  listTrips,
  loadBlogVisibilityContext,
  setBlogFollowPostAlerts,
} from '../db';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { blogRepository } from '../blog/repository';
import { getApiCacheSetting } from '../config/apiLimits';
import { isFeatureEnabled } from './entitlementService';
import { reserveBlogFollowRateLimit } from './httpRateLimitService';
import { notify } from './notificationService';
import { arePostAlertsAvailable } from './postAlertQueue';
import { getBlockedUserIds, isBlockedBetween } from './userBlockService';
import { logError } from '../logger';

export class BlogFollowError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'BlogFollowError';
  }
}

const setting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('blogFollowing', key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const HANDLE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MIN_AGE = 16;

export type PersonSummary = { handle: string; displayName: string };
export type ProfileTrip = { title: string; path: string; coverUrl: string | null; startDate: string | null; postCount: number };
export type PublicProfile = PersonSummary & { trips: ProfileTrip[] };

export const isBlogFollowingEnabled = (): Promise<boolean> => isFeatureEnabled('blog_following');

const assertEnabled = async (): Promise<void> => {
  if (!(await isBlogFollowingEnabled())) throw new BlogFollowError('Not found', 404, 'FEATURE_DISABLED');
};

const ageOn = (dateOfBirth: string, today: string): number =>
  Number(today.slice(0, 4)) - Number(dateOfBirth.slice(0, 4)) - (today.slice(5) < dateOfBirth.slice(5) ? 1 : 0);

/** 16 or older by a known date of birth, the same rule that lets a trip blog be public. */
const isOldEnough = async (userId: string): Promise<boolean> => {
  try {
    const record = await getUserAgeVerificationRecord(userId);
    const dob = String(record?.dateOfBirth ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return false;
    return ageOn(dob, new Date().toISOString().slice(0, 10)) >= MIN_AGE;
  } catch {
    return false;
  }
};

const handleOf = (user: { username?: string | null } | null | undefined): string => String(user?.username ?? '').toLowerCase();

/** First name and last initial: enough to recognise someone, without their full name on a public page. */
export const publicNameFor = async (userId: string, fallback: string): Promise<string> => {
  let first = '', last = '';
  try {
    const profile = await getWebUserProfile(userId);
    first = String(profile?.firstName ?? '').trim();
    last = String(profile?.lastName ?? '').trim();
  } catch {
    // No profile row: fall back to the users row below.
  }
  if (!first) {
    const user = await getUserById(userId).catch(() => null);
    first = String(user?.firstName ?? '').trim();
    last = last || String(user?.lastName ?? '').trim();
  }
  if (!first) return fallback;
  return last ? `${first} ${last.charAt(0).toUpperCase()}.` : first;
};

const summaryFor = async (userId: string): Promise<PersonSummary | null> => {
  const user = await getUserById(userId).catch(() => null);
  const handle = handleOf(user);
  if (!user || !handle) return null;
  return { handle, displayName: await publicNameFor(userId, handle) };
};

/** The person behind a handle, if they may have a profile. Never looks anyone up by email. */
const findPerson = async (rawHandle: string, { requireAge = true } = {}): Promise<{ userId: string; handle: string } | null> => {
  const handle = String(rawHandle ?? '').trim().toLowerCase();
  if (!HANDLE.test(handle)) return null;
  const user = await findUserByIdentifier(handle).catch(() => null);
  if (!user?.id || handleOf(user) !== handle) return null;
  if (requireAge && !(await isOldEnough(String(user.id)))) return null;
  return { userId: String(user.id), handle };
};

/** Resolve a public handle for a safety action without exposing account ids to clients. */
export const profileTargetId = async (viewerId: string, handle: string): Promise<string | null> => {
  if (!(await isBlogFollowingEnabled())) return null;
  const person = await findPerson(handle, { requireAge: false });
  if (!person || await isBlockedBetween(viewerId, person.userId)) return null;
  // Someone with no profile (under 16, or age unknown) can still be blocked by a person they follow.
  if (!(await isOldEnough(person.userId)) && !(await isBlogFollowing(person.userId, viewerId))) return null;
  return person.userId;
};

// ---- Profile -------------------------------------------------------------------------------

const profileCache = new Map<string, { expiresAt: number; tripIds: string[] }>();
export const clearBlogProfileCacheForTesting = (): void => profileCache.clear();

const tripDate = (trip: { startDate?: string | null }): string => String(trip.startDate ?? '');

/** A trip the person travels on whose blog is public now and has at least one public post. */
const profileTripFor = async (tripId: string, userId: string): Promise<ProfileTrip | null> => {
  const context = await loadBlogVisibilityContext(tripId);
  if (!context?.members.some((member) => member.userId === userId)) return null;
  const visibility = await evaluateBlogVisibility(tripId, new Date(), context);
  if (!visibility.isPublic) return null;
  const path = await blogRepository().getPublicPath(tripId);
  if (!path) return null;
  // The same projection the public page serves, so the profile can never show more than the page.
  const { loadPublicBlogDocument } = await import('../routes/publicBlogRoutes');
  const document = await loadPublicBlogDocument(tripId);
  if (!document) return null;
  const postCount = (document.days ?? []).reduce((sum: number, day: any) => sum + (day.items?.length ?? 0), 0) + (document.tripPhotos?.length ?? 0);
  if (!postCount) return null;
  return { title: String(document.title ?? 'Trip Blog'), path, coverUrl: document.cover?.url ?? null, startDate: visibility.startDate ?? null, postCount };
};

const buildProfile = async (userId: string, handle: string): Promise<PublicProfile> => {
  const maxTrips = setting('profileMaxTrips', 24);
  // Cache only candidate ids. Opt-outs, removals and moderation must affect the next response.
  let cached = profileCache.get(userId);
  if (!cached || cached.expiresAt <= Date.now()) {
    const trips = (await listTrips(userId)).sort((a, b) => tripDate(b).localeCompare(tripDate(a)));
    cached = {
      expiresAt: Date.now() + setting('profileCacheSeconds', 60) * 1000,
      tripIds: trips.slice(0, maxTrips * 2).map(trip => String(trip.id)),
    };
    if (profileCache.size >= 1000) profileCache.clear();
    profileCache.set(userId, cached);
  }
  const tiles: ProfileTrip[] = [];
  // Look at a bounded number of the person's most recent trips; each check reads the trip's blog.
  for (const tripId of cached.tripIds) {
    if (tiles.length >= maxTrips) break;
    try {
      const tile = await profileTripFor(tripId, userId);
      if (tile) tiles.push(tile);
    } catch (err) {
      logError(`[blog-follow] could not check trip ${tripId} for a profile`, err);
    }
  }
  return { handle, displayName: await publicNameFor(userId, handle), trips: tiles };
};

/** `postAlerts` is null when it can't be used: not following, or alerts are switched off. */
export type ProfileView = PublicProfile & { viewer: { signedIn: boolean; isSelf: boolean; following: boolean; postAlerts: boolean | null } };

/** The public profile. Everyone gets the same grid; a signed-in person blocked either way gets 404. */
export const getPublicProfile = async (rawHandle: string, viewerUserId: string | null): Promise<ProfileView> => {
  await assertEnabled();
  const person = await findPerson(rawHandle);
  if (!person) throw new BlogFollowError('Profile not found', 404);
  if (viewerUserId && viewerUserId !== person.userId && await isBlockedBetween(viewerUserId, person.userId)) {
    throw new BlogFollowError('Profile not found', 404);
  }
  const profile = await buildProfile(person.userId, person.handle);
  const isSelf = viewerUserId === person.userId;
  const follow = viewerUserId && !isSelf ? await getBlogFollow(viewerUserId, person.userId) : null;
  const postAlerts = follow && await arePostAlertsAvailable() ? follow.postAlerts : null;
  return { ...profile, viewer: { signedIn: Boolean(viewerUserId), isSelf, following: Boolean(follow), postAlerts } };
};

// ---- Following ------------------------------------------------------------------------------

export const followPerson = async (viewerUserId: string, rawHandle: string): Promise<{ following: true; handle: string; postAlerts: boolean | null }> => {
  await assertEnabled();
  const person = await findPerson(rawHandle);
  if (!person) throw new BlogFollowError('Profile not found', 404);
  if (person.userId === viewerUserId) throw new BlogFollowError('You can\'t follow yourself', 400);
  // A block either way looks the same as a profile that doesn't exist.
  if (await isBlockedBetween(viewerUserId, person.userId)) throw new BlogFollowError('Profile not found', 404);
  const alertsAvailable = await arePostAlertsAvailable();
  const existing = await getBlogFollow(viewerUserId, person.userId);
  if (existing) return { following: true, handle: person.handle, postAlerts: alertsAvailable ? existing.postAlerts : null };
  const max = setting('maxFollowingPerUser', 300);
  if (await countBlogFollowing(viewerUserId) >= max) {
    throw new BlogFollowError(`You can follow up to ${max} people. Unfollow someone to follow someone new.`, 409, 'FOLLOW_LIMIT_REACHED');
  }
  await reserveBlogFollowRateLimit(viewerUserId);
  if (await createBlogFollow(viewerUserId, person.userId)) {
    // Once per pair of people, so following again and again can't be used to pester someone.
    await notify({
      userIds: [person.userId], category: 'new_follower', actorUserId: viewerUserId,
      title: 'You have a new blog follower',
      body: `${await publicNameFor(viewerUserId, 'Someone')} now follows your public trip blogs. You can remove or block followers in Account → Privacy.`,
      dedupeKey: `new_follower:${viewerUserId}:${person.userId}`,
    });
  }
  return { following: true, handle: person.handle, postAlerts: alertsAvailable ? false : null };
};

/** "Notify me about new posts" for one person I follow. */
export const setPostAlerts = async (viewerUserId: string, rawHandle: string, postAlerts: boolean): Promise<{ postAlerts: boolean }> => {
  await assertEnabled();
  if (!(await arePostAlertsAvailable())) throw new BlogFollowError('Post alerts are not available', 404, 'FEATURE_DISABLED');
  const person = await findPerson(rawHandle, { requireAge: false });
  if (!person) throw new BlogFollowError('Profile not found', 404);
  await reserveBlogFollowRateLimit(viewerUserId);
  if (!(await setBlogFollowPostAlerts(viewerUserId, person.userId, postAlerts))) throw new BlogFollowError('Follow this person first', 409, 'NOT_FOLLOWING');
  return { postAlerts };
};

export const unfollowPerson = async (viewerUserId: string, rawHandle: string): Promise<void> => {
  await assertEnabled();
  // Someone who no longer qualifies for a profile can still be unfollowed.
  const person = await findPerson(rawHandle, { requireAge: false });
  if (!person) throw new BlogFollowError('Profile not found', 404);
  await reserveBlogFollowRateLimit(viewerUserId);
  await deleteBlogFollow(viewerUserId, person.userId);
};

export const removeBlogFollower = async (viewerUserId: string, rawHandle: string): Promise<void> => {
  await assertEnabled();
  const person = await findPerson(rawHandle, { requireAge: false });
  if (!person) throw new BlogFollowError('Follower not found', 404);
  await deleteBlogFollow(person.userId, viewerUserId);
};

export type FollowListEntry = PersonSummary & { since: string; postAlerts?: boolean | null };

const toEntries = async (rows: Array<{ userId: string; since: string; postAlerts?: boolean | null }>, viewerUserId: string): Promise<FollowListEntry[]> => {
  const blocked = await getBlockedUserIds(viewerUserId);
  const entries = await Promise.all(rows.filter((row) => !blocked.has(row.userId)).map(async (row) => {
    const summary = await summaryFor(row.userId);
    return summary ? { ...summary, since: row.since, ...(row.postAlerts === undefined ? {} : { postAlerts: row.postAlerts }) } : null;
  }));
  return entries.filter((entry): entry is FollowListEntry => Boolean(entry));
};

export const listPeopleIFollow = async (viewerUserId: string): Promise<FollowListEntry[]> => {
  await assertEnabled();
  const rows = await listBlogFollowing(viewerUserId, setting('followListPageSize', 500));
  const alertsAvailable = await arePostAlertsAvailable();
  return toEntries(rows.map((row) => ({ userId: row.followedUserId, since: row.createdAt, postAlerts: alertsAvailable ? row.postAlerts : null })), viewerUserId);
};

export const listMyBlogFollowers = async (viewerUserId: string): Promise<FollowListEntry[]> => {
  await assertEnabled();
  const rows = await listBlogFollowers(viewerUserId, setting('followListPageSize', 500));
  return toEntries(rows.map((row) => ({ userId: row.followerUserId, since: row.createdAt })), viewerUserId);
};

/** Called when one person blocks another: blog follows go in both directions. */
export const removeBlogFollowsBetween = async (a: string, b: string): Promise<void> => {
  await Promise.all([deleteBlogFollow(a, b), deleteBlogFollow(b, a)]);
};

// ---- Public trip page -----------------------------------------------------------------------

export type PublicTraveler = PersonSummary & { following: boolean; isSelf: boolean };

/**
 * The travellers shown on a public trip blog, each with a Follow button (decisions 1 and 2). Only
 * called once the trip's blog has been checked as public, so every traveller on it is 16 or older.
 */
export const listPublicTravelers = async (tripId: string, viewerUserId: string | null, loaded?: Awaited<ReturnType<typeof loadBlogVisibilityContext>>): Promise<PublicTraveler[]> => {
  if (!(await isBlogFollowingEnabled())) return [];
  const context = loaded ?? await loadBlogVisibilityContext(tripId);
  if (!context) return [];
  const blocked = viewerUserId ? await getBlockedUserIds(viewerUserId) : new Set<string>();
  const travelers = await Promise.all(context.members.filter((member) => !blocked.has(member.userId)).map(async (member) => {
    if (!(await isOldEnough(member.userId))) return null;
    const summary = await summaryFor(member.userId);
    if (!summary) return null;
    const isSelf = viewerUserId === member.userId;
    const following = Boolean(viewerUserId && !isSelf && await isBlogFollowing(viewerUserId, member.userId));
    return { ...summary, following, isSelf };
  }));
  return travelers.filter((traveler): traveler is PublicTraveler => Boolean(traveler));
};
