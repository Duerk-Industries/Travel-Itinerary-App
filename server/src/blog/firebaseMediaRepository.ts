import { canViewItem, listIdsOf, resolveBlogViewer, type BlogViewer } from './viewerAccess';
import { randomUUID } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';
import { ensureUserInTrip, getTripById } from '../db.firebase';
import { getBlogDayByDate } from './firebaseBlogDayData';
import { photoCaptureDay } from './photoCaptureDay';
import { getUserTierKey } from '../services/entitlementService';
import { createBlogUploadUrl } from '../services/blogStorageClient';
import { getApiCacheSetting } from '../config/apiLimits';
import { BlogMediaAsset, BlogMediaAuthoringContext, BlogMediaMetadataPatch, BlogMediaProcessingAsset, BlogStorageSummary, BlogUploadInitInput, BlogUploadInitResult, MoveToGalleryResult, defaultMosaicCaption, sameAudience, type OwnPhotoMetadata, type PhotoFileMetadata } from './mediaTypes';
import { cleanPhotoDetails } from '../utils/photoMetadata';
import { normalizeBlogTags } from './tags';
import { clearFirebaseDeletedTarget } from './deletedTargetCleanup';
import { PhotoBatchError, planPhotoBatch, type PhotoBatch, type PhotoBatchAsset, type PhotoBatchItem } from './photoBatch';
import { logError } from '../logger';
import { getDb } from '../db.firebase';

export const organizeBlogPhotos = async (userId: string, tripId: string, batch: PhotoBatch): Promise<void> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new PhotoBatchError('Not authorized to edit this trip.', 403);
  const db = getDb();
  const items = db.collection('blog_items'), assets = db.collection('blog_media_assets');
  const targetDate = batch.action === 'move' ? batch.date : batch.sourceDate;
  const targetMosaic = batch.action === 'move' ? batch.mosaicId : undefined;
  const itemIds = [...new Set([...batch.photos.map(({ itemId }) => itemId), ...(targetMosaic ? [targetMosaic] : [])])];
  const plan = await db.runTransaction(async (tx) => {
    const [days, itemDocs] = await Promise.all([
      tx.get(db.collection('blog_days').where('tripId', '==', tripId).where('localDate', 'in', [...new Set([batch.sourceDate, targetDate])])),
      tx.getAll(...itemIds.map((id) => items.doc(id))),
    ]);
    const dayByDate = new Map(days.docs.map((doc) => [doc.get('localDate'), doc]));
    const sourceDay = dayByDate.get(batch.sourceDate), targetDay = dayByDate.get(targetDate);
    if (!sourceDay || !targetDay) throw new PhotoBatchError('Choose a day on this trip.');
    const activeItems: PhotoBatchItem[] = itemDocs.flatMap((doc) => {
      const row = doc.data();
      return row && row.tripId === tripId && row.deletedAt == null ? [{
        id: doc.id, dayId: dayByDate.get(row.localDate)?.id ?? '', author: row.authorUserId, kind: row.kindKey,
        audience: row.audience ?? 'public', lists: listIdsOf(row),
      }] : [];
    });
    const memberDocs = await Promise.all(activeItems.map(({ id }) => tx.get(assets.where('blogItemId', '==', id))));
    const members: PhotoBatchAsset[] = memberDocs.flatMap((snapshot) => snapshot.docs.flatMap((doc) => {
      const row = doc.data();
      return row.tripId === tripId && row.state !== 'deleted' ? [{
        id: doc.id, itemId: row.blogItemId, uploader: row.uploaderUserId, state: row.state, kind: row.mediaKind,
        position: Number(row.position ?? 0), storageAccount: row.storageAccountUserId, billableBytes: Number(row.billableBytes ?? 0),
        blocked: row.moderationState === 'blocked',
      }] : [];
    }));
    const plan = planPhotoBatch({ batch, sourceDayId: sourceDay.id, targetDayId: targetDay.id, userId, items: activeItems, members });
    const deductions = plan.storageDeductions;
    const accounts = deductions.size ? await tx.getAll(...[...deductions.keys()].map((id) => db.collection('blog_storage_accounts').doc(id))) : [];
    const now = nowIso();
    for (const item of plan.created) tx.create(items.doc(item.id), {
      id: item.id, tripId, blogDayId: targetDay.id, localDate: targetDate, kindKey: item.kind, schemaVersion: 1,
      ...(item.kind === 'core.gallery' ? { caption: defaultMosaicCaption(targetDate, targetDay.get('headline')) } : {}),
      audience: item.audience, audienceListIds: item.lists, sortKey: `${Date.now().toString().padStart(16, '0')}-${item.id}`,
      authorUserId: userId, lastEditorUserId: userId, version: 1, createdAt: now, updatedAt: now, deletedAt: null,
    });
    for (const id of plan.movedItems) {
      tx.update(items.doc(id), { blogDayId: targetDay.id, localDate: targetDate, lastEditorUserId: userId, version: FieldValue.increment(1), updatedAt: now });
      const member = members.find((asset) => asset.itemId === id);
      if (member) tx.update(assets.doc(member.id), { dayDate: targetDate, updatedAt: now });
    }
    for (const link of plan.links) tx.update(assets.doc(link.assetId), {
      blogItemId: link.itemId, dayDate: targetDate, parentKindKey: link.kind, position: link.position, updatedAt: now,
    });
    for (const account of accounts) if (account.exists) tx.update(account.ref, {
      visibleCommittedBytes: Math.max(0, Number(account.get('visibleCommittedBytes') ?? 0) - (deductions.get(account.id) ?? 0)), updatedAt: now,
    });
    for (const photo of plan.removed) {
      tx.update(assets.doc(photo.id), { state: 'deleted', tags: [], updatedAt: now });
      tx.delete(db.collection('blog_photo_locations').doc(photo.id));
    }
    for (const id of plan.emptied) tx.update(items.doc(id), { deletedAt: now, tags: [], version: FieldValue.increment(1), lastEditorUserId: userId, updatedAt: now });
    if (plan.clearSourceCover.includes(sourceDay.get('coverAssetId'))) {
      tx.update(sourceDay.ref, { coverAssetId: null, coverSetByUserId: null, coverSetAt: null, updatedAt: now });
    }
    tx.set(db.collection('trip_blogs').doc(tripId), { contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true });
    return plan;
  });
  const results = await Promise.allSettled([
    ...plan.removed.map(({ id }) => clearFirebaseDeletedTarget(db, 'asset', id)),
    ...plan.emptied.map((id) => clearFirebaseDeletedTarget(db, 'item', id)),
  ]);
  for (const result of results) if (result.status === 'rejected') logError('[blog] could not clear deleted photo engagement', result.reason);
};

