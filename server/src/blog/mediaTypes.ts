import type { CaptureMetadata, PhotoDetails } from '../utils/photoMetadata';
import type { BlogAudience } from './types';

export type BlogMediaKind = 'photo' | 'video' | 'audio' | 'panorama';
export const MAX_BLOG_PHOTO_SELECTION = 30;

export const defaultMosaicCaption = (dayDate: string, headline?: string | null): string =>
  headline?.trim() || dayDate;

export interface BlogStorageSummary {
  userId: string;
  includedBytes: number;
  purchasedBytes: number;
  reservedBytes: number;
  visibleCommittedBytes: number;
  graceHiddenBytes: number;
  availableBytes: number;
  entitlementActive: boolean;
  graceStartedAt: string | null;
}

export interface BlogMediaAsset {
  id: string;
  tripId: string;
  blogItemId: string;
  dayDate: string;
  uploaderUserId: string;
  mediaKind: BlogMediaKind;
  state: string;
  sourceMimeType: string;
  physicalBytes: number;
  billableBytes: number;
  capturedAt: string | null;
  // Phase 5 of docs/trip-blog-social-implementation-plan.md, architecture §3.3/§7.1/C2 — EXIF
  // geotags, sent by the app or read from the uploaded file, stored only when the
  // trip's photo_location_enabled toggle was on at upload time (PR-3: enabling later is not
  // retroactive — see initUpload in postgresMediaRepository.ts). `undefined` here means "this read
  // path doesn't project it at all" (e.g. any public/follower-facing asset shape); `null` means "no
  // geotag, or the toggle was off."
  capturedLat?: number | null;
  capturedLng?: number | null;
  /** What the camera recorded, for the uploader's own records. Never sent to readers. */
  photoDetails?: PhotoDetails | null;
  caption: string | null;
  tags: string[];
  altText: string | null;
  isDecorative?: boolean;
  createdAt?: string;
  sortKey?: string;
  primaryUrl?: string | null;
  thumbnailUrl?: string | null;
  isHighlight?: boolean;
  // The parent blog_items row's kind_key ('media.photo' | 'media.video' | 'core.gallery') — distinct
  // from mediaKind above, which is the asset's own photo/video/audio/panorama type. Used by
  // GET /:tripId/blog to decide whether an asset renders as its own standalone item or gets grouped
  // into its parent gallery's `assets` array.
  parentKindKey?: string;
  position?: number;
  // The parent item's stored audience and author, set by listMedia. Pass responses through
  // presentItem (viewerAccess.ts), which removes what the reader may not know.
  audience?: BlogAudience;
  audienceListIds?: string[];
  authorUserId?: string | null;
}

export type BlogMediaProcessingAsset = Pick<BlogMediaAsset, 'id' | 'tripId' | 'uploaderUserId' | 'mediaKind' | 'state' | 'physicalBytes'> & { objectKey: string };

export interface BlogUploadInitInput {
  // A standalone trip photo has no blog day; it appears above the daily entries.
  tripCover?: boolean;
  tripId: string;
  dayDate: string;
  mediaKind: BlogMediaKind;
  mimeType: string;
  byteSize: number;
  capturedAt?: string | null;
  useSelectedDay?: boolean;
  // Only ever persisted by the repository when the trip's photo_location_enabled toggle is on at
  // upload time — the route/repository, not the caller, enforces that gate (see initUpload).
  capturedLat?: number | null;
  capturedLng?: number | null;
  photoDetails?: PhotoDetails | null;
  caption?: string | null;
  tags?: string[];
  altText?: string | null;
  idempotencyKey: string;
  // When set, the uploaded asset joins this existing core.gallery item instead of creating a new
  // standalone blog item. The gallery's own day is authoritative; dayDate above is ignored in that case.
  galleryItemId?: string | null;
  // Who sees the new standalone item; ignored for a gallery, which has its own audience.
  audience?: BlogAudience;
  audienceListIds?: string[];
}

/** What was read from a stored photo. Fills gaps only: it never changes a date or place the app already sent. */
export type PhotoFileMetadata = CaptureMetadata;
export type OwnPhotoMetadata = { assetId: string; tripId: string; capturedAt: string | null; lat: number | null; lng: number | null; details: PhotoDetails | null };

export type BlogMediaAuthoringContext = {
  id: string;
  tripId: string;
  mediaKind: BlogMediaKind;
  dayDate: string;
  dayHeadline: string | null;
  caption: string | null;
  tags: string[];
  altText: string | null;
  isDecorative: boolean;
};

export type BlogMediaMetadataPatch = {
  caption?: string | null;
  tags?: string[];
  altText?: string | null;
  isDecorative?: boolean;
};

export interface BlogUploadInitResult {
  asset: BlogMediaAsset;
  uploadUrl: string | null;
  objectKey: string;
  expiresAt: string;
  storageMode: 'gcs' | 'managed';
}

/** Why a photo could not join a mosaic, or 'moved'. */
export type MoveToGalleryResult = 'moved' | 'photo_not_found' | 'gallery_not_found' | 'not_yours' | 'other_day' | 'other_audience' | 'full';

/** The same people, whatever order their lists were chosen in. */
export const sameAudience = (a: { audience: string; lists: string[] }, b: { audience: string; lists: string[] }): boolean =>
  a.audience === b.audience && [...a.lists].sort().join() === [...b.lists].sort().join();
