// Step 6 of docs/social-feed-and-stories-plan.md: places saved from trip blogs. Behind the fail-closed
// flag save_to_trip. Everything here is about the caller's own list and trips.
//
//   GET    /api/account/saved-places?cursor=     my saved places, newest first
//   POST   /api/account/saved-places             save for later { itemId }
//   POST   /api/account/saved-places/to-trip     add to a trip { tripId, itemId } or { tripId, savedPlaceId }
//   DELETE /api/account/saved-places/:id         remove
import { Router } from 'express';
import { ApiLimitExceededError } from '../apis/usageLimiter';
import { authenticate } from '../auth';
import { logError } from '../logger';
import { HttpRateLimitExceededError } from '../services/httpRateLimitService';
import { addPlaceToTrip, copyRecapPlaces, listMySavedPlaces, removeMySavedPlace, savePlaceForLater, SavedPlaceError } from '../services/savedPlaceService';

const userIdOf = (req: any): string => String(req.user?.userId ?? '');
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

const handle = (context: string, run: (req: any, res: any) => Promise<void>) => async (req: any, res: any): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await run(req, res);
  } catch (err) {
    if (err instanceof SavedPlaceError) {
      res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    } else if (err instanceof HttpRateLimitExceededError || err instanceof ApiLimitExceededError) {
      if (err instanceof HttpRateLimitExceededError) res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: 'You have saved a lot of places. Please try again later.' });
    } else {
      logError(`[saved-places] ${context} failed`, err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  }
};

export const accountSavedPlaceRouter = Router();
accountSavedPlaceRouter.use('/saved-places', authenticate);

accountSavedPlaceRouter.get('/saved-places', handle('list', async (req, res) => {
  res.json(await listMySavedPlaces(userIdOf(req), text(req.query.cursor) ?? null));
}));
accountSavedPlaceRouter.post('/saved-places', handle('save', async (req, res) => {
  const result = await savePlaceForLater(userIdOf(req), text(req.body?.itemId) ?? '');
  res.status(result.alreadySaved ? 200 : 201).json(result);
}));
accountSavedPlaceRouter.post('/saved-places/to-trip', handle('add to trip', async (req, res) => {
  const result = await addPlaceToTrip(userIdOf(req), { tripId: text(req.body?.tripId) ?? '', itemId: text(req.body?.itemId), savedPlaceId: text(req.body?.savedPlaceId) });
  res.status(result.alreadyThere ? 200 : 201).json(result);
}));
accountSavedPlaceRouter.post('/saved-places/copy-recap', handle('copy recap places', async (req,res) => {
  res.json(await copyRecapPlaces(userIdOf(req),text(req.body?.tripId) ?? '',text(req.body?.recapItemId) ?? ''));
}));
accountSavedPlaceRouter.delete('/saved-places/:id', handle('remove', async (req, res) => {
  await removeMySavedPlace(userIdOf(req), String(req.params.id));
  res.status(204).end();
}));