const config = (() => { try { return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../config/blog-storage-tiers.json'), 'utf8')); } catch { return { tiers: { free: { includedBytes: 2 * 1024 ** 3 } } }; } })();
const included = (tier: string) => Number(config.tiers?.[tier]?.includedBytes ?? config.tiers?.free?.includedBytes ?? 0);
const nowIso = () => new Date().toISOString();
const map = (data: any, id: string): BlogMediaAsset => ({ id, tripId: String(data.tripId), blogItemId: String(data.blogItemId), dayDate: String(data.dayDate), uploaderUserId: String(data.uploaderUserId), mediaKind: data.mediaKind, state: String(data.state), sourceMimeType: String(data.sourceMimeType ?? ''), physicalBytes: Number(data.physicalBytes ?? 0), billableBytes: Number(data.billableBytes ?? 0), capturedAt: data.capturedAt ?? null, capturedLat: data.capturedLat == null ? null : Number(data.capturedLat), capturedLng: data.capturedLng == null ? null : Number(data.capturedLng), photoDetails: data.photoDetails ?? null, caption: data.caption ?? null, tags: normalizeBlogTags(data.tags ?? []), altText: data.altText ?? null, isDecorative: Boolean(data.isDecorative), createdAt: data.createdAt ?? undefined, isHighlight: Boolean(data.isHighlight), parentKindKey: data.parentKindKey ?? undefined, position: data.position != null ? Number(data.position) : undefined });

export const getMediaAuthoringContext = async (userId: string, tripId: string, assetId: string): Promise<BlogMediaAuthoringContext | null> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  const snap = await getDb().collection('blog_media_assets').doc(assetId).get();
  if (!snap.exists) return null;
  const data = snap.data() as any;
  if (String(data.tripId) !== tripId || data.state === 'deleted') return null;
  const daySnap = await getDb().collection('blog_days').where('tripId', '==', tripId).where('localDate', '==', String(data.dayDate)).limit(1).get();
  const day = daySnap.empty ? null : daySnap.docs[0].data() as any;
  return { id: assetId, tripId, mediaKind: data.mediaKind, dayDate: String(data.dayDate), dayHeadline: day?.headline ?? null, caption: data.caption ?? null, tags: normalizeBlogTags(data.tags ?? []), altText: data.altText ?? null, isDecorative: Boolean(data.isDecorative) };
};

export const updateMediaMetadata = async (userId: string, tripId: string, assetId: string, patch: BlogMediaMetadataPatch): Promise<BlogMediaAuthoringContext | null> => {
  const current = await getMediaAuthoringContext(userId, tripId, assetId);
  if (!current) return null;
  const nextAltText = patch.altText !== undefined ? patch.altText : current.altText;
  const nextDecorative = patch.isDecorative !== undefined ? patch.isDecorative : current.isDecorative;
  if (nextDecorative && String(nextAltText ?? '').trim()) throw new Error('Decorative photos cannot also have alt text');
  const update: Record<string, unknown> = { updatedAt: nowIso() };
  if (patch.caption !== undefined) update.caption = patch.caption ?? null;
  if (patch.tags !== undefined) update.tags = normalizeBlogTags(patch.tags);
  if (patch.altText !== undefined) update.altText = patch.altText ?? null;
  if (patch.isDecorative !== undefined) update.isDecorative = Boolean(patch.isDecorative);
  await Promise.all([
    getDb().collection('blog_media_assets').doc(assetId).set(update, { merge: true }),
    getDb().collection('trip_blogs').doc(tripId).set({ contentRevision: FieldValue.increment(1), updatedAt: nowIso() }, { merge: true }),
  ]);
  return { ...current, caption: patch.caption !== undefined ? patch.caption ?? null : current.caption, tags: patch.tags !== undefined ? normalizeBlogTags(patch.tags) : current.tags, altText: patch.altText !== undefined ? patch.altText ?? null : current.altText, isDecorative: patch.isDecorative !== undefined ? Boolean(patch.isDecorative) : current.isDecorative };
};

export const listPublicationAccessibilityIssues = async (userId: string, tripId: string): Promise<Array<{ assetId: string; dayDate: string }>> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  const [mediaSnap, itemSnap] = await Promise.all([
    getDb().collection('blog_media_assets').where('tripId', '==', tripId).get(),
    getDb().collection('blog_items').where('tripId', '==', tripId).get(),
  ]);
  const publicItems = new Set(itemSnap.docs.filter((doc) => { const data = doc.data() as any; return data.deletedAt == null && (data.audience ?? 'public') === 'public'; }).map((doc) => doc.id));
  return mediaSnap.docs.filter((doc) => {
    const data = doc.data() as any;
    return data.state === 'ready' && data.mediaKind === 'photo' && publicItems.has(String(data.blogItemId))
      && !data.isDecorative && !String(data.altText ?? '').trim() && !String(data.caption ?? '').trim();
  }).map((doc) => ({ assetId: doc.id, dayDate: String((doc.data() as any).dayDate) })).sort((a, b) => a.dayDate.localeCompare(b.dayDate) || a.assetId.localeCompare(b.assetId));
};

// Phase 5 — mirrors postgresMediaRepository.ts's isFiniteLat/isFiniteLng.
const isFiniteLat = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
const isFiniteLng = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;

const ensureAccount = async (userId: string): Promise<any> => {
  const ref = getDb().collection('blog_storage_accounts').doc(userId);
  const snapshot = await ref.get();
  const tier = await getUserTierKey(userId);
  const targetIncluded = included(tier);

  if (!snapshot.exists) {
    const base = { userId, includedBytes: targetIncluded, purchasedBytes: 0, reservedBytes: 0, visibleCommittedBytes: 0, graceHiddenBytes: 0, entitlementActive: true, graceStartedAt: null, updatedAt: nowIso() };
    await ref.set(base);
    return base;
  }

  const data: any = snapshot.data() ?? {};
  if (process.env.NODE_ENV !== 'test' && data.includedBytes !== targetIncluded) {
    await ref.set({ includedBytes: targetIncluded, updatedAt: nowIso() }, { merge: true });
    return { ...data, includedBytes: targetIncluded };
  }
  return data;
};

export const getStorageSummary = async (userId: string): Promise<BlogStorageSummary> => {
  const data = await ensureAccount(userId);
  const limit = Number(data.includedBytes ?? 0) + Number(data.purchasedBytes ?? 0);
  return { userId, includedBytes: Number(data.includedBytes ?? 0), purchasedBytes: Number(data.purchasedBytes ?? 0), reservedBytes: Number(data.reservedBytes ?? 0), visibleCommittedBytes: Number(data.visibleCommittedBytes ?? 0), graceHiddenBytes: Number(data.graceHiddenBytes ?? 0), availableBytes: Math.max(0, limit - Number(data.visibleCommittedBytes ?? 0) - Number(data.reservedBytes ?? 0)), entitlementActive: data.entitlementActive !== false, graceStartedAt: data.graceStartedAt ?? null };
};

export const initUpload = async (userId: string, input: BlogUploadInitInput): Promise<BlogUploadInitResult> => {
  if (!(await ensureUserInTrip(input.tripId, userId))) throw new Error('Not authorized to edit this trip');
  if (input.tripCover && (input.mediaKind !== 'photo' || input.galleryItemId)) throw new Error('Trip covers must be standalone photos');
  const allowed = input.mediaKind === 'photo'
    ? ['image/jpeg', 'image/png']
    : input.mediaKind === 'audio'
      ? ['audio/mpeg', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/wav', 'audio/webm']
      : ['video/mp4', 'video/quicktime', 'video/webm'];
  if (!allowed.includes(input.mimeType.toLowerCase())) throw new Error('Unsupported media type');
  const max = input.mediaKind === 'photo' ? 20 * 1024 * 1024 : input.mediaKind === 'audio' ? Number(getApiCacheSetting('tripBlog', 'audioMaxBytes') ?? 25 * 1024 * 1024) : 1024 * 1024 * 1024;
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > max) throw new Error('Media exceeds the configured size limit');
  const db = getDb();

  // When joining an existing gallery, the gallery item's own day is authoritative — a stale or
  // mismatched client-supplied dayDate must not be able to desync an asset from its gallery.
  let galleryDayDate: string | null = null;
  let galleryAssetCount = 0;
  let nextPosition = 0;
  if (input.galleryItemId) {
    const gallerySnap = await db.collection('blog_items').doc(input.galleryItemId).get();
    const galleryData = gallerySnap.exists ? (gallerySnap.data() as any) : null;
    if (!galleryData || String(galleryData.tripId) !== input.tripId || galleryData.deletedAt != null || galleryData.kindKey !== 'core.gallery') {
      throw new Error('A valid galleryItemId is required to add photos to a gallery');
    }
    if (String(galleryData.authorUserId) !== userId) throw new Error('Not authorized: only the person who made this mosaic can add to it');
    const memberSnap = await db.collection('blog_media_assets').where('blogItemId', '==', input.galleryItemId).get();
    const members = memberSnap.docs.map((doc) => doc.data()).filter((member) => member.state !== 'deleted');
    galleryAssetCount = members.length;
    nextPosition = Math.max(-1, ...members.map((member) => Number(member.position ?? 0))) + 1;
    const maxAssets = getApiCacheSetting('tripBlog', 'maxAssetsPerGallery') ?? 30;
    if (galleryAssetCount >= maxAssets) throw new Error('Gallery exceeds the maximum number of photos allowed');
    galleryDayDate = String(galleryData.localDate);
  }

  const summary = await getStorageSummary(userId);
  if (!summary.entitlementActive || input.byteSize > summary.availableBytes) throw new Error('QUOTA_EXCEEDED');
  const existing = await db.collection('blog_media_assets').where('sourceRef', '==', input.idempotencyKey).where('uploaderUserId', '==', userId).limit(1).get();
  if (!existing.empty) {
    const doc = existing.docs[0];
    const existingData = doc.data() as any;
    const existingObjectKey = String(existingData.objectKey ?? '');
    const stillUploading = ['uploading', 'quarantined'].includes(String(existingData.state));
    const retryUploadUrl = stillUploading ? await createBlogUploadUrl(existingObjectKey, String(existingData.sourceMimeType ?? '')) : null;
    if (input.mediaKind === 'audio' && stillUploading && !retryUploadUrl) throw new Error('VOICE_STORAGE_UNAVAILABLE');
    return { asset: map(existingData, doc.id), uploadUrl: retryUploadUrl, objectKey: existingObjectKey, expiresAt: new Date(Date.now() + 900_000).toISOString(), storageMode: retryUploadUrl ? 'gcs' : 'managed' };
  }
  const assetId = randomUUID();
  const blogItemId = input.galleryItemId ?? randomUUID();
  let dayDate = input.tripCover ? '' : galleryDayDate ?? input.dayDate;
  if (input.mediaKind === 'photo' && !input.tripCover) {
    const captureDay = input.useSelectedDay ? null : photoCaptureDay(input.capturedAt);
    const isTripDay = async (date: string): Promise<boolean> => {
      if (photoCaptureDay(date) !== date) return false;
      if (await getBlogDayByDate(input.tripId, date)) return true;
      // A direct upload can arrive before the first blog read has created the day rows.
      const trip = await getTripById(input.tripId);
      const start = String(trip?.startDate ?? '').slice(0, 10);
      const end = String(trip?.endDate ?? '').slice(0, 10);
      return !!start && !!end && date >= start && date <= end;
    };
    if (captureDay && captureDay !== dayDate && await isTripDay(captureDay)) {
      if (galleryDayDate) throw new Error('The mosaic must be on the day the photo was taken');
      dayDate = captureDay;
    } else if (!galleryDayDate && !(await isTripDay(dayDate))) {
      throw new Error('The selected day is outside the trip range');
    }
  }
  const objectKey = `trip-blog/${userId}/${assetId}/source`;
  const audioUploadUrl = input.mediaKind === 'audio' ? await createBlogUploadUrl(objectKey, input.mimeType.toLowerCase()) : null;
  if (input.mediaKind === 'audio' && !audioUploadUrl) throw new Error('VOICE_STORAGE_UNAVAILABLE');
  const parentKindKey = input.galleryItemId ? 'core.gallery' : `media.${input.mediaKind}`;
  const position = nextPosition;
  const blogDoc = await db.collection('trip_blogs').doc(input.tripId).get();
  const locationEnabled = blogDoc.exists && (blogDoc.data() as any)?.photoLocationEnabled === true;
  const capturedLat = locationEnabled && isFiniteLat(input.capturedLat) ? input.capturedLat : null;
  const capturedLng = locationEnabled && isFiniteLng(input.capturedLng) ? input.capturedLng : null;
  const data = { tripId: input.tripId, blogItemId, dayDate, uploaderUserId: userId, storageAccountUserId: userId, mediaKind: input.mediaKind, state: 'uploading', sourceMimeType: input.mimeType.toLowerCase(), physicalBytes: input.byteSize, billableBytes: input.byteSize, capturedAt: input.capturedAt ?? null, capturedLat, capturedLng, photoDetails: cleanPhotoDetails(input.photoDetails) ?? null, caption: input.caption ?? null, tags: normalizeBlogTags(input.tags ?? []), altText: input.altText ?? null, objectKey, sourceRef: input.idempotencyKey, isHighlight: false, parentKindKey, position, createdAt: nowIso(), updatedAt: nowIso() };
  const accountRef = db.collection('blog_storage_accounts').doc(userId);
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(accountRef)).data();
    const available = Number(current?.includedBytes ?? 0) + Number(current?.purchasedBytes ?? 0)
      - Number(current?.visibleCommittedBytes ?? 0) - Number(current?.reservedBytes ?? 0);
    if (available < input.byteSize) throw new Error('QUOTA_EXCEEDED');
    tx.set(db.collection('blog_media_assets').doc(assetId), data);
    if (!input.galleryItemId) {
      tx.set(db.collection('blog_items').doc(blogItemId), { tripId: input.tripId, blogDayId: dayDate || null, localDate: dayDate || null, kindKey: parentKindKey, schemaVersion: 1, audience: input.audience ?? 'public', audienceListIds: input.audienceListIds ?? [], sortKey: `${Date.now()}-${blogItemId}`, authorUserId: userId, lastEditorUserId: userId, version: 1, deletedAt: null, createdAt: nowIso(), updatedAt: nowIso() });
    }
    tx.set(accountRef, { reservedBytes: Number(current?.reservedBytes ?? 0) + input.byteSize, updatedAt: nowIso() }, { merge: true });
  });
  const uploadUrl = audioUploadUrl ?? await createBlogUploadUrl(objectKey, input.mimeType.toLowerCase());
  return { asset: map(data, assetId), uploadUrl, objectKey, expiresAt: new Date(Date.now() + 900_000).toISOString(), storageMode: uploadUrl ? 'gcs' : 'managed' };
};

