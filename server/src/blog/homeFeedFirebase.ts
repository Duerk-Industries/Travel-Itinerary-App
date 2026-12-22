import { compareFeedDays } from './homeFeedTypes';
import { FieldPath } from 'firebase-admin/firestore';
import { getDb } from '../db.firebase';
import { listIdsOf } from './viewerAccess';
import { blogDateOnly } from './visibilityTypes';
import type { ActivityScope, DayActivity, DayEntry, FeedDay, FeedPosition, FeedTrip } from './homeFeedTypes';

const IN_LIMIT = 30;
const chunk = <T>(items: T[], size = IN_LIMIT): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
const activityField = (scope: ActivityScope) => (scope === 'public' ? 'publicActivityAt' : 'feedActivityAt');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const getItemDay = async (itemId: string): Promise<{ tripId: string; localDate: string; audience: string } | null> => {
  const data = (await getDb().collection('blog_items').doc(itemId).get()).data();
  // A trip cover photo belongs to no day.
  if (!data || !DATE.test(String(data.localDate ?? ''))) return null;
  return { tripId: String(data.tripId), localDate: String(data.localDate), audience: String(data.audience ?? 'public') };
};

export const getAssetItemId = async (assetId: string): Promise<string | null> => {
  const data = (await getDb().collection('blog_media_assets').doc(assetId).get()).data();
  return data?.blogItemId ? String(data.blogItemId) : null;
};

const dayRef = async (tripId: string, localDate: string) => {
  const snap = await getDb().collection('blog_days').where('tripId', '==', tripId).where('localDate', '==', localDate).limit(1).get();
  return snap.docs[0] ?? null;
};

const latestFor = async (tripId: string, scope: ActivityScope): Promise<string | null> => {
  const field = activityField(scope);
  const snap = await getDb().collection('blog_days').where('tripId', '==', tripId).orderBy(field, 'desc').limit(1).get();
  return snap.docs[0]?.data()[field] ?? null;
};

/** Something new was posted: moves the dates forward, never back. */
export const recordActivity = async (tripId: string, localDate: string, at: string, isPublic: boolean): Promise<void> => {
  const day = await dayRef(tripId, localDate);
  if (!day) return;
  const newer = (current: unknown) => !current || String(current) < at;
  const dayUpdate: Record<string, string> = {};
  if (newer(day.data().feedActivityAt)) dayUpdate.feedActivityAt = at;
  if (isPublic && newer(day.data().publicActivityAt)) dayUpdate.publicActivityAt = at;
  if (Object.keys(dayUpdate).length) await day.ref.update(dayUpdate);
  const blogRef = getDb().collection('trip_blogs').doc(tripId);
  const blog = (await blogRef.get()).data();
  const blogUpdate: Record<string, string> = {};
  if (newer(blog?.lastActivityAt)) blogUpdate.lastActivityAt = at;
  if (isPublic && newer(blog?.lastPublicPostAt)) blogUpdate.lastPublicPostAt = at;
  if (Object.keys(blogUpdate).length) await blogRef.set(blogUpdate, { merge: true });
};

/** Something was removed or shown to different people: writes the dates worked out from what is left. */
export const setActivity = async (tripId: string, localDate: string, activity: DayActivity): Promise<void> => {
  const day = await dayRef(tripId, localDate);
  if (!day) return;
  await day.ref.update({ ...activity });
  const [lastActivityAt, lastPublicPostAt] = await Promise.all([latestFor(tripId, 'feed'), latestFor(tripId, 'public')]);
  await getDb().collection('trip_blogs').doc(tripId).set({ lastActivityAt, lastPublicPostAt }, { merge: true });
};

export const listDayDates = async (tripId: string): Promise<string[]> =>
  (await getDb().collection('blog_days').where('tripId', '==', tripId).get()).docs.map((doc) => String(doc.data().localDate));

/** Newest first. Index: blog_days (tripId, feedActivityAt desc) or (tripId, publicActivityAt desc). */
export const listFeedDays = async (tripIds: string[], scope: ActivityScope, before: FeedPosition, limit: number): Promise<FeedDay[]> => {
  const field = activityField(scope);
  const pages = await Promise.all(chunk(tripIds).map((ids) => getDb().collection('blog_days')
    .where('tripId', 'in', ids).where(field, '>', '').orderBy(field, 'desc').orderBy(FieldPath.documentId(), 'desc')
    .startAfter(before.activityAt, ...(before.id ? [before.id] : [])).limit(limit).get()));
  return pages.flatMap((page) => page.docs).map((doc) => {
    const data = doc.data();
    return { id: doc.id, tripId: String(data.tripId), localDate: String(data.localDate), headline: data.headline ?? null, coverAssetId: data.coverAssetId ?? null, activityAt: String(data[field]) };
  }).filter((day) => day.activityAt && day.activityAt !== 'null')
    .sort(compareFeedDays).slice(0, limit);
};

