// Adds a photo to a trip's blog from its bytes, for uploads that don't come from the app's own picker. A connected
// assistant uses it (agents/mcp/tools/photoUploads.ts). The same checks, storage limit and processing apply as for an
// upload in the app. Everything added here is for the trip's travelers only until the person changes that in the app.
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { ensureUserInTrip } from '../db';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { loadBlogDraftContent, loadDraftTripFrame } from '../blog/aiDraftContent';
import type { BlogMediaAsset } from '../blog/mediaTypes';
import type { UserRole } from '../types';
import { blogMediaRepository, blogRepository } from '../blog/repository';
import { logError } from '../logger';
import { cleanCaptureMetadata, photoCaptureDay, readPhotoMetadata, type CaptureMetadata } from '../utils/photoMetadata';
import { processMediaUpload } from './blogMediaProcessingService';
import { objectExists, uploadBlogObject } from './blogStorageClient';
import { assertCanUseFeature, isFeatureEnabled } from './entitlementService';
import { assertCanPost } from './userBlockService';

export const PHOTO_MAX_BYTES = 20 * 1024 * 1024;

export class PhotoImportError extends Error {
  constructor(public readonly code: 'PHOTO_UPLOADS_OFF' | 'PHOTO_UNREADABLE' | 'PHOTO_TOO_LARGE' | 'DATE_NEEDED' | 'DATE_OUTSIDE_TRIP' | 'STORAGE_FULL' | 'STORAGE_UNAVAILABLE' | 'UPLOAD_NOT_FOUND' | 'UPLOAD_INCOMPLETE', message: string, public readonly guidance?: string) {
    super(message);
    this.name = 'PhotoImportError';
  }
}

export type PhotoImport = CaptureMetadata & {
  /** The trip day. Without it, the photo goes to the day it was taken. */
  date?: string;
  caption?: string;
  altText?: string;
  tags?: string[];
  /** The same key never adds a photo twice. */
  key: string;
};

const assertCanUpload = async (userId: string, role: UserRole, tripId: string): Promise<void> => {
  if (!(await isFeatureEnabled('trip_blog')) || !(await isFeatureEnabled('trip_blog_photo_uploads'))) throw new PhotoImportError('PHOTO_UPLOADS_OFF', 'Trip blog photo uploads are switched off.');
  if (!(await ensureUserInTrip(tripId, userId))) throw new PhotoImportError('UPLOAD_NOT_FOUND', 'Trip not found.');
  await assertCanPost(userId);
  await assertCanUseFeature(userId, 'trip_blog', role);
};

const isDayOf = async (tripId: string): Promise<(day: string) => boolean> => {
  const frame = await loadDraftTripFrame(tripId);
  return (day) => Boolean(frame?.startDate && day >= frame.startDate && day <= (frame.endDate ?? frame.startDate));
};

/** The day to file a photo under. Never guessed: with no usable day the caller has to ask. */
const dayFor = async (tripId: string, date: string | undefined, capturedAt: string | undefined): Promise<string> => {
  const inTrip = await isDayOf(tripId);
  if (date) {
    if (photoCaptureDay(date) !== date || !inTrip(date)) throw new PhotoImportError('DATE_OUTSIDE_TRIP', 'That date is not a day of this trip.', 'Call get_trip_blog_coverage to see the trip days.');
    return date;
  }
  const taken = photoCaptureDay(capturedAt);
  if (taken && inTrip(taken)) return taken;
  throw new PhotoImportError('DATE_NEEDED', taken ? `This photo was taken on ${taken}, which is not a day of this trip.` : 'This photo does not say when it was taken.', 'Ask the traveler which day it belongs to, then send it again with date.');
};

const tooLarge = () => new PhotoImportError('PHOTO_TOO_LARGE', `A photo can be up to ${PHOTO_MAX_BYTES / 1024 / 1024} MB.`);
const unreadable = () => new PhotoImportError('PHOTO_UNREADABLE', 'That file could not be read as a photo.', 'Send a JPEG, PNG or WebP picture. Convert HEIC photos to JPEG first.');

