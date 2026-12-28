// Step 7 of docs/social-feed-and-stories-plan.md: photo Stories. A Story belongs to a trip and a day, and
// is gone 24 hours after it is posted, with its photos, unless its author adds them to the trip blog.
//
// Who sees one is decided by viewerAccess, as for a blog post: travelers, Trip Followers, chosen lists or
// everyone. Someone with no access to the trip sees a Story only if it is public, the trip's blog is public
// now, and they blog-follow its author, who must still be on the trip. They are never given a trip or user id.
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureUserFollowsTrip, ensureUserInTrip, getCurrentDbProvider, listBlogFollowing, listFollowedTrips, listTrips, loadBlogVisibilityContext, writeAuditLog } from '../db';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { homeFeedRepository, noteMediaAdded } from '../blog/dayActivity';
import { BLOG_REACTION_EMOJIS, type BlogReactionEmoji } from '../blog/engagementTypes';
import { blogMediaRepository, blogRepository } from '../blog/repository';
import * as firebase from '../blog/storyFirebase';
import * as postgres from '../blog/storyPostgres';
import { storyBytes, type Story, type StoryPhoto, type StoryTrip } from '../blog/storyTypes';
import { canViewItem, isAudienceListsEnabled, presentAudience, PUBLIC_VIEWER, viewerWithMembership, type BlogViewer } from '../blog/viewerAccess';
import { getApiCacheSetting } from '../config/apiLimits';
import { logError, logInfo } from '../logger';
import { isLocalEnv } from '../env';
import { isChoosableAudience, resolveRequestedAudience } from './audienceListService';
import { isBlogFollowingEnabled } from './blogFollowService';
import { cleanCaptureMetadata, type CaptureMetadata } from '../utils/photoMetadata';
import { readPhotoFile, renderPhoto } from './blogMediaProcessingService';
import { blogRenditionKey, createBlogReadUrl, createBlogUploadUrl, downloadBlogObject, objectExists, removeBlogObject } from './blogStorageClient';
import { evaluateBlogVisibility } from './blogVisibilityService';
import { isFeatureEnabled } from './entitlementService';
import { HttpRateLimitExceededError, reserveStoryPhotoLimit, reserveStoryReadRateLimit } from './httpRateLimitService';
import { assertCanPost, blockUser } from './userBlockService';

export class StoryError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'StoryError';
  }
}

