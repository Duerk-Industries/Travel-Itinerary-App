import { isFeatureEnabled } from '../services/entitlementService';
import { isUntouchedFragment } from './generatedFragment';
import { planSummaryStory } from './legacySummaryFirebase';
import { storyPlainText, summaryHtml } from './legacySummary';
import { placeNameOf } from './placeName';
import { canViewItem, listIdsOf, type BlogViewer } from './viewerAccess';
import { evaluateBlogVisibility } from '../services/blogVisibilityService';
import { createHash, randomUUID } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getDb, ensureUserCanReadTrip, ensureUserInTrip } from '../db.firebase';
import { BlogAudience, BlogCapabilities, BlogDocument, BlogDay, BlogTextCreateHooks, BlogTextInput, BlogTextItem, BlogTextPatch, BlogActivity, BlogGalleryCaptionResult, BlogGalleryItem } from './types';
import { getCanonicalPublicPathFirebase } from './firebasePublicationRepository';
import { buildNarrativeBlogBody } from './narrative';
import { logError } from '../logger';
import { markSynced, shouldSkipSync, runBlogSyncForTrip } from './syncCoordination';
import { normalizeBlogTags } from './tags';
import { clearFirebaseDeletedTarget } from './deletedTargetCleanup';
import { defaultMosaicCaption } from './mediaTypes';

