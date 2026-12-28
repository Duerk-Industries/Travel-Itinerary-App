// The one place that decides whether someone may see a blog item (docs/social-feed-and-stories-plan.md,
// step 4). Every path that reads blog content uses it: the blog page, media lists, maps and day facts,
// search, comments and reactions, live updates, notifications and reports.
//
// Who sees what:
//   - Travelers on the trip see every item.
//   - Trip Followers see 'public' and 'followers' items, and a 'lists' item only when they are on one
//     of its author's chosen lists.
//   - Everyone else, blog followers included, sees 'public' items, and only while the blog is public.
//   - A block either way hides both people's items from each other, whatever else applies.
//
// Items limited to lists are stored as 'lists', not 'followers'. A filter that only knows the older
// values therefore hides them. The API never says 'lists': see presentAudience.
import { ensureUserFollowsTrip, ensureUserInTrip, listAudienceMemberships } from '../db';
import { isFeatureEnabled } from '../services/entitlementService';
import { getBlockedUserIds } from '../services/userBlockService';
import type { BlogEngagementTargetKind } from './engagementTypes';
import type { BlogAudience } from './types';

export type BlogMembership = 'traveler' | 'follower' | 'public';

export interface BlogViewer {
  userId: string | null;
  membership: BlogMembership;
  /** Lists this viewer is on: list id → owner. Loaded only for Trip Followers; empty while the flag is off. */
  lists: ReadonlyMap<string, string>;
  /** Everyone with a block either way. */
  blockedIds: ReadonlySet<string>;
  /** Whether the trip's blog is public now. Only matters for a viewer with no trip access. */
  blogIsPublic: boolean;
}

/** The parts of a blog item that decide who sees it. */
export interface AudienceItem {
  audience?: string | null;
  audienceListIds?: unknown;
  /** The item's author, whose lists apply. For a photo this is the post's author, not the uploader. */
  authorUserId?: string | null;
}

export const isAudienceListsEnabled = (): Promise<boolean> => isFeatureEnabled('blog_audience_lists');

export const listIdsOf = (item: AudienceItem): string[] =>
  Array.isArray(item.audienceListIds) ? item.audienceListIds.map(String) : [];

const NO_LISTS: ReadonlyMap<string, string> = new Map();
const NO_BLOCKS: ReadonlySet<string> = new Set();

/** A signed-out visitor, or a blog follower, looking at a blog already known to be public. */
export const PUBLIC_VIEWER: BlogViewer = { userId: null, membership: 'public', lists: NO_LISTS, blockedIds: NO_BLOCKS, blogIsPublic: true };

/** Any Trip Follower, on no lists. Used to preview what followers in general would see. */
export const ANY_FOLLOWER: BlogViewer = { userId: null, membership: 'follower', lists: NO_LISTS, blockedIds: NO_BLOCKS, blogIsPublic: false };

const listsFor = async (userId: string): Promise<ReadonlyMap<string, string>> =>
  (await isAudienceListsEnabled())
    ? new Map((await listAudienceMemberships(userId)).map((row) => [row.listId, row.ownerUserId]))
    : NO_LISTS;

/** A viewer whose trip access is already known. Load once per request and pass it on. */
export const viewerWithMembership = async (userId: string, membership: BlogMembership, options: { blogIsPublic?: boolean } = {}): Promise<BlogViewer> => {
  const [lists, blockedIds] = await Promise.all([
    membership === 'follower' ? listsFor(userId) : Promise.resolve(NO_LISTS),
    getBlockedUserIds(userId),
  ]);
  return { userId, membership, lists, blockedIds, blogIsPublic: options.blogIsPublic ?? false };
};

/** The viewer for a signed-in person on a trip. Someone with no trip access gets public items at most. */
export const resolveBlogViewer = async (tripId: string, userId: string): Promise<BlogViewer> => {
  if (await ensureUserInTrip(tripId, userId)) return viewerWithMembership(userId, 'traveler');
  if (await ensureUserFollowsTrip(tripId, userId)) return viewerWithMembership(userId, 'follower');
  // Loaded here, not at the top: the visibility service imports the notification code, which reads blogs.
  const { evaluateBlogVisibility } = await import('../services/blogVisibilityService');
  const blogIsPublic = await evaluateBlogVisibility(tripId).then((result) => result.isPublic).catch(() => false);
  return viewerWithMembership(userId, 'public', { blogIsPublic });
};

