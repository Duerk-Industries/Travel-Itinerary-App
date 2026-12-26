import { Router } from 'express';
import { authenticate } from '../auth';
import { ensureUserInTrip, loadBlogVisibilityContext } from '../db';
import { isFeatureEnabled } from '../services/entitlementService';
import { blogMediaRepository, blogRepository } from '../blog/repository';
import type { BlogPublicationStatus, BlogVisibilityResult } from '../blog/visibilityTypes';
import { BlogVisibilityError, changeBlogPrivacy, evaluateBlogVisibility, releaseBlogEarly, synchronizeBlogVisibility } from '../services/blogVisibilityService';
import { ensureBlogPublicNotice } from '../services/blogVisibilityNoticeService';
import { loadPublicBlogDocument } from './publicBlogRoutes';
import { ApiLimitExceededError, reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { logError } from '../logger';

const router = Router();
const visibilityResponse = ({ optedOutTravelers, ...result }: BlogVisibilityResult) => ({
  ...result, optedOut: optedOutTravelers.length > 0,
});
const errorResponse = (res: import('express').Response, error: unknown) => {
  if (error instanceof BlogVisibilityError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  if (error instanceof ApiLimitExceededError) {
    res.status(429).json({ error: error.message });
    return;
  }
  logError('[blog-publication] request failed', error);
  res.status(500).json({ error: 'Unable to update trip blog publication settings' });
};

// Kept for callers of the old worker helper; opening the private blog no longer calls it.
export const autoPublishBlogIfEligible = async (tripId: string, actorUserId: string, _options: { force?: boolean } = {}): Promise<boolean> => {
  if (!(await ensureUserInTrip(tripId, actorUserId))) return false;
  return synchronizeBlogVisibility(tripId);
};
export const revokePublicBlog = async (tripId: string, userId: string): Promise<boolean> => {
  await changeBlogPrivacy(tripId, userId, { optOut: true });
  return true;
};

router.use('/:tripId/blog/publication', authenticate, async (req: any, res, next) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!(await isFeatureEnabled('trip_blog_public_sharing'))) return void res.status(404).json({ error: 'Public sharing is not enabled' });
    if (!(await ensureUserInTrip(req.params.tripId, String(req.user.userId)))) return void res.status(403).json({ error: 'Not authorized' });
    next();
  } catch (error) { errorResponse(res, error); }
});

router.get('/:tripId/blog/publication/readiness', async (req: any, res) => {
  try {
    const tripId = String(req.params.tripId), userId = String(req.user.userId);
    const context = await loadBlogVisibilityContext(tripId);
    const result = await evaluateBlogVisibility(tripId, new Date(), context ?? undefined);
    const self = context?.members.find(m => m.userId === userId);
    let issues: Array<{ assetId: string; dayDate: string }> = [];
    if (await isFeatureEnabled('trip_blog_alt_text')) {
      // Optional accessibility advice never prevents publication, even when its lookup fails.
      try {
        await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_PUBLICATION_READINESS_READ', requireConfiguredLimit: true });
        await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', requireConfiguredLimit: true });
        issues = await blogMediaRepository().listPublicationAccessibilityIssues(userId, tripId);
      } catch { /* optional reminder; never a publication gate */ }
    }
    res.json({ ...visibilityResponse(result), state: result.isPublic ? 'public' : 'private',
      selfOptedOut: self?.optOut === true, selfPrivateDefault: self?.publicByDefault === false, selfOptedIn: self?.optIn === true,
      selfMissingBirthDate: !self?.dateOfBirth, goLiveDate: result.startDate,
      privateDefaultCount: context?.members.filter(m => !m.publicByDefault && !m.optIn).length ?? 0,
      altTextIssues: issues.slice(0, 50), altTextIssueCount: issues.length,
      reminders: issues.length ? ['PHOTO_ALT_TEXT_MISSING'] : [], ready: !result.reasons.some(r => !['TRIP_NOT_STARTED', 'START_DATE_NOT_SET'].includes(r)) });
  } catch (error) { errorResponse(res, error); }
});

