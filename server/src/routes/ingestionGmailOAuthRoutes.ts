import { Router } from 'express';
import { getBackendUrl } from '../env';
import { decodeGmailOAuthState } from '../ingestion/gmail/oauth';

const router = Router();

const buildRedirectUrl = (req: any, redirectUri: string | undefined): URL => {
  const fallbackBase = getBackendUrl(`${req.protocol}://${req.get('host')}`)!;
  return new URL(redirectUri ?? '/app', fallbackBase);
};

/**
 * Google returns here in a browser that carries no WanderBunnies sign-in, so this route cannot know who approved:
 * someone could have been sent another person's approval link. It stores nothing. It hands the one-time code back to
 * the app, which finishes as the signed-in person (POST /api/ingestion/gmail/complete). The code travels in the URL
 * fragment, which is never sent to a server or written to an access log.
 */
router.get('/callback', (req, res) => {
  const code = String(req.query.code ?? '').trim();
  const state = String(req.query.state ?? '').trim();
  const error = String(req.query.error ?? '').trim();
  const decoded = state ? decodeGmailOAuthState(state) : null;
  const url = buildRedirectUrl(req, decoded?.redirectUri);
  if (error || !code || !decoded?.userId) {
    url.searchParams.set('gmail_import_error', error || 'invalid_callback');
  } else {
    url.hash = new URLSearchParams({ gmail_import_code: code, gmail_import_state: state }).toString();
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.redirect(url.toString());
});

export default router;
