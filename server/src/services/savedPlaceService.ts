// Step 6 of docs/social-feed-and-stories-plan.md: save a place from a trip blog to one of my trips, or
// to my own Saved places list.
//
// Only what the place is gets copied: name, place id, address and category. Cost, payer, booking details,
// travellers, notes and photos are never read, so they can't be copied by mistake. The copy keeps no link
// to the post or trip it came from, and the author is not told.
import { readCopyableRecapFacts } from './blogJournalService';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { createHash } from 'crypto';
import { ensureUserInTrip, getCurrentDbProvider, insertActivity } from '../db';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { blogRepository } from '../blog/repository';
import * as firebase from '../blog/savedPlacesFirebase';
import * as postgres from '../blog/savedPlacesPostgres';
import { canViewItem, resolveBlogViewer } from '../blog/viewerAccess';
import { getApiCacheSetting } from '../config/apiLimits';
import type { ActivityType, SavedPlace } from '../types';
import { isActivityType } from '../utils/activityTypes';
import { isFeatureEnabled } from './entitlementService';
import { reserveSavePlaceRateLimit } from './httpRateLimitService';

export class SavedPlaceError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'SavedPlaceError';
  }
}

const repository = (): typeof postgres => (getCurrentDbProvider() === 'firebase' ? firebase : postgres);
const setting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('savedPlaces', key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const isSaveToTripEnabled = async (): Promise<boolean> => (await isFeatureEnabled('save_to_trip')) && (await isFeatureEnabled('trip_blog'));
const assertEnabled = async (): Promise<void> => {
  if (!(await isSaveToTripEnabled())) throw new SavedPlaceError('Not found', 404, 'FEATURE_DISABLED');
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const MISSING = () => new SavedPlaceError('This place is no longer available', 404);

type Place = Pick<SavedPlace, 'placeId' | 'name' | 'address' | 'activityType'>;
type Found = { place: Place; message: string };

/** The place in a blog note, if this person can see the note. A hidden note looks the same as a missing one. */
const placeFromBlog = async (userId: string, itemId: string): Promise<Found> => {
  if (!UUID.test(itemId)) throw MISSING();
  const item = await blogRepository().getItemAccess(itemId);
  if (!item) throw MISSING();
  const viewer = await resolveBlogViewer(item.tripId, userId);
  if (!canViewItem(viewer, item)) throw MISSING();
  const source = await repository().getItemPlace(itemId);
  if (!source) throw MISSING();

  // An itinerary stop has no category of its own. Take it from the place catalog, or from the trip's activity
  // of the same name. That activity's address is used only for someone who can already open the trip's plans.
  const [catalog, activities] = await Promise.all([
    source.placeId ? repository().getCatalogPlace(source.placeId) : Promise.resolve(null),
    viewer.membership === 'public' ? Promise.resolve([]) : repository().listTripActivityNames(item.tripId),
  ]);
  const planned = activities.find((activity) => sameName(activity.name, source.name));
  const type = catalog?.activityType ?? planned?.activityType;
  return {
    place: {
      placeId: source.placeId, name: source.name,
      address: (catalog?.destinationDisplayName ? `${catalog.name}, ${catalog.destinationDisplayName}` : planned?.startLocation ?? '').slice(0, 500),
      activityType: isActivityType(type) ? type : ('Other' as ActivityType),
    },
    message: viewer.membership === 'traveler' ? 'Saved from one of your trips.' : 'Saved from a trip you follow.',
  };
};

/** The same place saved twice by one person has the same id. */
const savedPlaceId = (userId: string, place: Place): string =>
  createHash('sha256').update(JSON.stringify([userId, place.placeId, place.name.toLowerCase()])).digest('hex').slice(0, 40);

export type SavedPlaceView = Omit<SavedPlace, 'userId'>;
const view = ({ userId: _userId, ...place }: SavedPlace): SavedPlaceView => place;

export const savePlaceForLater = async (userId: string, itemId: string): Promise<{ place: SavedPlaceView; alreadySaved: boolean; message: string }> => {
  await assertEnabled();
  await reserveSavePlaceRateLimit(userId);
  const { place, message } = await placeFromBlog(userId, itemId);
  const saved: SavedPlace = { id: savedPlaceId(userId, place), userId, ...place, savedAt: new Date().toISOString() };
  const max = setting('maxPerUser', 500);
  const outcome = await repository().addSavedPlace(saved, max);
  if (outcome === 'limit') throw new SavedPlaceError(`You can keep up to ${max} saved places. Remove one to save another.`, 409, 'SAVED_PLACE_LIMIT');
  return { place: view(saved), alreadySaved: outcome === 'exists', message: outcome === 'exists' ? 'Already in your saved places.' : message };
};

/** Adds a place to one of my trips as a Proposed activity with no day, for the group to schedule. */
export const addPlaceToTrip = async (userId: string, input: { tripId: string; itemId?: string; savedPlaceId?: string }): Promise<{ activityId: string; alreadyThere: boolean; message: string }> => {
  await assertEnabled();
  if (!UUID.test(input.tripId)) throw new SavedPlaceError('Choose one of your trips', 400);
  await reserveSavePlaceRateLimit(userId);
  if (!(await ensureUserInTrip(input.tripId, userId))) throw new SavedPlaceError('Choose one of your trips', 403);
  let found: Found;
  if (input.savedPlaceId) {
    const saved = await repository().getSavedPlace(userId, input.savedPlaceId);
    if (!saved) throw MISSING();
    found = { place: saved, message: 'Added to your trip.' };
  } else found = await placeFromBlog(userId, String(input.itemId ?? ''));
  return insertProposedPlace(userId,input.tripId,found);
};

const insertProposedPlace = async (userId: string, tripId: string, { place, message }: Found) => {
  // Also makes a repeated tap or a retry safe.
  const existing = (await repository().listTripActivityNames(tripId)).find((activity) => activity.status !== 'Cancelled' && sameName(activity.name, place.name));
  if (existing) return { activityId: existing.id, alreadyThere: true, message: 'This place is already in that trip.' };

  await reserveApiUsageOrThrow({ provider: 'ACTIVITIES_API', caller: 'ACTIVITIES_ACTIVITY_ROW_WRITE' });
  // The app builds map links from the location, so the address (or the name) is the copied map link.
  const activity = await insertActivity({
    userId, tripId, status: 'Proposed', activityType: place.activityType, date: '', name: place.name,
    startLocation: place.address || place.name, startTime: '', duration: '', cost: 0, freeCancelBy: null, bookedOn: '', reference: '',
    notes: '', paidBy: [], travelerIds: [], nearLodgingId: null,
  });
  return { activityId: activity.id, alreadyThere: false, message };
};

export async function copyRecapPlaces(userId: string, tripId: string, itemId: string) {
  await assertEnabled();
  await reserveSavePlaceRateLimit(userId);
  if (!UUID.test(tripId) || !await ensureUserInTrip(tripId,userId)) throw new SavedPlaceError('Choose one of your trips',403);
  if (!UUID.test(itemId)) throw MISSING();
  const source = await blogRepository().getItemAccess(itemId);
  if (!source || source.audience !== 'public' || !(await evaluateBlogVisibility(source.tripId)).isPublic) throw MISSING();
  if (!canViewItem(await resolveBlogViewer(source.tripId,userId),source)) throw MISSING();
  const facts = await readCopyableRecapFacts(source.tripId,itemId);
  if (!facts.length) throw MISSING();
  let added = 0;
  for (const fact of facts) {
    const result = await insertProposedPlace(userId,tripId,{
      place:{name:fact.label,address:'',placeId:null,activityType:'Other'},message:'Added to your trip.',
    });
    if (!result.alreadyThere) added++;
  }
  return { message: added ? `Added ${added} proposed ${added === 1 ? 'place' : 'places'}.` : 'These places are already in your trip.' };
}

export const listMySavedPlaces = async (userId: string, cursor: string | null): Promise<{ places: SavedPlaceView[]; nextCursor: string | null }> => {
  await assertEnabled();
  if (cursor && !(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(cursor) && Number.isFinite(Date.parse(cursor)))) throw new SavedPlaceError('Invalid cursor', 400);
  const limit = setting('perPage', 50);
  const places = await repository().listSavedPlaces(userId, cursor, limit);
  return { places: places.map(view), nextCursor: places.length === limit ? places[places.length - 1].savedAt : null };
};

export const removeMySavedPlace = async (userId: string, id: string): Promise<void> => {
  await assertEnabled();
  if (/^[0-9a-f]{40}$/.test(id)) await repository().removeSavedPlace(userId, id);
};
