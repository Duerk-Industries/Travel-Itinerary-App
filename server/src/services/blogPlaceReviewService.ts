import { getActivityById } from '../db';
import { blogRepository } from '../blog/repository';
import type { BlogTextItem } from '../blog/types';
import { normalizeItineraryStatus } from '../utils/itineraryStatus';
import { MAX_STARS, rateItem } from './itemRatingService';

export const MAX_REVIEW_NOTE = 280;

export class PlaceReviewError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) { super(message); }
}

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const placeReviewBody = (name: string, stars: number, note: string): string =>
  `<p><strong>${'★'.repeat(stars)}${'☆'.repeat(MAX_STARS - stars)} ${escapeHtml(name)}</strong></p>${note ? `<p>${escapeHtml(note)}</p>` : ''}`;

/**
 * "Rate a place" on a blog day. The stars go to the same rating the itinerary shows, and the review becomes an entry on
 * the day, so blog visibility and "Limit who sees this" apply to it. Ratings made on the itinerary have no entry and are
 * therefore never shown on the blog. Rating a place again changes the traveler's own review instead of adding another.
 */
export const reviewPlace = async (
  userId: string, tripId: string, dayDate: string,
  input: { activityId: string; stars: number; note: string; idempotencyKey: string },
): Promise<BlogTextItem> => {
  // Also the access check: only travelers of the trip may write to its days.
  const day = (await blogRepository().getBlog(userId, tripId, { date: dayDate })).days[0];
  if (!day) throw new PlaceReviewError(404, 'That day was not found on this trip');
  const activity: any = await getActivityById(input.activityId);
  if (!activity || String(activity.tripId ?? activity.trip_id) !== tripId || !day.activities?.some(planned => planned.id === input.activityId)) {
    throw new PlaceReviewError(404, 'That activity is not planned on this day');
  }
  if (normalizeItineraryStatus(activity.status) !== 'Completed') throw new PlaceReviewError(409, 'Mark this activity Completed before rating it');
  const body = placeReviewBody(String(activity.name ?? 'Activity'), input.stars, input.note);
  await rateItem(userId, tripId, 'activity', activity, input.stars);
  const mine = day.items.find(item => item.sourceType === 'place_rating' && item.plannedActivityRef === input.activityId && item.authorUserId === userId);
  if (!mine) {
    return blogRepository().createBlogTextItem(userId, tripId, {
      dayDate, body, sourceType: 'place_rating', plannedActivityRef: input.activityId, idempotencyKey: input.idempotencyKey,
    });
  }
  if (mine.body === body) return mine;
  const saved = await blogRepository().updateBlogTextItem(userId, mine.id, { version: mine.version, body });
  if (!saved || 'conflict' in saved) throw new PlaceReviewError(409, 'Your review changed on another device. Please try again.');
  return { ...mine, ...saved, sourceType: 'place_rating' };
};