const repository = (): typeof postgres => (getCurrentDbProvider() === 'firebase' ? firebase : postgres);
const setting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('stories', key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const MINUTE_MS = 60_000;
const LEASE_MS = 10 * MINUTE_MS;
const later = (from: string, ms: number): string => new Date(Date.parse(from) + ms).toISOString();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHOTO_TYPES = ['image/jpeg', 'image/png'];
const MAX_CAPTION = 200;
const MAX_ALT_TEXT = 500;
const MISSING = () => new StoryError('This Story is no longer available', 404);
const sourceKey = (story: Pick<Story, 'authorUserId'>, photo: StoryPhoto): string => `trip-blog/${story.authorUserId}/${photo.id}/source`;

export const isStoriesEnabled = async (): Promise<boolean> => (await isFeatureEnabled('trip_stories')) && (await isFeatureEnabled('trip_blog'));
const assertEnabled = async (): Promise<void> => {
  if (!(await isStoriesEnabled())) throw new StoryError('Not found', 404, 'FEATURE_DISABLED');
};

// ---- Who may see a Story ---------------------------------------------------------------------

type Source = 'traveler' | 'follower' | 'blog';
type Reader = { userId: string; viewers: Record<Source, BlogViewer>; followed: ReadonlySet<string> };

const loadReader = async (userId: string): Promise<Reader> => {
  const [traveler, follower] = await Promise.all([viewerWithMembership(userId, 'traveler'), viewerWithMembership(userId, 'follower')]);
  const followed = (await isBlogFollowingEnabled())
    ? (await listBlogFollowing(userId, 300)).map((row) => row.followedUserId).filter((id) => !traveler.blockedIds.has(id))
    : [];
  return {
    userId, followed: new Set(followed),
    // `blog` is used only on trips whose blog has just been checked as public.
    viewers: { traveler, follower, blog: { ...PUBLIC_VIEWER, userId, blockedIds: traveler.blockedIds } },
  };
};

/** Whether a trip's blog is public now, and who is on the trip. */
const publicMembers = async (tripId: string): Promise<ReadonlySet<string>> => {
  const context = await loadBlogVisibilityContext(tripId);
  if (!context || !(await evaluateBlogVisibility(tripId,new Date(),context)).isPublic) return new Set();
  return new Set(context.members.map((member) => member.userId));
};

const canSee = async (story: Story, reader: Reader, source: Source, members: (tripId: string) => Promise<ReadonlySet<string>>, now: string): Promise<boolean> => {
  if (story.state !== 'live' || story.expiresAt <= now) return false;
  if (story.authorUserId === reader.userId) return true;
  if (story.hidden || !canViewItem(reader.viewers[source], story)) return false;
  return source !== 'blog' || (reader.followed.has(story.authorUserId) && (await members(story.tripId)).has(story.authorUserId));
};

/** A live Story this person may see. Any other answers as if it doesn't exist. */
export const getVisibleStory = async (userId: string, storyId: string): Promise<Story> => {
  await assertEnabled();
  const story = UUID.test(storyId) ? await repository().getStory(storyId) : null;
  if (!story) throw MISSING();
  const source: Source = await ensureUserInTrip(story.tripId, userId) ? 'traveler' : await ensureUserFollowsTrip(story.tripId, userId) ? 'follower' : 'blog';
  if (!(await canSee(story, await loadReader(userId), source, publicMembers, new Date().toISOString()))) throw MISSING();
  return story;
};

const ownStory = async (userId: string, storyId: string): Promise<Story> => {
  await assertEnabled();
  const story = UUID.test(storyId) ? await repository().getStory(storyId) : null;
  if (!story || story.authorUserId !== userId) throw MISSING();
  return story;
};

// ---- The Stories row -------------------------------------------------------------------------

export type StoryCard = {
  id: string;
  tripTitle: string;
  localDate: string;
  caption: string | null;
  createdAt: string;
  expiresAt: string;
  photos: Array<{ id: string; url: string | null; thumbnailUrl: string | null; altText: string | null }>;
  myReaction: BlogReactionEmoji | null;
  /** For trips the reader can open. Never set for someone who only follows the author's blog. */
  tripId: string | null;
  publicPath: string | null;
  /** On the reader's own Stories only. */
  own: { audience: string; audienceListIds: string[]; kept: boolean; hidden: boolean; reactions: Array<{ emoji: BlogReactionEmoji; name: string }> } | null;
};
export type StoryPerson = { key: string; name: string; stories: StoryCard[] };
export type StoriesRow = { mine: StoryCard[]; people: StoryPerson[] };

const photoCards = (story: Story) => Promise.all(story.photos.map(async (photo) => {
  const url = (rendition: 'primary.jpg' | 'thumb.jpg') => (photo.stored ? createBlogReadUrl(blogRenditionKey(story.authorUserId, photo.id, rendition), { verifyExists: false, expiresAt: Math.min(Date.parse(story.expiresAt), Date.now() + (Number(getApiCacheSetting('tripBlog', 'signedUrlTtlMs')) || 3600000)) }) : null);
  const [primary, thumbnail] = await Promise.all([url('primary.jpg'), url('thumb.jpg')]);
  return { id: photo.id, url: primary, thumbnailUrl: thumbnail, altText: photo.altText };
}));

const presentStory = async (story: Story, reader: Reader, source: Source | null, trip: StoryTrip, myReaction: BlogReactionEmoji | null, listsEnabled: boolean, reactions: {emoji: BlogReactionEmoji; name: string}[]): Promise<StoryCard> => {
  const mine = story.authorUserId === reader.userId;
  const hasTrip = source === 'traveler' || source === 'follower';
  return {
    id: story.id, localDate: story.localDate, caption: story.caption, createdAt: story.createdAt, expiresAt: story.expiresAt, myReaction,
    tripTitle: (hasTrip || mine ? null : trip.blogTitle) ?? trip.name,
    photos: await photoCards(story),
    tripId: hasTrip ? story.tripId : null,
    publicPath: source === 'blog' && !mine ? await blogRepository().getPublicPath(story.tripId) : null,
    own: mine ? { audienceListIds: [], ...presentAudience(story, reader.userId, listsEnabled), kept: Boolean(story.keptAt), hidden: story.hidden, reactions } : null,
  };
};

export const getStories = async (userId: string): Promise<StoriesRow> => {
  await assertEnabled();
  await reserveStoryReadRateLimit(userId);
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DOCUMENT_READ', requireConfiguredLimit: true });
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: 60, requireConfiguredLimit: true });
  const now = new Date().toISOString();
  const [reader, trips, following, listsEnabled] = await Promise.all([loadReader(userId), listTrips(userId), listFollowedTrips(userId), isAudienceListsEnabled()]);
  const sources = new Map<string, Source>();
  // Latest trips first, so the cap drops the oldest.
  for (const trip of [...trips].sort((a, b) => String(b.startDate ?? '').localeCompare(String(a.startDate ?? '')))) sources.set(String(trip.id), 'traveler');
  for (const trip of following) if (!sources.has(trip.tripId)) sources.set(trip.tripId, 'follower');

  const max = setting('maxStoriesShown', 100);
  const tripIds = [...sources.keys()].slice(0, setting('maxTripsChecked', 200));
  await reserveApiUsageOrThrow({provider:'TRIP_BLOG_SOCIAL_STORAGE',caller:'DATABASE_READ_UNIT',
    units: 8*tripIds.length + 2*reader.followed.size + 1, requireConfiguredLimit:true});
  const [onTrips, byPeople] = await Promise.all([
    repository().listLiveByTrips(tripIds, now, max),
    repository().listLiveByAuthors([userId, ...reader.followed], now, max),
  ]);
  const known = new Map<string, Promise<ReadonlySet<string>>>();
  const members = (tripId: string) => {
    if (!known.has(tripId)) known.set(tripId, publicMembers(tripId).catch(() => new Set<string>()));
    return known.get(tripId)!;
  };
  const found = [...new Map([...onTrips, ...byPeople].map((story) => [story.id, story])).values()];
  if (found.length) await reserveApiUsageOrThrow({provider:'TRIP_BLOG_SOCIAL_STORAGE',caller:'DATABASE_READ_UNIT',
    units: found.length * 12, requireConfiguredLimit:true});
  const allowed = await Promise.all(found.map((story) => canSee(story, reader, sources.get(story.tripId) ?? 'blog', members, now)));
  const visible = found.filter((_, i) => allowed[i]).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-max);

  const [tripRows, myReactions] = await Promise.all([
    repository().listStoryTrips([...new Set(visible.map((story) => story.tripId))]),
    repository().listMyReactions(visible.filter((story) => story.authorUserId !== userId).map((story) => story.id), userId),
  ]);
  const tripById = new Map(tripRows.map((trip) => [trip.tripId, trip]));
  const reactionTo = new Map(myReactions.map((row) => [row.storyId, row.emoji]));
  const received = new Map(await Promise.all(visible.filter(s => s.authorUserId === userId).map(async story =>
    [story.id, await repository().listReactions(story.id,200)] as const)));
  const rows = [...received.values()].flat();
  const ids = new Set(visible.map(s => s.authorUserId));
  ids.delete(userId);
  for (const row of rows) if (!reader.viewers.traveler.blockedIds.has(row.userId)) ids.add(row.userId);
  if (rows.length) await reserveApiUsageOrThrow({provider:'TRIP_BLOG_SOCIAL_STORAGE',caller:'DATABASE_READ_UNIT',
    units: 3 * rows.length, requireConfiguredLimit:true});
  const names = await homeFeedRepository().authorNames([...ids]);
  const cards = await Promise.all(visible.filter((story) => tripById.has(story.tripId)).map(async (story) => ({
    author: story.authorUserId,
    card: await presentStory(story, reader, sources.get(story.tripId) ?? 'blog', tripById.get(story.tripId)!, reactionTo.get(story.id) ?? null, listsEnabled,
      (received.get(story.id) ?? []).filter(row => !reader.viewers.traveler.blockedIds.has(row.userId))
        .map(row => ({emoji: row.emoji, name: names.get(row.userId) ?? 'Someone'}))),
  })));

  const byAuthor = new Map<string, StoryCard[]>();
  for (const { author, card } of cards) byAuthor.set(author, [...(byAuthor.get(author) ?? []), card]);
  const mine = byAuthor.get(userId) ?? [];
  byAuthor.delete(userId);
  const people = [...byAuthor].map( ([author, stories]) => ({
    // Tells circles apart without giving out anyone's account id.
    key: createHash('sha256').update(`${userId}:${author}`).digest('hex').slice(0, 16),
    name: names.get(author) ?? 'A traveler', stories,
  }));
  const latest = (person: StoryPerson) => person.stories[person.stories.length - 1].createdAt;
  return { mine, people: people.sort((a, b) => latest(b).localeCompare(latest(a))) };
};

