import { randomUUID } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getDb } from '../db.firebase';
import type { BlogReactionEmoji } from './engagementTypes';
import { storyBytes, type Story, type StoryPhoto, type StoryReaction, type StoryTrip } from './storyTypes';
import { listIdsOf } from './viewerAccess';
import { blogDateOnly } from './visibilityTypes';

const IN_LIMIT = 30;
const chunk = <T>(items: T[]): T[][] => Array.from({ length: Math.ceil(items.length / IN_LIMIT) }, (_, i) => items.slice(i * IN_LIMIT, (i + 1) * IN_LIMIT));
const stories = () => getDb().collection('stories');
const reactions = () => getDb().collection('story_reactions');
const accounts = () => getDb().collection('blog_storage_accounts');
const map = (doc: FirebaseFirestore.DocumentSnapshot): Story => {
  const data = doc.data() as any;
  return {
    id: doc.id, authorUserId: String(data.authorUserId), tripId: String(data.tripId), localDate: String(data.localDate), caption: data.caption ?? null,
    audience: String(data.audience), audienceListIds: listIdsOf(data), photos: data.photos as StoryPhoto[], state: data.state, published: Boolean(data.published), hidden: Boolean(data.hidden),
    createdAt: String(data.createdAt), expiresAt: String(data.expiresAt), keptAt: data.keptAt ?? null,
  };
};
const free = (account: any): number =>
  Number(account?.includedBytes ?? 0) + Number(account?.purchasedBytes ?? 0) - Number(account?.visibleCommittedBytes ?? 0) - Number(account?.reservedBytes ?? 0);
const less = (value: unknown, by: number): number => Math.max(0, Number(value ?? 0) - by);

/** Reserves storage for the photos and saves the draft. False when the author has too little storage left. */
export const createDraft = (story: Story): Promise<boolean> => getDb().runTransaction(async (tx) => {
  const ref = accounts().doc(story.authorUserId), bytes = storyBytes(story.photos);
  const account = (await tx.get(ref)).data() as any;
  if (!account || account.entitlementActive === false || free(account) < bytes) return false;
  tx.update(ref, { reservedBytes: Number(account.reservedBytes ?? 0) + bytes, updatedAt: story.createdAt });
  const { id, ...data } = story;
  tx.set(stories().doc(id), { ...data, leaseUntil: null });
  return true;
});

export const getStory = async (id: string): Promise<Story | null> => {
  const doc = await stories().doc(id).get();
  return doc.exists ? map(doc) : null;
};

/** Newest first. Indexes: stories (tripId, expiresAt desc) and (authorUserId, expiresAt desc). */
const listLive = async (field: 'tripId' | 'authorUserId', ids: string[], now: string, limit: number): Promise<Story[]> => {
  const pages = await Promise.all(chunk(ids).map((part) => stories().where(field, 'in', part).where('expiresAt', '>', now).orderBy('expiresAt', 'desc').limit(limit).get()));
  return pages.flatMap((page) => page.docs).map(map).filter((story) => story.state === 'live')
    .sort((a, b) => b.expiresAt.localeCompare(a.expiresAt)).slice(0, limit);
};
export const listLiveByTrips = (tripIds: string[], now: string, limit: number): Promise<Story[]> => listLive('tripId', tripIds, now, limit);
export const listLiveByAuthors = (userIds: string[], now: string, limit: number): Promise<Story[]> => listLive('authorUserId', userIds, now, limit);

/** Changes a Story if it is still as `next` expects. `next` returns null to leave it alone. */
const change = (id: string, next: (data: any) => Record<string, unknown> | null): Promise<Story | null> => getDb().runTransaction(async (tx) => {
  const doc = await tx.get(stories().doc(id));
  const update = doc.exists ? next(doc.data()) : null;
  if (!update) return null;
  tx.update(doc.ref, update);
  return { ...map(doc), ...update } as Story;
});

