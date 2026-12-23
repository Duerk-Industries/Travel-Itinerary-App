// Step 4 of docs/social-feed-and-stories-plan.md: named audiences. A person's lists (Family, Close
// friends) let them show a blog item to some of their Trip Followers instead of all of them.
//
// Lists only narrow. Being on one never gives access to a trip, and nobody is told that a list
// exists or that they are on one. Who can see an item is decided in blog/viewerAccess.ts.
import {
  addAudienceListMember,
  createAudienceList,
  deleteAudienceList,
  listAudienceLists,
  listTrips,
  removeAudienceListMember,
  renameAudienceList,
} from '../db';
import { blogRepository } from '../blog/repository';
import type { BlogAudience } from '../blog/types';
import { isAudienceListsEnabled } from '../blog/viewerAccess';
import { getApiCacheSetting } from '../config/apiLimits';
import type { AudienceList } from '../types';
import { reserveAudienceListRateLimit } from './httpRateLimitService';
import { displayNameForUserId, getBlockedUserIds } from './userBlockService';

export class AudienceListError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'AudienceListError';
  }
}

const setting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('audienceLists', key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const maxLists = () => setting('maxListsPerUser', 10);
const maxMembers = () => setting('maxPeoplePerList', 200);

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const LIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_MAX = 40;

const assertEnabled = async (): Promise<void> => {
  if (!(await isAudienceListsEnabled())) throw new AudienceListError('Not found', 404, 'FEATURE_DISABLED');
};
const cleanName = (value: unknown): string => {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > NAME_MAX) throw new AudienceListError(`Give the list a name of up to ${NAME_MAX} characters`, 400);
  return name;
};
const cleanListId = (value: unknown): string => {
  const id = String(value ?? '');
  if (!LIST_ID.test(id)) throw new AudienceListError('List not found', 404);
  return id;
};
const DUPLICATE = () => new AudienceListError('You already have a list with that name', 409, 'DUPLICATE_NAME');
const MISSING = () => new AudienceListError('List not found', 404);

// ---- Managing lists ------------------------------------------------------------------------

export type AudienceListSummary = { id: string; name: string; memberUserIds: string[] };
/** `trips`: which of the owner's trips they follow. Empty for someone on a list who follows none now. */
export type AudiencePerson = { userId: string; displayName: string; trips: string[] };

const summary = (list: AudienceList): AudienceListSummary => ({ id: list.id, name: list.name, memberUserIds: list.memberUserIds });

/** Everyone who follows one of this person's trips, with the trips' names. */
const tripFollowersOf = async (ownerUserId: string): Promise<Map<string, string[]>> => {
  const trips = (await listTrips(ownerUserId))
    .sort((a, b) => String(b.startDate ?? '').localeCompare(String(a.startDate ?? '')))
    .slice(0, setting('maxTripsForPeople', 60));
  const blocked = await getBlockedUserIds(ownerUserId);
  const byPerson = new Map<string, string[]>();
  const followers = await Promise.all(trips.map((trip) => blogRepository().getFollowerUserIds(String(trip.id))));
  trips.forEach((trip, index) => {
    for (const userId of new Set(followers[index])) {
      if (userId === ownerUserId || blocked.has(userId)) continue;
      byPerson.set(userId, [...(byPerson.get(userId) ?? []), String(trip.name)]);
    }
  });
  return byPerson;
};

/** Just the names, for the audience picker. */
export const listMyAudienceLists = async (ownerUserId: string): Promise<AudienceListSummary[]> => {
  await assertEnabled();
  return (await listAudienceLists(ownerUserId)).map(summary);
};

/** The lists, and the people who are on them or could be added. */
export const getAudienceListSettings = async (ownerUserId: string): Promise<{ lists: AudienceListSummary[]; people: AudiencePerson[]; limits: { lists: number; peoplePerList: number } }> => {
  await assertEnabled();
  const [lists, followers] = await Promise.all([listAudienceLists(ownerUserId), tripFollowersOf(ownerUserId)]);
  const ids = new Set([...followers.keys(), ...lists.flatMap((list) => list.memberUserIds)]);
  const people = await Promise.all([...ids].map(async (userId): Promise<AudiencePerson> => ({
    userId, displayName: (await displayNameForUserId(userId)) ?? 'A traveler', trips: followers.get(userId) ?? [],
  })));
  people.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
  return { lists: lists.map(summary), people, limits: { lists: maxLists(), peoplePerList: maxMembers() } };
};

export const createMyAudienceList = async (ownerUserId: string, rawName: unknown): Promise<AudienceListSummary> => {
  await assertEnabled();
  const name = cleanName(rawName);
  await reserveAudienceListRateLimit(ownerUserId);
  const result = await createAudienceList(ownerUserId, name, maxLists());
  if (result === 'duplicate') throw DUPLICATE();
  if (result === 'limit') throw new AudienceListError(`You can have up to ${maxLists()} lists`, 409, 'LIST_LIMIT_REACHED');
  return summary(result);
};

export const renameMyAudienceList = async (ownerUserId: string, listId: unknown, rawName: unknown): Promise<void> => {
  await assertEnabled();
  const id = cleanListId(listId);
  const name = cleanName(rawName);
  await reserveAudienceListRateLimit(ownerUserId);
  const result = await renameAudienceList(ownerUserId, id, name);
  if (result === 'missing') throw MISSING();
  if (result === 'duplicate') throw DUPLICATE();
};