// ---- Posting ---------------------------------------------------------------------------------

const cleanText = (value: unknown, max: number, name: string): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > max) throw new StoryError(`${name} can be up to ${max} characters`, 400);
  return text || null;
};

const assertDayInTrip = async (tripId: string, localDate: string): Promise<StoryTrip> => {
  const [trip] = await repository().listStoryTrips([tripId]);
  if (!trip) throw new StoryError('Trip not found', 404);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate) || Number.isNaN(Date.parse(localDate)) || new Date(localDate).toISOString().slice(0, 10) !== localDate) throw new StoryError('Choose a day of the trip', 400);
  if (trip.startDate && (localDate < trip.startDate || localDate > (trip.endDate ?? trip.startDate))) throw new StoryError('Choose a day within the trip\'s dates', 400);
  return trip;
};

/** A location is kept only while the trip keeps photo locations. */
const capturedFor = (keepLocations: boolean, sent: unknown): CaptureMetadata => {
  const { capturedLat, capturedLng, ...rest } = cleanCaptureMetadata(sent);
  return keepLocations && capturedLat != null ? { ...rest, capturedLat, capturedLng } : rest;
};

export type NewStory = { tripId?: unknown; localDate?: unknown; caption?: unknown; audience?: unknown; audienceListIds?: unknown; photos?: unknown };