/** Adds what the uploaded file itself says, where the app sent nothing. */
export const addPhotoFileMetadata = async (userId: string, assetId: string, found: PhotoFileMetadata): Promise<void> => {
  const db = getDb();
  await db.runTransaction(async (tx) => {
    const ref = db.collection('blog_media_assets').doc(assetId);
    const data = (await tx.get(ref)).data();
    if (!data || data.uploaderUserId !== userId) return;
    const blog = (await tx.get(db.collection('trip_blogs').doc(String(data.tripId)))).data();
    const place = data.capturedLat == null && blog?.photoLocationEnabled === true && isFiniteLat(found.capturedLat) && isFiniteLng(found.capturedLng);
    tx.update(ref, {
      capturedAt: data.capturedAt ?? found.capturedAt ?? null,
      ...(place ? { capturedLat: found.capturedLat, capturedLng: found.capturedLng } : {}),
      photoDetails: cleanPhotoDetails({ ...data.photoDetails, ...found.photoDetails }) ?? null,
      updatedAt: nowIso(),
    });
  });
};

/** For the uploader's own data export. */
export const listOwnPhotoMetadata = async (userId: string): Promise<OwnPhotoMetadata[]> =>
  (await getDb().collection('blog_media_assets').where('uploaderUserId', '==', userId).get()).docs.map((doc) => map(doc.data(), doc.id))
    .filter((asset) => asset.mediaKind === 'photo' && asset.state !== 'deleted')
    .map((asset) => ({ assetId: asset.id, tripId: asset.tripId, capturedAt: asset.capturedAt, lat: asset.capturedLat ?? null, lng: asset.capturedLng ?? null, details: asset.photoDetails ?? null }));

