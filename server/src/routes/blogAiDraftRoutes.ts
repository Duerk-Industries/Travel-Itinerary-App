import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth';
import { ApiLimitExceededError, reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { AiDraftConflictError } from '../blog/aiDraftStore';
import { logError } from '../logger';
import { AudienceListError, resolveRequestedAudience } from '../services/audienceListService';
import {
  AiDraftError, deleteAiDraft, editAiDraft, getAiDraftConsent, getAiDraftOverview, getAiDraftRun, isAiDraftEnabled, postAiDraft, presentRun, requestAiDraftDay,
  setAiDraftConsent, startAiDraftRun, stopAiDraftRun,
} from '../services/blogAiDraftService';
import { kickAiDraftRun, reviveAiDraftRun } from '../services/blogAiDraftWorker';
import { UserSafetyError } from '../services/userBlockService';
import { isFeatureEnabled } from '../services/entitlementService';

// AI Draft (docs/implementation_plans/ai-draft-trip-blog-plan.md, section 8). Everything here is for
// travelers on the trip only; followers and the public have no route to a draft.

const userIdOf = (req: Request): string => String((req as any).user?.userId ?? '');

const handle = (kind: 'READ' | 'WRITE', work: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_API', caller: `BLOG_AI_DRAFT_${kind}`, requireConfiguredLimit: true });
    await reserveApiUsageOrThrow({ provider: 'TRIP_BLOG_SOCIAL_STORAGE', caller: kind === 'READ' ? 'DATABASE_READ_UNIT' : 'DATABASE_WRITE_UNIT', units: 2, requireConfiguredLimit: true });
    await work(req, res);
  } catch (error) {
    if (error instanceof AiDraftError) res.status(error.status).json({ error: error.message, code: error.code });
    else if (error instanceof z.ZodError) res.status(400).json({ error: 'That request was not understood', code: 'BAD_REQUEST' });
    else if (error instanceof AiDraftConflictError) res.status(409).json({ error: error.message, code: 'VERSION_CONFLICT' });
    else if (error instanceof AudienceListError || error instanceof UserSafetyError) res.status(error.status).json({ error: error.message });
    else if (error instanceof ApiLimitExceededError) res.status(429).json({ error: 'AI Draft is busy. Please try again later.', code: 'BUSY' });
    else { logError('[blog-ai-draft] request failed', error); res.status(500).json({ error: 'AI Draft is not available right now' }); }
  }
};

const version = z.number().int().min(1);
const router = Router();
router.use(authenticate);
const base = '/:tripId/blog/ai-drafts';
/** Trip ids are UUIDs. Anything else gets the same answer as a trip this person isn't on. */
router.param('tripId', (_req, res, next, value) => {
  if (z.string().uuid().safeParse(value).success) next(); else res.status(403).json({ error: 'Not authorized on this trip', code: 'TRIP_FORBIDDEN' });
});

router.get(base, handle('READ', async (req, res) => { res.json(await getAiDraftOverview(userIdOf(req), req.params.tripId)); }));

router.post(`${base}/runs`, handle('WRITE', async (req, res) => {
  if (await isFeatureEnabled('trip_blog_day_editor')) { res.status(409).json({ error: 'Use Day Starter in the day editor.' }); return; }
  const { run, nothingToDraft } = await startAiDraftRun(userIdOf(req), req.params.tripId);
  if (run) await kickAiDraftRun(req.params.tripId);
  res.status(run ? 202 : 200).json({ run: presentRun(run), nothingToDraft });
}));

router.get(`${base}/runs/:runId`, handle('READ', async (req, res) => {
  const run = await getAiDraftRun(userIdOf(req), req.params.tripId, req.params.runId);
  await reviveAiDraftRun(run);
  res.json({ run: presentRun(run) });
}));

router.post(`${base}/runs/:runId/stop`, handle('WRITE', async (req, res) => {
  res.json({ run: presentRun(await stopAiDraftRun(userIdOf(req), req.params.tripId, req.params.runId)) });
}));

router.post(`${base}/:date`, handle('WRITE', async (req, res) => {
  if (await isFeatureEnabled('trip_blog_day_editor')) { res.status(409).json({ error: 'Use Day Starter in the day editor.' }); return; }
  const body = z.object({ version: version.nullish() }).parse(req.body ?? {});
  const run = await requestAiDraftDay(userIdOf(req), req.params.tripId, req.params.date, body.version ?? null);
  await kickAiDraftRun(req.params.tripId);
  res.status(202).json({ run: presentRun(run) });
}));

router.patch(`${base}/:date`, handle('WRITE', async (req, res) => {
  const body = z.object({ version, headline: z.string().optional(), body: z.string().optional() }).parse(req.body);
  res.json({ draft: await editAiDraft(userIdOf(req), req.params.tripId, req.params.date, body) });
}));

router.post(`${base}/:date/post`, handle('WRITE', async (req, res) => {
  const body = z.object({ version, audience: z.enum(['travelers', 'followers', 'public']).optional(), audienceListIds: z.array(z.string()).optional(), acceptChangedPhotos: z.boolean().optional() }).parse(req.body);
  const userId = userIdOf(req);
  // Without a choice, only the travelers see it.
  const chosen = await resolveRequestedAudience(userId, { audience: body.audience ?? 'travelers', audienceListIds: body.audienceListIds });
  res.json(await postAiDraft(userId, req.params.tripId, req.params.date, { version: body.version, audience: chosen.audience, audienceListIds: chosen.audienceListIds ?? [], acceptChangedPhotos: body.acceptChangedPhotos === true }));
}));

router.delete(`${base}/:date`, handle('WRITE', async (req, res) => {
  const body = z.object({ version: version.optional() }).parse(req.body ?? {});
  await deleteAiDraft(userIdOf(req), req.params.tripId, req.params.date, body.version);
  res.status(204).end();
}));

/** Mounted under /api/account. */
export const accountAiDraftRouter = Router();
accountAiDraftRouter.use(authenticate);
accountAiDraftRouter.get('/blog-ai-draft', handle('READ', async (req, res) => {
  const available = await isAiDraftEnabled(userIdOf(req));
  res.json({ available, consent: await getAiDraftConsent(userIdOf(req)) });
}));
accountAiDraftRouter.put('/blog-ai-draft', handle('WRITE', async (req, res) => {
  const choice = z.object({ allowed: z.boolean(), noticeVersion: z.number().int().optional(), useSavedLocations: z.boolean().optional(), keepLocations: z.boolean().optional(), lookupPlaces: z.boolean().optional() }).parse(req.body);
  // Withdrawing always works, even while the feature is switched off.
  if (choice.allowed && !(await isAiDraftEnabled(userIdOf(req)))) throw new AiDraftError('AI Draft is not available', 404, 'NOT_ENABLED');
  res.json({ consent: await setAiDraftConsent(userIdOf(req), choice) });
}));

export default router;
