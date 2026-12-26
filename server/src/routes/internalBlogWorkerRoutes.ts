import { processGeocodingJob, geocodingStatus } from '../services/geocodingService';
import { Router } from 'express';
import bodyParser from 'body-parser';
import { getEnvValue } from '../env';
import { processMediaUpload } from '../services/blogMediaProcessingService';
import { logError, logInfo } from '../logger';
import { runBlogVisibilityJob, runDueBlogVisibilityChecks } from '../services/blogBackgroundWorker';
import { runStoryExpiryJob } from '../services/storyService';
import { secretsEqual } from '../utils/secretCompare';
import { continueLater, processAiDraftRun, processAiDraftRuns } from '../services/blogAiDraftWorker';

const router = Router();
router.use(bodyParser.json());

const authenticateWorker = (req: any, res: any, next: any) => {
  const configured = getEnvValue('INGESTION_WORKER_SHARED_SECRET');
  if (!configured) {
    logError('[blog][worker] rejected request because worker secret is not configured');
    res.status(503).json({ error: 'Worker secret not configured.' });
    return;
  }
  const provided = String(req.header('X-Ingestion-Worker-Secret') ?? '');
  if (!secretsEqual(provided, configured)) {
    logError('[blog][worker] rejected request due to invalid shared secret');
    res.status(403).json({ error: 'Forbidden.' });
    return;
  }
  next();
};

// A minute scheduler calls this for local midnight checks when Cloud Run suspends idle timers.
router.post('/blog-visibility-clock', authenticateWorker, async (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json({ published: await runDueBlogVisibilityChecks() }); }
  catch { res.status(503).json({ error: 'Blog visibility worker unavailable' }); }
});

// An external hourly scheduler can invoke this when Cloud Run suspends idle timers. It also removes
// expired Stories, so no second schedule is needed; /story-expiry does only that.
router.post('/blog-visibility', authenticateWorker, async (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); const storiesRemoved = await runStoryExpiryJob().catch((err) => { logError('[stories] clean-up failed', err); return null; }); res.json({ published: await runBlogVisibilityJob(), storiesRemoved }); }
  catch { res.status(503).json({ error: 'Blog visibility worker unavailable' }); }
});

router.post('/story-expiry', authenticateWorker, async (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json({ removed: await runStoryExpiryJob() }); }
  catch { res.status(503).json({ error: 'Story clean-up unavailable' }); }
});

// AI Draft. With a trip id: the run someone just started. Without one, for Cloud Scheduler: every run that
// still has work, such as one cut off by a deploy. The writing happens before the answer.
router.post('/ai-drafts', authenticateWorker, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const tripId = typeof req.body?.tripId === 'string' ? req.body.tripId : null;
    if (!tripId) { res.json({ trips: await processAiDraftRuns() }); return; }
    await processAiDraftRun(tripId);
    await continueLater(tripId);
    res.json({ trips: 1 });
  } catch (error) { logError('[blog-ai-draft] worker failed', error); res.status(503).json({ error: 'AI Draft worker unavailable' }); }
});

router.get('/geocoding', authenticateWorker, async (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json(await geocodingStatus()); }
  catch { res.status(503).json({ error: 'Geocoding status unavailable' }); }
});

router.post('/geocoding', authenticateWorker, async (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json(await processGeocodingJob()); }
  catch { res.status(503).json({ error: 'Geocoding worker unavailable' }); }
});

router.post('/process-media/:userId/:assetId', authenticateWorker, async (req, res) => {
  const { userId, assetId } = req.params;
  try {
    logInfo(`[blog][worker] accepted processing for userId=${userId} assetId=${assetId}`);
    res.status(202).json({ accepted: true });

    // Asynchronous processing
    setImmediate(() => {
      void processMediaUpload(userId, assetId).catch((err) => {
        logError(`[blog][worker] background processing failed for assetId=${assetId}`, err);
      });
    });
  } catch (err) {
    logError('[blog][worker] failed to enqueue processing', err);
    res.status(500).json({ error: 'Failed to enqueue processing' });
  }
});

export default router;
