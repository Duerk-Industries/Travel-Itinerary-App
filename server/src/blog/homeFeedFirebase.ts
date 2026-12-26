import { compareFeedDays } from './homeFeedTypes';
import { FieldPath } from 'firebase-admin/firestore';
import { getDb } from '../db.firebase';
import { listIdsOf } from './viewerAccess';
import { blogDateOnly } from './visibilityTypes';
import type { ActivityScope, DayActivity, DayEntry, FeedDay, FeedPosition, FeedTrip } from './homeFeedTypes';

const IN_LIMIT = 30;
const chunk = <T>(items: T[], size = IN_LIMIT): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
const activityField = (scope: ActivityScope) => (scope === 'public' ? 'publicActivityAt' : scope === 'followers' ? 'followersActivityAt' : 'feedActivityAt');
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

// Read the contents and their index rows in one transaction. The runner retries if a
// concurrent post changes either. Two rows suffice to find the newest *other* day.
export const refreshActivity = async (tripId: string, localDate: string, calculate: (entries: DayEntry[]) => DayActivity, onDrift?: () => void) => {
  const db = getDb();
  return db.runTransaction(async tx => {
    const days = db.collection('blog_days').where('tripId', '==', tripId);
    const day = (await tx.get(days.where('localDate', '==', localDate).limit(1))).docs[0];
    if (!day) return calculate([]);
    const activity = calculate(await readEntries({ tripId, localDate }, tx));
    const blog = db.collection('trip_blogs').doc(tripId);
    const previous = (await tx.get(blog)).data();
    const update: Record<string, string | null> = {};
    const fields = [['feedActivityAt','lastActivityAt'],['followersActivityAt','lastFollowersActivityAt'],['publicActivityAt','lastPublicPostAt']] as const;
    for (const [field, aggregate] of fields) {
      const next = activity[field];
      const old = previous?.[aggregate] ?? null;
      let latest = old;
      if (!onDrift && next && (!old || next > old)) latest = next;
      else if (onDrift || (old && day.data()[field] === old && next !== old)) {
        const top = await tx.get(days.orderBy(field,'desc').limit(2));
        const other = top.docs.find(d => d.id !== day.id)?.data()[field];
        latest = other && (!next || other > next) ? other : next;
      }
      if (latest !== old) update[aggregate] = latest;
    }
    if (fields.some(([field]) => day.data()[field] !== activity[field])) {
      onDrift?.();
      tx.update(day.ref, { ...activity });
    }
    if (Object.keys(update).length) tx.set(blog, update, {merge:true});
    return activity;
  });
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
export const loadDayEntries = (day: { tripId: string; localDate: string }) => readEntries(day);
const readEntries = async (day: { tripId: string; localDate: string }, tx?: FirebaseFirestore.Transaction): Promise<DayEntry[]> => {
  const db = getDb();
  const read = (q: FirebaseFirestore.Query) => tx ? tx.get(q) : q.get();
  const [itemSnap, assetSnap] = await Promise.all([
    read(db.collection('blog_items').where('tripId', '==', day.tripId).where('localDate', '==', day.localDate)),
    read(db.collection('blog_media_assets').where('tripId', '==', day.tripId).where('dayDate', '==', day.localDate)),
  ]);
  const entries: DayEntry[] = [];
  const items = new Map(itemSnap.docs.filter((doc) => doc.data().deletedAt == null).map((doc) => [doc.id, doc.data()]));
  const base = (itemId: string, item: any) => ({
    itemId, audience: item.audience ?? null, audienceListIds: listIdsOf(item), authorUserId: item.authorUserId && item.sourceType !== 'legacy_summary' ? String(item.authorUserId) : null, sortKey: String(item.sortKey ?? ''),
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
      lastFollowersActivityAt: blog.lastFollowersActivityAt ?? null, lastActivityAt: blog.lastActivityAt ?? null, lastPublicPostAt: blog.lastPublicPostAt ?? null }];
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

export const daysById = async (ids: string[]): Promise<FeedDay[]> => {
  if (!ids.length) return [];
  const docs = await getDb().getAll(...ids.map(id => getDb().collection('blog_days').doc(id)));
  return docs.flatMap(doc => {
    const data = doc.data();
    return data ? [{ id: doc.id, tripId: String(data.tripId), localDate: String(data.localDate),
      headline: data.headline ?? null, coverAssetId: data.coverAssetId ?? null, activityAt: data.feedActivityAt ?? '' }] : [];
  });
};

export const authorNames = async (ids: string[]): Promise<Map<string, string>> => {
  const names = new Map<string, string>();
  for (const collection of ['web_users', 'users']) {
    const missing = ids.filter(id => !names.has(id));
    if (!missing.length) break;
    const rows = await getDb().getAll(...missing.map(id => getDb().collection(collection).doc(id)));
    for (const row of rows) {
      const data = row.data(), first = String(data?.firstName ?? '').trim(), last = String(data?.lastName ?? '').trim();
      if (first) names.set(row.id, last ? first + ' ' + last[0].toUpperCase() + '.' : first);
    }
  }
  return names;
};

export const reconciliationDates = async (tripId: string, pivot: string, limit: number): Promise<string[]> => {
  if (limit <= 0) return [];
  const query = getDb().collection('blog_days').where('tripId','==',tripId).orderBy('localDate');
  const page = await query.startAt(pivot).limit(limit).get();
  const dates = page.docs.map(doc => String(doc.data().localDate));
  if (dates.length < limit) {
    const earlier = await query.endBefore(pivot).limit(limit - dates.length).get();
    dates.push(...earlier.docs.map(doc => String(doc.data().localDate)));
  }
  return dates;
};