const nowIso = () => new Date().toISOString();
const dateString = (value: unknown): string => new Date(String(value)).toISOString().slice(0, 10);
const idForMutation = (userId: string, key?: string | null, kind: 'blog-text' | 'blog-gallery' = 'blog-text'): string => {
  if (!key) return randomUUID();
  const hex = createHash('sha256').update(`${kind}:${userId}:${key}`).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const ensureBlog = async (tripId: string): Promise<any> => {
  const db = getDb();
  const ref = db.collection('trip_blogs').doc(tripId);
  const snapshot = await ref.get();
  if (snapshot.exists) return { id: ref.id, ...(snapshot.data() as any) };
  const trip = await db.collection('trips').doc(tripId).get();
  if (!trip.exists) throw new Error('Trip not found');
  const data = { tripId, title: String((trip.data() as any)?.name ?? 'Trip Blog'), subtitle: null, introduction: null, contentRevision: 0, visibilityState: 'private', visibilityEpoch: 0, createdAt: nowIso(), updatedAt: nowIso() };
  await ref.set(data);
  return { id: ref.id, ...data };
};

const ensureDays = async (tripId: string): Promise<void> => {
  const db = getDb();
  const trip = await db.collection('trips').doc(tripId).get();
  if (!trip.exists) throw new Error('Trip not found');
  const data = trip.data() as any;
  let start = data.startDate ? dateString(data.startDate) : '';
  let end = data.endDate ? dateString(data.endDate) : '';
  if (!start || !end) {
    const activitySnap = await db.collection('tours').where('tripId', '==', tripId).get();
    const dates = activitySnap.docs.map((doc) => (doc.data() as any).date ? dateString((doc.data() as any).date) : '').filter(Boolean).sort();
    if (!start && dates.length) start = dates[0];
    if (!end && dates.length) end = dates[dates.length - 1];
  }
  const hasTripDates = Boolean(data.startDate && data.endDate);
  start = start || dateString(new Date());
  end = end || start;
  const existing = await db.collection('blog_days').where('tripId', '==', tripId).get();
  const known = new Set(existing.docs.map((doc) => String((doc.data() as any).localDate)));
  for (let cursor = new Date(`${start}T00:00:00.000Z`); cursor <= new Date(`${end}T00:00:00.000Z`); cursor = new Date(cursor.getTime() + 86_400_000)) {
    const localDate = cursor.toISOString().slice(0, 10);
    if (known.has(localDate)) continue;
    await db.collection('blog_days').add({ tripId, localDate, headline: null, summary: null, updateVersion: 1, createdAt: nowIso(), updatedAt: nowIso() });
  }
  // The blog follows the trip's dates: days left outside the range are removed, unless they still
  // have posts. Only for trips with explicit dates (mirrors the Postgres repository).
  if (!hasTripDates) return;
  const outside = existing.docs.filter((doc) => {
    const localDate = String((doc.data() as any).localDate);
    return localDate < start || localDate > end;
  });
  for (const day of outside) {
    const items = await db.collection('blog_items').where('blogDayId', '==', day.id).get();
    if (items.docs.some((item) => (item.data() as any).deletedAt == null)) continue;
    await day.ref.delete();
  }
};

const mapItem = (doc: any): BlogTextItem => {
  const data = doc.data ? doc.data() : doc;
  return { id: String(doc.id ?? data.id), tripId: String(data.tripId), blogDayId: String(data.blogDayId), localDate: String(data.localDate), kindKey: 'core.text', schemaVersion: Number(data.schemaVersion ?? 1), audience: data.audience ?? 'public', audienceListIds: listIdsOf(data), sortKey: String(data.sortKey), authorUserId: String(data.authorUserId), lastEditorUserId: String(data.lastEditorUserId), version: Number(data.version ?? 1), body: String(data.body ?? ''), tags: normalizeBlogTags(data.tags ?? []), languageTag: data.languageTag ?? null, createdAt: String(data.createdAt), updatedAt: String(data.updatedAt), journalDetails: data.journalDetails ?? null, sourceType: data.sourceType ?? null, sourceId: data.sourceId ?? null, sourceDetached: Boolean(data.sourceDetached), placeName: placeNameOf(data), plannedActivityRef: data.plannedActivityRef ?? null };
};

const linkedSourceBody = (data: any): string => buildNarrativeBlogBody({
  activity: data.activity,
  kind: data.kind,
  noteBody: data.noteBody,
});

// Processes one itinerary_details doc's blog link independently of every other one, so
// the caller runs these concurrently via Promise.all instead of one Firestore round-trip
// at a time. contentRevision now uses FieldValue.increment (atomic on Firestore's side)
// instead of the previous read-current-value-then-add-1 — that pattern is a real lost-update
// race under concurrent writers (two parallel bumps can both read the same starting value),
// and increment also removes a read (the old code re-ran ensureBlog for every changed item
// just to get the current count; getBlog already calls ensureBlog once before sync runs, so
// the trip_blogs doc is guaranteed to already exist here).
const syncOneItineraryDetail = async (
  detail: FirebaseFirestore.QueryDocumentSnapshot,
  tripId: string,
  userId: string,
  days: Array<{ id: string; localDate: string }>,
  sourceIds: Set<string>
): Promise<void> => {
  const db = getDb();
  const data = detail.data() as any;
  if (data.kind !== 'note' && data.kind !== 'place') return;
  sourceIds.add(detail.id);
  const body = linkedSourceBody(data);
  if (!body.trim()) return;
  const day = days[Math.max(0, Number(data.day ?? 1) - 1)] ?? days[0];
  if (!day) return;
  const snapshot = { body, day: Number(data.day ?? 1), activity: String(data.activity ?? ''), kind: String(data.kind), placeId: data.placeId ?? null, noteBody: data.noteBody ?? null };
  const linkRef = db.collection('blog_item_source_links').doc(`itinerary_detail_${detail.id}`);
  const link = await linkRef.get();
  if (!link.exists) {
    const itemId = randomUUID();
    const now = nowIso();
    const item = { id: itemId, tripId, blogDayId: day.id, localDate: String(day.localDate), kindKey: 'core.text', schemaVersion: 1, audience: 'public', sortKey: `${Date.now().toString().padStart(16, '0')}-${itemId}`, authorUserId: userId, lastEditorUserId: userId, version: 1, body, languageTag: null, sourceType: 'itinerary_detail', sourceId: detail.id, sourceDetached: false, placeName: data.kind === 'place' ? snapshot.activity : null, createdAt: now, updatedAt: now, deletedAt: null };
    await Promise.all([
      db.collection('blog_items').doc(itemId).set(item),
      linkRef.set({ itemId, sourceType: 'itinerary_detail', sourceId: detail.id, sourceSnapshot: snapshot, detached: false, createdAt: now, updatedAt: now }),
      db.collection('trip_blogs').doc(tripId).set({ contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true }),
    ]);
    return;
  }
  const linkData = link.data() as any;
  if (linkData.detached) return;
  if (JSON.stringify(linkData.sourceSnapshot ?? {}) === JSON.stringify(snapshot)) return;
  const itemRef = db.collection('blog_items').doc(String(linkData.itemId));
  const itemSnap = await itemRef.get();
  if (!itemSnap.exists) return;
  const current = itemSnap.data() as any;
  const now = nowIso();
  await Promise.all([
    itemRef.set({ body, placeName: data.kind === 'place' ? snapshot.activity : null, blogDayId: day.id, localDate: String(day.localDate), version: Number(current.version ?? 1) + 1, lastEditorUserId: userId, updatedAt: now }, { merge: true }),
    linkRef.set({ sourceSnapshot: snapshot, updatedAt: now }, { merge: true }),
    db.collection('trip_blogs').doc(tripId).set({ contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true }),
  ]);
};

const syncLinkedItineraryItems = (tripId: string, userId: string): Promise<void> => runBlogSyncForTrip(tripId, async () => {
  // The day editor offers a draft instead of copying the itinerary into the story.
  if (await isFeatureEnabled('trip_blog_day_editor')) return;
  const db = getDb();
  const [itinerarySnap, daySnap] = await Promise.all([
    db.collection('itineraries').where('tripId', '==', tripId).get(),
    db.collection('blog_days').where('tripId', '==', tripId).get(),
  ]);
  const days = daySnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() as any) })).sort((a, b) => String(a.localDate).localeCompare(String(b.localDate)));
  const sourceIds = new Set<string>();

  const detailSnapsByItinerary = await Promise.all(
    itinerarySnap.docs.map((itinerary) => db.collection('itinerary_details').where('itineraryId', '==', itinerary.id).get())
  );
  await Promise.all(
    detailSnapsByItinerary.flatMap((detailSnap) =>
      detailSnap.docs.map((detail) => syncOneItineraryDetail(detail, tripId, userId, days, sourceIds))
    )
  );

  const linkedItems = await db.collection('blog_items').where('tripId', '==', tripId).where('sourceType', '==', 'itinerary_detail').get();
  await Promise.all(
    linkedItems.docs.map(async (item) => {
      const data = item.data() as any;
      if (data.sourceId && !sourceIds.has(String(data.sourceId)) && data.deletedAt == null) {
        const linkRef = db.collection('blog_item_source_links').doc(`itinerary_detail_${data.sourceId}`);
        if ((await db.collection('itinerary_details').doc(String(data.sourceId)).get()).exists) return;
        await clearFirebaseDeletedTarget(db, 'item', item.id);
        const now = nowIso();
        const batch = db.batch();
        batch.set(item.ref, { deletedAt: now, tags: [], sourceDetached: true, version: FieldValue.increment(1), lastEditorUserId: userId, updatedAt: now }, { merge: true });
        batch.set(linkRef, { detached: true, updatedAt: now }, { merge: true });
        batch.set(db.collection('trip_blogs').doc(tripId), { contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true });
        await batch.commit();
      }
    })
  );
  markSynced(tripId);
});

// Public entry point for the write-path trigger (itineraryDataRoutes.ts,
// itineraryAsyncService.ts) — see the matching export in postgresRepository.ts
// for the full rationale.
export const syncItineraryToBlog = async (tripId: string, userId: string): Promise<void> => {
  try {
    // Unlike getBlog, this can be the *first* thing that ever touches this trip's blog
    // (e.g. AI itinerary generation firing this immediately after trip creation, before
    // the traveler has ever opened the Trip Blog tab) — so trip_blogs/blog_days can't be
    // assumed to exist yet the way getBlog's caller-already-visited-the-tab assumption
    // gets to. Without this, syncOneItineraryDetail's `days[...]` lookup finds nothing,
    // every row hits its `if (!day) return`, and the sync silently links zero items —
    // not an error, just quietly does nothing.
    await ensureBlog(tripId);
    await ensureDays(tripId);
    await syncLinkedItineraryItems(tripId, userId);
  } catch (err) {
    logError(`[blog] background itinerary sync failed for trip ${tripId}`, err);
  }
};