export const completeUpload = async (userId: string, assetId: string, physicalBytes: number, checksum?: string): Promise<BlogMediaAsset> => {
  if (!Number.isSafeInteger(physicalBytes) || physicalBytes <= 0) throw new Error('Uploaded bytes do not match the reservation');

  const db = getDb();
  const assetRef = db.collection('blog_media_assets').doc(assetId);
  const accountRef = db.collection('blog_storage_accounts').doc(userId);
  await ensureAccount(userId);

  const result = await db.runTransaction(async (tx) => {
    const assetSnap = await tx.get(assetRef);
    if (!assetSnap.exists) throw new Error('Media upload not found');
    const asset = assetSnap.data() as any;
    if (asset.uploaderUserId !== userId) throw new Error('Not authorized');
    if (asset.state === 'ready') return asset;
    if (!['uploading', 'quarantined'].includes(String(asset.state))) throw new Error('Media upload not found');

    const accountSnap = await tx.get(accountRef);
    const account = accountSnap.data() as any;
    const reservedBytes = Number(asset.physicalBytes);
    const additionalBytes = Math.max(0, physicalBytes - reservedBytes);
    const availableBytes = Math.max(0, Number(account?.includedBytes ?? 0)
      + Number(account?.purchasedBytes ?? 0)
      - Number(account?.visibleCommittedBytes ?? 0)
      - Number(account?.reservedBytes ?? 0));
    if (additionalBytes > availableBytes) throw new Error('QUOTA_EXCEEDED');

    tx.set(assetRef, { state: 'ready', physicalBytes, billableBytes: physicalBytes, checksum: checksum ?? null, updatedAt: nowIso() }, { merge: true });
    tx.set(accountRef, {
      reservedBytes: Math.max(0, Number(account?.reservedBytes ?? 0) - reservedBytes),
      visibleCommittedBytes: Number(account?.visibleCommittedBytes ?? 0) + physicalBytes,
      updatedAt: nowIso()
    }, { merge: true });

    return { ...asset, state: 'ready', physicalBytes, billableBytes: physicalBytes };
  });

  return map(result, assetId);
};