export const deleteMyAudienceList = async (ownerUserId: string, listId: unknown): Promise<{ postsNowTravelersOnly: number }> => {
  await assertEnabled();
  const id = cleanListId(listId);
  await reserveAudienceListRateLimit(ownerUserId);
  const result = await deleteAudienceList(ownerUserId, id);
  if (!result) throw MISSING();
  return result;
};

export const addPersonToMyAudienceList = async (ownerUserId: string, listId: unknown, memberUserId: string): Promise<void> => {
  await assertEnabled();
  const id = cleanListId(listId);
  // The same answer whether the person doesn't exist or doesn't follow, so this can't look people up.
  if (!ID.test(memberUserId) || !(await tripFollowersOf(ownerUserId)).has(memberUserId)) {
    throw new AudienceListError('Only people who follow one of your trips can be added to a list', 400, 'NOT_A_FOLLOWER');
  }
  await reserveAudienceListRateLimit(ownerUserId);
  const result = await addAudienceListMember(ownerUserId, id, memberUserId, maxMembers());
  if (result === 'missing') throw MISSING();
  if (result === 'limit') throw new AudienceListError(`A list can have up to ${maxMembers()} people`, 409, 'PEOPLE_LIMIT_REACHED');
};

export const removePersonFromMyAudienceList = async (ownerUserId: string, listId: unknown, memberUserId: string): Promise<void> => {
  await assertEnabled();
  const id = cleanListId(listId);
  if (!ID.test(memberUserId)) return;
  await reserveAudienceListRateLimit(ownerUserId);
  if (await removeAudienceListMember(ownerUserId, id, memberUserId) === 'missing') throw MISSING();
};

// ---- Choosing an item's audience -----------------------------------------------------------

export type StoredAudience = { audience: BlogAudience; audienceListIds: string[] };

export const isChoosableAudience = (value: unknown): value is Exclude<BlogAudience, 'lists'> =>
  value === 'travelers' || value === 'followers' || value === 'public';

/**
 * Turns a request's `audience` and `audienceListIds` into what is stored. A request that names lists
 * is either stored with exactly those lists or refused; it never falls back to something wider.
 */
export const resolveRequestedAudience = async (authorUserId: string, input: { audience?: unknown; audienceListIds?: unknown }): Promise<StoredAudience> => {
  const audience = isChoosableAudience(input.audience) ? input.audience : 'public';
  if (input.audienceListIds == null) return { audience, audienceListIds: [] };
  if (!Array.isArray(input.audienceListIds)) throw new AudienceListError('audienceListIds must be a list', 400);
  const ids = [...new Set(input.audienceListIds.map(String))];
  if (!ids.length) return { audience, audienceListIds: [] };
  if (audience !== 'followers') throw new AudienceListError('Lists can only be used with the followers audience', 400);
  if (!(await isAudienceListsEnabled())) throw new AudienceListError('Audience lists are not available', 409, 'FEATURE_DISABLED');
  const mine = new Set((await listAudienceLists(authorUserId)).map((list) => list.id));
  if (ids.some((id) => !mine.has(id))) throw new AudienceListError('One of those lists no longer exists. Choose again.', 400, 'LIST_NOT_FOUND');
  return { audience: 'lists', audienceListIds: ids };
};

/**
 * The audience part of a text item's PATCH; undefined leaves it alone. An app that knows nothing of
 * lists sends back the 'followers' it was shown, which must not widen a list-limited item.
 */
export const resolveAudienceEdit = async (
  editorUserId: string, itemId: string, input: { audience?: unknown; audienceListIds?: unknown }
): Promise<StoredAudience | undefined> => {
  if (!isChoosableAudience(input.audience)) return undefined;
  const item = await blogRepository().getItemAccess(itemId);
  if (!item) return undefined;
  const isAuthor = item.authorUserId === editorUserId;
  if (item.audience === 'lists') {
    if (input.audience === 'followers' && (!isAuthor || input.audienceListIds === undefined)) return undefined;
    if (!isAuthor) throw new AudienceListError('Only the person who posted this can change who sees it', 403);
  }
  // Someone else's edit can't use lists: an item's lists always belong to its author.
  return resolveRequestedAudience(isAuthor ? editorUserId : '', isAuthor ? input : { audience: input.audience });
};

/** Changes who sees a post, photo, video or voice note. Only its author can. */
export const changeItemAudience = async (tripId: string, userId: string, itemId: string, input: { audience?: unknown; audienceListIds?: unknown }): Promise<StoredAudience> => {
  // Everyone, followers or travelers can always be chosen; resolveRequestedAudience refuses lists while they are off.
  if (!isChoosableAudience(input.audience)) throw new AudienceListError('audience must be travelers, followers or public', 400);
  const item = LIST_ID.test(itemId) ? await blogRepository().getItemAccess(itemId) : null;
  if (!item || item.tripId !== tripId) throw new AudienceListError('That post was not found', 404);
  if (item.authorUserId !== userId) throw new AudienceListError('Only the person who posted this can change who sees it', 403);
  const next = await resolveRequestedAudience(userId, input);
  await blogRepository().setItemAudience(tripId, itemId, next.audience, next.audienceListIds);
  return next;
};
