import type { BlogViewer } from './viewerAccess';
import { homeFeedRepository, noteItemChanged, noteMediaAdded, noteTextAdded, recomputeDayActivity } from './dayActivity';
import { getCurrentDbProvider } from '../db';
import * as firebase from './firebaseRepository';
import * as postgres from './postgresRepository';
import * as postgresMedia from './postgresMediaRepository';
import * as firebaseMedia from './firebaseMediaRepository';
import { confirmDraftPhotoLocation, keepDraftPhotoLocation } from './aiDraftLocations';
import { logError } from '../logger';

export interface BlogRepository {
  getMainPicture: typeof postgres.getMainPicture;
  setMainPicture: typeof postgres.setMainPicture;
  getFollowerUserIds: typeof postgres.getFollowerUserIds;
  getBlog: typeof postgres.getBlog;
  getBlogCapabilities: typeof postgres.getBlogCapabilities;
  createBlogTextItem: typeof postgres.createBlogTextItem;
  createGalleryItem: typeof postgres.createGalleryItem;
  updateGalleryCaption: typeof postgres.updateGalleryCaption;
  getGalleryItemsMeta: typeof postgres.getGalleryItemsMeta;
  updateBlogTextItem: typeof postgres.updateBlogTextItem;
  deleteBlogItem: typeof postgres.deleteBlogItem;
  getItemAccess: typeof postgres.getItemAccess;
  setItemAudience: typeof postgres.setItemAudience;
  getItemForModeration: typeof postgres.getItemForModeration;
  setDayCover: typeof postgres.setDayCover;
  setDayCoverIfUnset: typeof postgres.setDayCoverIfUnset;
  updateBlogDayMeta: typeof postgres.updateBlogDayMeta;
  updateBlogMeta: typeof postgres.updateBlogMeta;
  reorderBlogItems: typeof postgres.reorderBlogItems;
  getContributorsForDays: typeof postgres.getContributorsForDays;
  getPublicPath: (tripId: string, now?: Date) => Promise<string | null>;
  isBlogPublic: (tripId: string) => Promise<boolean>;
  createModalityItem: (userId: string, tripId: string, kindKey: string, schemaVersion: number, audience: string, payload: any, dayDate: string) => Promise<{ itemId: string; payload: any }>;
  searchBlog: (tripId: string, query: string, viewer: BlogViewer, options?: { cursor?: string | null; limit?: number; scanLimit?: number }) => Promise<any[]>;
  syncItineraryToBlog: typeof postgres.syncItineraryToBlog;
}

// The writes that add, remove or re-target a post also update the dates the Home feed sorts by, here
// rather than in each adapter or route (dayActivity.ts).
const withActivity = (repository: BlogRepository): BlogRepository => ({
  ...repository,
  createBlogTextItem: async (...args) => {
    const item = await repository.createBlogTextItem(...args);
    await noteTextAdded(item);
    return item;
  },
  updateBlogTextItem: async (userId, itemId, patch) => {
    const result = await repository.updateBlogTextItem(userId, itemId, patch);
    // Rewording a post doesn't move its day. Editing a note copied from the itinerary makes it a post.
    if (result && !('conflict' in result) && (patch.audience !== undefined || result.sourceType === 'itinerary_detail')) await noteItemChanged(itemId);
    return result;
  },
  deleteBlogItem: async (userId, itemId, ...rest) => {
    const deleted = await repository.deleteBlogItem(userId, itemId, ...rest);
    if (deleted) await noteItemChanged(itemId);
    return deleted;
  },
  setItemAudience: async (tripId, itemId, ...rest) => {
    await repository.setItemAudience(tripId, itemId, ...rest);
    await noteItemChanged(itemId);
  },
});

const mediaWithActivity = (repository: typeof postgresMedia): typeof postgresMedia => ({
  ...repository,
  initUpload: async (userId, input) => {
    const result = await repository.initUpload(userId, input);
    // AI Draft's own copy of the location, apart from the map's. A problem with it never stops the upload.
    if (input.mediaKind === 'photo') await keepDraftPhotoLocation(userId, result.asset, input).catch((err) => logError('[blog-ai-draft] could not keep a photo location', err));
    return result;
  },
  addPhotoFileMetadata: async (userId, assetId, found) => {
    await repository.addPhotoFileMetadata(userId, assetId, found);
    const asset = await repository.getAssetForProcessing(assetId);
    if (asset) await keepDraftPhotoLocation(userId, asset, found).catch((err) => logError('[blog-ai-draft] could not keep a photo location', err));
  },
  completeUpload: async (...args) => {
    const asset = await repository.completeUpload(...args);
    if (asset.mediaKind === 'photo') await confirmDraftPhotoLocation(asset.uploaderUserId, asset.id).catch((err) => logError('[blog-ai-draft] could not confirm a photo location', err));
    await noteMediaAdded(asset.blogItemId, asset.createdAt);
    return asset;
  },
  deleteMediaAsset: async (userId, assetId) => {
    // Looked up first: Postgres drops the link between a photo and its post.
    const itemId = await homeFeedRepository().getAssetItemId(assetId).catch(() => null);
    const result = await repository.deleteMediaAsset(userId, assetId);
    if (result.deleted) await noteItemChanged(itemId);
    return result;
  },
  moveMediaToGallery: async (userId, tripId, assetId, galleryId) => {
    const result = await repository.moveMediaToGallery(userId, tripId, assetId, galleryId);
    if (result === 'moved') await noteItemChanged(galleryId);
    return result;
  },
  organizeBlogPhotos: async (userId, tripId, batch) => {
    await repository.organizeBlogPhotos(userId, tripId, batch);
    const dates = new Set([batch.sourceDate, ...(batch.action === 'move' ? [batch.date] : [])]);
    await Promise.all([...dates].map((date) => recomputeDayActivity(tripId, date)
      .catch((error) => logError('[home-feed] could not update day activity after organizing photos', error))));
  },
  setAssetModerationState: async (assetId, state) => {
    const tripId = await repository.setAssetModerationState(assetId, state);
    if (tripId) await noteItemChanged(await homeFeedRepository().getAssetItemId(assetId).catch(() => null));
    return tripId;
  },
});

export const blogRepository = (): BlogRepository => withActivity(getCurrentDbProvider() === 'firebase' ? (firebase as unknown as BlogRepository) : (postgres as unknown as BlogRepository));
export const blogMediaRepository = (): typeof postgresMedia => mediaWithActivity(getCurrentDbProvider() === 'firebase' ? (firebaseMedia as unknown as typeof postgresMedia) : postgresMedia);