/** Checks the bytes really are a picture, whatever they were labelled, and turns other formats into a JPEG. */
const asStorablePhoto = async (bytes: Buffer): Promise<{ bytes: Buffer; mimeType: string }> => {
  if (!bytes.length) throw unreadable();
  if (bytes.length > PHOTO_MAX_BYTES) throw tooLarge();
  try {
    const { format } = await sharp(bytes).metadata();
    if (format === 'jpeg' || format === 'png') return { bytes, mimeType: `image/${format}` };
    if (format !== 'webp' && format !== 'heif' && format !== 'tiff') throw unreadable();
    const jpeg = await sharp(bytes).rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
    if (jpeg.length > PHOTO_MAX_BYTES) throw tooLarge();
    return { bytes: jpeg, mimeType: 'image/jpeg' };
  } catch (err) {
    throw err instanceof PhotoImportError ? err : unreadable();
  }
};

const reserve = async (userId: string, tripId: string, input: PhotoImport & { date: string }, mimeType: string, byteSize: number) => {
  await reserveApiUsageOrThrow({ provider: 'GCS', caller: 'BLOG_UPLOAD_INIT' });
  const { asset, ...upload } = await blogMediaRepository().initUpload(userId, {
    ...cleanCaptureMetadata(input), tripId, dayDate: input.date, useSelectedDay: true, mediaKind: 'photo', mimeType, byteSize,
    caption: input.caption || null, altText: input.altText || null, tags: input.tags ?? [], idempotencyKey: input.key, audience: 'travelers', audienceListIds: [],
  }).catch((err) => { throw String(err?.message) === 'QUOTA_EXCEEDED' ? new PhotoImportError('STORAGE_FULL', 'The traveler\'s blog storage is full.') : err; });
  if ((asset.state as string) === 'deleted') throw new PhotoImportError('UPLOAD_NOT_FOUND', 'That photo was removed from the blog.', 'Use a new operationKey only if the traveler wants it added again.');
  return { asset, ...upload };
};

const storageDown = () => new PhotoImportError('STORAGE_UNAVAILABLE', 'Photo storage is unavailable right now.', 'Try again later with the same operationKey.');

const finish = async (userId: string, assetId: string, problem: () => PhotoImportError): Promise<BlogMediaAsset> => {
  await reserveApiUsageOrThrow({ provider: 'GCS', caller: 'BLOG_OBJECT_FINALIZE' });
  let asset: BlogMediaAsset;
  try { asset = await processMediaUpload(userId, assetId); } catch (err) {
    if (String((err as Error)?.message) === 'QUOTA_EXCEEDED') throw new PhotoImportError('STORAGE_FULL', 'The traveler\'s blog storage is full.');
    throw problem();
  }
  if (asset.dayDate) await blogRepository().setDayCoverIfUnset(userId, asset.tripId, asset.dayDate, asset.id).catch((err) => logError(`[photo-import] could not set the day cover assetId=${asset.id}`, err));
  return asset;
};

