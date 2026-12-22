import { resolveActorMembership } from '../services/blogEngagementService';
import { readBlogMaps } from '../services/blogMapService';
import { listBlogDayDates } from '../blog/firebaseBlogDayData';
import { queryBlog } from '../db.postgres';
import { Router } from 'express';
import { authenticate } from '../auth';
import { isFeatureEnabled } from '../services/entitlementService';
import { reserveApiUsageOrThrow, ApiLimitExceededError } from '../apis/usageLimiter';
import { getDayFacts, previewSharedMapPoints } from '../services/blogDayFactsService';
import { BlogEngagementUnauthorizedError } from '../services/blogEngagementService';
import { BlogTargetNotFoundError } from '../services/blogEngagementErrors';
import { getOrQueueBlogRecap } from '../services/blogRecapService';
import { ensureUserInTrip, getCurrentDbProvider } from '../db';
import { blogEngagementRepository } from '../blog/engagementRepository';
import { blogMediaRepository } from '../blog/repository';
import { logError } from '../logger';
import { getApiCacheSetting } from '../config/apiLimits';
import { listBlogPlaces, ratePlace } from '../services/blogPlacesService';
import { engagementAudiences } from '../blog/viewerAccess';
import { itemRatingDto } from './itemRatingDto';

// Phase 5 of docs/trip-blog-social-implementation-plan.md (C1, C2, C3, C5) — architecture §5.2.
// A request entirely separate from GET /:tripId/blog: facts draw on five more table reads
// (flights/lodgings/tours/car_rentals/blog_media_assets) that aren't needed for first paint, so
// the day card renders headline/entries/gallery immediately and the fact strip/timeline fill in
// once this resolves, same rationale as the engagement block being its own fetch (Phase 3/4).
//
// Only /days/:dayDate/facts is built here — /recap (C7) and /places (C6) are later phases' work;
// this file gains those routes when those phases land, per §5.2's own table.

const router = Router();
router.use(authenticate);

const userIdOf = (req: any): string => String(req.user?.userId ?? '');

router.get('/:tripId/blog/days/:dayDate/facts', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_social_layer')) || !(await isFeatureEnabled('trip_blog_day_facts'))) {
      res.status(404).json({ error: 'Day facts are not enabled' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(req.params.dayDate))) {
      res.status(400).json({ error: 'dayDate must be YYYY-MM-DD' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DAY_FACTS_READ', requireConfiguredLimit: true });
    const result = await getDayFacts(req.params.tripId, userIdOf(req), req.params.dayDate);
    res.json(result);
  } catch (err) {
    if (err instanceof BlogEngagementUnauthorizedError) {
      res.status(403).json({ error: err.message });
      return;
    }
    if (err instanceof BlogTargetNotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof ApiLimitExceededError) {
      res.status(429).json({ error: 'Trip blog facts are at capacity right now — please try again shortly' });
      return;
    }
    logError('[blog-insight] request failed', err);
    res.status(500).json({ error: 'Unable to load day facts' });
  }
});

router.get('/:tripId/blog/map-sharing-preview', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) {
      res.status(404).json({ error: 'Trip blog is not enabled' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DAY_FACTS_READ', requireConfiguredLimit: true });
    const days = await previewSharedMapPoints(req.params.tripId, userIdOf(req));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ days });
  } catch (err) {
    if (err instanceof BlogEngagementUnauthorizedError) { res.status(403).json({ error: err.message }); return; }
    if (err instanceof ApiLimitExceededError) { res.status(429).json({ error: 'Previews are at capacity right now — please try again shortly' }); return; }
    logError('[blog-insight] map preview failed', err);
    res.status(500).json({ error: 'Unable to build the preview' });
  }
});

router.get('/:tripId/blog/maps', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!(await isFeatureEnabled('trip_blog'))) return res.status(404).json({ error: 'Trip blog is not enabled' });
    await resolveActorMembership(req.params.tripId, userIdOf(req));
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DAY_FACTS_READ', requireConfiguredLimit: true });
    const dates = getCurrentDbProvider() === 'firebase' ? await listBlogDayDates(req.params.tripId)
      : (await queryBlog<{ local_date: string }>('SELECT local_date FROM blog_days WHERE trip_id=$1 ORDER BY local_date LIMIT 60', [req.params.tripId])).rows.map(r => new Date(r.local_date).toISOString().slice(0, 10));
    return res.json({ days: await readBlogMaps(req.params.tripId, dates, userIdOf(req), req.query.shared === '1') });
  } catch (error) {
    if (error instanceof BlogEngagementUnauthorizedError) return res.status(403).json({ error: error.message });
    if (error instanceof ApiLimitExceededError) return res.status(429).json({ error: 'Maps are at capacity' });
    return res.status(503).json({ error: 'Maps are unavailable' });
  }
});