// Internal worker lookup only — see postgresMediaRepository.getAssetForProcessing for why this exists.
export const getAssetForProcessing = async (assetId: string): Promise<BlogMediaProcessingAsset | null> => {
  const snap = await getDb().collection('blog_media_assets').doc(assetId).get();
  if (!snap.exists) return null;
  const data = snap.data() as any;
  return { id: assetId, tripId: String(data.tripId), uploaderUserId: String(data.uploaderUserId), mediaKind: data.mediaKind,
    state: String(data.state), physicalBytes: Number(data.physicalBytes), objectKey: String(data.objectKey ?? '') };
};

/** The trip's photos, videos and voice notes this person may see. `known` saves looking the viewer up again. */
export const listMedia = async (userId: string, tripId: string, known?: BlogViewer): Promise<BlogMediaAsset[]> => {
  const viewer = known ?? await resolveBlogViewer(tripId, userId);
  if (viewer.membership === 'public') throw new Error('Not authorized to view this trip');
  const db = getDb();
  const snap = await db.collection('blog_media_assets').where('tripId', '==', tripId).get();
  const moderated = new Set(snap.docs.filter(doc => doc.data().moderationState === 'blocked').map(doc => doc.id));
  const assets = snap.docs.map((doc) => map(doc.data(), doc.id)).filter((asset) => asset.state !== 'deleted');
  // An asset is only as visible as its blog item. A missing or soft-deleted item (e.g. via "Remove"
  // in the UI, which only touches blog_items) hides its assets too.
  const itemIds = Array.from(new Set(assets.map((asset) => asset.blogItemId).filter(Boolean)));
  const items = new Map<string, any>();
  if (itemIds.length) {
    // One batched read instead of a round trip per item.
    const itemSnaps = await db.getAll(...itemIds.map((itemId) => db.collection('blog_items').doc(itemId)));
    for (const itemSnap of itemSnaps) if (itemSnap.exists && itemSnap.data()?.deletedAt == null) items.set(itemSnap.id, itemSnap.data());
  }
  return assets.flatMap((asset) => {
    const item = items.get(asset.blogItemId);
    if (!item || !canViewItem(viewer, item, asset.uploaderUserId)) return [];
    if (viewer.membership !== 'traveler' && (asset.state !== 'ready' || moderated.has(asset.id))) return [];
    return [{ ...asset, sortKey: item.sortKey, audience: item.audience ?? 'public', audienceListIds: listIdsOf(item), authorUserId: item.authorUserId ? String(item.authorUserId) : null }];
  });
};
// Removes a single asset from a gallery (not for standalone media.photo/media.video items — those
// are removed whole via DELETE /blog/items/:itemId). If it was the last asset in its gallery, the
// now-empty gallery item is soft-deleted too so it doesn't linger as an invisible post.
export const deleteMediaAsset = async (userId: string, assetId: string): Promise<{ deleted: boolean }> => {
  const db = getDb();
  const assetRef = db.collection('blog_media_assets').doc(assetId);
  const assetSnap = await assetRef.get();
  if (!assetSnap.exists) return { deleted: false };
  const asset = assetSnap.data() as any;
  if (String(asset.state) === 'deleted') return { deleted: false };
  const itemRef = db.collection('blog_items').doc(String(asset.blogItemId));
  const itemSnap = await itemRef.get();
  const item = itemSnap.exists ? (itemSnap.data() as any) : null;
  if (!item || item.deletedAt != null) return { deleted: false };
  if (item.kindKey !== 'core.gallery') throw new Error('This asset must be part of a gallery to remove individually; use DELETE /blog/items/:itemId for standalone photos or videos instead');
  if (!(await ensureUserInTrip(String(asset.tripId), userId))) throw new Error('Not authorized to edit this trip');

  const accountRef = db.collection('blog_storage_accounts').doc(String(asset.storageAccountUserId));
  const deleted = await db.runTransaction(async (tx) => {
    const current = (await tx.get(assetRef)).data();
    if (!current || current.state === 'deleted' || current.blogItemId !== asset.blogItemId) return false;
    const bytesField = current.state === 'ready' ? 'visibleCommittedBytes' : current.state === 'grace_hidden' ? 'graceHiddenBytes' : 'reservedBytes';
    const account = (await tx.get(accountRef)).data();
    tx.set(accountRef, { [bytesField]: Math.max(0, Number(account?.[bytesField] ?? 0) - Number(current.billableBytes ?? 0)), updatedAt: nowIso() }, { merge: true });
    tx.set(assetRef, { state: 'deleted', tags: [], updatedAt: nowIso() }, { merge: true });
    tx.delete(db.collection('blog_photo_locations').doc(assetId));
    return true;
  });
  if (!deleted) return { deleted: false };

  await clearFirebaseDeletedTarget(db, 'asset', assetId);

  const remainingSnap = await db.collection('blog_media_assets').where('blogItemId', '==', asset.blogItemId).get();
  const remaining = remainingSnap.docs.filter((doc) => String((doc.data() as any).state) !== 'deleted').length;
  if (remaining === 0) {
    await itemRef.set({ deletedAt: nowIso(), tags: [], version: Number(item.version ?? 1) + 1, lastEditorUserId: userId, updatedAt: nowIso() }, { merge: true });
    await clearFirebaseDeletedTarget(db, 'item', String(asset.blogItemId));
  }
  await db.collection('trip_blogs').doc(String(asset.tripId)).set({ contentRevision: FieldValue.increment(1), updatedAt: nowIso() }, { merge: true });
  return { deleted: true };
};

