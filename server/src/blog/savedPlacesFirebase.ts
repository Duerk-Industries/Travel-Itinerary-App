import { getDb } from '../db.firebase';
import type { AttractionCatalogEntry, SavedPlace } from '../types';
import { catalogRecord } from '../services/planningOperations';
import { placeNameOf } from './placeName';

const fromDoc = (doc: FirebaseFirestore.DocumentSnapshot): SavedPlace => {
  const data = doc.data() as any;
  return { id: doc.id, userId: String(data.userId), placeId: data.placeId ?? null, name: String(data.name), address: String(data.address ?? ''), activityType: data.activityType, savedAt: String(data.savedAt) };
};

/** The place a blog note was written from. Does not check who is asking. */
export const getItemPlace = async (itemId: string): Promise<{ name: string; placeId: string | null } | null> => {
  const item = (await getDb().collection('blog_items').doc(itemId).get()).data() as any;
  const name = item && item.deletedAt == null ? placeNameOf(item) : null;
  if (!name) return null;
  const link = (await getDb().collection('blog_item_source_links').doc(`itinerary_detail_${item.sourceId}`).get()).data() as any;
  if (link?.sourceSnapshot?.kind !== 'place') return null;
  return { name, placeId: link.sourceSnapshot.placeId ? String(link.sourceSnapshot.placeId) : null };
};

export const getCatalogPlace = async (id: string): Promise<AttractionCatalogEntry | null> => {
  if (id.includes('/')) return null;
  const doc = await getDb().collection('locations').doc(id).get();
  const data = doc.data() as any;
  return data?.sourceType === 'attraction' ? catalogRecord({ id: doc.id, name: String(data.name), payload: data.payload }) : null;
};

export const listTripActivityNames = async (tripId: string): Promise<Array<{ id: string; name: string; activityType: string; startLocation: string; status: string }>> =>
  (await getDb().collection('tours').where('tripId', '==', tripId).select('name', 'activityType', 'startLocation', 'status').get()).docs.map((doc) => {
    const data = doc.data();
    return { id: doc.id, name: String(data.name ?? ''), activityType: String(data.activityType ?? ''), startLocation: String(data.startLocation ?? ''), status: String(data.status ?? '') };
  });

export const addSavedPlace = async (place: SavedPlace, max: number): Promise<'added' | 'exists' | 'limit'> => {
  const db = getDb();
  const ref = db.collection('saved_places').doc(place.id);
  if ((await ref.get()).exists) return 'exists';
  if ((await db.collection('saved_places').where('userId', '==', place.userId).count().get()).data().count >= max) return 'limit';
  const { id: _id, ...data } = place;
  await ref.set(data);
  return 'added';
};

/** Newest first. Index: saved_places (userId, savedAt desc). */
export const listSavedPlaces = async (userId: string, before: string | null, limit: number): Promise<SavedPlace[]> => {
  let query = getDb().collection('saved_places').where('userId', '==', userId);
  if (before) query = query.where('savedAt', '<', before);
  return (await query.orderBy('savedAt', 'desc').limit(limit).get()).docs.map(fromDoc);
};

export const getSavedPlace = async (userId: string, id: string): Promise<SavedPlace | null> => {
  const doc = await getDb().collection('saved_places').doc(id).get();
  return doc.exists && (doc.data() as any).userId === userId ? fromDoc(doc) : null;
};

export const removeSavedPlace = async (userId: string, id: string): Promise<void> => {
  if (await getSavedPlace(userId, id)) await getDb().collection('saved_places').doc(id).delete();
};
