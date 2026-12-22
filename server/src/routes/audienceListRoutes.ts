// Step 4 of docs/social-feed-and-stories-plan.md: a person's audience lists. Behind the fail-closed
// flag blog_audience_lists. Everything here is about the caller's own lists.
//
//   GET    /api/account/audience-lists                       lists, and the people who can be on them
//   GET    /api/account/audience-lists?names=1               lists only (for the audience picker)
//   POST   /api/account/audience-lists                       create { name }
//   PATCH  /api/account/audience-lists/:listId               rename { name }
//   DELETE /api/account/audience-lists/:listId               delete → { postsNowTravelersOnly }
//   PUT    /api/account/audience-lists/:listId/people/:userId   add a Trip Follower
//   DELETE /api/account/audience-lists/:listId/people/:userId   remove
import { Router } from 'express';
import { authenticate } from '../auth';
import { logError } from '../logger';
import {
  addPersonToMyAudienceList,
  AudienceListError,
  createMyAudienceList,
  deleteMyAudienceList,
  getAudienceListSettings,
  listMyAudienceLists,
  removePersonFromMyAudienceList,
  renameMyAudienceList,
} from '../services/audienceListService';
import { HttpRateLimitExceededError } from '../services/httpRateLimitService';

const userIdOf = (req: any): string => String(req.user?.userId ?? '');

const handle = (context: string, run: (req: any, res: any) => Promise<void>) => async (req: any, res: any): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await run(req, res);
  } catch (err) {
    if (err instanceof AudienceListError) {
      res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    } else if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: 'Please wait a while before trying that again.' });
    } else {
      logError(`[audience-lists] ${context} failed`, err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  }
};

export const accountAudienceListRouter = Router();
accountAudienceListRouter.use('/audience-lists', authenticate);

accountAudienceListRouter.get('/audience-lists', handle('load', async (req, res) => {
  res.json(req.query.names === '1' ? { lists: await listMyAudienceLists(userIdOf(req)) } : await getAudienceListSettings(userIdOf(req)));
}));
accountAudienceListRouter.post('/audience-lists', handle('create', async (req, res) => {
  res.status(201).json(await createMyAudienceList(userIdOf(req), req.body?.name));
}));
accountAudienceListRouter.patch('/audience-lists/:listId', handle('rename', async (req, res) => {
  await renameMyAudienceList(userIdOf(req), req.params.listId, req.body?.name);
  res.status(204).end();
}));
accountAudienceListRouter.delete('/audience-lists/:listId', handle('delete', async (req, res) => {
  res.json(await deleteMyAudienceList(userIdOf(req), req.params.listId));
}));
accountAudienceListRouter.put('/audience-lists/:listId/people/:userId', handle('add person', async (req, res) => {
  await addPersonToMyAudienceList(userIdOf(req), req.params.listId, String(req.params.userId));
  res.status(204).end();
}));
accountAudienceListRouter.delete('/audience-lists/:listId/people/:userId', handle('remove person', async (req, res) => {
  await removePersonFromMyAudienceList(userIdOf(req), req.params.listId, String(req.params.userId));
  res.status(204).end();
}));