/** `extraAuthorId`: the uploader of a photo in someone else's gallery, who may be blocked separately. */
export const canViewItem = (viewer: BlogViewer, item: AudienceItem, extraAuthorId?: string | null): boolean => {
  if (item.authorUserId && viewer.blockedIds.has(String(item.authorUserId))) return false;
  if (extraAuthorId && viewer.blockedIds.has(String(extraAuthorId))) return false;
  if (viewer.membership === 'traveler') return true;
  // Firestore items from before audiences existed have no value; they have always been public.
  const audience = item.audience ?? 'public';
  if (audience === 'public') return viewer.membership === 'follower' || viewer.blogIsPublic;
  if (viewer.membership !== 'follower') return false;
  if (audience === 'followers') return true;
  if (audience === 'lists') return Boolean(item.authorUserId) && listIdsOf(item).some((id) => viewer.lists.get(id) === String(item.authorUserId));
  return false;
};

export const visibleItemFilter = (viewer: BlogViewer) => (item: AudienceItem): boolean => canViewItem(viewer, item);

/** Audiences worth loading for this viewer. A first cut only: 'lists' rows still need canViewItem. */
export const candidateAudiences = (viewer: BlogViewer): BlogAudience[] => {
  if (viewer.membership === 'traveler') return ['travelers', 'followers', 'public', 'lists'];
  if (viewer.membership === 'follower') return viewer.lists.size ? ['followers', 'public', 'lists'] : ['followers', 'public'];
  return ['public'];
};

/**
 * Which comments and reactions a viewer sees on something they can see. Each keeps the audience it
 * was posted with, so one written under a list-limited post stays hidden from other followers even
 * if the post is later shown to all of them. `itemAudience` is null for a whole day.
 */
export const engagementAudiences = (membership: BlogMembership, itemAudience: string | null | undefined): BlogAudience[] => {
  if (membership === 'traveler') return ['travelers', 'followers', 'public', 'lists'];
  if (membership === 'public') return ['public'];
  return itemAudience === 'lists' ? ['followers', 'public', 'lists'] : ['followers', 'public'];
};

/** Splits a page's targets so each is counted with the audiences its viewer may see. */
export const groupTargetsByAudience = <T extends { targetKind: BlogEngagementTargetKind; targetId: string; audience?: string | null }>(
  membership: BlogMembership, targets: T[]
): Array<{ audiences: BlogAudience[]; targets: T[] }> => {
  if (membership === 'traveler') return [{ audiences: engagementAudiences(membership, null), targets }];
  const limited = targets.filter((target) => target.audience === 'lists');
  const open = targets.filter((target) => target.audience !== 'lists');
  return [
    { audiences: engagementAudiences(membership, null), targets: open },
    ...(limited.length ? [{ audiences: engagementAudiences(membership, 'lists'), targets: limited }] : []),
  ];
};

/** Two viewers with the same key see the same items, so anything cached or tagged per viewer uses it. */
export const viewerKey = (viewer: BlogViewer): string =>
  [viewer.membership, viewer.blogIsPublic ? 'open' : '', [...viewer.lists.keys()].sort().join(','), [...viewer.blockedIds].sort().join(',')].join('|');

/**
 * How an item's audience is shown in a response. Lists are private: only the author learns an item is
 * limited to some, and everyone else sees plain 'followers'. While the feature is off nobody outside
 * the trip can see the item, so it is shown as travelers-only.
 */
export const presentAudience = (item: AudienceItem, viewerUserId: string | null, listsEnabled: boolean): { audience: BlogAudience; audienceListIds?: string[] } => {
  const audience = (item.audience ?? 'public') as BlogAudience;
  if (audience !== 'lists') return { audience };
  if (!listsEnabled) return { audience: 'travelers' };
  return viewerUserId && viewerUserId === item.authorUserId
    ? { audience: 'followers', audienceListIds: listIdsOf(item) }
    : { audience: 'followers' };
};

/** Replaces the stored audience fields on a response object with what this viewer may know. */
export const presentItem = <T extends AudienceItem>(item: T, viewerUserId: string | null, listsEnabled: boolean): T => {
  const { audienceListIds: _private, ...rest } = item as T & { uploaderUserId?: string; capturedLat?: unknown; capturedLng?: unknown; photoDetails?: unknown };
  // Where a photo was taken and with what is only for the person who added it. Maps are built on the server.
  if (rest.uploaderUserId !== viewerUserId) { delete rest.capturedLat; delete rest.capturedLng; delete rest.photoDetails; }
  return { ...rest, ...presentAudience(item, viewerUserId, listsEnabled) } as T;
};

export const presentComment = <T extends { audience: BlogAudience }>(comment: T): T =>
  comment.audience === 'lists' ? { ...comment, audience: 'followers' } : comment;
