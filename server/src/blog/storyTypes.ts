// Step 7 of docs/social-feed-and-stories-plan.md: photo Stories.
import type { BlogReactionEmoji } from './engagementTypes';
import type { CaptureMetadata } from '../utils/photoMetadata';
import type { AudienceItem } from './viewerAccess';

export interface StoryPhoto {
  /** Also the photo's id in the trip blog if the author adds it to the day. */
  id: string;
  mimeType: string;
  altText: string | null;
  /** Counted against the author's storage: the size they declared, then the size of the finished files. */
  bytes: number;
  /** False only where storage can't sign uploads (local development and tests), so there are no files. */
  stored: boolean;
  /** When, where and how it was taken, so "Add to the day" keeps it. Never sent to readers. */
  captured?: CaptureMetadata;
}

export type StoryState = 'draft' | 'processing' | 'live' | 'removing';

export interface Story extends AudienceItem {
  id: string;
  authorUserId: string;
  tripId: string;
  localDate: string;
  caption: string | null;
  audience: string;
  audienceListIds: string[];
  photos: StoryPhoto[];
  state: StoryState;
  /** Has been live, so its storage counts as used rather than reserved. */
  published: boolean;
  /** Hidden by an admin after a report. */
  hidden: boolean;
  createdAt: string;
  expiresAt: string;
  /** When the photos were added to the trip blog. They are then the blog's, and outlive the Story. */
  keptAt: string | null;
}

export type StoryReaction = { storyId: string; userId: string; emoji: BlogReactionEmoji };
export type StoryTrip = { tripId: string; name: string; blogTitle: string | null; startDate: string | null; endDate: string | null; keepLocations: boolean };

export const storyBytes = (photos: StoryPhoto[]): number => photos.reduce((sum, photo) => sum + photo.bytes, 0);
