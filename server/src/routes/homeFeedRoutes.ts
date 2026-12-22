// Step 5 of docs/social-feed-and-stories-plan.md: the Home feed. Behind the fail-closed flag home_feed.
//
//   GET /api/feed?cursor=&refresh=1   → { days, nextCursor }
//
// `refresh=1` skips the short first-page cache, for pull-to-refresh and after reacting.
import { Router } from 'express';
import { ApiLimitExceededError } from '../apis/usageLimiter';
import { authenticate } from '../auth';
import { logError } from '../logger';
import { UserSafetyError } from '../services/userBlockService';
import { actOnContribution, getContributions, getHomeFeed, HomeFeedError } from '../services/homeFeedService';
import { HttpRateLimitExceededError } from '../services/httpRateLimitService';

const router = Router();
router.use(authenticate);

const handle = (action: 'page'|'contributions'|'report'|'block') => async (req: any, res: import('express').Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const userId = String(req.user.userId);
    if (action === 'contributions') { res.json(await getContributions(userId,req.query.ref)); return; }
    if (action !== 'page') { res.json(await actOnContribution(userId,req.body?.ref,action,req.body?.reason,req.body?.detail)); return; }
    res.json(await getHomeFeed(String(req.user?.userId ?? ''), {
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : null,
      refresh: req.query.refresh === '1',
    }));
  } catch (err) {
    if (err instanceof UserSafetyError) { res.status(err.status).json({error:err.message}); return; }
    if (err instanceof HomeFeedError) {
      res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    } else if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: 'Please wait a moment before refreshing again.' });
    } else if (err instanceof ApiLimitExceededError) {
      res.status(429).json({ error: 'The feed is busy right now. Please try again shortly.' });
    } else {
      logError('[home-feed] could not load the feed', err);
      res.status(500).json({ error: 'Unable to load your feed. Please try again.' });
    }
  }
};
router.get('/',handle('page'));
router.get('/contributions',handle('contributions'));
router.post('/report',handle('report'));
router.post('/block',handle('block'));

export default router;
