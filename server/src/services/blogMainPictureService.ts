import { getTripById } from '../db';
import { blogRepository } from '../blog/repository';
import { getItineraryImage } from '../image-service';
import type { BlogMainPicture } from '../types';

type Photo = { id?: string; assetId?: string; primaryUrl?: string | null; thumbnailUrl?: string | null };
const picture = (photo: Photo | undefined, source: BlogMainPicture['source']): BlogMainPicture | null => {
  const url = photo?.primaryUrl || photo?.thumbnailUrl;
  return url ? { assetId: photo?.assetId ?? photo?.id ?? null, url, source } : null;
};

/** Only pass audience-filtered, ready photos. A hidden selection must never be signed or exposed. */
export const resolveBlogMainPicture = async (tripId: string, visiblePhotos: Photo[], tripPhotos: Photo[], selection?: string | null): Promise<{ cover: BlogMainPicture | null; coverAssetId: string | null }> => {
  const selectedId = selection === undefined ? await blogRepository().getMainPicture(tripId) : selection;
  const selected = visiblePhotos.find(photo => (photo.assetId ?? photo.id) === selectedId);
  const explicit = picture(selected, 'blog');
  if (explicit) return { cover: explicit, coverAssetId: explicit.assetId };
  const itinerary = picture(tripPhotos[0], 'itinerary');
  if (itinerary) return { cover: itinerary, coverAssetId: null };
  const trip = await getTripById(tripId);
  if (!trip) return { cover: null, coverAssetId: null };
  const image = await getItineraryImage({ locationName: trip.destination || trip.name || 'travel', day: 'home' }).catch(() => ({ url: '' }));
  return { cover: image.url ? { assetId: null, url: image.url, source: 'itinerary' } : null, coverAssetId: null };
};

export const attachPublicBlogMainPicture = async <T extends { tripPhotos?: Photo[]; days: Array<{ items: unknown[] }> }>(tripId: string, document: T) => {
  const photos: Photo[] = [...(document.tripPhotos ?? [])];
  for (const day of document.days) for (const entry of day.items) {
    const item = entry as Photo & { mediaKind?: string; assets?: Array<Photo & { mediaKind?: string }> };
    if (item.mediaKind === 'photo') photos.push(item);
    for (const asset of item.assets ?? []) if (asset.mediaKind === 'photo') photos.push(asset);
  }
  return { ...document, ...await resolveBlogMainPicture(tripId, photos, document.tripPhotos ?? []) };
};