export const importPhoto = async (userId: string, role: UserRole, tripId: string, original: Buffer, input: PhotoImport): Promise<BlogMediaAsset> => {
  await assertCanUpload(userId, role, tripId);
  const photo = await asStorablePhoto(original);
  // From the original: converting drops them. What the caller says wins over the file.
  const found = readPhotoMetadata(new Uint8Array(original).buffer);
  const sent = cleanCaptureMetadata(input);
  const captured = { ...found, ...sent, photoDetails: { ...found.photoDetails, ...sent.photoDetails } };
  const date = await dayFor(tripId, input.date, captured.capturedAt);
  const { asset, objectKey } = await reserve(userId, tripId, { ...input, ...captured, date }, photo.mimeType, photo.bytes.length);
  if (asset.state === 'ready') return asset;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-import-'));
  try {
    const file = path.join(dir, 'original');
    fs.writeFileSync(file, photo.bytes);
    await uploadBlogObject(objectKey, file, photo.mimeType);
  } catch (err) {
    logError(`[photo-import] could not store assetId=${asset.id}`, err);
    throw storageDown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // The picture was readable a moment ago, so a failure now is ours.
  return finish(userId, asset.id, storageDown);
};

/** For files too large to send inside a call: the caller PUTs the bytes to the returned address, then calls finishPhotoUpload. */
export const startPhotoUpload = async (userId: string, role: UserRole, tripId: string, input: PhotoImport & { mimeType: 'image/jpeg' | 'image/png'; byteSize: number }) => {
  await assertCanUpload(userId, role, tripId);
  if (input.byteSize > PHOTO_MAX_BYTES) throw tooLarge();
  const date = await dayFor(tripId, input.date, input.capturedAt);
  const { asset, uploadUrl, expiresAt } = await reserve(userId, tripId, { ...input, date }, input.mimeType, input.byteSize);
  if (asset.state !== 'ready' && !uploadUrl) throw storageDown();
  return { uploadId: asset.id, date: asset.dayDate, done: asset.state === 'ready', upload: uploadUrl ? { method: 'PUT', url: uploadUrl, headers: { 'Content-Type': input.mimeType }, expiresAt } : null };
};

export const finishPhotoUpload = async (userId: string, role: UserRole, tripId: string, uploadId: string): Promise<BlogMediaAsset> => {
  await assertCanUpload(userId, role, tripId);
  const pending = await blogMediaRepository().getAssetForProcessing(uploadId);
  if (!pending || pending.uploaderUserId !== userId || pending.tripId !== tripId || pending.mediaKind !== 'photo' || !['ready', 'uploading', 'quarantined'].includes(pending.state)) {
    throw new PhotoImportError('UPLOAD_NOT_FOUND', 'That upload was not found.', 'Start a new one with start_trip_blog_photo_upload.');
  }
  if (pending.state !== 'ready' && !(await objectExists(pending.objectKey))) throw new PhotoImportError('UPLOAD_INCOMPLETE', 'The photo has not been uploaded yet.', 'PUT the file to the upload address first.');
  return finish(userId, uploadId, unreadable);
};

export type CoverageDay = { date: string; dayNumber: number; hasText: boolean; photos: number; yourPhotos: number; videos: number; voiceNotes: number };

/** Which days of the trip have something written and which have photos. Counts only: no text, captions, links or places. */
export const readBlogCoverage = async (userId: string, tripId: string) => {
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: 100, requireConfiguredLimit: true });
  const [frame, content, media] = await Promise.all([loadDraftTripFrame(tripId), loadBlogDraftContent(tripId), blogMediaRepository().listMedia(userId, tripId)]);
  const days: CoverageDay[] = [];
  if (frame?.startDate) {
    const last = Date.parse(frame.endDate ?? frame.startDate);
    for (let at = Date.parse(frame.startDate); at <= last && days.length < 366; at += 86_400_000) {
      const date = new Date(at).toISOString().slice(0, 10);
      days.push({ date, dayNumber: days.length + 1, hasText: content.writtenDates.has(date), photos: 0, yourPhotos: 0, videos: 0, voiceNotes: 0 });
    }
  }
  const byDate = new Map(days.map((day) => [day.date, day]));
  let photosWithoutADay = 0;
  for (const asset of media) {
    if (asset.state !== 'ready') continue;
    const day = byDate.get(String(asset.dayDate ?? '').slice(0, 10));
    if (!day) { if (asset.mediaKind === 'photo') photosWithoutADay += 1; continue; }
    if (asset.mediaKind === 'video') day.videos += 1;
    else if (asset.mediaKind === 'audio') day.voiceNotes += 1;
    else { day.photos += 1; if (asset.uploaderUserId === userId) day.yourPhotos += 1; }
  }
  return {
    days, photosWithoutADay,
    daysWithoutPhotosOrVideos: days.filter((day) => !day.photos && !day.videos).map((day) => day.date),
    daysWithoutText: days.filter((day) => !day.hasText).map((day) => day.date),
  };
};
