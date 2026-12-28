// Which trip days have blog posts and photos, and adding photos. Uploads have their own scope and flag, because
// looking at photos and adding them are different things to agree to.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BlogMediaAsset } from '../../../blog/mediaTypes';
import { isFeatureEnabled } from '../../../services/entitlementService';
import { HttpRateLimitExceededError, reserveRequestRateLimits } from '../../../services/httpRateLimitService';
import { finishPhotoUpload, importPhoto, PHOTO_MAX_BYTES, PhotoImportError, readBlogCoverage, startPhotoUpload } from '../../../services/photoImportService';
import { PHOTO_ASSISTANT_FLAG } from '../../../services/agentPhotoService';
import { UserSafetyError } from '../../../services/userBlockService';
import { isGooglePhotosAvailable } from '../../../services/googlePhotosService';
import { getAgentConfig } from '../../config';
import type { AgentScope } from '../../store/agentAuthStoreTypes';
import type { AgentAuth } from '../../auth/authenticateAgent';
import { PHOTO_UPLOADS_FLAG } from '../../auth/scopes';
import { guardedFetch, OutboundFetchError } from '../../core/outboundFetchGuard';
import { AgentToolError, jsonResult, PHOTO_PERMISSION_HELP, requireScope, requireTripAccess, toolErrorResult } from '../access';

/** Base64 adds a third, so a larger file has to be linked or uploaded. server.ts sets the request limit from this. */
export const INLINE_PHOTO_BYTES = 5 * 1024 * 1024;
const UPLOADS_PER_HOUR = 100;

const toolError = (error: unknown) => toolErrorResult(
  error instanceof PhotoImportError ? new AgentToolError(error.code, error.message, error.guidance)
    : error instanceof HttpRateLimitExceededError ? new AgentToolError('RATE_LIMITED', 'Too many photos in an hour. Try again later.')
      : error instanceof UserSafetyError ? new AgentToolError('POSTING_SUSPENDED', error.message)
        : error instanceof OutboundFetchError ? new AgentToolError('PHOTO_DOWNLOAD_FAILED', `The photo could not be downloaded: ${error.message}`, 'Send it again, as imageBase64, or with start_trip_blog_photo_upload.')
          : error);

const day = z.string().date();
const details = {
  date: day.optional().describe('The trip day to file the photo under. Omit it to use the day the photo was taken.'),
  capturedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/).optional().describe('When it was taken, in local time without a time zone. Only if you know it and the file may have lost it.'),
  capturedLat: z.number().min(-90).max(90).optional(),
  capturedLng: z.number().min(-180).max(180).optional(),
  caption: z.string().trim().max(1800).optional(),
  altText: z.string().trim().max(500).optional().describe('What the photo shows, for people who cannot see it.'),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
};
const operationKey = z.string().min(8).max(100).describe('A new key for each photo. Sending the same key again never adds the photo twice.');
const NOTE = 'Only the trip\'s travelers can see this photo. The traveler can edit it, share it or remove it in the trip blog.';
const added = (asset: BlogMediaAsset) => jsonResult({ added: true, assetId: asset.id, date: asset.dayDate, audience: 'travelers', notice: NOTE });

const decode = (value: string): Buffer => {
  const text = value.replace(/^data:image\/[\w.+-]+;base64,/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) throw new PhotoImportError('PHOTO_UNREADABLE', 'imageBase64 is not base64.');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length > INLINE_PHOTO_BYTES) throw new PhotoImportError('PHOTO_TOO_LARGE', `imageBase64 can hold up to ${INLINE_PHOTO_BYTES / 1024 / 1024} MB.`, 'Use start_trip_blog_photo_upload for a larger file.');
  return bytes;
};

/** Opens the trip blog with the photo picker (app/utils/appRoutes.ts parseAgentPagePath). */
const addPhotosUrl = (tripId: string) => new URL(`/app/trips/${encodeURIComponent(tripId)}/photos`, getAgentConfig().webOrigin).toString();

