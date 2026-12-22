import { getCurrentDbProvider } from '../db';
import { queryBlog } from '../db.postgres';
import { getDayMedia } from './firebaseBlogDayData';
import { canViewItem, type BlogViewer } from './viewerAccess';

export type DayMediaRow = { id: string; captured_at: Date | string | null; captured_lat: number | null; captured_lng: number | null; media_kind_key: string };

/**
 * A day's ready photos and videos that this viewer may see. Day facts, map points and the shared-map
 * preview all start here, so none can be built from a photo the viewer could not open.
 */
export const loadVisibleDayMedia = async (tripId: string, dayDate: string, viewer: BlogViewer): Promise<DayMediaRow[]> => {
  if (getCurrentDbProvider() === 'firebase') {
    return getDayMedia(tripId, dayDate, (item, uploaderUserId) => canViewItem(viewer, item, uploaderUserId));
  }
  const { rows } = await queryBlog<DayMediaRow & { audience: string; audience_list_ids: unknown; author_user_id: string | null; uploader_user_id: string | null }>(
    `SELECT a.id, a.captured_at, a.captured_lat, a.captured_lng, a.media_kind_key,
            i.audience, i.audience_list_ids, i.author_user_id, a.uploader_user_id
     FROM blog_media_assets a
     JOIN blog_item_assets ia ON ia.asset_id = a.id
     JOIN blog_items i ON i.id = ia.item_id
     JOIN blog_days d ON d.id = i.blog_day_id
     WHERE d.trip_id = $1 AND d.local_date = $2::date AND i.deleted_at IS NULL AND a.state = 'ready' AND a.moderation_state <> 'blocked'
     ORDER BY a.captured_at LIMIT 1000`,
    [tripId, dayDate]
  );
  return rows
    .filter((row) => canViewItem(viewer, { audience: row.audience, audienceListIds: row.audience_list_ids, authorUserId: row.author_user_id }, row.uploader_user_id))
    .map(({ id, captured_at, captured_lat, captured_lng, media_kind_key }) => ({ id, captured_at, captured_lat, captured_lng, media_kind_key }));
};