/** Claims a draft so its photos are prepared once. An unfinished claim can be taken again after `leaseUntil`. */
export const startPublishing = async (id: string, now: string, leaseUntil: string): Promise<boolean> =>
  Boolean(await change(id, (data) => (data.expiresAt > now && (data.state === 'draft' || (data.state === 'processing' && data.leaseUntil < now)) ? { state: 'processing', leaseUntil } : null)));

export const cancelPublishing = async (id: string): Promise<void> => {
  await change(id, (data) => (data.state === 'processing' ? { state: 'draft', leaseUntil: null } : null));
};

/** Shows the Story and turns its storage reservation into real use. */
export const finishPublishing = (id: string, photos: StoryPhoto[], createdAt: string, expiresAt: string): Promise<'ok' | 'quota' | 'gone'> => getDb().runTransaction(async (tx): Promise<'ok' | 'quota' | 'gone'> => {
  const doc = await tx.get(stories().doc(id));
  if (!doc.exists || doc.data()!.state !== 'processing') return 'gone';
  const story = map(doc), ref = accounts().doc(story.authorUserId);
  const account = (await tx.get(ref)).data() as any;
  const reserved = storyBytes(story.photos), used = storyBytes(photos);
  if (!account || Math.max(0, used - reserved) > Math.max(0, free(account))) return 'quota';
  tx.update(ref, { reservedBytes: less(account.reservedBytes, reserved), visibleCommittedBytes: Number(account.visibleCommittedBytes ?? 0) + used, updatedAt: createdAt });
  tx.update(doc.ref, { state: 'live', published: true, photos, createdAt, expiresAt, leaseUntil: null });
  return 'ok';
});

export const setHidden = async (id: string, hidden: boolean): Promise<void> => {
  await change(id, () => ({ hidden }));
};

/** Makes each photo a blog post on the Story's day, seen by the same people. The storage they use moves with them. */
export const keepStory = (id: string, now: string): Promise<{ story: Story; itemIds: string[] } | null> => getDb().runTransaction(async (tx) => {
  const db = getDb();
  const doc = await tx.get(stories().doc(id));
  const story = doc.exists ? map(doc) : null;
  if (!story || story.state !== 'live' || story.hidden || story.keptAt || story.expiresAt <= now) return null;
  const day = await tx.get(db.collection('blog_days').where('tripId', '==', story.tripId).where('localDate', '==', story.localDate).limit(1));
  if (day.empty) tx.set(db.collection('blog_days').doc(), { tripId: story.tripId, localDate: story.localDate, headline: null, summary: null, updateVersion: 1, createdAt: now, updatedAt: now });
  const itemIds = story.photos.map((photo, i) => {
    const itemId = randomUUID();
    tx.set(db.collection('blog_items').doc(itemId), {
      tripId: story.tripId, blogDayId: story.localDate, localDate: story.localDate, kindKey: 'media.photo', schemaVersion: 1, audience: story.audience, audienceListIds: story.audienceListIds,
      sortKey: `${Date.parse(now) + i}-${itemId}`, authorUserId: story.authorUserId, lastEditorUserId: story.authorUserId, version: 1, deletedAt: null, createdAt: now, updatedAt: now });
    tx.set(db.collection('blog_media_assets').doc(photo.id), {
      tripId: story.tripId, blogItemId: itemId, dayDate: story.localDate, uploaderUserId: story.authorUserId, storageAccountUserId: story.authorUserId, mediaKind: 'photo', state: 'ready',
      sourceMimeType: photo.mimeType, physicalBytes: photo.bytes, billableBytes: photo.bytes, capturedAt: photo.captured?.capturedAt ?? null, capturedLat: photo.captured?.capturedLat ?? null, capturedLng: photo.captured?.capturedLng ?? null, photoDetails: photo.captured?.photoDetails ?? null, caption: i === 0 ? story.caption : null, tags: [], altText: photo.altText,
      objectKey: `trip-blog/${story.authorUserId}/${photo.id}/source`, keptStoryId: id, sourceRef: `story:${photo.id}`, isHighlight: false, parentKindKey: 'media.photo', position: 0, createdAt: now, updatedAt: now });
    return itemId;
  });
  tx.update(doc.ref, { keptAt: now });
  tx.set(db.collection('trip_blogs').doc(story.tripId), { contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true });
  return { story, itemIds };
});