/** Saves a draft and returns where to upload each photo. Nobody sees it until publishStory. */
export const createStory = async (userId: string, input: NewStory): Promise<{ id: string; uploads: Array<{ photoId: string; uploadUrl: string | null }> }> => {
  await assertEnabled();
  if (!(await isFeatureEnabled('trip_blog_photo_uploads'))) throw new StoryError('Photo uploads are not available', 404, 'FEATURE_DISABLED');
  await assertCanPost(userId);
  const tripId = String(input.tripId ?? ''), localDate = String(input.localDate ?? '');
  if (!UUID.test(tripId) || !(await ensureUserInTrip(tripId, userId))) throw new StoryError('Only travelers on the trip can post a Story', 403);
  const { keepLocations } = await assertDayInTrip(tripId, localDate);
  const caption = cleanText(input.caption, MAX_CAPTION, 'A caption');
  // Never assumed: a Story sent without an audience must not turn out public.
  if (!isChoosableAudience(input.audience)) throw new StoryError('Choose who can see this Story', 400);
  const chosen = await resolveRequestedAudience(userId, input);
  const maxPhotos = setting('maxPhotosPerStory', 10), maxBytes = setting('maxPhotoBytes', 20 * 1024 * 1024);
  const files = Array.isArray(input.photos) ? input.photos as Array<Record<string, unknown> | null> : [];
  if (!files.length || files.length > maxPhotos) throw new StoryError(`Choose 1 to ${maxPhotos} photos`, 400);
  const photos = files.map((file): StoryPhoto => {
    const mimeType = String(file?.mimeType ?? '').toLowerCase(), bytes = Number(file?.byteSize);
    if (!PHOTO_TYPES.includes(mimeType)) throw new StoryError('Stories can use JPEG and PNG photos', 400);
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > maxBytes) throw new StoryError(`Each photo can be up to ${Math.floor(maxBytes / 1024 / 1024)} MB`, 400);
    return { id: randomUUID(), mimeType, bytes, altText: cleanText(file?.altText, MAX_ALT_TEXT, 'A photo description'), stored: true, captured: capturedFor(keepLocations, file) };
  });
  const full = () => new StoryError('Your blog storage is full', 413, 'QUOTA_EXCEEDED');
  const storage = await blogMediaRepository().getStorageSummary(userId);
  if (!storage.entitlementActive || storage.availableBytes < storyBytes(photos)) throw full();
  try {
    await reserveStoryPhotoLimit(userId, photos.length);
  } catch (err) {
    if (!(err instanceof HttpRateLimitExceededError)) throw err;
    throw new StoryError(`You can post up to ${setting('photosPerDayPerUser', 20)} Story photos a day. Try fewer photos, or post again tomorrow.`, 429, 'STORY_LIMIT_REACHED');
  }
  await reserveApiUsageOrThrow({ provider: 'GCS', caller: 'BLOG_UPLOAD_INIT', units: photos.length });
  const uploads = await Promise.all(photos.map(async (photo) => {
    const uploadUrl = await createBlogUploadUrl(sourceKey({ authorUserId: userId }, photo), photo.mimeType);
    if (!uploadUrl && !isLocalEnv()) throw new StoryError('Photo uploads are temporarily unavailable', 503);
    photo.stored = Boolean(uploadUrl);
    return { photoId: photo.id, uploadUrl };
  }));
  const now = new Date().toISOString();
  const story: Story = {
    id: randomUUID(), authorUserId: userId, tripId, localDate, caption, audience: chosen.audience, audienceListIds: chosen.audienceListIds, photos,
    state: 'draft', published: false, hidden: false, createdAt: now, expiresAt: later(now, setting('draftMinutes', 60) * MINUTE_MS), keptAt: null,
  };
  if (!(await repository().createDraft(story))) throw full();
  return { id: story.id, uploads };
};

