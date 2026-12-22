import type { BlogViewer } from './viewerAccess';
import { getCurrentDbProvider } from '../db';
import * as firebase from './firebaseRepository';
import * as postgres from './postgresRepository';
import * as postgresMedia from './postgresMediaRepository';
import * as firebaseMedia from './firebaseMediaRepository';

export interface BlogRepository {
  getMainPicture: typeof postgres.getMainPicture;
  setMainPicture: typeof postgres.setMainPicture;
  getFollowerUserIds: typeof postgres.getFollowerUserIds;
  getBlog: typeof postgres.getBlog;
  getBlogCapabilities: typeof postgres.getBlogCapabilities;
  createBlogTextItem: typeof postgres.createBlogTextItem;
  createGalleryItem: typeof postgres.createGalleryItem;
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
  getPublicPath: (tripId: string) => Promise<string | null>;
  isBlogPublic: (tripId: string) => Promise<boolean>;
  createModalityItem: (userId: string, tripId: string, kindKey: string, schemaVersion: number, audience: string, payload: any, dayDate: string) => Promise<{ itemId: string; payload: any }>;
  searchBlog: (tripId: string, query: string, viewer: BlogViewer, options?: { cursor?: string | null; limit?: number; scanLimit?: number }) => Promise<any[]>;
  syncItineraryToBlog: typeof postgres.syncItineraryToBlog;
}

export const blogRepository = (): BlogRepository => getCurrentDbProvider() === 'firebase' ? (firebase as unknown as BlogRepository) : (postgres as unknown as BlogRepository);
export const blogMediaRepository = (): typeof postgresMedia => getCurrentDbProvider() === 'firebase' ? (firebaseMedia as unknown as typeof postgresMedia) : postgresMedia;
