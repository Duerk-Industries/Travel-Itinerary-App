import { disconnectUser } from '../socket';
import { defaultTripCurrency } from '../services/tripCurrencyDefaults';
import { assertMayCreateTrip, PastTripDateError } from '../services/tripCreationChecks';
import { ensureUserInTrip, getFeatureFlag } from '../db';
import { getPlanningDayPoints } from '../services/planningPointsService';
import { locateTripItem } from '../services/locateItemService';
import { daysBetween, shiftEstimatedItems } from '../services/tripDateShiftService';
import { logError } from '../logger';
import { geocoderConfigured, getGeocoder } from '../services/geocoder';
import { z } from 'zod';
import { getEnvFlag } from '../env';
import { readPlanningBundle } from '../services/planningBundleService';
import { PlanningError } from '../services/planningOperations';
import { HttpRateLimitExceededError, reserveHttpRateLimitOrThrow, reserveItemLocateRateLimit } from '../services/httpRateLimitService';
import { Router } from 'express';
import { recordServerEvent } from '../analytics/ingestService';
import bodyParser from 'body-parser';
import { authenticate } from '../auth';
import {
  getActivitySharing, setActivitySharing, listSimilarTrips,
  acceptTripShareInvite,
  addTripComment,
  createTripShareInvite,
  createFellowTraveler,
  createTrip,
  createTripWithGroupAndMembers,
  deleteTrip,
  ensureUserCanReadTrip,
  followTripByCode,
  getTripById,
  getTripCovering,
  getTripFollowCode,
  getTripPackingList,
  listFollowedTrips,
  listPendingTripShareInvitesForUser,
  listTripComments,
  listTripActivity,
  listTrips,
  listTripShareInvites,
  listTripFollowers,
  removeTripFollower,
  rejectTripShareInvite,
  revokeTripShareInvite,
  searchTripContacts,
  unfollowTrip,
  updateTripCovering,
  updateTripDetails,
  updateTripGroup,
  replaceTripPackingList,
  setTripPackingItemPacked,
  getPackingListV2,
  addTripPackingPresetV2,
  removeTripPackingPresetV2,
  setTripPackingSourceV2,
  replaceTripPackingListV2,
  addTripPackingItemV2,
  removeTripPackingItemV2,
  listTripMessages,
  acceptTripShareInviteById,
} from '../db';
import { isFeatureEnabled } from '../services/entitlementService';
import { detectCoveringConflict, detectCycle } from '../utils/coveredBy';
import { sendTripInviteEmailBestEffort } from '../mailer';
import { aggregateTripActivity } from '../services/activityFeed';
import { assertCanUseFeature, assertUnderActiveTripLimit, getLimit, recordUsage } from '../services/entitlementService';
import { assertCanUseParsingOption } from '../services/premiumOptionsService';
import { EntitlementError } from '../errors';
import { manualUploadMiddleware, buildManualUploadPayloads } from '../ingestion/intake';
import { IngestionError } from '../ingestion/shared/userFailures';
import { ITINERARY_DOCUMENT_IMPORT_FEATURE_KEY } from '../services/itineraryDocumentImportService';
import { enqueueAsyncDocumentImportJob, getAsyncDocumentImportJob } from '../services/documentImportAsyncService';
import { TokenPayload } from '../auth';
import type { PackingListV2Trip, Trip } from '../types';
import { readDto } from '../utils/dtoParse';
import {
  bulkDeleteShareInvitesDto,
  createShareInvitesDto,
  createTripCommentDto,
  followTripDto,
  updateCoveredByDto,
  updateTripGroupDto,
} from './tripDtos';

const normalizeLocationIds = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const ids = value.map((id) => String(id ?? '').trim()).filter(Boolean);
  return Array.from(new Set(ids));
};

const normalizeMustSeeAttractions = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const names = value.map((name) => String(name ?? '').trim()).filter(Boolean);
  return Array.from(new Set(names));
};

const parseActivityCursor = (raw: unknown): { createdAt: string; id: string } | null => {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const [createdAt, id] = value.split('::');
  if (!createdAt || !id) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return { createdAt: date.toISOString(), id };
};

const parseGroupParam = (raw: unknown): boolean => {
  if (typeof raw === 'undefined') return true;
  const value = String(raw).trim().toLowerCase();
  if (value === 'false' || value === '0' || value === 'no') return false;
  return true;
};

const getTodayUtcDate = (): string => new Date().toISOString().slice(0, 10);
const isPastUtcDate = (value?: string | null): boolean => Boolean(value && value < getTodayUtcDate());

// Trips API: create/list/delete trips for the authenticated user.
const router = Router();
router.use(bodyParser.json());
router.use(authenticate);