export const getBlog = async (userId: string, tripId: string, options: { date?: string; cursor?: string; limit?: number } = {}): Promise<BlogDocument> => {
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  const db = getDb();
  const blog = await ensureBlog(tripId);
  await ensureDays(tripId);
  // The write-path trigger (see syncItineraryToBlog) is the primary sync mechanism now;
  // this stays as a defensive fallback for any mutation path that isn't hooked into it,
  // so the read path doesn't need to re-run a full sync on every single GET — skip if one
  // completed recently (see syncCoordination.ts for why this is always safe to skip, never
  // stale: mutations invalidate the debounce window synchronously before returning).
  if (!shouldSkipSync(tripId) && (await ensureUserInTrip(tripId, userId))) {
    await syncLinkedItineraryItems(tripId, userId);
  }

  let query = db.collection('blog_days').where('tripId', '==', tripId);
  if (options.date) {
    query = query.where('localDate', '==', options.date);
  } else if (options.cursor) {
    query = query.where('localDate', '>', options.cursor);
  }
  const limit = Math.min(100, Math.max(1, options.limit ?? 7));
  const [daySnap, itemSnap, activitySnap] = await Promise.all([
    query.orderBy('localDate', 'asc').limit(limit).get(),
    db.collection('blog_items').where('tripId', '==', tripId).get(),
    db.collection('tours').where('tripId', '==', tripId).get(),
  ]);
  const hideFragments = await isFeatureEnabled('trip_blog_day_editor');
  const items = itemSnap.docs
    .filter((doc) => {
      const data = doc.data() as any;
      return data.deletedAt == null && data.kindKey === 'core.text';
    })
    .map(mapItem)
    .filter((item) => !hideFragments || !isUntouchedFragment(item))
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  const activitiesByDate = new Map<string, BlogActivity[]>();
  activitySnap.docs.forEach((doc) => {
    const data = doc.data() as any;
    if (!data.date) return;
    const date = dateString(data.date);
    const activity: BlogActivity = { id: doc.id, name: String(data.name ?? 'Activity'), activityType: String(data.activityType ?? 'Tour'), date, startTime: data.startTime == null ? null : String(data.startTime), duration: data.duration == null ? null : String(data.duration), status: data.status == null ? null : String(data.status), startLocation: data.startLocation == null ? null : String(data.startLocation), notes: data.notes == null ? null : String(data.notes) };
    activitiesByDate.set(date, [...(activitiesByDate.get(date) ?? []), activity]);
  });

  // Weather is deliberately not fetched here (see postgresRepository.getBlog): it blocked the whole load.

  const days: BlogDay[] = daySnap.docs.map((doc) => {
    const data = doc.data() as any;
    const date = String(data.localDate);
    return {
      id: doc.id,
      tripId,
      localDate: date,
      headline: data.headline ?? null,
      manualOrder: Boolean(data.manualOrder),
      summary: data.summaryConvertedAt ? null : data.summary ?? null,
      coverAssetId: data.coverAssetId ?? null,
      // Existing docs written before this column existed have no `updateVersion` field at all;
      // treat that as version 1, same starting point as a freshly created day (see ensureDays).
      updateVersion: Number(data.updateVersion ?? 1),
      items: items.filter((item) => item.blogDayId === doc.id),
      activities: activitiesByDate.get(date) ?? []
    };
  }).sort((a, b) => a.localDate.localeCompare(b.localDate));

  return { id: blog.id, tripId, title: blog.title ?? '', subtitle: blog.subtitle ?? null, introduction: blog.introduction ?? null, contentRevision: Number(blog.contentRevision ?? 0), visibilityState: blog.visibilityState ?? 'private', visibilityEpoch: Number(blog.visibilityEpoch ?? 0), photoLocationEnabled: Boolean(blog.photoLocationEnabled), dayPhotoRemindersEnabled: Boolean(blog.dayPhotoRemindersEnabled), sharedMapEnabled: Boolean(blog.sharedMapEnabled), publicOptOut: Boolean(blog.publicOptOut), days };
};

export const getBlogCapabilities = async (userId: string, tripId: string, capabilities: BlogCapabilities): Promise<BlogCapabilities> => {
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  return capabilities;
};

const getDay = async (tripId: string, dayDate: string): Promise<{ id: string; localDate: string; headline?: string | null }> => {
  await ensureDays(tripId);
  const snap = await getDb().collection('blog_days').where('tripId', '==', tripId).where('localDate', '==', dayDate).limit(1).get();
  if (snap.empty) throw new Error('The selected day is outside the trip range');
  return { id: snap.docs[0].id, localDate: dayDate, headline: snap.docs[0].get('headline') };
};

export const createBlogTextItem = async (userId: string, tripId: string, input: BlogTextInput, hooks?: BlogTextCreateHooks): Promise<BlogTextItem> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (String(input.body ?? '').length > 100_000) throw new Error('Text block is too large');
  // The transaction only bumps the revision. Without this, a first post on a blog nobody has opened
  // would leave a blog document with no title or visibility.
  await ensureBlog(tripId);
  const day = await getDay(tripId, input.dayDate);
  const id = hooks?.itemId ?? idForMutation(userId, input.idempotencyKey);
  const data = { id, tripId, blogDayId: day.id, localDate: day.localDate, kindKey: 'core.text', schemaVersion: 1, audience: input.audience ?? 'public', audienceListIds: input.audienceListIds ?? [], sortKey: `${Date.now().toString().padStart(16, '0')}-${id}`, authorUserId: userId, lastEditorUserId: userId, version: 1, body: String(input.body ?? ''), tags: normalizeBlogTags(input.tags ?? []), languageTag: input.languageTag ?? null, sourceType: input.sourceType ?? null, plannedActivityRef: input.plannedActivityRef ?? null, journalDetails: input.journalDetails ?? null, createdAt: nowIso(), updatedAt: nowIso(), deletedAt: null };
  const db = getDb();
  const ref = db.collection('blog_items').doc(id);
  return db.runTransaction(async tx => {
    const existing = await tx.get(ref);
    if (existing.exists) {
      const previous = existing.data()!;
      if (previous.tripId !== tripId || (!hooks && previous.authorUserId !== userId)) throw new Error('Idempotency key conflict');
      return mapItem(existing);
    }
    await hooks?.before(tx);
    tx.create(ref,data);
    tx.set(db.collection('trip_blogs').doc(tripId),{contentRevision:FieldValue.increment(1),updatedAt:nowIso()},{merge:true});
    return mapItem({id,data:()=>data});
  });
};

