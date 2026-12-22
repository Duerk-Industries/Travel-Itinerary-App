// Step 1 of docs/social-feed-and-stories-plan.md — blocking.
//
// A block is stored one way (blocker → blocked) but applies both ways: neither person sees the
// other's blog posts, photos, comments or reactions, neither can follow the other's trips, and
// neither is notified about the other. Blocking is silent: the blocked person is never told.
//
// Shared trip plans (flights, stays, costs) are never hidden, because the rest of the group still
// needs them. Blocking only hides the social layer.
import {
  createUserBlock,
  deleteUserBlock,
  getUserById,
  getWebUserProfile,
  getUserPostingSuspendedAt,
  listBlockRelations,
  listUserBlocksBy,
  removeTripFollowsForBlock, deleteBlogFollow, removeFromAudienceLists } from '../db';
import { isFeatureEnabled } from './entitlementService';
import { reserveUserBlockRateLimit } from './httpRateLimitService';

export class UserSafetyError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'UserSafetyError';
  }
}

// Nearly every read path asks for this, so it is cached briefly. A block made on this server
// clears its entries at once; another server instance picks it up within the TTL.
const RELATION_TTL_MS = 30_000;
const relationCache = new Map<string, { ids: Set<string>; expiresAt: number }>();

export const clearUserBlockCacheForTesting = (): void => relationCache.clear();

const forget = (...userIds: string[]) => userIds.forEach((id) => relationCache.delete(id));

const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Looks a person up by id without throwing on ids the database can't parse. */
export const findUserForSafety = async (userId: string) => {
  if (!USER_ID_PATTERN.test(userId)) return null;
  try {
    return await getUserById(userId);
  } catch {
    return null;
  }
};

export const displayNameForSafety = (user: { firstName?: string | null; lastName?: string | null } | null | undefined): string =>
  `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || 'A traveler';

/** The name people chose in their profile, which is where names live for web accounts. */
export const displayNameForUserId = async (userId: string | null | undefined): Promise<string | null> => {
  if (!userId) return null;
  const user = await findUserForSafety(userId);
  if (!user) return null;
  let profile: { firstName?: string | null; lastName?: string | null } | null = null;
  try {
    profile = await getWebUserProfile(userId);
  } catch {
    profile = null;
  }
  const fromProfile = `${profile?.firstName ?? ''} ${profile?.lastName ?? ''}`.trim();
  return fromProfile || displayNameForSafety(user);
};

/** Everyone this person blocked or was blocked by. Empty when blocking is switched off. */
export const getBlockedUserIds = async (userId: string | null | undefined, fresh = false): Promise<Set<string>> => {
  if (!userId) return new Set();
  if (!(await isFeatureEnabled('user_blocking'))) return new Set();
  const cached = relationCache.get(userId);
  if (!fresh && cached && cached.expiresAt > Date.now()) return cached.ids;
  const { blocked, blockedBy } = await listBlockRelations(userId);
  const ids = new Set([...blocked, ...blockedBy]);
  relationCache.set(userId, { ids, expiresAt: Date.now() + RELATION_TTL_MS });
  return ids;
};

export const isBlockedBetween = async (userA: string | null | undefined, userB: string | null | undefined): Promise<boolean> => {
  if (!userA || !userB || userA === userB) return false;
  return (await getBlockedUserIds(userA)).has(userB);
};

/** Drops rows written by someone the viewer has a block with. Rows with no author are kept. */
export const filterOutBlocked = async <T>(
  viewerUserId: string | null | undefined,
  rows: T[],
  authorOf: (row: T) => string | null | undefined
): Promise<T[]> => {
  if (!viewerUserId || !rows.length) return rows;
  const blocked = await getBlockedUserIds(viewerUserId);
  if (!blocked.size) return rows;
  return rows.filter((row) => {
    const author = authorOf(row);
    return !author || !blocked.has(author);
  });
};

export const blockUser = async (blockerUserId: string, blockedUserId: string): Promise<{ created: boolean }> => {
  if (!(await isFeatureEnabled('user_blocking'))) throw new UserSafetyError('Blocking is not available', 404);
  if (blockerUserId === blockedUserId) throw new UserSafetyError("You can't block yourself", 400);
  const target = await findUserForSafety(blockedUserId);
  if (!target) throw new UserSafetyError('That person was not found', 404);
  await reserveUserBlockRateLimit(blockerUserId);
  const created = await createUserBlock(blockerUserId, blockedUserId);
  forget(blockerUserId, blockedUserId);
  // Neither can follow the other's trips any more: the blocked person leaves the blocker's trips,
  // and the blocker leaves the blocked person's trips. Trips they are both travelers on are untouched.
  await removeTripFollowsForBlock(blockerUserId, blockedUserId, blockerUserId);
  await removeTripFollowsForBlock(blockedUserId, blockerUserId, blockerUserId);
  // Blog follows (step 3) go too, both ways. Unblocking does not restore them.
  await Promise.all([deleteBlogFollow(blockerUserId, blockedUserId), deleteBlogFollow(blockedUserId, blockerUserId)]);
  // And each comes off the other's audience lists (step 4), so unblocking doesn't quietly put them back.
  await Promise.all([removeFromAudienceLists(blockerUserId, blockedUserId), removeFromAudienceLists(blockedUserId, blockerUserId)]);
  return { created };
};

/** Unblocking shows content again. Follows removed by the block are not restored. */
export const unblockUser = async (blockerUserId: string, blockedUserId: string): Promise<{ removed: boolean }> => {
  if (!(await isFeatureEnabled('user_blocking'))) throw new UserSafetyError('Blocking is not available', 404);
  if (!USER_ID_PATTERN.test(blockedUserId)) return { removed: false };
  const removed = await deleteUserBlock(blockerUserId, blockedUserId);
  forget(blockerUserId, blockedUserId);
  return { removed };
};

export type BlockedPerson = { userId: string; displayName: string; blockedAt: string };

/** Only the people this person blocked; who blocked them is never revealed. */
export const listBlockedPeople = async (blockerUserId: string): Promise<BlockedPerson[]> => {
  if (!(await isFeatureEnabled('user_blocking'))) return [];
  const blocks = await listUserBlocksBy(blockerUserId);
  return Promise.all(blocks.map(async (block) => ({
    userId: block.blockedUserId,
    displayName: (await displayNameForUserId(block.blockedUserId)) ?? 'A traveler',
    blockedAt: block.createdAt,
  })));
};

/**
 * Thrown from every posting path (comments, blog posts, uploads) for an account an admin
 * suspended from the report queue. Reading and reporting still work.
 */
export const assertCanPost = async (userId: string | null | undefined): Promise<void> => {
  if (!userId) return;
  if (await getUserPostingSuspendedAt(userId)) {
    throw new UserSafetyError("Your account can't post right now. Contact support if you think this is a mistake.", 403);
  }
};
