import { Storage } from '@google-cloud/storage';
import { getBlogBucketName } from './blogStorageClient';

// Travelers' own activity photos share the app's media bucket, under their own prefix, like
// expense receipts. Reads are signed URLs; the object key never leaves the server. The URL lasts
// long enough for an itinerary page left open for a day.
const READ_URL_TTL_MS = 24 * 60 * 60_000;

let storage: Storage | null = null;
const bucket = () => (storage ??= new Storage()).bucket(getBlogBucketName());

const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export const activityPhotoObjectKey = (tripId: string, activityId: string, contentType: string, nonce: string): string =>
  `activity-photos/${tripId}/${activityId}/${nonce}.${EXTENSION[contentType] ?? 'jpg'}`;

export const putActivityPhotoObject = async (objectKey: string, bytes: Buffer, contentType: string): Promise<void> => {
  await bucket().file(objectKey).save(bytes, { contentType, resumable: false });
};

export const createActivityPhotoReadUrl = async (objectKey: string): Promise<string> => {
  const [url] = await bucket().file(objectKey).getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + READ_URL_TTL_MS });
  return url;
};

export const removeActivityPhotoObject = async (objectKey: string): Promise<void> => {
  await bucket().file(objectKey).delete({ ignoreNotFound: true });
};