export const createGalleryItem = async (userId: string, tripId: string, input: { dayDate: string; caption?: string | null; audience?: BlogAudience; audienceListIds?: string[]; idempotencyKey?: string | null }): Promise<BlogGalleryItem> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  await ensureBlog(tripId);
  const day = await getDay(tripId, input.dayDate);
  const id = idForMutation(userId, input.idempotencyKey, 'blog-gallery');
  const now = nowIso();
  const caption = input.caption?.trim() || defaultMosaicCaption(day.localDate, day.headline);
  const data = { id, tripId, blogDayId: day.id, localDate: day.localDate, kindKey: 'core.gallery' as const, schemaVersion: 1, audience: input.audience ?? 'public' as BlogAudience, audienceListIds: input.audienceListIds ?? [], sortKey: `${Date.now().toString().padStart(16, '0')}-${id}`, authorUserId: userId, lastEditorUserId: userId, version: 1, caption, createdAt: now, updatedAt: now, deletedAt: null };
  const db = getDb();
  const ref = db.collection('blog_items').doc(id);
  // Sending the same mosaic again (a retry after a lost connection) finds the first one.
  const saved = await db.runTransaction(async (tx) => {
    const existing = (await tx.get(ref)).data() as typeof data | undefined;
    if (existing) {
      if (existing.tripId !== tripId || existing.authorUserId !== userId || existing.deletedAt != null) throw new Error('Mosaic not found');
      return existing;
    }
    tx.create(ref, data);
    tx.set(db.collection('trip_blogs').doc(tripId), { contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true });
    return data;
  });
  const { deletedAt: _deletedAt, ...item } = saved;
  return { ...item, assets: [] };
};

export const updateGalleryCaption = async (userId: string, tripId: string, itemId: string, patch: { version: number; caption: string | null }): Promise<BlogGalleryCaptionResult> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  const db = getDb();
  const ref = db.collection('blog_items').doc(itemId);
  return db.runTransaction(async (tx) => {
    const row = (await tx.get(ref)).data();
    if (!row || row.tripId !== tripId || row.deletedAt != null || row.kindKey !== 'core.gallery') return null;
    const version = Number(row.version ?? 1);
    if (version !== patch.version) return { conflict: true as const, latest: { id: itemId, version, caption: row.caption ?? null, updatedAt: String(row.updatedAt), lastEditorUserId: String(row.lastEditorUserId) } };
    const update = { caption: patch.caption, version: version + 1, lastEditorUserId: userId, updatedAt: nowIso() };
    tx.set(ref, update, { merge: true });
    tx.set(db.collection('trip_blogs').doc(tripId), { contentRevision: FieldValue.increment(1), updatedAt: update.updatedAt }, { merge: true });
    return { id: itemId, ...update };
  });
};

export const getGalleryItemsMeta = async (tripId: string, itemIds: string[]): Promise<Record<string, { blogDayId: string; sortKey: string; audience: BlogAudience; audienceListIds: string[]; authorUserId: string; lastEditorUserId: string; version: number; caption: string | null; createdAt: string; updatedAt: string }>> => {
  if (!itemIds.length) return {};
  const docs = await Promise.all(itemIds.map((itemId) => getDb().collection('blog_items').doc(itemId).get()));
  const out: Record<string, any> = {};
  for (const doc of docs) {
    if (!doc.exists) continue;
    const data = doc.data() as any;
    if (String(data.tripId) !== tripId || data.kindKey !== 'core.gallery' || data.deletedAt != null) continue;
    out[doc.id] = { blogDayId: String(data.blogDayId), sortKey: String(data.sortKey), audience: data.audience ?? 'public', audienceListIds: listIdsOf(data), authorUserId: String(data.authorUserId), lastEditorUserId: String(data.lastEditorUserId), version: Number(data.version ?? 1), caption: data.caption ?? null, createdAt: String(data.createdAt), updatedAt: String(data.updatedAt) };
  }
  return out;
};

export const updateBlogTextItem = async (userId: string, itemId: string, patch: BlogTextPatch): Promise<BlogTextItem | { conflict: true; latest: BlogTextItem | null } | null> => {
  const db = getDb();
  const ref = db.collection('blog_items').doc(itemId);
  const tripId = (await ref.get()).data()?.tripId;
  if (!tripId) return null;
  if (!(await ensureUserInTrip(tripId,userId))) throw new Error('Not authorized to edit this trip');
  const result = await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const row = snapshot.data();
    if (!row || row.tripId !== tripId || row.deletedAt != null || row.kindKey !== 'core.text') return null;
    if (Number(row.version ?? 1) !== patch.version) return { conflict:true as const, latest:mapItem(snapshot) };
    if (patch.body !== undefined && patch.body.length > 100_000) throw new Error('Text block is too large');
    // A metadata change leaves the original linked text alone.
    const detach = row.sourceId && patch.body !== undefined;
    const links = detach ? await tx.get(db.collection('blog_item_source_links').where('itemId','==',itemId)) : null;
    const update = {
      journalDetails: patch.journalDetails === undefined ? row.journalDetails ?? null : patch.journalDetails,
      body: patch.body ?? row.body,
      tags: normalizeBlogTags(patch.tags ?? row.tags ?? []),
      languageTag: patch.languageTag === undefined ? row.languageTag ?? null : patch.languageTag,
      audience: patch.audience ?? row.audience ?? 'public',
      audienceListIds: patch.audience === undefined ? listIdsOf(row) : patch.audienceListIds ?? [],
      version: patch.version + 1,
      lastEditorUserId: userId,
      updatedAt: nowIso(),
      ...(detach ? { sourceDetached: true } : {}),
    };
    tx.set(ref,update,{merge:true});
    for (const doc of links?.docs ?? []) tx.update(doc.ref,{detached:true,updatedAt:update.updatedAt});
    return mapItem({id:itemId,data:()=>({...row,...update})});
  });
  if (result && !('conflict' in result)) {
    await db.collection('trip_blogs').doc(tripId).set({contentRevision:FieldValue.increment(1),updatedAt:nowIso()},{merge:true});
  }
  return result;
};

