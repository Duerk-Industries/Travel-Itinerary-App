import { getActivityPhotoOverrides } from '../db';
import { logError } from '../logger';
import type { ActivityImage } from './activityImageService';
import { createActivityPhotoReadUrl } from './activityPhotoStorage';

/**
 * Where an activity's picture came from: the one found by name (`suggested`), the traveler's own (`custom`), or none
 * because a traveler removed it (`removed`). The app uses it to offer "Use suggested photo" after a change.
 */
export type ActivityPhotoSource = 'suggested' | 'custom' | 'removed';

/**
 * Applies travelers' photo choices over the pictures found by name: their own photo replaces it, and a removed photo
 * shows none. A photo that cannot be signed falls back to no picture rather than the suggested one, so a traveler who
 * replaced a wrong picture never sees it come back.
 */
export const applyActivityPhotoOverrides = async <T extends { id?: unknown; image?: ActivityImage | null }>(
  activities: T[],
): Promise<Array<T & { image: ActivityImage | null; photoSource: ActivityPhotoSource | null }>> => {
  const overrides = await getActivityPhotoOverrides(activities.map((activity) => String(activity.id ?? '')));
  return Promise.all(activities.map(async (activity) => {
    const override = overrides[String(activity.id ?? '')];
    if (!override) return { ...activity, image: activity.image ?? null, photoSource: activity.image ? 'suggested' as const : null };
    if (override.objectKey) {
      try {
        const url = await createActivityPhotoReadUrl(override.objectKey);
        return { ...activity, image: { url, credit: '', pageUrl: '' }, photoSource: 'custom' as const };
      } catch (err) {
        logError(`[activity-photos] could not sign the photo for activity ${String(activity.id)}`, err);
        return { ...activity, image: null, photoSource: 'custom' as const };
      }
    }
    return { ...activity, image: null, photoSource: override.hidden ? 'removed' as const : null };
  }));
};
