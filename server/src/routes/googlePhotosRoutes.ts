import { Router } from 'express';
import { ApiLimitExceededError, reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { authenticate } from '../auth';
import { getBackendUrl } from '../env';
import { EntitlementError } from '../errors';
import { logError } from '../logger';
import { resolveAndValidateRedirectUri } from '../redirects';
import { assertCanUseFeature } from '../services/entitlementService';
import { checkGooglePhotos, closeGooglePhotos, fetchGooglePhoto, GooglePhotosError, googlePhotosConsentUrl, isGooglePhotosAvailable, readGooglePhotosState, startGooglePhotos } from '../services/googlePhotosService';
import { HttpRateLimitExceededError } from '../services/httpRateLimitService';

const router = Router();
const userIdOf = (req: any) => String(req.user?.userId ?? '');

/**
 * Google returns here in a browser that carries no WanderBunnies sign-in, so nothing is stored and nobody is trusted yet.
 * The one-time code goes back to the app, which finishes as the signed-in person. It travels in the URL fragment, which is
 * never sent to a server or written to an access log.
 */
router.get('/callback', (req, res) => {
  const code = String(req.query.code ?? ''), state = String(req.query.state ?? '');
  const started = readGooglePhotosState(state);
  const url = new URL(started?.redirectUri ?? '/app', getBackendUrl(`${req.protocol}://${req.get('host')}`)!);
  url.hash = new URLSearchParams(code && started ? { google_photos_code: code, google_photos_state: state } : { google_photos_error: 'not_connected' }).toString();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.redirect(url.toString());
});

router.use(authenticate);
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });

const failed = (res: any, err: unknown): void => {
  if (err instanceof GooglePhotosError) res.status(err.status).json({ error: err.message, code: err.code });
  else if (err instanceof EntitlementError) res.status(402).json({ error: err.message, code: err.code });
  else if (err instanceof HttpRateLimitExceededError || err instanceof ApiLimitExceededError) res.status(429).json({ error: 'Google Photos is busy right now. Please try again later.' });
  else { logError('[google-photos] request failed', err); res.status(500).json({ error: 'Unable to use Google Photos right now' }); }
};

/** Lets a screen decide whether to offer Google Photos. */
router.get('/', async (_req, res) => {
  try { res.json({ available: await isGooglePhotosAvailable() }); } catch (err) { failed(res, err); }
});

router.use(async (req: any, res, next) => {
  try {
    if (!(await isGooglePhotosAvailable())) { res.status(404).json({ error: 'Google Photos is not available' }); return; }
    await assertCanUseFeature(userIdOf(req), 'trip_blog', req.user.role);
    next();
  } catch (err) { failed(res, err); }
});

router.post('/connect', async (req, res) => {
  const { redirectUri, error } = resolveAndValidateRedirectUri(typeof req.body?.redirectUri === 'string' ? req.body.redirectUri : undefined, getBackendUrl(`${req.protocol}://${req.get('host')}`)!);
  if (!redirectUri) { res.status(400).json({ error: error ?? 'redirectUri is required' }); return; }
  res.json({ authUrl: googlePhotosConsentUrl(req, userIdOf(req), redirectUri) });
});

router.post('/start', async (req, res) => {
  try { res.status(201).json(await startGooglePhotos(req, userIdOf(req), String(req.body?.code ?? ''), String(req.body?.state ?? ''))); } catch (err) { failed(res, err); }
});

router.post('/check', async (req, res) => {
  try { res.json(await checkGooglePhotos(userIdOf(req), req.body?.session)); } catch (err) { failed(res, err); }
});

router.post('/photo', async (req, res) => {
  try {
    const photo = await fetchGooglePhoto(userIdOf(req), req.body?.session, req.body?.photo);
    res.setHeader('X-Photo-Metadata', encodeURIComponent(JSON.stringify({ name: photo.name, ...photo.metadata })));
    res.append('Access-Control-Expose-Headers', 'X-Photo-Metadata');
    res.type(photo.mimeType).send(photo.bytes);
  } catch (err) { failed(res, err); }
});

router.post('/close', async (req, res) => {
  // Google removes it by itself later, so a problem here is not the person's concern.
  await closeGooglePhotos(userIdOf(req), req.body?.session).catch(() => undefined);
  res.status(204).end();
});

export default router;