router.get('/:id/bundle', async (req, res) => {
  res.set({ 'Cache-Control': 'private, no-store', Vary: 'Authorization' });
  if (!z.string().uuid().safeParse(req.params.id).success) { res.status(400).json({ error: 'Invalid trip' }); return; }
  try {
    if (!getEnvFlag('TRIP_BUNDLE_VERSIONING') || !(await isFeatureEnabled('trip_bundle', (req as any).user.userId))) { res.status(404).json({ error: 'Bundle unavailable' }); return; }
    const user = (req as any).user as TokenPayload;
    const result = await readPlanningBundle(user.userId, req.params.id, user.role, req.get('If-None-Match'));
    res.set('ETag', result.etag);
    if (!result.bundle) { res.status(304).end(); return; }
    res.json(result.bundle);
  } catch (error) {
    if (error instanceof PlanningError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
    res.status(503).json({ error: 'Saved trip download is temporarily unavailable' });
  }
});


// Following is not yet implemented server-side; return empty data instead of 404s for client calls.
router.get('/followed', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const trips = await listFollowedTrips(userId);
  res.json(trips);
});

router.post('/follow', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const role = ((req as any).user as TokenPayload).role;
  const dto = readDto(followTripDto, req.body, res);
  if (!dto) return;
  try {
    await assertCanUseFeature(userId, 'trip_following', role);
    const result = await followTripByCode(userId, dto.inviteCode);
    if (!result.alreadyFollowing) recordServerEvent({ userId, role, eventName: 'invite_accepted', properties: { invite_type: 'follow' } });
    res.status(result.alreadyFollowing ? 200 : 201).json({
      trip: result.trip,
      inviterName: result.inviterName,
      alreadyFollowing: result.alreadyFollowing,
      todayDetails: [],
    });
  } catch (err) {
    if (err instanceof EntitlementError) {
      res.status(402).json({ error: err.message, code: err.code });
      return;
    }
    const message = (err as Error).message;
    if (/invalid|expired/i.test(message)) {
      res.status(404).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.get('/share/invites/pending', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const email = (req as any).user.email as string | undefined;
  try {
    const invites = await listPendingTripShareInvitesForUser(userId, email);
    res.json({ invites });
  } catch (err) {
    logError('[trips] pending invites failed', err);
    res.status(500).json({ error: 'Unable to load pending invites' });
  }
});

router.post('/share/invites/:inviteId/accept', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const email = (req as any).user.email as string | undefined;
  if (!email) {
    res.status(400).json({ error: 'Authenticated email is required' });
    return;
  }
  try {
    const accepted = await acceptTripShareInviteById(userId, email, req.params.inviteId);
    recordServerEvent({ userId, eventName: 'invite_accepted', properties: { invite_type: 'trip_share' } });
    res.status(200).json(accepted);
  } catch (err) {
    const message = (err as Error).message;
    if (/not found|expired|pending|match/i.test(message)) {
      res.status(400).json({ error: message });
      return;
    }
    logError('[trips] invite accept failed', err);
    res.status(500).json({ error: 'Unable to accept invite' });
  }
});

router.post('/share/invites/:inviteId/reject', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const email = (req as any).user.email as string | undefined;
  if (!email) {
    res.status(400).json({ error: 'Authenticated email is required' });
    return;
  }
  try {
    await rejectTripShareInvite(userId, email, req.params.inviteId);
    res.status(204).send();
  } catch (err) {
    const message = (err as Error).message;
    if (/not found/i.test(message)) {
      res.status(400).json({ error: message });
      return;
    }
    logError('[trips] invite reject failed', err);
    res.status(500).json({ error: 'Unable to reject invite' });
  }
});

router.post('/share/invites/:token/accept', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const email = (req as any).user.email as string | undefined;
  const token = String(req.params.token ?? '').trim();
  if (!token) {
    res.status(400).json({ error: 'token is required' });
    return;
  }
  if (!email) {
    res.status(400).json({ error: 'Authenticated email is required' });
    return;
  }
  try {
    const accepted = await acceptTripShareInvite(userId, email, token);
    recordServerEvent({ userId, eventName: 'invite_accepted', properties: { invite_type: 'trip_share' } });
    res.status(200).json(accepted);
  } catch (err) {
    const message = (err as Error).message;
    if (/not found|expired|pending|match/i.test(message)) {
      res.status(400).json({ error: message });
      return;
    }
    logError('[trips] invite accept failed', err);
    res.status(500).json({ error: 'Unable to accept invite' });
  }
});

