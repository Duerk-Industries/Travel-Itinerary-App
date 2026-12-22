import type { AudienceItem } from './viewerAccess';

/** Something posted to a blog day: a text post, or one ready photo, video or voice note. */
export interface DayEntry extends AudienceItem {
  itemId: string;
  kind: 'text' | 'media';
  /** Kept as stored: null on old items that predate audiences, which the public page never shows. */
  audience: string | null;
  audienceListIds: string[];
  authorUserId: string | null;
  uploaderUserId: string | null;
  sortKey: string;
  postedAt: string;
  body: string | null;
  assetId: string | null;
  mediaKind: string | null;
  altText: string | null;
  /** Copied from the itinerary by the app and never edited, so nobody posted it. */
  fromItinerary: boolean;
}

/** Which of a day's two activity dates to read: 'feed' for people with trip access, 'public' for blog followers. */
export type ActivityScope = 'feed' | 'followers' | 'public';

export type FeedPosition = { activityAt: string; id?: string };

// Match Firestore's descending document id order even for mixed-case auto ids.
export const compareFeedDays = (a: FeedDay, b: FeedDay): number =>
  b.activityAt.localeCompare(a.activityAt) || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);

export interface FeedDay {
  id: string;
  tripId: string;
  localDate: string;
  headline: string | null;
  coverAssetId: string | null;
  activityAt: string;
}

export interface FeedTrip {
  tripId: string;
  name: string;
  blogTitle: string | null;
  startDate: string | null;
  endDate: string | null;
  lastActivityAt: string | null;
  lastFollowersActivityAt: string | null;
  lastPublicPostAt: string | null;
}

export interface DayActivity { followersActivityAt: string | null; feedActivityAt: string | null; publicActivityAt: string | null }
