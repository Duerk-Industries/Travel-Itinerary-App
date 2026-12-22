// Step 1 of docs/social-feed-and-stories-plan.md — blocking and reporting, for every signed-in person.
// Admin review lives in adminRoutes.ts (/api/admin/reports).
import { Router } from 'express';
import { authenticate } from '../auth';
import { logError } from '../logger';
import { isFeatureEnabled } from '../services/entitlementService';
import { HttpRateLimitExceededError } from '../services/httpRateLimitService';
import { blockUser, listBlockedPeople, unblockUser, UserSafetyError } from '../services/userBlockService';
import { profileTargetId } from '../services/blogFollowService';
import { reportContent } from '../services/contentReportService';

const router = Router();
router.use(authenticate);

const userIdOf = (req: any): string => String(req.user?.userId ?? '');

const safetyErrorResponse = (res: any, err: any, context: string): void => {
  if (err instanceof UserSafetyError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof HttpRateLimitExceededError) {
    res.setHeader('Retry-After', String(err.retryAfterSeconds));
    res.status(429).json({ error: 'Please wait a while before trying that again.' });
    return;
  }
  logError(`[safety] ${context} failed`, err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
};

router.get('/capabilities', async (_req, res) => {
  try {
    const [blocking, reporting] = await Promise.all([isFeatureEnabled('user_blocking'), isFeatureEnabled('content_reports')]);
    res.json({ blocking, reporting });
  } catch (err) {
    safetyErrorResponse(res, err, 'capabilities');
  }
});

router.get('/blocks', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ people: await listBlockedPeople(userIdOf(req)) });
  } catch (err) {
    safetyErrorResponse(res, err, 'list blocks');
  }
});

const resolveProfile = async (viewerId: string, handle: unknown): Promise<string> => {
  const id = typeof handle === 'string' && await profileTargetId(viewerId, handle);
  if (!id) throw new UserSafetyError('Profile not found', 404);
  return id;
};

router.post('/blocks', async (req, res) => {
  try {
    const blockedUserId = req.body?.handle != null ? await resolveProfile(userIdOf(req), req.body.handle) : String(req.body?.userId ?? '').trim();
    if (!blockedUserId) {
      res.status(400).json({ error: 'userId is required' });
      return;
    }
    const { created } = await blockUser(userIdOf(req), blockedUserId);
    res.status(created ? 201 : 200).json({ blocked: true });
  } catch (err) {
    safetyErrorResponse(res, err, 'block');
  }
});

router.delete('/blocks/:userId', async (req, res) => {
  try {
    await unblockUser(userIdOf(req), String(req.params.userId ?? ''));
    res.status(204).end();
  } catch (err) {
    safetyErrorResponse(res, err, 'unblock');
  }
});

router.post('/reports', async (req, res) => {
  try {
    const profile = req.body?.targetKind === 'profile';
    const { created } = await reportContent(userIdOf(req), {
      targetKind: profile ? 'user' : req.body?.targetKind,
      targetId: profile ? await resolveProfile(userIdOf(req), req.body.targetId) : String(req.body?.targetId ?? ''),
      tripId: req.body?.tripId == null ? null : String(req.body.tripId),
      reason: req.body?.reason,
      detail: req.body?.detail == null ? null : String(req.body.detail),
    });
    // A repeat report from the same person is accepted quietly: they see the same thanks.
    res.status(created ? 201 : 200).json({ reported: true });
  } catch (err) {
    safetyErrorResponse(res, err, 'report');
  }
});

export default router;