/**
 * Puts a photo or video that is already on the blog into one of its uploader's mosaics for the same day.
 * It must already be shared with the same people, so moving it never changes who can see it.
 */
export const moveMediaToGallery = async (userId: string, tripId: string, assetId: string, galleryId: string): Promise<MoveToGalleryResult> => {
  if (!(await ensureUserInTrip(tripId, userId))) throw new Error('Not authorized to edit this trip');
  const db = getDb();
  const assets = db.collection('blog_media_assets'), items = db.collection('blog_items');
  const maxAssets = Number(getApiCacheSetting('tripBlog', 'maxAssetsPerGallery') ?? 30);
  let emptied: string | null = null;
  const result = await db.runTransaction<MoveToGalleryResult>(async (tx) => {
    emptied = null;
    const [assetSnap, gallerySnap] = await Promise.all([tx.get(assets.doc(assetId)), tx.get(items.doc(galleryId))]);
    const asset = assetSnap.data(), gallery = gallerySnap.data();
    if (!asset || asset.tripId !== tripId || asset.state !== 'ready' || !['photo', 'video'].includes(asset.mediaKind)) return 'photo_not_found';
    if (!gallery || gallery.tripId !== tripId || gallery.kindKey !== 'core.gallery' || gallery.deletedAt != null) return 'gallery_not_found';
    const sourceRef = items.doc(String(asset.blogItemId));
    const [sourceSnap, members, siblings] = await Promise.all([
      tx.get(sourceRef), tx.get(assets.where('blogItemId', '==', galleryId)), tx.get(assets.where('blogItemId', '==', sourceRef.id)),
    ]);
    const source = sourceSnap.data();
    if (!source || source.deletedAt != null) return 'photo_not_found';
    if (asset.uploaderUserId !== userId || gallery.authorUserId !== userId) return 'not_yours';
    if (sourceRef.id === galleryId) return 'moved';
    if (String(asset.dayDate) !== String(gallery.localDate)) return 'other_day';
    if (!sameAudience({ audience: source.audience ?? 'public', lists: listIdsOf(source) }, { audience: gallery.audience ?? 'public', lists: listIdsOf(gallery) })) return 'other_audience';
    const present = members.docs.map((doc) => doc.data()).filter((member) => member.state !== 'deleted');
    if (present.length >= maxAssets) return 'full';
    const now = nowIso();
    tx.set(assetSnap.ref, { blogItemId: galleryId, parentKindKey: 'core.gallery', position: Math.max(-1, ...present.map((member) => Number(member.position ?? 0))) + 1, updatedAt: now }, { merge: true });
    if (!siblings.docs.some((doc) => doc.id !== assetId && doc.data().state !== 'deleted')) {
      tx.set(sourceRef, { deletedAt: now, tags: [], version: Number(source.version ?? 1) + 1, lastEditorUserId: userId, updatedAt: now }, { merge: true });
      emptied = sourceRef.id;
    }
    tx.set(db.collection('trip_blogs').doc(tripId), { contentRevision: FieldValue.increment(1), updatedAt: now }, { merge: true });
    return 'moved';
  });
  if (emptied) await clearFirebaseDeletedTarget(db, 'item', emptied);
  return result;
};