router.get('/:id/follow-code', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const code = await getTripFollowCode(userId, req.params.id);
    res.json({ inviteCode: code.code, tripId: code.tripId, id: code.id, status: code.status });
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.get('/:id/share/meta', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const code = await getTripFollowCode(userId, req.params.id);
    const invites = await listTripShareInvites(userId, req.params.id);
    res.json({
      tripId: req.params.id,
      followCode: code.code,
      followCodeStatus: code.status,
      invites,
    });
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.get('/:id/share/invites', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const invites = await listTripShareInvites(userId, req.params.id);
    res.json({ tripId: req.params.id, invites });
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.get('/:id/share/followers', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    res.json({ tripId: req.params.id, followers: await listTripFollowers(userId, req.params.id) });
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.delete('/:id/share/followers/:followerUserId', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    await removeTripFollower(userId, req.params.id, req.params.followerUserId);
    disconnectUser(req.params.followerUserId);
    res.status(204).send();
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.post('/:id/share/invites', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const role = ((req as any).user as TokenPayload).role;
  const dto = readDto(createShareInvitesDto, req.body, res);
  if (!dto) return;

  try {
    await assertCanUseFeature(userId, 'trip_sharing', role);
    const created = await Promise.all(
      dto.invites.map((invite) =>
        createTripShareInvite(userId, req.params.id, invite.email, invite.role)
      )
    );
    res.status(201).json({
      tripId: req.params.id,
      invites: created.map((result) => ({
        ...result.invite,
        token: result.token ?? null,
        autoApplied: result.autoApplied,
      })),
    });
  } catch (err) {
    if (err instanceof EntitlementError) {
      res.status(402).json({ error: err.message, code: err.code });
      return;
    }
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.delete('/:id/share/invites/:inviteId', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    await revokeTripShareInvite(userId, req.params.id, req.params.inviteId);
    res.status(204).send();
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

/**
 * Bulk revoke share invites. Mirrors the ingestion bulk-action pattern:
 * 100-id cap, dedupe, per-id try/catch, 207 Multi-Status when any id fails.
 * If the caller isn't authorized on the trip at all, the underlying
 * `revokeTripShareInvite` throws "not authorized" for every id and we
 * surface that as 403 without writing the 207 mixed response.
 */
router.post('/:id/share/invites/bulk-delete', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const dto = readDto(bulkDeleteShareInvitesDto, req.body, res);
  if (!dto) return;

  const revoked: Array<{ id: string }> = [];
  const failed: Array<{ id: string; reason: string }> = [];
  let anyAuthorized = false;

  for (const inviteId of dto.ids) {
    try {
      await revokeTripShareInvite(userId, req.params.id, inviteId);
      revoked.push({ id: inviteId });
      anyAuthorized = true;
    } catch (err) {
      const message = String((err as Error).message ?? 'Invite revocation failed');
      failed.push({ id: inviteId, reason: message });
      if (!/not authorized/i.test(message)) {
        anyAuthorized = true;
      }
    }
  }

  // If every id failed with "not authorized", fold into a single 403 — the
  // caller isn't allowed on this trip at all and a 207 mix would be
  // misleading.
  if (!anyAuthorized && failed.length && revoked.length === 0) {
    res.status(403).json({ error: failed[0].reason });
    return;
  }

  res.status(failed.length > 0 ? 207 : 200).json({
    tripId: req.params.id,
    revokedIds: revoked.map((r) => r.id),
    failed,
  });
});

router.get('/', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const trips = await listTrips(userId);
  res.json(trips);
});

router.get('/participants/search', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.json([]);
    return;
  }
  const results = await searchTripContacts(userId, q);
  res.json(results);
});

/**
 * The trip screen needs each preset's name only: preset items already appear in the groups, and `items` repeats
 * the groups. Without them a response is about 90 KB smaller, and the app saves less of it on the device.
 */
const tripPackingResponse = (list: PackingListV2Trip) => {
  const { items: _items, presets, ...rest } = list;
  return { ...rest, presets: (presets ?? []).map(({ items: _presetItems, ...preset }) => preset) };
};

router.get('/:id/packing-list', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (await isFeatureEnabled('packing_lists_v2')) {
      res.json(tripPackingResponse(await getPackingListV2(userId, req.params.id)));
      return;
    }
    const list = await getTripPackingList(userId, req.params.id);
    res.json(list);
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.put('/:id/packing-list', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (await isFeatureEnabled('packing_lists_v2')) {
      res.json(tripPackingResponse(await replaceTripPackingListV2(userId, req.params.id, Array.isArray(req.body?.items) ? req.body.items : [])));
      return;
    }
    const list = await replaceTripPackingList(userId, req.params.id, Array.isArray(req.body?.items) ? req.body.items : []);
    res.json(list);
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.post('/:id/packing-list/presets', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    res.json(tripPackingResponse(await addTripPackingPresetV2(userId, req.params.id, String(req.body?.presetKey ?? '').trim())));
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.delete('/:id/packing-list/presets/:presetKey', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    res.json(tripPackingResponse(await removeTripPackingPresetV2(userId, req.params.id, req.params.presetKey)));
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.patch('/:id/packing-list/sources', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    const kind = req.body?.kind === 'personal' ? 'personal' : req.body?.kind === 'preset' ? 'preset' : null;
    const key = String(req.body?.key ?? '').trim();
    if (!kind || !key || typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ error: 'A packing source kind, key, and enabled value are required' });
      return;
    }
    res.json(tripPackingResponse(await setTripPackingSourceV2(userId, req.params.id, kind, key, req.body.enabled)));
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.post('/:id/packing-list/items', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    res.json(tripPackingResponse(await addTripPackingItemV2(userId, req.params.id, req.body ?? {})));
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.delete('/:id/packing-list/items/:itemId', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    res.json(tripPackingResponse(await removeTripPackingItemV2(userId, req.params.id, req.params.itemId)));
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.patch('/:id/packing-list/checks', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const itemId = String(req.body?.itemId ?? '').trim();
  const travelerId = String(req.body?.travelerId ?? '').trim();
  const packed = Boolean(req.body?.packed);
  if (!itemId || !travelerId) {
    res.status(400).json({ error: 'itemId and travelerId are required' });
    return;
  }
  try {
    await setTripPackingItemPacked(userId, req.params.id, itemId, travelerId, packed);
    res.status(204).send();
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not authorized/i.test(message) ? 403 : 400).json({ error: message });
  }
});

router.get('/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const access = await ensureUserCanReadTrip(req.params.id, userId);
  if (!access) {
    res.status(403).json({ error: 'Not authorized to view this trip' });
    return;
  }
  const trip = await getTripById(req.params.id);
  if (!trip) {
    res.status(404).json({ error: 'Trip not found' });
    return;
  }
  // Followers do not receive private traveler expense coverage maps or private trip notes.
  const payload = access.access === 'member'
    ? { ...trip, access: access.access }
    : { ...trip, coveredBy: {}, notes: null, access: access.access };
  res.json(payload);
});

const MEMBER_ONLY_ACTIVITY_TYPES = new Set([
  'ITINERARY_DRAFT_SHARED',
  'FLIGHT_ADDED',
  'LODGING_ADDED',
]);

router.get('/:id/activity', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const access = await ensureUserCanReadTrip(req.params.id, userId);
  if (!access) {
    res.status(403).json({ error: 'Not authorized to view this trip activity' });
    return;
  }

  const rawLimit = Number(req.query.limit ?? 20);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 20;
  const cursor = parseActivityCursor(req.query.cursor);
  const grouped = parseGroupParam(req.query.group);
  if (req.query.cursor && !cursor) {
    res.status(400).json({ error: 'Invalid cursor format' });
    return;
  }

  const result = await listTripActivity(req.params.id, { limit, cursor });
  const visibleEvents = access.access === 'member'
    ? result.events
    : result.events.filter((event) => !MEMBER_ONLY_ACTIVITY_TYPES.has(event.type));
  const events = grouped ? aggregateTripActivity(visibleEvents) : visibleEvents;
  res.json({
    tripId: req.params.id,
    grouped,
    events,
    nextCursor: result.nextCursor,
  });
});

router.get('/:id/comments', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const access = await ensureUserCanReadTrip(req.params.id, userId);
  if (!access) {
    res.status(403).json({ error: 'Not authorized to view this trip comments' });
    return;
  }
  const comments = await listTripComments(req.params.id);
  res.json({ tripId: req.params.id, comments });
});

router.post('/:id/comments', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const access = await ensureUserCanReadTrip(req.params.id, userId);
  if (!access) {
    res.status(403).json({ error: 'Not authorized to comment on this trip' });
    return;
  }
  const dto = readDto(createTripCommentDto, req.body, res);
  if (!dto) return;
  try {
    const comment = await addTripComment(req.params.id, userId, dto.body);
    res.status(201).json(comment);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.get('/:id/messages', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const access = await ensureUserCanReadTrip(req.params.id, userId);
  if (!access) {
    res.status(403).json({ error: 'Not authorized to view messages for this trip' });
    return;
  }
  const limit = Math.min(Number(req.query.limit ?? 200), 500);
  const messages = await listTripMessages(req.params.id, limit);
  res.json({ tripId: req.params.id, messages });
});

router.get('/:id/planning-map-points', async (req, res) => {
  const userId = (req as unknown as { user: { userId: string } }).user.userId;
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!await ensureUserInTrip(req.params.id, userId)) return res.status(403).json({ error: 'Trip access required' });
    const date = String(req.query.dayDate || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) return res.status(400).json({ error: 'Choose a valid day' });
    const enabled = await Promise.all(['planning_web_map', 'planning_native_map'].map(key => isFeatureEnabled(key, userId)));
    if (!enabled.some(Boolean)) return res.status(404).json({ error: 'Maps are not enabled' });
    const points = await getPlanningDayPoints(userId, req.params.id, date);
    if (!await ensureUserInTrip(req.params.id, userId)) return res.status(403).json({ error: 'Trip access required' });
    return res.json({ points });
  } catch { return res.status(503).json({ error: 'Map points unavailable' }); }
});

const locateItemBody = z.object({
  kind: z.enum(['lodging', 'activity', 'car_rental']),
  itemId: z.string().trim().min(1).max(64),
  which: z.enum(['pickup', 'dropoff']).optional(),
}).strict();

/** Geocodes one item's own saved address on request. The client never supplies the text to look up. */
router.post('/:id/locate-item', async (req, res) => {
  const userId = (req as unknown as { user: { userId: string } }).user.userId;
  res.setHeader('Cache-Control', 'private, no-store');
  const parsed = locateItemBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Choose a lodging, activity or car rental to locate.' });
  try {
    if (!await ensureUserInTrip(req.params.id, userId)) return res.status(403).json({ error: 'Trip access required' });
    if (!await isFeatureEnabled('planning_locate_items', userId)) return res.status(404).json({ error: 'Finding locations is not enabled.' });
    if (!geocoderConfigured()) return res.status(503).json({ error: 'Finding locations is not set up yet.', code: 'NOT_CONFIGURED' });
    await reserveItemLocateRateLimit(userId, req.ip);
    const result = await locateTripItem({ userId, tripId: req.params.id, ...parsed.data });
    return res.status(result.status === 'item_missing' ? 404 : 200).json(result);
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many location lookups. Try again in a few minutes.' });
    }
    return res.status(503).json({ error: 'Finding locations is temporarily unavailable.' });
  }
});

router.get('/:id/planning-capabilities', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const access = await ensureUserCanReadTrip(String(req.params.id), userId);
    if (!access) { res.status(403).json({ error: 'Trip unavailable.' }); return; }
    const [map, nearby, partner, dayOrder, nativeMap, inspiration, optimizeOrder] = await Promise.all(['planning_web_map', 'planning_nearby', 'getyourguide_activity_suggestions', 'planning_day_order', 'planning_native_map', 'planning_trip_inspiration', 'planning_optimize_order'].map(key => isFeatureEnabled(key, userId)));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ map, optimizeOrder: optimizeOrder && dayOrder && access.access === 'member', nativeMap: nativeMap && (await getFeatureFlag('planning_native_map'))?.enabled === true, nearby: nearby && access.access === 'member', partner, dayOrder: dayOrder && access.access === 'member', inspiration: inspiration && access.access === 'member', locate: access.access === 'member' && geocoderConfigured() && await isFeatureEnabled('planning_locate_items', userId), locateProvider: getGeocoder()?.displayName ?? null });
  } catch { res.status(503).json({ error: 'Planning options are temporarily unavailable.' }); }
});