router.get('/:tripId/blog/recap', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_recap'))) {
      res.status(404).json({ error: 'Trip recap is not enabled' });
      return;
    }
    const result = await getOrQueueBlogRecap(req.params.tripId, userIdOf(req));
    if (result.status === 'pending') {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(202).json({ state: 'pending', retryAfterSeconds: result.retryAfterSeconds });
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ state: 'ready', recap: result.payload });
  } catch (err) {
    if (err instanceof ApiLimitExceededError) {
      res.status(429).json({ error: 'Trip recap generation is at capacity right now' });
      return;
    }
    const message = String((err as any)?.message ?? '');
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: 'Not authorized' });
      return;
    }
    if (/not found/i.test(message)) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    logError('[blog-recap] request failed', err);
    res.status(500).json({ error: 'Unable to load trip recap' });
  }
});

router.get('/:tripId/blog/places', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_places'))) {
      res.status(404).json({ error: 'Trip places are not enabled' });
      return;
    }
    const limit = Math.min(200, Math.max(1, Number(getApiCacheSetting('tripBlog', 'placesPageSize') ?? 100)));
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_PLACES_READ', requireConfiguredLimit: true });
    const firebaseReadUnits = Math.min(5000, Math.max(100, Number(getApiCacheSetting('tripBlog', 'placesReadUnitsFirebase') ?? 2000)));
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: getCurrentDbProvider() === 'firebase' ? firebaseReadUnits : 5, requireConfiguredLimit: true });
    const places = await listBlogPlaces(req.params.tripId, userIdOf(req), limit);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ places, truncated: places.length >= limit });
  } catch (err) {
    if (err instanceof ApiLimitExceededError) {
      res.status(429).json({ error: 'Trip places are at capacity right now' });
      return;
    }
    const message = String((err as Error)?.message ?? '');
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: 'Not authorized' });
      return;
    }
    logError('[blog-places] request failed', err);
    res.status(500).json({ error: 'Unable to load trip places' });
  }
});

// The stars half of "Rate this place" (the written note is an ordinary blog entry, posted by the
// client through POST /blog/items so it passes through that route's limits and audience rules).
router.post('/:tripId/blog/places/rating', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_places'))) {
      res.status(404).json({ error: 'Trip places are not enabled' });
      return;
    }
    const place = String(req.body?.place ?? '').trim();
    const rating = itemRatingDto.safeParse(req.body);
    if (!place || place.length > 300 || !rating.success) {
      res.status(400).json({ error: 'A place and a rating of 1 to 5 stars are required' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_AUTHORING_WRITE', requireConfiguredLimit: true });
    res.json(await ratePlace(req.params.tripId, userIdOf(req), place, rating.data));
  } catch (err) {
    if (err instanceof ApiLimitExceededError) {
      res.status(429).json({ error: 'Rating requests are at capacity right now' });
      return;
    }
    const message = String((err as Error)?.message ?? '');
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: 'Not authorized' });
      return;
    }
    if (/required/i.test(message)) {
      res.status(400).json({ error: message });
      return;
    }
    logError('[blog-places] rating failed', err);
    res.status(500).json({ error: 'Unable to rate this place' });
  }
});

router.get('/:tripId/blog/days/:dayDate/cover-proposal', async (req, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog_social_layer')) || !(await isFeatureEnabled('trip_blog_reactions'))) {
      res.status(404).json({ error: 'Photo-of-the-day proposals are not enabled' });
      return;
    }
    if (!(await ensureUserInTrip(req.params.tripId, userIdOf(req)))) {
      res.status(403).json({ error: 'Not authorized to edit this trip' });
      return;
    }
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_COVER_PROPOSAL_READ', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: 3, requireConfiguredLimit: true });
    const media = (await blogMediaRepository().listMedia(userIdOf(req), req.params.tripId))
      .filter((asset) => asset.dayDate === req.params.dayDate && asset.mediaKind === 'photo' && asset.state === 'ready');
    if (!media.length) {
      res.json({ proposal: null });
      return;
    }
    const targets = media.map((asset) => ({ targetKind: 'asset' as const, targetId: asset.id }));
    const summaries = await blogEngagementRepository().getEngagementSummaries(userIdOf(req), targets, engagementAudiences('traveler', null));
    const winner = [...media].sort((a, b) => {
      const delta = Number(summaries[`asset:${b.id}`]?.reactionTotal ?? 0) - Number(summaries[`asset:${a.id}`]?.reactionTotal ?? 0);
      return delta || a.id.localeCompare(b.id);
    })[0];
    const reactionTotal = Number(summaries[`asset:${winner.id}`]?.reactionTotal ?? 0);
    res.json({ proposal: reactionTotal > 0 ? { assetId: winner.id, reactionTotal } : null });
  } catch (err) {
    if (err instanceof ApiLimitExceededError) {
      res.status(429).json({ error: 'Cover proposals are at capacity right now' });
      return;
    }
    const message = String((err as any)?.message ?? '');
    if (/not authorized/i.test(message)) {
      res.status(403).json({ error: 'Not authorized' });
      return;
    }
    logError('[blog-cover-proposal] request failed', err);
    res.status(500).json({ error: 'Unable to propose a day cover' });
  }
});

export default router;