export const setHighlight = async (userId: string, itemId: string, highlighted: boolean): Promise<void> => { const snap = await getDb().collection('blog_items').doc(itemId).get(); if (!snap.exists) throw new Error('Blog item not found'); const row = snap.data() as any; if (!(await ensureUserInTrip(String(row.tripId), userId))) throw new Error('Not authorized'); const assets = await getDb().collection('blog_media_assets').where('blogItemId', '==', itemId).get(); await Promise.all(assets.docs.map((doc) => doc.ref.set({ isHighlight: highlighted, updatedAt: nowIso() }, { merge: true }))); };
export const hideExpiredMediaForUser = async (userId: string, inactiveAt = new Date()): Promise<number> => {
  const summary = await getStorageSummary(userId);
  const limit = summary.includedBytes + summary.purchasedBytes;
  let hidden = 0;
  let currentVisible = summary.visibleCommittedBytes;
  const db = getDb();

  while (currentVisible > limit) {
    const snap = await db.collection('blog_media_assets')
      .where('storageAccountUserId', '==', userId)
      .where('state', '==', 'ready')
      .orderBy('createdAt', 'asc')
      .limit(1)
      .get();

    if (snap.empty) break;
    const doc = snap.docs[0];
    const asset = doc.data();
    const billableBytes = Number(asset.billableBytes ?? 0);

    const deleteAfter = new Date(inactiveAt.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await doc.ref.set({
      state: 'grace_hidden',
      hiddenAt: inactiveAt.toISOString(),
      deleteAfter,
      updatedAt: nowIso()
    }, { merge: true });

    const accountRef = db.collection('blog_storage_accounts').doc(userId);
    await accountRef.set({
      visibleCommittedBytes: Math.max(0, currentVisible - billableBytes),
      graceHiddenBytes: Number((await accountRef.get()).data()?.graceHiddenBytes ?? 0) + billableBytes,
      graceStartedAt: summary.graceStartedAt || inactiveAt.toISOString(),
      updatedAt: nowIso()
    }, { merge: true });

    currentVisible -= billableBytes;
    hidden += 1;
  }
  return hidden;
};
export const listGraceMedia = async (userId: string): Promise<BlogMediaAsset[]> => {
  const snap = await getDb().collection('blog_media_assets').where('uploaderUserId', '==', userId).where('state', '==', 'grace_hidden').get();
  return snap.docs.map((doc) => map(doc.data(), doc.id));
};

export const updatePurchasedStorage = async (userId: string, purchasedBytes: number): Promise<void> => {
  await getDb().collection('blog_storage_accounts').doc(userId).set({
    purchasedBytes,
    updatedAt: nowIso()
  }, { merge: true });
};

export const listStorageAccountUserIds = async (): Promise<string[]> => {
  const snap = await getDb().collection('blog_storage_accounts').get();
  return snap.docs.map((doc) => doc.id);
};

export const setIncludedStorage = async (userId: string, includedBytes: number): Promise<void> => {
  await getDb().collection('blog_storage_accounts').doc(userId).set({
    includedBytes,
    updatedAt: nowIso()
  }, { merge: true });
};

/** For the admin report queue. Includes hidden and deleted photos. */
export const getAssetForModeration = async (assetId: string): Promise<{ id: string; tripId: string; uploaderUserId: string; mediaKind: string; state: string; moderationState: string } | null> => {
  const snap = await getDb().collection('blog_media_assets').doc(assetId).get();
  if (!snap.exists) return null;
  const data = snap.data() as any;
  return { id: snap.id, tripId: String(data.tripId), uploaderUserId: String(data.uploaderUserId), mediaKind: String(data.mediaKind), state: String(data.state), moderationState: String(data.moderationState ?? 'pending') };
};

/**
 * Hides ('blocked') or restores ('pending') a photo or video after review. Hidden media is left out
 * for followers and public readers wherever moderationState is already checked. Returns the trip
 * id, or null when the asset doesn't exist.
 */
export const setAssetModerationState = async (assetId: string, state: 'blocked' | 'pending'): Promise<string | null> => {
  const db = getDb();
  const ref = db.collection('blog_media_assets').doc(assetId);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const tripId = String((snap.data() as any).tripId);
  await ref.set({ moderationState: state, updatedAt: new Date().toISOString() }, { merge: true });
  const blogRef = db.collection('trip_blogs').doc(tripId);
  await db.runTransaction(async (tx) => {
    const blog = await tx.get(blogRef);
    if (!blog.exists) return;
    tx.set(blogRef, { contentRevision: Number((blog.data() as any)?.contentRevision ?? 0) + 1, updatedAt: new Date().toISOString() }, { merge: true });
  });
  return tripId;
};