/** Takes a Story down at once. Its files go when claimRemoval and finishRemoval run. */
export const takeDown = async (id: string, now: string): Promise<void> => {
  await change(id, (data) => (data.state === 'live' ? { state: 'removing', expiresAt: now } : null));
};

export const listExpiredIds = async (now: string, limit: number): Promise<string[]> =>
  (await stories().where('expiresAt', '<=', now).orderBy('expiresAt').limit(limit).select().get()).docs.map((doc) => doc.id);

/** One server at a time removes a Story. Null when it is not due, already gone, or claimed elsewhere. */
export const claimRemoval = (id: string, now: string, leaseUntil: string): Promise<Story | null> =>
  change(id, (data) => (data.expiresAt <= now && (!data.leaseUntil || data.leaseUntil < now) ? { state: 'removing', leaseUntil } : null));

/** Deletes the record and frees its storage, once: a second run finds no record. */
export const finishRemoval = async (id: string): Promise<void> => {
  const found = (await reactions().where('storyId', '==', id).select().get()).docs;
  for (let i = 0; i < found.length; i += 400) {
    const batch = getDb().batch();
    found.slice(i, i + 400).forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  }
  await getDb().runTransaction(async (tx) => {
    const doc = await tx.get(stories().doc(id));
    if (!doc.exists) return;
    const story = map(doc), ref = accounts().doc(story.authorUserId);
    const account = story.keptAt ? null : await tx.get(ref);
    tx.delete(doc.ref);
    if (!account?.exists) return;
    const field = story.published ? 'visibleCommittedBytes' : 'reservedBytes';
    tx.update(ref, { [field]: less(account.data()![field], storyBytes(story.photos)), updatedAt: new Date().toISOString() });
  });
};

export const setReaction = async (storyId: string, userId: string, emoji: BlogReactionEmoji | null, now: string): Promise<void> => {
  const ref = reactions().doc(`${storyId}_${userId}`);
  if (emoji) await ref.set({ storyId, userId, emoji, createdAt: now });
  else await ref.delete();
};

const reaction = (doc: FirebaseFirestore.DocumentSnapshot): StoryReaction => {
  const data = doc.data() as any;
  return { storyId: String(data.storyId), userId: String(data.userId), emoji: data.emoji };
};
export const listReactions = async (storyId: string, limit: number): Promise<StoryReaction[]> =>
  (await reactions().where('storyId', '==', storyId).limit(limit).get()).docs.map(reaction);
export const listMyReactions = async (storyIds: string[], userId: string): Promise<StoryReaction[]> =>
  storyIds.length ? (await getDb().getAll(...storyIds.map((id) => reactions().doc(`${id}_${userId}`)))).filter((doc) => doc.exists).map(reaction) : [];

export const listStoryTrips = async (tripIds: string[]): Promise<StoryTrip[]> => {
  if (!tripIds.length) return [];
  const db = getDb();
  const [trips, blogs] = await Promise.all([
    db.getAll(...tripIds.map((id) => db.collection('trips').doc(id))),
    db.getAll(...tripIds.map((id) => db.collection('trip_blogs').doc(id))),
  ]);
  return trips.flatMap((trip, i) => {
    const data = trip.data(), blog = blogs[i].data();
    return data ? [{ tripId: trip.id, name: String(data.name ?? 'Trip'), blogTitle: blog?.title ? String(blog.title) : null, startDate: blogDateOnly(data.startDate), endDate: blogDateOnly(data.endDate), keepLocations: blog?.photoLocationEnabled === true }] : [];
  });
};

export const keptPhotos = async (id: string) => {
  const snap = await getDb().collection('blog_media_assets').where('keptStoryId', '==', id).get();
  return snap.docs.filter(doc => doc.data().state === 'ready').map(doc => ({
    id: doc.id, tripId: String(doc.data().tripId), authorUserId: String(doc.data().uploaderUserId), hidden: doc.data().moderationState === 'blocked',
  }));
};