export function registerPhotoUploadTools(server: McpServer, auth: AgentAuth, offered: readonly AgentScope[] = []) {
  const maySee = auth.scopes.includes('blog:photos'), mayAdd = auth.scopes.includes('blog:upload');
  // Also listed when the permission is only missing, so the assistant can tell the traveler how to switch it on.
  if (maySee || mayAdd || offered.includes('blog:upload')) server.registerTool('get_trip_blog_coverage', {
    title: 'See which trip days have blog posts and photos',
    description: 'For every day of a trip: whether someone wrote about it, and how many photos (all travelers\' and this traveler\'s own), videos and voice notes it has. Lists the days with no photos or videos and the days with no text. Counts only, never the content. Use it to find gaps before asking the traveler for photos. addPhotosUrl opens WanderBunnies on this trip so the traveler can choose photos themselves, for when you cannot send the image files.',
    inputSchema: z.object({ tripId: z.string().uuid() }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ tripId }) => {
    try {
      await requireTripAccess(auth, tripId);
      if (!maySee && !mayAdd) throw new AgentToolError('INSUFFICIENT_SCOPE', 'This connection may not see or add trip blog photos yet.', `${PHOTO_PERMISSION_HELP} Until then the traveler can add photos themselves at ${addPhotosUrl(tripId)}`);
      const on = await Promise.all([maySee && isFeatureEnabled(PHOTO_ASSISTANT_FLAG), mayAdd && isFeatureEnabled(PHOTO_UPLOADS_FLAG)]);
      if (!on.some(Boolean) || !(await isFeatureEnabled('trip_blog'))) throw new AgentToolError('FEATURE_DISABLED', 'Trip blog photos are not available to assistants right now.');
      const [coverage, googlePhotos] = await Promise.all([readBlogCoverage(auth.userId, tripId), isGooglePhotosAvailable()]);
      return jsonResult({ ...coverage, addPhotosUrl: addPhotosUrl(tripId), addPhotosFrom: googlePhotos ? 'Google Photos or their device. Each photo goes to the day it was taken.' : 'their device. Each photo goes to the day it was taken.' });
    } catch (error) { return toolError(error); }
  });
  if (!mayAdd) return;

  const guard = async (tripId: string) => {
    requireScope(auth, 'blog:upload');
    await requireTripAccess(auth, tripId);
    if (!(await isFeatureEnabled(PHOTO_UPLOADS_FLAG))) throw new AgentToolError('FEATURE_DISABLED', 'Assistants can\'t add photos right now.');
  };
  const reserveUpload = () => reserveRequestRateLimits({ name: 'mcp-blog-photo-uploads', identities: [auth.userId], limit: UPLOADS_PER_HOUR, windowMs: 60 * 60_000 });
  const keyFor = (tripId: string, key: string) => `agent:${auth.grantId}:${tripId}:${key}`;

  server.registerTool('add_trip_blog_photo', {
    title: 'Add a photo to a trip day',
    description: `Add one photo the traveler gave you to their trip blog. Send the file in photo if your app passes files, or its bytes in imageBase64 (up to ${INLINE_PHOTO_BYTES / 1024 / 1024} MB); use start_trip_blog_photo_upload for a larger one. JPEG, PNG and WebP work. The date, place and camera details in the file are kept, so send the original, not a screenshot or a resized copy. Without a date it goes to the day it was taken; if that is unknown you get DATE_NEEDED, so ask the traveler. Only add photos the traveler asked you to add. Only the trip's travelers can see it.`,
    inputSchema: z.object({
      tripId: z.string().uuid(), operationKey,
      photo: z.object({ download_url: z.string().url().max(4096), file_id: z.string().max(500), mime_type: z.string().max(100).optional(), file_name: z.string().max(500).optional() }).strict().optional()
        .describe('The photo file, filled in by apps that pass files to tools.'),
      imageBase64: z.string().max(Math.ceil(INLINE_PHOTO_BYTES * 1.4)).optional(),
      ...details,
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    // ChatGPT fills these fields with a file from the conversation (developers.openai.com/apps-sdk).
    _meta: { 'openai/fileParams': ['photo'] },
  }, async ({ tripId, operationKey: key, photo, imageBase64, ...input }) => {
    try {
      await guard(tripId);
      if (Boolean(photo) === Boolean(imageBase64)) throw new AgentToolError('INVALID_INPUT', 'Send the picture either in photo or in imageBase64.');
      await reserveUpload();
      const bytes = photo ? (await guardedFetch(photo.download_url, { maxBytes: PHOTO_MAX_BYTES, timeoutMs: 30_000, accept: 'image/*' })).body : decode(imageBase64!);
      return added(await importPhoto(auth.userId, auth.role, tripId, bytes, { ...input, key: keyFor(tripId, key) }));
    } catch (error) { return toolError(error); }
  });

  server.registerTool('start_trip_blog_photo_upload', {
    title: 'Start uploading a large photo',
    description: 'For a photo too large for add_trip_blog_photo, if you can send HTTP requests. Returns an address: PUT the original file\'s bytes there with the given headers within 15 minutes, then call finish_trip_blog_photo_upload with the uploadId. Give date, or capturedAt if you know when it was taken.',
    inputSchema: z.object({ tripId: z.string().uuid(), operationKey, mimeType: z.enum(['image/jpeg', 'image/png']), byteSize: z.number().int().positive().max(PHOTO_MAX_BYTES), ...details }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ tripId, operationKey: key, ...input }) => {
    try {
      await guard(tripId);
      await reserveUpload();
      return jsonResult(await startPhotoUpload(auth.userId, auth.role, tripId, { ...input, key: keyFor(tripId, key) }));
    } catch (error) { return toolError(error); }
  });

  server.registerTool('finish_trip_blog_photo_upload', {
    title: 'Finish uploading a large photo',
    description: 'After the file was PUT to the address from start_trip_blog_photo_upload: prepares the photo, keeps the date, place and camera details from the file, and adds it to the trip day. Safe to repeat.',
    inputSchema: z.object({ tripId: z.string().uuid(), uploadId: z.string().uuid() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ tripId, uploadId }) => {
    try {
      await guard(tripId);
      return added(await finishPhotoUpload(auth.userId, auth.role, tripId, uploadId));
    } catch (error) { return toolError(error); }
  });
}