// `asModerator`: an admin removing reported content from the review queue, who is not on the trip.
// The admin route checks the role; this only skips the trip-membership check.
export const deleteBlogItem = async (userId: string, itemId: string, version?: number, options: { asModerator?: boolean } = {}): Promise<boolean> => {
  const db = getDb();
  const ref = db.collection('blog_items').doc(itemId);
  const snapshot = await ref.get();
  if (!snapshot.exists) return false;
  const row = snapshot.data() as any;
  const access = options.asModerator ? true : await ensureUserInTrip(String(row.tripId), userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  const alreadyDeleted = row.deletedAt != null;
  if (!alreadyDeleted && version !== undefined && Number(row.version ?? 1) !== version) return false;
  if (!alreadyDeleted) {
    await ref.set({ deletedAt: nowIso(), tags: [], version: Number(row.version ?? 1) + 1, lastEditorUserId: userId, updatedAt: nowIso() }, { merge: true });
  } else {
    await ref.set({ tags: [] }, { merge: true });
  }

  const assets = await db.collection('blog_media_assets').where('blogItemId', '==', itemId).get();
  for (const doc of assets.docs) {
    const asset = doc.data() as any;
    if (asset.state !== 'deleted') {
      const accountRef = db.collection('blog_storage_accounts').doc(String(asset.storageAccountUserId));
      await db.runTransaction(async (tx) => {
        const current = (await tx.get(doc.ref)).data();
        if (!current || current.state === 'deleted' || current.blogItemId !== itemId) return;
        const bytesField = current.state === 'ready' ? 'visibleCommittedBytes' : current.state === 'grace_hidden' ? 'graceHiddenBytes' : 'reservedBytes';
        const account = (await tx.get(accountRef)).data();
        tx.set(accountRef, { [bytesField]: Math.max(0, Number(account?.[bytesField] ?? 0) - Number(current.billableBytes ?? 0)), updatedAt: nowIso() }, { merge: true });
        tx.set(doc.ref, { state: 'deleted', tags: [], updatedAt: nowIso() }, { merge: true });
        tx.delete(db.collection('blog_photo_locations').doc(doc.id));
      });
    } else if (Array.isArray(asset.tags) && asset.tags.length) {
      await doc.ref.set({ tags: [] }, { merge: true });
    }
    await clearFirebaseDeletedTarget(db, 'asset', doc.id);
  }
  await clearFirebaseDeletedTarget(db, 'item', itemId);
  await db.collection('blog_item_source_links').where('itemId', '==', itemId).get().then((snap) => Promise.all(snap.docs.map((doc) => doc.ref.set({ detached: true, updatedAt: nowIso() }, { merge: true }))));
  if (!alreadyDeleted) await db.collection('trip_blogs').doc(String(row.tripId)).set({ contentRevision: (await ensureBlog(String(row.tripId))).contentRevision + 1, updatedAt: nowIso() }, { merge: true });
  return !alreadyDeleted;
};

export const setDayCover = async (userId: string, tripId: string, dayDate: string, assetId: string | null): Promise<void> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  const day = await getDay(tripId, dayDate);
  if (assetId) {
    // Unlike Postgres, a Firestore blog_media_assets doc already carries its own tripId/dayDate
    // (see blogItemId/dayDate on the doc written by initUpload in firebaseMediaRepository.ts), so
    // this is a direct doc check rather than a join through blog_item_assets/blog_items.
    const snapshot = await getDb().collection('blog_media_assets').doc(assetId).get();
    const data = snapshot.exists ? (snapshot.data() as any) : null;
    if (!data || String(data.tripId) !== tripId || String(data.dayDate) !== dayDate || data.state !== 'ready') {
      throw new Error('That photo or video must belong to this day and be ready before it can be set as the cover');
    }
  }
  await getDb().collection('blog_days').doc(day.id).set({ coverAssetId: assetId, coverSetByUserId: userId, coverSetAt: nowIso(), updatedAt: nowIso() }, { merge: true });
  await getDb().collection('trip_blogs').doc(tripId).set({ contentRevision: (await ensureBlog(tripId)).contentRevision + 1, updatedAt: nowIso() }, { merge: true });
};

// Firestore equivalent of Postgres's conditional cover claim. Reading the day inside the
// transaction prevents simultaneous uploads from both becoming the automatic cover.
export const setDayCoverIfUnset = async (userId: string, tripId: string, dayDate: string, assetId: string): Promise<boolean> => {
  const db = getDb();
  const day = await getDay(tripId, dayDate);
  const assetSnapshot = await db.collection('blog_media_assets').doc(assetId).get();
  const asset = assetSnapshot.exists ? (assetSnapshot.data() as any) : null;
  if (!asset
    || String(asset.uploaderUserId) !== userId
    || String(asset.tripId) !== tripId
    || String(asset.dayDate) !== dayDate
    || asset.mediaKind !== 'photo'
    || asset.state !== 'ready') return false;

  await ensureBlog(tripId);
  const dayRef = db.collection('blog_days').doc(day.id);
  const blogRef = db.collection('trip_blogs').doc(tripId);
  return db.runTransaction(async (transaction) => {
    const daySnapshot = await transaction.get(dayRef);
    if (!daySnapshot.exists) return false;
    const currentDay = daySnapshot.data() as any;
    if (currentDay?.coverAssetId != null || currentDay?.coverSetAt != null) return false;
    const now = nowIso();
    transaction.set(dayRef, { coverAssetId: assetId, coverSetByUserId: userId, coverSetAt: now, updatedAt: now }, { merge: true });
    transaction.set(blogRef, { contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true });
    return true;
  });
};