/** Everything posted to one day, before anyone's access is checked. Media only once it is ready. */
export const loadDayEntries = async (day: { tripId: string; localDate: string }): Promise<DayEntry[]> => {
  const db = getDb();
  const [itemSnap, assetSnap] = await Promise.all([
    db.collection('blog_items').where('tripId', '==', day.tripId).where('localDate', '==', day.localDate).get(),
    db.collection('blog_media_assets').where('tripId', '==', day.tripId).where('dayDate', '==', day.localDate).get(),
  ]);
  const entries: DayEntry[] = [];
  const items = new Map(itemSnap.docs.filter((doc) => doc.data().deletedAt == null).map((doc) => [doc.id, doc.data()]));
  const base = (itemId: string, item: any) => ({
    itemId, audience: item.audience ?? null, audienceListIds: listIdsOf(item), authorUserId: item.authorUserId ? String(item.authorUserId) : null, sortKey: String(item.sortKey ?? ''),
  });
  for (const [itemId, item] of items) {
    if (item.kindKey !== 'core.text') continue;
    entries.push({ ...base(itemId, item), kind: 'text', uploaderUserId: null, postedAt: String(item.createdAt), body: String(item.body ?? ''), assetId: null, mediaKind: null, altText: null,
      fromItinerary: item.sourceType === 'itinerary_detail' && item.sourceDetached !== true });
  }
  for (const doc of assetSnap.docs) {
    const asset = doc.data(), item = items.get(String(asset.blogItemId));
    if (!item || asset.state !== 'ready' || asset.moderationState === 'blocked') continue;
    entries.push({ ...base(String(asset.blogItemId), item), kind: 'media', uploaderUserId: asset.uploaderUserId ? String(asset.uploaderUserId) : null, postedAt: String(asset.createdAt ?? item.createdAt), body: null,
      assetId: doc.id, mediaKind: String(asset.mediaKind ?? 'photo'), altText: asset.altText ?? null, fromItinerary: false,
      sortKey: `${String(item.sortKey ?? '')}:${String(asset.position ?? 0).padStart(6, '0')}` });
  }
  return entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
};

/** Public blogs these people travel on, most recent public post first. Index: trip_blogs (publicTravelerIds, lastPublicPostAt desc). */
export const listPublicTripsOf = async (userIds: string[], limit: number): Promise<string[]> => {
  const pages = await Promise.all(chunk(userIds).map((ids) => getDb().collection('trip_blogs')
    .where('publicTravelerIds', 'array-contains-any', ids).orderBy('lastPublicPostAt', 'desc').limit(limit).get()));
  const latest = new Map(pages.flatMap((page) => page.docs).filter((doc) => doc.data().lastPublicPostAt).map((doc) => [doc.id, String(doc.data().lastPublicPostAt)]));
  return [...latest].sort((a, b) => b[1].localeCompare(a[1])).slice(0, limit).map(([tripId]) => tripId);
};

export const listFeedTrips = async (tripIds: string[]): Promise<FeedTrip[]> => {
  if (!tripIds.length) return [];
  const db = getDb();
  const [trips, blogs] = await Promise.all([
    db.getAll(...tripIds.map((id) => db.collection('trips').doc(id))),
    db.getAll(...tripIds.map((id) => db.collection('trip_blogs').doc(id))),
  ]);
  return trips.flatMap((trip, i) => {
    const data = trip.data(), blog = blogs[i].data();
    if (!data || !blog) return [];
    return [{ tripId: trip.id, name: String(data.name ?? 'Trip'), blogTitle: blog.title ? String(blog.title) : null, startDate: blogDateOnly(data.startDate), endDate: blogDateOnly(data.endDate),
      lastActivityAt: blog.lastActivityAt ?? null, lastPublicPostAt: blog.lastPublicPostAt ?? null }];
  });
};

/** People who switched on a notification that is off by default. Ordered by document id, so no index is needed. */
export const listNotificationSubscribers = async (category: string, cursor: string, limit: number): Promise<{ userIds: string[]; nextCursor: string }> => {
  let query = getDb().collection('notification_preferences').where('category', '==', category).orderBy(FieldPath.documentId()).limit(limit);
  if (cursor) query = query.startAfter(cursor);
  const page = await query.get();
  return {
    userIds: page.docs.map((doc) => doc.data()).filter((row) => row.inApp || row.push || row.email).map((row) => String(row.userId)),
    nextCursor: page.size === limit ? page.docs[page.size - 1].id : '',
  };
};
