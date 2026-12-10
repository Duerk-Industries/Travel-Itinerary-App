import type { ActivityType } from '../types';

/** Every activity type the app stores, in display order. */
export const ACTIVITY_TYPES = [
  'Class',
  'Concert/Show',
  'Day Trip',
  'Event',
  'Food & Drink',
  'Fun & Games',
  'Hike',
  'Nightlife',
  'Other',
  'Open Access',
  'Outdoor Activity',
  'Reservation',
  'Shopping',
  'Sights & Landmarks',
  'Spa/Wellness',
  'Ticketed Attraction',
  'Tour',
] as const satisfies readonly ActivityType[];

// Compile-time check that the list covers the whole union.
type Missing = Exclude<ActivityType, (typeof ACTIVITY_TYPES)[number]>;
const exhaustive: Missing extends never ? true : never = true;
void exhaustive;

export const isActivityType = (value: unknown): value is ActivityType =>
  typeof value === 'string' && (ACTIVITY_TYPES as readonly string[]).includes(value);