// Mirrors mapDayMeta in postgresRepository.ts — a minimal BlogDay projection for the day-meta
// update path, not the full getBlog joins.
const mapDayMeta = (id: string, data: any): BlogDay => ({
  id,
  tripId: String(data.tripId),
  localDate: String(data.localDate),
  headline: data.headline ?? null,
  summary: data.summaryConvertedAt ? null : data.summary ?? null,
  items: [],
  updateVersion: Number(data.updateVersion ?? 1),
});

const MAX_DAY_HEADLINE_LENGTH = 120;
const MAX_DAY_SUMMARY_LENGTH = 500;

export const updateBlogDayMeta = async (
  userId: string,
  tripId: string,
  dayDate: string,
  patch: { headline?: string | null; summary?: string | null; updateVersion: number; convertSummary?: boolean }
): Promise<BlogDay | { conflict: true; latest: BlogDay | null } | null> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (patch.headline != null && patch.headline.length > MAX_DAY_HEADLINE_LENGTH) {
    throw new Error(`Headline must be ${MAX_DAY_HEADLINE_LENGTH} characters or fewer`);
  }
  if (patch.summary != null && patch.summary.length > MAX_DAY_SUMMARY_LENGTH) {
    throw new Error(`Summary must be ${MAX_DAY_SUMMARY_LENGTH} characters or fewer`);
  }
  const day = await getDay(tripId, dayDate);
  const db = getDb();
  const dayRef = db.collection('blog_days').doc(day.id);
  const blogRef = db.collection('trip_blogs').doc(tripId);
  // A transaction, unlike updateBlogTextItem's plain read-then-write above, because Firestore
  // has no SQL-style conditional `WHERE update_version = $n` — the check-and-set has to be done
  // by hand, and only a transaction makes that atomic against a concurrent editor.
  const result = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(dayRef);
    if (!snapshot.exists) return null;
    const current = snapshot.data() as any;
    if (Number(current.updateVersion ?? 1) !== patch.updateVersion) {
      return { conflict: true as const, latest: mapDayMeta(day.id, current) };
    }
    const convert = patch.convertSummary || Boolean(current.summaryConvertedAt);
    if (convert) {
      const original = !current.summaryConvertedAt
        ? await planSummaryStory(transaction, day.id, current, current.summary, current.summaryAuthorUserId ?? null) : null;
      if (original?.outcome === 'missingAuthor') throw new Error('Trip owner is required to convert the previous summary');
      // An older app resends the summary it loaded with every headline edit; only a different one is new text.
      const changed = patch.summary && (storyPlainText(summaryHtml(patch.summary)) !== storyPlainText(summaryHtml(current.summary ?? '')))
        ? await planSummaryStory(transaction, day.id, current, patch.summary, userId) : null;
      original?.write();
      changed?.write();
    }
    const now = nowIso();
    const next = {
      ...current,
      headline: patch.headline !== undefined ? patch.headline : current.headline ?? null,
      summary: !convert && patch.summary !== undefined ? patch.summary : current.summary ?? null,
      ...(convert ? { summaryConvertedAt: current.summaryConvertedAt ?? now } : {}),
      updateVersion: Number(current.updateVersion ?? 1) + 1,
      updatedAt: now,
    };
    transaction.set(dayRef, next, { merge: true });
    transaction.set(blogRef, { contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true });
    return mapDayMeta(day.id, next);
  });
  return result;
};

const MAX_BLOG_TITLE_LENGTH = 200;
const MAX_BLOG_SUBTITLE_LENGTH = 300;
const MAX_BLOG_INTRODUCTION_LENGTH = 5000;

export const updateBlogMeta = async (
  userId: string,
  tripId: string,
  patch: { title?: string; subtitle?: string | null; introduction?: string | null; photoLocationEnabled?: boolean; dayPhotoRemindersEnabled?: boolean; sharedMapEnabled?: boolean; publicOptOut?: boolean }
): Promise<BlogDocument> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (patch.title != null && patch.title.length > MAX_BLOG_TITLE_LENGTH) {
    throw new Error(`Title must be ${MAX_BLOG_TITLE_LENGTH} characters or fewer`);
  }
  if (patch.subtitle != null && patch.subtitle.length > MAX_BLOG_SUBTITLE_LENGTH) {
    throw new Error(`Subtitle must be ${MAX_BLOG_SUBTITLE_LENGTH} characters or fewer`);
  }
  if (patch.introduction != null && patch.introduction.length > MAX_BLOG_INTRODUCTION_LENGTH) {
    throw new Error(`Introduction must be ${MAX_BLOG_INTRODUCTION_LENGTH} characters or fewer`);
  }
  const blog = await ensureBlog(tripId);
  const update: Record<string, unknown> = { updatedAt: nowIso() };
  if (patch.title !== undefined) update.title = patch.title;
  if (patch.subtitle !== undefined) update.subtitle = patch.subtitle ?? null;
  if (patch.introduction !== undefined) update.introduction = patch.introduction ?? null;
  if (patch.photoLocationEnabled !== undefined) update.photoLocationEnabled = Boolean(patch.photoLocationEnabled);
  if (patch.dayPhotoRemindersEnabled !== undefined) update.dayPhotoRemindersEnabled = Boolean(patch.dayPhotoRemindersEnabled);
  if (patch.sharedMapEnabled !== undefined) update.sharedMapEnabled = Boolean(patch.sharedMapEnabled);
  if (patch.publicOptOut !== undefined) update.publicOptOut = Boolean(patch.publicOptOut);
  await getDb().collection('trip_blogs').doc(tripId).set(update, { merge: true });
  return {
    id: blog.id,
    tripId,
    title: String(update.title ?? blog.title ?? ''),
    subtitle: (update.subtitle !== undefined ? update.subtitle : blog.subtitle ?? null) as string | null,
    introduction: (update.introduction !== undefined ? update.introduction : blog.introduction ?? null) as string | null,
    contentRevision: Number(blog.contentRevision ?? 0),
    visibilityState: blog.visibilityState ?? 'private',
    visibilityEpoch: Number(blog.visibilityEpoch ?? 0),
    photoLocationEnabled: Boolean(update.photoLocationEnabled !== undefined ? update.photoLocationEnabled : (blog as any).photoLocationEnabled),
    dayPhotoRemindersEnabled: Boolean(update.dayPhotoRemindersEnabled !== undefined ? update.dayPhotoRemindersEnabled : (blog as any).dayPhotoRemindersEnabled),
    sharedMapEnabled: Boolean(update.sharedMapEnabled !== undefined ? update.sharedMapEnabled : (blog as any).sharedMapEnabled),
    publicOptOut: Boolean(update.publicOptOut !== undefined ? update.publicOptOut : (blog as any).publicOptOut),
    days: [],
  };
};

