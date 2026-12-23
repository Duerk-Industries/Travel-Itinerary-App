// Keeps the dates the Home feed sorts by (docs/social-feed-and-stories-plan.md, step 5). Called from
// repository.ts after every write that adds, removes or re-targets a post, so no route has to remember.
//
// The dates only say where to look. The feed still checks every item against the viewer, so a wrong
// date can misplace a day but never show something to the wrong person.
import { getCurrentDbProvider } from '../db';
import { logError } from '../logger';
import { queuePostAlert } from '../services/postAlertQueue';
import * as firebase from './homeFeedFirebase';
import * as postgres from './homeFeedPostgres';
import type { DayActivity, DayEntry } from './homeFeedTypes';

export const homeFeedRepository = (): typeof postgres => (getCurrentDbProvider() === 'firebase' ? firebase : postgres);

const newest = (entries: DayEntry[]): string | null => entries.reduce<string | null>((latest, entry) => (!latest || entry.postedAt > latest ? entry.postedAt : latest), null);

/** Notes the app copied from the itinerary are not posts, so opening a blog doesn't fill the feed with them. */
export const activityOf = (entries: DayEntry[]): DayActivity => {
  const posted = entries.filter((entry) => !entry.fromItinerary);
  return { followersActivityAt: newest(posted.filter(entry => entry.audience !== 'travelers')), feedActivityAt: newest(posted), publicActivityAt: newest(posted.filter((entry) => entry.audience === 'public')) };
};

export const recomputeDayActivity = async (tripId: string, localDate: string): Promise<DayActivity> => {
  return homeFeedRepository().refreshActivity(tripId, localDate, activityOf);
};

/** The post itself is already saved, so a problem here is logged and never fails the request. */
const quietly = async (work: () => Promise<unknown>): Promise<void> => {
  try { await work(); } catch (err) { logError('[home-feed] could not update a day\'s activity', err); }
};

export const noteTextAdded = (item: { tripId: string; localDate: string; audience: string; createdAt: string }): Promise<void> =>
  quietly(async () => {
    await recomputeDayActivity(item.tripId, item.localDate);
    if (item.audience === 'public') await queuePostAlert(item.tripId, item.localDate);
  });

export const noteMediaAdded = (itemId: string, _at?: string): Promise<void> => quietly(async () => {
  const day = await homeFeedRepository().getItemDay(itemId);
  if (!day) return;
  await recomputeDayActivity(day.tripId, day.localDate);
  if (day.audience === 'public') await queuePostAlert(day.tripId, day.localDate);
});

/** Items are soft-deleted, so the day can still be looked up after a delete. */
export const noteItemChanged = (itemId: string | null): Promise<void> => quietly(async () => {
  const day = itemId ? await homeFeedRepository().getItemDay(itemId) : null;
  if (day) await recomputeDayActivity(day.tripId, day.localDate);
});
