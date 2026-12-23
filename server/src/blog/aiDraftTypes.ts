// AI Draft for the trip blog: the records it keeps (docs/implementation_plans/ai-draft-trip-blog-plan.md, section 6).

/**
 * Where a trip day stands. Every state but `failed` keeps the day out of the next press of the button;
 * `posted`, `deleted` and `expired` stay as markers after the draft's text is gone.
 */
export type AiDraftState = 'writing' | 'failed' | 'draft' | 'posted' | 'deleted' | 'expired';

export type AiDraftSource = { title: string; url: string };

/** The part of a day's record that is erased when the draft is posted, deleted, expired or withdrawn. */
export interface AiDraftContents {
  headline: string | null;
  /** HTML paragraphs, as the blog's text editor stores them. */
  body: string | null;
  /** Every usable photo on the day when it was drafted, to tell when there are new ones. */
  photoIds: string[];
  /** The photos the AI was shown. */
  usedPhotoIds: string[];
  /** Whose photos those were. */
  uploaderIds: string[];
  /** Whose photo locations helped name a place. */
  locationUploaderIds: string[];
  sources: AiDraftSource[];
  /** A place was named from the look of a picture alone. */
  needsCheck: boolean;
}

export interface AiDayDraft extends AiDraftContents {
  tripId: string;
  localDate: string;
  state: AiDraftState;
  requestedBy: string | null;
  editedBy: string | null;
  itemId: string | null;
  version: number;
  leaseToken: string | null;
  leaseUntil: number;
  /** While writing: the state to go back to if this attempt fails. */
  resumeState: AiDraftState;
  /** Why the last attempt failed. */
  errorCode: string | null;
  redrafts: number;
  /** When an untouched draft's contents are erased; null once there is nothing left to erase. */
  purgeAt: number | null;
  createdAt: string;
  updatedAt: string;
}

export const EMPTY_DRAFT_CONTENTS: AiDraftContents = {
  headline: null, body: null, photoIds: [], usedPhotoIds: [], uploaderIds: [], locationUploaderIds: [], sources: [], needsCheck: false,
};

/** `limited`: a personal limit or the feature's budget stopped it; the next press tries again. */
export type AiDraftDayStatus = 'queued' | 'writing' | 'ready' | 'skipped' | 'failed' | 'limited';

export interface AiDraftRunDay {
  status: AiDraftDayStatus;
  reason: string | null;
  requestedBy: string;
  /** Someone asked for this day by name, so text already on it or an earlier draft doesn't stop it. */
  explicit: boolean;
  /** The draft this person was looking at when they asked for a replacement. */
  expectedVersion: number | null;
  attempts: number;
  takenUntil: number;
}

export interface AiDraftRun {
  tripId: string;
  runId: string;
  state: 'active' | 'stopped' | 'done';
  requesterIds: string[];
  days: Record<string, AiDraftRunDay>;
  createdAt: number;
  updatedAt: number;
}

/** What a traveler allowed. The three location choices are separate and optional. */
export interface AiDraftConsent {
  allowedAt: string;
  noticeVersion: number;
  /** Use locations already saved with their photos. */
  useSavedLocations: boolean;
  /** Keep the location of photos they add from now on, for drafting only. */
  keepLocations: boolean;
  /** Send an approximate location to Wikipedia to look up nearby places. */
  lookupPlaces: boolean;
}

export const AI_DRAFT_FLAG = 'trip_blog_ai_drafts';
/** Raise this when the permission message changes in a way people must agree to again. */
export const AI_DRAFT_NOTICE_VERSION = 1;