export const reorderBlogItems = async (userId: string, tripId: string, itemIds: string[]): Promise<void> => {
  const access = await ensureUserInTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to edit this trip');
  if (!itemIds.length) return;
  const db = getDb();
  await db.runTransaction(async tx => {
    const items = await tx.getAll(...itemIds.map(id => db.collection('blog_items').doc(id)));
    const date = items[0]?.get('localDate');
    if (!date || items.some(doc => !doc.exists || doc.get('tripId') !== tripId || doc.get('deletedAt') != null || doc.get('localDate') !== date)) {
      throw new Error('All items must belong to the same blog day');
    }
    const days = await tx.get(db.collection('blog_days').where('tripId', '==', tripId).where('localDate', '==', date).limit(1));
    if (days.empty) throw new Error('Blog day not found');
    items.forEach((doc, index) => tx.update(doc.ref, {
      sortKey: String(index).padStart(12, '0'), lastEditorUserId: userId, updatedAt: nowIso(),
    }));
    tx.update(days.docs[0].ref, { manualOrder: true });
    tx.set(db.collection('trip_blogs').doc(tripId), { contentRevision: FieldValue.increment(1), updatedAt: nowIso() }, { merge: true });
  });
};

// Mirrors postgresRepository.ts's getContributorsForDays. Firestore has no per-day FK on
// blog_media_assets (assets carry `dayDate`, not a `blogDayId` — see the note on setDayCover
// above), so this resolves each requested day's `localDate` first, then queries assets by that
// date and maps back to the caller's day IDs.
const displayNameFromUserDoc = (data: any): string => {
  const combined = `${data?.firstName ?? ''} ${data?.lastName ?? ''}`.trim();
  if (combined) return combined;
  if (data?.email) return String(data.email);
  return 'A traveler';
};

export const getContributorsForDays = async (dayIds: string[]): Promise<Record<string, { userId: string; displayName: string; itemCount: number; assetCount: number }[]>> => {
  const result: Record<string, Record<string, { itemCount: number; assetCount: number }>> = {};
  if (!dayIds.length) return {};
  const db = getDb();
  const dayDocs = await Promise.all(dayIds.map((id) => db.collection('blog_days').doc(id).get()));
  const dateToDayId = new Map<string, string>();
  const tripIds = new Set<string>();
  dayIds.forEach((id, i) => {
    result[id] = {};
    const data = dayDocs[i].data() as any;
    if (data?.localDate) dateToDayId.set(`${data.tripId}:${data.localDate}`, id);
    if (data?.tripId) tripIds.add(String(data.tripId));
  });

  // Only the requested days' own trips: scanning every trip's items and photos would both leak other
  // trips' contributors (matched by calendar date alone) and read the whole collection.
  const tripChunks: string[][] = [];
  const tripList = [...tripIds];
  for (let i = 0; i < tripList.length; i += 10) tripChunks.push(tripList.slice(i, i + 10));
  const itemDocs = (await Promise.all(tripChunks.map((chunk) => db.collection('blog_items').where('tripId', 'in', chunk).where('kindKey', '==', 'core.text').get()))).flatMap((snap) => snap.docs);
  for (const doc of itemDocs) {
    const data = doc.data() as any;
    if (data.deletedAt || data.sourceType === 'legacy_summary' || !dayIds.includes(data.blogDayId)) continue;
    const bucket = result[data.blogDayId];
    const entry = bucket[data.authorUserId] ?? { itemCount: 0, assetCount: 0 };
    entry.itemCount += 1;
    bucket[data.authorUserId] = entry;
  }

  const assetDocs = (await Promise.all(tripChunks.map((chunk) => db.collection('blog_media_assets').where('tripId', 'in', chunk).where('state', '==', 'ready').get()))).flatMap((snap) => snap.docs);
  for (const doc of assetDocs) {
    const data = doc.data() as any;
    const dayId = dateToDayId.get(`${data.tripId}:${data.dayDate}`);
    if (!dayId) continue;
    const bucket = result[dayId];
    const entry = bucket[data.uploaderUserId] ?? { itemCount: 0, assetCount: 0 };
    entry.assetCount += 1;
    bucket[data.uploaderUserId] = entry;
  }

  const userIds = new Set<string>();
  for (const bucket of Object.values(result)) Object.keys(bucket).forEach((id) => userIds.add(id));
  const userDocs = await Promise.all(Array.from(userIds).map(async (id) => [id, await db.collection('users').doc(id).get()] as const));
  const displayNames = new Map(userDocs.map(([id, snap]) => [id, snap.exists ? displayNameFromUserDoc(snap.data()) : 'A traveler']));

  const final: Record<string, { userId: string; displayName: string; itemCount: number; assetCount: number }[]> = {};
  for (const [dayId, bucket] of Object.entries(result)) {
    final[dayId] = Object.entries(bucket)
      .map(([userId, counts]) => ({ userId, displayName: displayNames.get(userId) ?? 'A traveler', ...counts }))
      .sort((a, b) => (b.itemCount + b.assetCount) - (a.itemCount + a.assetCount));
  }
  return final;
};