for (const action of ['similar-trips', 'activity-sharing'] as const) {
  router.get(`/:id/${action}`, async (req, res) => {
    const userId = (req as any).user.userId as string;
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if (!z.string().uuid().safeParse(req.params.id).success) { res.status(400).json({ error: 'Choose a valid trip.' }); return; }
      if (!(await isFeatureEnabled('planning_trip_inspiration', userId))) { res.status(404).json({ error: 'Trips like this is unavailable.' }); return; }
      await reserveHttpRateLimitOrThrow({ name: 'trip_inspiration_read', identity: userId, limit: 60, windowMs: 60_000 });
      res.json(action === 'similar-trips' ? { trips: await listSimilarTrips(userId, req.params.id) } : await getActivitySharing(userId, req.params.id));
    } catch (error) {
      res.status(error instanceof PlanningError ? error.status : error instanceof HttpRateLimitExceededError ? 429 : 503)
        .json({ error: error instanceof PlanningError ? error.message : 'Shared activities could not load.' });
    }
  });
}
router.put('/:id/activity-sharing', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const body = z.object({ enabled: z.boolean() }).strict().safeParse(req.body);
  if (!body.success || !z.string().uuid().safeParse(req.params.id).success) { res.status(400).json({ error: 'Choose whether to share activities.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!(await isFeatureEnabled('planning_trip_inspiration', userId))) { res.status(404).json({ error: 'Activity sharing is unavailable.' }); return; }
    await reserveHttpRateLimitOrThrow({ name: 'trip_inspiration_share', identity: userId, limit: 20, windowMs: 60_000 });
    res.json(await setActivitySharing(userId, req.params.id, body.data.enabled));
  } catch (error) {
    res.status(error instanceof PlanningError ? error.status : error instanceof HttpRateLimitExceededError ? 429 : 503)
      .json({ error: error instanceof PlanningError ? error.message : 'Sharing could not be updated.' });
  }
});

router.get('/:id/covered-by', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const coveredBy = await getTripCovering(userId, req.params.id);
    res.json(coveredBy || {});
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.put('/:id/covered-by', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const coveredBy = readDto(updateCoveredByDto, req.body ?? {}, res);
  if (!coveredBy) return;
  if (detectCycle(coveredBy)) {
    res.status(400).json({ error: 'Invalid covering rules: circular dependency detected.' });
    return;
  }
  if (detectCoveringConflict(coveredBy)) {
    res
      .status(400)
      .json({ error: 'Invalid covering rules: a traveler who covers someone cannot be covered by another traveler.' });
    return;
  }
  try {
    const updated = await updateTripCovering(userId, req.params.id, coveredBy);
    res.json(updated || {});
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.post('/', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const role = ((req as any).user as TokenPayload).role;
  const { name, groupId, description, notes, locationIds, mustSeeAttractions, startDate, endDate, startMonth, startYear, durationDays, currency } = req.body ?? {};
  if (!name || !groupId) {
    res.status(400).json({ error: 'name and groupId are required' });
    return;
  }
  try {
    await assertMayCreateTrip(userId, role, typeof endDate === 'string' ? endDate : null);
    const trip = await createTrip(userId, groupId, name.trim(), {
      description: typeof description === 'string' ? description.trim() || null : null,
      notes: typeof notes === 'string' ? notes.trim() || null : null,
      destination: null,
      locationIds: normalizeLocationIds(locationIds),
      mustSeeAttractions: normalizeMustSeeAttractions(mustSeeAttractions),
      startDate: typeof startDate === 'string' ? startDate : null,
      endDate: typeof endDate === 'string' ? endDate : null,
      startMonth: Number.isFinite(Number(startMonth)) ? Number(startMonth) : null,
      startYear: Number.isFinite(Number(startYear)) ? Number(startYear) : null,
      durationDays: Number.isFinite(Number(durationDays)) ? Number(durationDays) : null,
      currency: typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : await defaultTripCurrency(userId, normalizeLocationIds(locationIds)),
    });
    await recordUsage(userId, 'trip_creations', 1, { windowKey: 'all-time', tripId: trip.id });
    // Optional product analytics: consent-checked and stored asynchronously; never blocks the response.
    recordServerEvent({ userId, role, eventName: 'trip_created', tripId: trip.id, properties: { via_wizard: false } });
    res.status(201).json(trip);
  } catch (err) {
    if (err instanceof PastTripDateError) {
      res.status(403).json({ error: err.message });
      return;
    }
    if (err instanceof EntitlementError) {
      res.status(402).json({ error: err.message, code: err.code });
      return;
    }
    const message = (err as Error).message;
    if (/log in again/i.test(message) || /user not found/i.test(message)) {
      res.status(401).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

/** A wizard-creation failure that maps to a plain HTTP status (validation 400, past-dates 403). */
export class WizardTripError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Creates a trip, its group and its members from the Create Trip wizard's payload, enforcing the
 * same tier limits wherever it is called from. Throws WizardTripError for a bad request and
 * EntitlementError when a tier limit or feature gate refuses it.
 */
export const createWizardTrip = async (
  user: { userId: string; role?: string; email?: string },
  body: any,
  via: 'wizard' | 'template' = 'wizard'
): Promise<{ trip: Trip; groupId: string; invites: { id: string; email: string }[] }> => {
  const userId = user.userId;
  const role = user.role as TokenPayload['role'];
  const { name, description, notes, locationIds, mustSeeAttractions, startDate, endDate, startMonth, startYear, durationDays, participants, currency } = body ?? {};
  if (!name || !String(name).trim()) throw new WizardTripError(400, 'Trip name is required');
  if (!startDate && !endDate && !startMonth && !startYear && durationDays != null &&
      (!Number.isSafeInteger(Number(durationDays)) || Number(durationDays) <= 0)) {
    throw new WizardTripError(400, 'Trip length must be a positive whole number of days');
  }
  const memberInputs = Array.isArray(participants) ? participants : [];
  for (const p of memberInputs) {
    if (!p?.firstName || !p?.lastName) throw new WizardTripError(400, 'Each participant needs a first and last name');
  }
  const emails = memberInputs
    .map((p) => String(p.email ?? '').trim().toLowerCase())
    .filter(Boolean);
  const unique = new Set(emails);
  if (unique.size !== emails.length) throw new WizardTripError(400, 'Participant emails must be unique');

  const members = memberInputs.map((p) => {
    const email = String(p.email ?? '').trim().toLowerCase();
    const guestName = `${String(p.firstName ?? '').trim()} ${String(p.lastName ?? '').trim()}`.trim();
    return email ? { email, guestName: guestName || undefined } : { guestName };
  });

  await assertCanUseFeature(userId, 'trip_creation', role);
  if (role !== 'admin' && isPastUtcDate(typeof endDate === 'string' ? endDate : null)) {
    throw new WizardTripError(403, 'Non-admin users cannot create trips that end in the past.');
  }
  const travelerLimit = await getLimit(userId, 'max_travelers_per_trip');
  if (
    role !== 'admin' &&
    Number.isFinite(travelerLimit) &&
    typeof travelerLimit === 'number' &&
    memberInputs.length + 1 > travelerLimit
  ) {
    throw new EntitlementError(
      'TIER_LIMIT_REACHED',
      `You have reached the traveler limit of ${travelerLimit} for your current plan`,
      { limitKey: 'max_travelers_per_trip' }
    );
  }
  await assertUnderActiveTripLimit(userId, role);
  const result = await createTripWithGroupAndMembers({
    ownerId: userId,
    tripName: String(name).trim(),
    description: typeof description === 'string' ? description.trim() || null : null,
    notes: typeof notes === 'string' ? notes.trim() || null : null,
    destination: null,
    locationIds: normalizeLocationIds(locationIds),
    mustSeeAttractions: normalizeMustSeeAttractions(mustSeeAttractions),
    startDate: typeof startDate === 'string' ? startDate : null,
    endDate: typeof endDate === 'string' ? endDate : null,
    startMonth: Number.isFinite(Number(startMonth)) ? Number(startMonth) : null,
    startYear: Number.isFinite(Number(startYear)) ? Number(startYear) : null,
    durationDays: Number.isFinite(Number(durationDays)) ? Number(durationDays) : null,
    currency: typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : await defaultTripCurrency(userId, normalizeLocationIds(locationIds)),
    members,
  });
  await recordUsage(userId, 'trip_creations', 1, { windowKey: 'all-time', tripId: result.trip.id });

  for (const p of memberInputs) {
    const email = String(p.email ?? '').trim();
    if (!email) {
      const firstName = String(p.firstName ?? '').trim();
      const lastName = String(p.lastName ?? '').trim();
      if (firstName && lastName) {
        await createFellowTraveler(userId, firstName, lastName);
      }
    }
  }

  const ownerEmail = user.email;
  const tripName = result.trip?.name ?? String(name).trim();
  const inviteEmails = memberInputs.map((p) => String(p.email ?? '').trim()).filter(Boolean);
  const uniqueEmails = Array.from(new Set(inviteEmails));
  await Promise.all(
    uniqueEmails.map((inviteEmail) =>
      sendTripInviteEmailBestEffort(inviteEmail, tripName, ownerEmail ?? null).catch(() => undefined)
    )
  );

  recordServerEvent({ userId, role, eventName: 'trip_created', tripId: result.trip.id, properties: { via_wizard: true, via } });
  return { trip: result.trip, groupId: result.groupId, invites: result.invites };
};

router.post('/wizard', async (req, res) => {
  const user = (req as any).user as TokenPayload;
  try {
    res.status(201).json(await createWizardTrip(user, req.body));
  } catch (err) {
    if (err instanceof EntitlementError) {
      res.status(402).json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof WizardTripError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

router.delete('/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    await deleteTrip(userId, req.params.id);
    res.status(204).send();
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.delete('/:id/follow', async (req, res) => {
  const userId = (req as any).user.userId as string;
  await unfollowTrip(userId, req.params.id);
  disconnectUser(userId);
  res.status(204).send();
});

router.patch('/:id/group', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const dto = readDto(updateTripGroupDto, req.body, res);
  if (!dto) return;
  try {
    const updated = await updateTripGroup(userId, req.params.id, dto.groupId);
    res.json(updated);
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

// Normalization (OCR / PDF text extraction) and LLM extraction both run in
// the background job below rather than inline here. Firebase Hosting's
// rewrite to Cloud Run has a fixed ~60s timeout it enforces regardless of
// Cloud Run's own request timeout, and this pipeline routinely exceeds that
// (observed ~121s end-to-end for a real document) -- Hosting would return its
// own 502 to the browser well before the import finished. Only the fast,
// validating parts (entitlement check, file upload + virus scan) run inline
// so bad requests still fail immediately; the slow parts run as a job the
// client polls via GET below.
router.post('/:tripId/import-document', (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }
  manualUploadMiddleware.single('file')(req, res, next);
}, async (req, res) => {
  const user = (req as any).user as TokenPayload;
  try {
    // Keep entitlement enforcement ahead of normalization and extraction so a denied
    // request cannot consume provider quota.
    // The import's own switch must be on; who may use it is the Premium option set in Admin > Billing.
    if (!(await isFeatureEnabled(ITINERARY_DOCUMENT_IMPORT_FEATURE_KEY, user.userId, user.role))) {
      throw new EntitlementError('FEATURE_DISABLED', `Feature '${ITINERARY_DOCUMENT_IMPORT_FEATURE_KEY}' is currently disabled`, { featureKey: ITINERARY_DOCUMENT_IMPORT_FEATURE_KEY });
    }
    await assertCanUseParsingOption(user.userId, 'documentImport', user.role);

    let documentText = typeof req.body?.documentText === 'string' ? req.body.documentText : '';
    let sourceFilename = typeof req.body?.sourceFilename === 'string' ? req.body.sourceFilename.trim() : '';
    let payload: Awaited<ReturnType<typeof buildManualUploadPayloads>>[number] | undefined;
    if (req.file) {
      const payloads = await buildManualUploadPayloads(req, user.userId);
      payload = payloads[0];
      sourceFilename = payload.originalFilename;
    }
    if (!documentText.trim() && !payload) {
      res.status(400).json({ error: 'Document text or a supported file is required' });
      return;
    }
    const dryRunValue = req.body?.dryRun;
    const dryRun = dryRunValue === true || dryRunValue === 'true' || dryRunValue === '1';
    const job = enqueueAsyncDocumentImportJob({
      tripId: req.params.tripId,
      userId: user.userId,
      documentText: payload ? undefined : documentText,
      payload,
      sourceFilename: sourceFilename || 'pasted text',
      dryRun,
      correlationId: req.get('x-correlation-id') || undefined,
    });
    res.status(202).json({ jobId: job.id, tripId: req.params.tripId, status: job.status });
  } catch (err) {
    if (err instanceof EntitlementError) {
      res.status(402).json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof IngestionError) {
      res.status(err.httpStatus).json({ error: err.message, code: err.code });
      return;
    }
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(/character limit/i.test(message) ? 413 : 400).json({ error: message });
  }
});

router.get('/:tripId/import-document/:jobId', async (req, res) => {
  const user = (req as any).user as TokenPayload;
  const job = getAsyncDocumentImportJob(req.params.jobId);
  if (!job || job.userId !== user.userId || job.tripId !== req.params.tripId) {
    res.status(404).json({ error: 'Import job not found' });
    return;
  }
  res.json({
    jobId: job.id,
    tripId: job.tripId,
    status: job.status,
    error: job.error ?? null,
    result: job.result ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  });
});

router.patch('/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const role = ((req as any).user as TokenPayload).role;
  const body = req.body ?? {};
  const { description, notes, locationIds, mustSeeAttractions, startDate, endDate, startMonth, startYear, durationDays, dateMode, currency } = body;
  const hasDescription = Object.prototype.hasOwnProperty.call(body, 'description');
  const hasNotes = Object.prototype.hasOwnProperty.call(body, 'notes');
  if (!hasDescription && !hasNotes && locationIds == null && mustSeeAttractions == null && startDate == null && endDate == null && startMonth == null && startYear == null && durationDays == null && currency == null) {
    res.status(400).json({ error: 'At least one field is required' });
    return;
  }
  try {
    if (role !== 'admin' && isPastUtcDate(typeof endDate === 'string' ? endDate : null)) {
      res.status(403).json({ error: 'Non-admin users cannot update a trip to end in the past.' });
      return;
    }
    // A placeholder start (a trip created with only a month) is replaced by real dates: suggested items follow it.
    const before: any = dateMode === 'range' && typeof startDate === 'string' ? await getTripById(req.params.id).catch(() => null) : null;
    const updated = await updateTripDetails(userId, req.params.id, {
      ...(hasDescription ? { description: typeof description === 'string' ? description : null } : {}),
      ...(hasNotes ? { notes: typeof notes === 'string' ? notes : null } : {}),
      destination: null,
      locationIds: locationIds == null ? undefined : normalizeLocationIds(locationIds),
      mustSeeAttractions: mustSeeAttractions == null ? undefined : normalizeMustSeeAttractions(mustSeeAttractions),
      startDate: typeof startDate === 'string' ? startDate : null,
      endDate: typeof endDate === 'string' ? endDate : null,
      // Number(null) is 0, and no trip starts in month 0.
      startMonth: Number(startMonth) || null,
      startYear: Number(startYear) || null,
      durationDays: Number(durationDays) || null,
      dateMode: dateMode === 'month' || dateMode === 'range' ? dateMode : undefined,
      currency: typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : null,
    });
    if (before && Number(before.startMonth) > 0 && before.startDate) {
      const previous = before.startDate instanceof Date ? before.startDate.toISOString() : String(before.startDate);
      await shiftEstimatedItems(userId, req.params.id, daysBetween(previous, startDate))
        .catch((err) => logError('[trip-dates] suggested items not moved', err));
    }
    res.json(updated);
  } catch (err) {
    const message = (err as Error).message;
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

export default router;