router.get('/:tripId/blog/publication/status', async (req: any, res) => {
  try {
    const tripId = String(req.params.tripId);
    const result = await evaluateBlogVisibility(tripId);
    const ownOptOut = result.optedOutTravelers.some(({ userId }) => userId === String(req.user.userId));
    let publicPath = result.isPublic ? await blogRepository().getPublicPath(tripId) : null;
    if (result.isPublic && !publicPath) {
      await synchronizeBlogVisibility(tripId);
      publicPath = await blogRepository().getPublicPath(tripId);
    }
    const state: BlogPublicationStatus['state'] = result.isPublic ? 'public'
      : result.underAge || result.missingBirthDate ? 'age_blocked'
      : ownOptOut ? 'own_opt_out'
      : result.optedOutTravelers.length ? 'traveler_opt_out'
      : result.startDate ? 'scheduled' : 'no_start_date';
    const actions: BlogPublicationStatus['actions'] = result.isPublic && publicPath ? ['view', 'copy_link'] : ['preview'];
    if (state === 'public') actions.push('make_private');
    if (state === 'scheduled' || state === 'no_start_date') actions.push('make_public_now', 'make_private');
    if (ownOptOut) actions.push('allow_public');
    const status: BlogPublicationStatus = { state, isPublic: result.isPublic, date: result.goesPublicOn, publicPath, actions };
    res.json(status);
  } catch (error) { errorResponse(res, error); }
});

// Opening the blog calls this. A traveler who joined after the blog went public gets the "now public" notice once.
router.post('/:tripId/blog/publication/notice', async (req: any, res) => {
  try { res.json({ sent: await ensureBlogPublicNotice(req.params.tripId, String(req.user.userId)) }); }
  catch (error) { errorResponse(res, error); }
});

router.patch('/:tripId/blog/publication/privacy', async (req: any, res) => {
  try {
    const body = req.body ?? {};
    if (Object.keys(body).some(k => !['optOut', 'optIn'].includes(k)) || !Object.keys(body).length || Object.values(body).some(v => typeof v !== 'boolean')) {
      return void res.status(400).json({ error: 'Send optOut and/or optIn booleans for your own account only.' });
    }
    res.json(visibilityResponse(await changeBlogPrivacy(req.params.tripId, String(req.user.userId), body)));
  } catch (error) { errorResponse(res, error); }
});

// The former request endpoint now performs early release without creating a consent request.
router.post('/:tripId/blog/publication/request', async (req: any, res) => {
  try { const result = await releaseBlogEarly(req.params.tripId, String(req.user.userId)); res.status(201).json({ ...visibilityResponse(result), state: result.isPublic ? 'public' : 'private', pendingCount: 0 }); }
  catch (error) { errorResponse(res, error); }
});
router.post('/:tripId/blog/publication/:epoch/consent', (_req, res) => { res.status(410).json({ error: 'Publication consent requests have been retired. Use your trip privacy settings.' }); });
router.post('/:tripId/blog/publication/revoke', async (req: any, res) => {
  try { await changeBlogPrivacy(req.params.tripId, String(req.user.userId), { optOut: true }); res.status(204).end(); }
  catch (error) { errorResponse(res, error); }
});

router.get('/:tripId/blog/preview', authenticate, async (req: any, res) => {
  try {
    if (!(await isFeatureEnabled('trip_blog'))) return void res.status(404).json({ error: 'Trip blog is not enabled' });
    if (!(await ensureUserInTrip(req.params.tripId, String(req.user.userId)))) return void res.status(403).json({ error: 'Not authorized' });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: 'BLOG_DOCUMENT_READ', requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: 'DATABASE_READ_UNIT', units: 8, requireConfiguredLimit: true });
    const document = await loadPublicBlogDocument(String(req.params.tripId));
    if (!document) return void res.status(404).json({ error: 'Trip blog not found' });
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Robots-Tag', 'noindex'); res.json(document);
  } catch (error) { errorResponse(res, error); }
});
export default router;