export const getPublicPath = async (tripId: string, now?: Date): Promise<string | null> => {
  return getCanonicalPublicPathFirebase(tripId, now);
};

export const isBlogPublic = async (tripId: string): Promise<boolean> => (await evaluateBlogVisibility(tripId)).isPublic;

export const createModalityItem = async (
  userId: string,
  tripId: string,
  kindKey: string,
  schemaVersion: number,
  audience: string,
  payload: any,
  dayDate: string
): Promise<{ itemId: string; payload: any }> => {
  const day = await getDay(tripId, dayDate);
  const itemId = randomUUID();
  const cleanPayload = payload && typeof payload === 'object' ? payload : {};
  const data = {
    id: itemId,
    tripId,
    blogDayId: day.id,
    localDate: day.localDate,
    kindKey,
    schemaVersion,
    audience: audience || 'public',
    sortKey: `${Date.now()}-${itemId}`,
    authorUserId: userId,
    lastEditorUserId: userId,
    version: 1,
    payload: cleanPayload,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    deletedAt: null,
  };
  await getDb().collection('blog_items').doc(itemId).set(data);
  return { itemId, payload: cleanPayload };
};

export const searchBlog = async (
  tripId: string,
  query: string,
  viewer: BlogViewer,
  options: { cursor?: string | null; limit?: number; scanLimit?: number } = {}
): Promise<any[]> => {
  const q = query.toLowerCase();
  const limit = Math.min(50, Math.max(1, Number(options.limit ?? 20)));
  const cursor = String(options.cursor ?? '');
  const scanLimit = Math.min(2000, Math.max(limit + 1, Number(options.scanLimit ?? 500)));
  const [snapshots, mediaSnapshots] = await Promise.all([
    getDb().collection('blog_items').where('tripId', '==', tripId).limit(scanLimit).get(),
    getDb().collection('blog_media_assets').where('tripId', '==', tripId).limit(scanLimit).get(),
  ]);
  const mediaTagsByItem = new Map<string, string[]>();
  mediaSnapshots.docs.forEach((doc) => {
    const media = doc.data() as any;
    if (String(media.state) === 'deleted') return;
    const itemId = String(media.blogItemId ?? '');
    if (itemId) mediaTagsByItem.set(itemId, [...(mediaTagsByItem.get(itemId) ?? []), ...normalizeBlogTags(media.tags ?? [])]);
  });
  // Firestore has no contains/full-text operator. This bounded fallback preserves adapter parity
  // for today's trip-size ceiling; a managed search index can replace it when that ceiling grows.
  return snapshots.docs
    .map((doc) => ({ id: doc.id, ...(doc.data() as any) }))
    .filter((item) => {
      if (item.deletedAt != null || !canViewItem(viewer, item)) return false;
      return String(item.body ?? '').toLowerCase().includes(q)
        || normalizeBlogTags(item.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
        || (mediaTagsByItem.get(String(item.id)) ?? []).some((tag) => tag.toLowerCase().includes(q));
    })
    .sort((a, b) => `${a.localDate}|${a.id}`.localeCompare(`${b.localDate}|${b.id}`))
    .filter((item) => !cursor || `${item.localDate}|${item.id}` > cursor)
    .map((item) => ({ id: item.id, localDate: item.localDate, snippet: String(item.body ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240) }))
    .slice(0, limit + 1);
};


export const getMainPicture = async (tripId: string): Promise<string | null> => {
  return (await getDb().collection('trip_blogs').doc(tripId).get()).data()?.coverAssetId ?? null;
};
export const setMainPicture = async (userId: string, tripId: string, assetId: string | null): Promise<void> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  await ensureBlog(tripId);
  const ref = getDb().collection('trip_blogs').doc(tripId);
  await getDb().runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    tx.update(ref, { coverAssetId: assetId, contentRevision: Number(snapshot.data()?.contentRevision ?? 0)+1, updatedAt: nowIso() });
  });
};
export const getFollowerUserIds = async (tripId: string): Promise<string[]> => {
  const snapshot = await getDb().collection('trip_followers').where('tripId', '==', tripId).get();
  return snapshot.docs.map(doc => String(doc.data().followerUserId));
};

/** What decides who may see an item. null when it does not exist or was deleted. */
export const getItemAccess = async (itemId: string): Promise<{ tripId: string; blogDayId: string; authorUserId: string | null; audience: BlogAudience; audienceListIds: string[] } | null> => {
  const snap = await getDb().collection('blog_items').doc(itemId).get();
  const data = snap.exists ? snap.data() as any : null;
  if (!data || data.deletedAt != null) return null;
  return { tripId: String(data.tripId), blogDayId: String(data.blogDayId), authorUserId: data.authorUserId ? String(data.authorUserId) : null, audience: data.audience ?? 'public', audienceListIds: listIdsOf(data) };
};

/** Changes who sees any kind of item. The caller checks that the person may (audienceListService). */
export const setItemAudience = async (tripId: string, itemId: string, audience: BlogAudience, audienceListIds: string[]): Promise<void> => {
  // Not a new version: the text did not change, so a draft being edited elsewhere stays valid.
  await getDb().collection('blog_items').doc(itemId).update({ audience, audienceListIds, updatedAt: nowIso() });
  await getDb().collection('trip_blogs').doc(tripId).set({ contentRevision: FieldValue.increment(1), updatedAt: nowIso() }, { merge: true });
};

/** For the admin report queue: who wrote an item and what it says. Includes deleted items. */
export const getItemForModeration = async (itemId: string): Promise<{ id: string; tripId: string; authorUserId: string | null; kindKey: string; body: string | null; deleted: boolean } | null> => {
  const snap = await getDb().collection('blog_items').doc(itemId).get();
  if (!snap.exists) return null;
  const data = snap.data() as any;
  return {
    id: snap.id, tripId: String(data.tripId), authorUserId: data.authorUserId ? String(data.authorUserId) : null,
    kindKey: String(data.kindKey ?? 'core.text'), body: typeof data.body === 'string' ? data.body : (typeof data.caption === 'string' ? data.caption : null),
    deleted: data.deletedAt != null,
  };
};
