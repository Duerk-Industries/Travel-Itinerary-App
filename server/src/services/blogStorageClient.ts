import { Storage } from '@google-cloud/storage';
import pLimit from 'p-limit';
import { getEnvValue } from '../env';
import { logError } from '../logger';

// Reuses the same bucket the rest of this app already has working credentials/access for
// (image-service.ts caches destination photos here) instead of the placeholder
// `trip-blog-quarantine`/`trip-blog-serving` bucket names this feature invented — those buckets
// were never actually created, so signing/uploading against them would just fail.
const BUCKET_NAME =
  getEnvValue('BLOG_MEDIA_BUCKET') ||
  getEnvValue('LOCATION_BUCKET') ||
  'duerk-travel-itinerary-app-location-data';

const UPLOAD_URL_TTL_MS = 15 * 60_000;
const READ_URL_TTL_MS = 60 * 60_000;

let storage: Storage | null = null;
const getStorage = (): Storage => {
  storage ??= new Storage();
  return storage;
};

export const getBlogBucketName = (): string => BUCKET_NAME;

/** Signed PUT URL the client uploads the original file bytes to directly (never proxied through the API server). */
export const createBlogUploadUrl = async (objectKey: string, contentType: string): Promise<string | null> => {
  try {
    const [url] = await getStorage()
      .bucket(BUCKET_NAME)
      .file(objectKey)
      .getSignedUrl({ version: 'v4', action: 'write', expires: Date.now() + UPLOAD_URL_TTL_MS, contentType });
    return url;
  } catch (err) {
    logError('[blog-storage] failed to create upload signed URL — falling back to the simulated upload path', err);
    return null;
  }
};

// Signed read URLs live an hour; reuse one for a while so repeat loads (every edit refreshes the blog) skip the
// signing round trip. 20 minutes keeps at least 40 minutes of validity, well past the client's 45-minute refresh.
const READ_URL_REUSE_MS = 20 * 60_000;
const readUrlCache = new Map<string, { url: string; reuseUntil: number }>();
// Each signature is a network call. A trip with hundreds of photos used to start them all at once, which kept the
// only instance too busy to accept other requests (Cloud Run then answers 429).
const SIGNING_CONCURRENCY = 16;
const signingLimit = pLimit(SIGNING_CONCURRENCY);
const pendingReadUrls = new Map<string, Promise<string | null>>();
export const clearBlogReadUrlCacheForTesting = (): void => { readUrlCache.clear(); pendingReadUrls.clear(); };

/**
 * Signed GET URL for rendering a processed rendition. Returns null if signing fails, or (when verifyExists, the
 * default) if the object doesn't exist yet. Callers that already know the asset is ready pass verifyExists: false to
 * skip a storage round trip per rendition.
 */
export const createBlogReadUrl = async (objectKey: string, options: { verifyExists?: boolean; expiresAt?: number } = {}): Promise<string | null> => {
  // A Story and its permanent blog copy can share a rendition but have different deadlines.
  const cacheKey = options.expiresAt ? objectKey + ':' + options.expiresAt : objectKey;
  const expires = Math.min(Date.now() + READ_URL_TTL_MS, options.expiresAt ?? Infinity);
  if (expires <= Date.now()) return null;
  const cached = readUrlCache.get(cacheKey);
  if (cached && cached.reuseUntil > Date.now()) return cached.url;
  // Loads that overlap share one signature.
  const pendingKey = `${options.verifyExists !== false}:${cacheKey}`;
  const pending = pendingReadUrls.get(pendingKey);
  if (pending) return pending;
  const request = signingLimit(() => signReadUrl(objectKey, cacheKey, expires, options.verifyExists !== false))
    .finally(() => { if (pendingReadUrls.get(pendingKey) === request) pendingReadUrls.delete(pendingKey); });
  pendingReadUrls.set(pendingKey, request);
  return request;
};

const signReadUrl = async (objectKey: string, cacheKey: string, expires: number, verifyExists: boolean): Promise<string | null> => {
  try {
    const file = getStorage().bucket(BUCKET_NAME).file(objectKey);
    if (verifyExists) {
      const [exists] = await file.exists();
      if (!exists) return null;
    }
    const [url] = await file.getSignedUrl({ version: 'v4', action: 'read', expires });
    if (readUrlCache.size > 5000) readUrlCache.clear();
    readUrlCache.set(cacheKey, { url, reuseUntil: Math.min(expires, Date.now() + READ_URL_REUSE_MS) });
    return url;
  } catch (err) {
    logError('[blog-storage] failed to create read signed URL', err);
    return null;
  }
};

export const downloadBlogObject = async (objectKey: string, destinationPath: string): Promise<void> => {
  await getStorage().bucket(BUCKET_NAME).file(objectKey).download({ destination: destinationPath });
};

export const uploadBlogObject = async (objectKey: string, localPath: string, contentType: string): Promise<void> => {
  await getStorage().bucket(BUCKET_NAME).upload(localPath, { destination: objectKey, contentType });
};

export const objectExists = async (objectKey: string): Promise<boolean> => {
  try {
    const [exists] = await getStorage().bucket(BUCKET_NAME).file(objectKey).exists();
    return exists;
  } catch {
    return false;
  }
};

export const deleteBlogObject = async (objectKey: string): Promise<void> => {
  await getStorage().bucket(BUCKET_NAME).file(objectKey).delete().catch(() => undefined);
};

/** As deleteBlogObject, but a file that couldn't be deleted throws, so the caller can try again later. */
export const removeBlogObject = async (objectKey: string): Promise<void> => {
  await getStorage().bucket(BUCKET_NAME).file(objectKey).delete({ ignoreNotFound: true });
  readUrlCache.delete(objectKey);
};

/**
 * Sets the CORS configuration for the blog bucket to allow direct uploads from the browser.
 * Equivalent to: gsutil cors set <file> gs://<bucket>
 */
export const setBucketCors = async (origins: string[] = ['*']): Promise<void> => {
  try {
    await getStorage().bucket(BUCKET_NAME).setCorsConfiguration([
      {
        maxAgeSeconds: 3600,
        method: ['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS'],
        origin: origins,
        responseHeader: [
          'Content-Type',
          'Authorization',
          'Content-Length',
          'User-Agent',
          'x-goog-resumable',
          'Idempotency-Key',
        ],
      },
    ]);
    console.log(`[blog-storage] CORS configuration updated for bucket: ${BUCKET_NAME}`);
  } catch (err) {
    logError(`[blog-storage] failed to set CORS for bucket: ${BUCKET_NAME}`, err);
    throw err;
  }
};

/** Deterministic rendition key layout, shared by the processing worker and the read-URL lookups so the two never drift apart. */
export const blogRenditionKey = (uploaderUserId: string, assetId: string, rendition: 'primary.jpg' | 'thumb.jpg' | 'primary.mp4'): string =>
  `trip-blog/${uploaderUserId}/${assetId}/${rendition}`;
