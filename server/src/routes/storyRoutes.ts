// Step 7 of docs/social-feed-and-stories-plan.md: photo Stories. Behind the fail-closed flag trip_stories.
//
//   GET    /api/stories               → { mine, people }, live Stories this person may see
//   POST   /api/stories               a draft { tripId, localDate, caption, audience, audienceListIds, photos } → { id, uploads }
//   POST   /api/stories/:id/publish   once the photos are uploaded
//   POST   /api/stories/:id/keep      "Add to the day"
//   DELETE /api/stories/:id           take down my own
//   PUT    /api/stories/:id/reaction  { emoji } or { emoji: null } to remove
//   POST   /api/stories/:id/block     block its author
//
// Reporting uses /api/safety/reports with targetKind 'story'. The clean-up job is in internalBlogWorkerRoutes.ts.
import { Router } from 'express';
import { ApiLimitExceededError } from '../apis/usageLimiter';
import { authenticate } from '../auth';
import { logError } from '../logger';
import { AudienceListError } from '../services/audienceListService';
import { HttpRateLimitExceededError } from '../services/httpRateLimitService';
import { blockStoryAuthor, createStory, deleteStory, getStories, keepStoryInBlog, publishStory, reactToStory, StoryError } from '../services/storyService';
import { UserSafetyError } from '../services/userBlockService';

const router = Router();
router.use(authenticate);

const handle = (context: string, run: (userId: string, req: any, res: any) => Promise<void>) => async (req: any, res: any): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await run(String(req.user?.userId ?? ''), req, res);
  } catch (err) {
    if (err instanceof StoryError || err instanceof AudienceListError) {
      res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    } else if (err instanceof UserSafetyError) {
      res.status(err.status).json({ error: err.message });
    } else if (err instanceof HttpRateLimitExceededError || err instanceof ApiLimitExceededError) {
      if (err instanceof HttpRateLimitExceededError) res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: 'Stories are busy right now. Please try again shortly.' });
    } else {
      logError(`[stories] ${context} failed`, err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  }
};

router.get('/', handle('list', async (userId, _req, res) => { res.json(await getStories(userId)); }));
router.post('/', handle('create', async (userId, req, res) => { res.status(201).json(await createStory(userId, req.body ?? {})); }));
router.post('/:id/publish', handle('publish', async (userId, req, res) => { res.json(await publishStory(userId, req.params.id)); }));
router.post('/:id/keep', handle('keep', async (userId, req, res) => { res.json(await keepStoryInBlog(userId, req.params.id)); }));
router.put('/:id/reaction', handle('react', async (userId, req, res) => { res.json(await reactToStory(userId, req.params.id, req.body?.emoji ?? null)); }));
router.post('/:id/block', handle('block', async (userId, req, res) => { await blockStoryAuthor(userId, req.params.id); res.json({ blocked: true }); }));
router.delete('/:id', handle('delete', async (userId, req, res) => { await deleteStory(userId, req.params.id); res.status(204).end(); }));

export default router;