const preparePhoto = async (story: Story, photo: StoryPhoto, keepLocations: boolean): Promise<StoryPhoto> => {
  if (!photo.stored) return photo;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-'));
  try {
    const original = path.join(dir, 'original');
    await downloadBlogObject(sourceKey(story, photo), original);
    if (fs.statSync(original).size > photo.bytes) throw new StoryError('This photo exceeds its reserved size', 413);
    // The file itself fills in whatever the app could not read.
    const found = readPhotoFile(original);
    const captured = capturedFor(keepLocations, { ...found, ...photo.captured, photoDetails: { ...found.photoDetails, ...photo.captured?.photoDetails } });
    return { ...photo, captured, bytes: await renderPhoto(story.authorUserId, photo.id, original, dir) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

/** Prepares the uploaded photos and shows the Story for 24 hours. Safe to repeat if the answer was lost. */
export const publishStory = async (userId: string, storyId: string): Promise<{ id: string; expiresAt: string }> => {
  const story = await ownStory(userId, storyId);
  if (story.state === 'live') return { id: story.id, expiresAt: story.expiresAt };
  await assertCanPost(userId);
  if (!(await ensureUserInTrip(story.tripId, userId))) throw new StoryError('Only travelers on the trip can post a Story', 403);
  if (!(await isFeatureEnabled('trip_blog_photo_uploads'))) throw new StoryError('Photo uploads are not available', 404, 'FEATURE_DISABLED');
  const { keepLocations } = await assertDayInTrip(story.tripId, story.localDate);
  const uploaded = await Promise.all(story.photos.map((photo) => (photo.stored ? objectExists(sourceKey(story, photo)) : true)));
  if (uploaded.includes(false)) throw new StoryError('A photo did not finish uploading. Please try again.', 409, 'UPLOAD_INCOMPLETE');
  await reserveApiUsageOrThrow({ provider: 'GCS', caller: 'BLOG_OBJECT_FINALIZE', units: story.photos.length });
  const started = new Date().toISOString();
  if (!(await repository().startPublishing(story.id, started, later(started, LEASE_MS)))) throw new StoryError('This Story is already being posted', 409);
  const photos: StoryPhoto[] = [];
  try {
    // One at a time: preparing a large photo takes a lot of memory.
    for (const photo of story.photos) photos.push(await preparePhoto(story, photo, keepLocations));
  } catch (err) {
    logError(`[stories] could not prepare photos for ${story.id}`, err);
    await repository().cancelPublishing(story.id);
    if (err instanceof StoryError) throw err;
    throw new StoryError('We could not read one of those photos. Please choose another.', 422);
  }
  const now = new Date().toISOString(), expiresAt = later(now, setting('lifetimeHours', 24) * 60 * MINUTE_MS);
  const result = await repository().finishPublishing(story.id, photos, now, expiresAt);
  if (result === 'gone') throw MISSING();
  if (result === 'quota') {
    await repository().cancelPublishing(story.id);
    throw new StoryError('Your blog storage is full', 413, 'QUOTA_EXCEEDED');
  }
  // The originals still hold camera and location details. removeStory tries again if this fails.
  await Promise.all(story.photos.filter((photo) => photo.stored).map((photo) => removeBlogObject(sourceKey(story, photo)).catch((err) => logError(`[stories] could not delete an original for ${story.id}`, err))));
  return { id: story.id, expiresAt };
};

/** "Add to the day": puts the photos in the trip blog, for the same people, so they are kept. */
export const keepStoryInBlog = async (userId: string, storyId: string): Promise<{ kept: true }> => {
  const story = await ownStory(userId, storyId);
  if (story.keptAt) return { kept: true };
  const now = new Date().toISOString();
  if (story.state !== 'live' || story.expiresAt <= now) throw MISSING();
  if (story.hidden) throw new StoryError('This Story was hidden after a report, so it can\'t be added to the blog', 409);
  await assertCanPost(userId);
  if (!(await ensureUserInTrip(story.tripId, userId))) throw new StoryError('You are no longer on this trip', 403);
  await assertDayInTrip(story.tripId, story.localDate);
  const kept = await repository().keepStory(story.id, now);
  if (!kept) {
    if ((await repository().getStory(story.id))?.keptAt) return { kept: true };
    throw MISSING();
  }
  for (const itemId of kept.itemIds) await noteMediaAdded(itemId, now);
  await blogRepository().setDayCoverIfUnset(userId, story.tripId, story.localDate, story.photos[0].id).catch((err) => logError('[stories] could not set the day cover', err));
  return { kept: true };
};

export const reactToStory = async (userId: string, storyId: string, emoji: unknown): Promise<{ myReaction: BlogReactionEmoji | null }> => {
  if (emoji !== null && !BLOG_REACTION_EMOJIS.includes(emoji as BlogReactionEmoji)) throw new StoryError(`emoji must be one of ${BLOG_REACTION_EMOJIS.join(', ')}`, 400);
  const story = await getVisibleStory(userId, storyId);
  if (story.authorUserId === userId) throw new StoryError('You can\'t react to your own Story', 400);
  if (emoji) await assertCanPost(userId);
  await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_REACTION_WRITE', requireConfiguredLimit: true });
  await repository().setReaction(story.id, userId, emoji as BlogReactionEmoji | null, new Date().toISOString());
  return { myReaction: emoji as BlogReactionEmoji | null };
};

/** Blocks a Story's author, whose account id the reader is never shown. */
export const blockStoryAuthor = async (userId: string, storyId: string): Promise<void> => {
  const story = await getVisibleStory(userId, storyId);
  if (story.authorUserId === userId) throw new StoryError('You can\'t block yourself', 400);
  await blockUser(userId, story.authorUserId);
};

// ---- Removing --------------------------------------------------------------------------------

/**
 * Deletes one expired Story: photo files first, then the record. If a file can't be deleted the record
 * stays, already hidden, and the next run tries again. False when another server has it.
 */
const removeStory = async (storyId: string): Promise<boolean> => {
  const now = new Date().toISOString();
  const story = await repository().claimRemoval(storyId, now, later(now, LEASE_MS));
  if (!story) return false;
  for (const photo of story.photos.filter((entry) => entry.stored)) {
    await removeBlogObject(sourceKey(story, photo));
    if (story.keptAt) continue;
    await removeBlogObject(blogRenditionKey(story.authorUserId, photo.id, 'primary.jpg'));
    await removeBlogObject(blogRenditionKey(story.authorUserId, photo.id, 'thumb.jpg'));
  }
  await repository().finishRemoval(story.id);
  return true;
};

export const deleteStory = async (userId: string, storyId: string): Promise<void> => {
  const story = await ownStory(userId, storyId);
  if (story.state !== 'live') throw MISSING();
  await repository().takeDown(story.id, new Date().toISOString());
  await removeStory(story.id).catch((err) => logError(`[stories] could not delete the photos of ${story.id} yet`, err));
};

/** The hourly clean-up. Runs even with the feature switched off, so nothing is left behind. */
export const runStoryExpiryJob = async (now = new Date()): Promise<number> => {
  let removed = 0;
  for (const id of await repository().listExpiredIds(now.toISOString(), setting('maxRemovedPerRun', 500))) {
    try { if (await removeStory(id)) removed += 1; } catch (err) { logError(`[stories] could not remove ${id}`, err); }
  }
  if (removed) logInfo(`[stories] removed ${removed} expired`);
  return removed;
};

// ---- Reports ---------------------------------------------------------------------------------

export const keptStoryPhotos = (id: string) => UUID.test(id) ? repository().keptPhotos(id) : Promise.resolve([]);

/** For the admin report queue. A Story can expire before it is reviewed; the report itself stays. */
export const getStoryForModeration = async (storyId: string): Promise<{ story: Story; imageUrls: string[] } | null> => {
  const story = UUID.test(storyId) ? await repository().getStory(storyId) : null;
  if (!story || story.state !== 'live' || story.expiresAt <= new Date().toISOString()) return null;
  return { story, imageUrls: (await photoCards(story)).map((photo) => photo.url).filter((url): url is string => Boolean(url)) };
};

/** Hides a Story from everyone but its author, with any copies its author added to the blog, or shows it again. */
export const setStoryHidden = async (admin: { userId: string; ipAddress?: string | null; userAgent?: string | null }, storyId: string, hidden: boolean, reason: string): Promise<boolean> => {
  const found = await getStoryForModeration(storyId);
  if (found) await repository().setHidden(storyId, hidden);
  // Re-read after hiding to catch a concurrent keep. Only the permanent assets survive expiry.
  const copies = await keptStoryPhotos(storyId);
  const target = found?.story ?? copies[0];
  if (!target) return false;
  for (const photo of copies) await blogMediaRepository().setAssetModerationState(photo.id, hidden ? 'blocked' : 'pending');
  await writeAuditLog({
    actorUserId: admin.userId, targetUserId: target.authorUserId, action: hidden ? 'STORY_HIDDEN' : 'STORY_UNHIDDEN',
    beforeState: { hidden: target.hidden }, afterState: { hidden, storyId, tripId: target.tripId }, reason, ipAddress: admin.ipAddress ?? null, userAgent: admin.userAgent ?? null,
  });
  return true;
};
