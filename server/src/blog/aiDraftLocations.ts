// Keeps a new photo's location for AI Draft, only when its uploader allowed that.
import { isFeatureEnabled } from '../services/entitlementService';
import { AI_DRAFT_FLAG, AI_DRAFT_NOTICE_VERSION } from './aiDraftTypes';
import { confirmPhotoLocation, getConsents, savePhotoLocation } from './aiDraftStore';
import { isRealMapPoint } from '../services/blogMapProjection';

export const keepDraftPhotoLocation = async (
  userId: string, asset: { id: string; tripId: string }, captured: { capturedLat?: number | null; capturedLng?: number | null },
): Promise<void> => {
  const point = { lat: captured.capturedLat ?? NaN, lng: captured.capturedLng ?? NaN };
  if (!isRealMapPoint(point) || !(await isFeatureEnabled(AI_DRAFT_FLAG, userId))) return;
  const consent = (await getConsents([userId])).get(userId);
  if (consent?.keepLocations !== true || consent.noticeVersion !== AI_DRAFT_NOTICE_VERSION) return;
  await savePhotoLocation({ assetId: asset.id, tripId: asset.tripId, uploaderUserId: userId, ...point });
};

export const confirmDraftPhotoLocation = async (uploaderUserId: string, assetId: string): Promise<void> => {
  if (await isFeatureEnabled(AI_DRAFT_FLAG, uploaderUserId)) await confirmPhotoLocation(assetId);
};
