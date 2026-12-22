import { createHash } from 'crypto';
import { ensureUserInTrip, ensureUserCanReadTrip } from '../db';
import { blogMediaRepository, blogRepository } from '../blog/repository';
import { reserveHttpRateLimitOrThrow } from './httpRateLimitService';
import { notify } from './notificationService';
import type { BlogPhotoFocus } from '../types';

export const resolveBlogPhotoNotification = async (userId: string, tripId: string, assetIds: string[]): Promise<BlogPhotoFocus | null> => {
  if (!(await ensureUserCanReadTrip(tripId, userId))) return null;
  const ids = new Set(assetIds);
  const visible = (await blogMediaRepository().listMedia(userId, tripId)).find(asset => ids.has(asset.id) && asset.state === 'ready' && asset.mediaKind === 'photo');
  return visible ? { tripId, assetId: visible.id, dayDate: visible.dayDate || null } : null;
};

export const notifyBlogPhotoFollowers = async (userId: string, tripId: string, assetIds: string[]): Promise<{ notified: number }> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to notify followers');
  const ids = [...new Set(assetIds)].sort();
  const all = await blogMediaRepository().listMedia(userId, tripId);
  if (!ids.length || ids.some(id => !all.some(asset => asset.id === id && asset.uploaderUserId === userId && asset.mediaKind === 'photo' && asset.state === 'ready'))) throw new Error('Photos must be finished uploads belonging to you and this trip');
  await reserveHttpRateLimitOrThrow({ name: 'blog_photo_updates', identity: userId, limit: 10, windowMs: 60_000 });
  const followers = [...new Set(await blogRepository().getFollowerUserIds(tripId))].filter(id => id && id !== userId);
  const batch = createHash('sha256').update(ids.join(',')).digest('hex');
  let notified = 0;
  for (const follower of followers) {
    if (!(await ensureUserCanReadTrip(tripId, follower))) continue;
    const visibleIds = (await blogMediaRepository().listMedia(follower, tripId)).filter(asset => ids.includes(asset.id) && asset.mediaKind === 'photo' && asset.state === 'ready').map(asset => asset.id);
    if (!visibleIds.length) continue;
    await notify({ userIds: [follower], category: 'blog_photos_added', tripId, actorUserId: userId,
      title: 'New trip photos', body: 'New photos have been added to a trip you follow. Open the blog to see them.',
      payload: { photoAssetIds: visibleIds }, dedupeKey: `blog_photos:${tripId}:${batch}`, requireDurable: true });
    notified += 1;
  }
  return { notified };
};
