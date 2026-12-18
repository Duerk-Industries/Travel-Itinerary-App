import { Router } from 'express';
import { z } from 'zod';
import { addMarketingSignup, unsubscribeMarketingSignup } from '../db';
import { logError, logInfo } from '../logger';
import { HttpRateLimitExceededError, reserveHttpRateLimitOrThrow } from '../services/httpRateLimitService';

/**
 * Public, signed-out endpoints for the homepage email signup (trip-planning tips and launch news).
 * The response never says whether an address was already on the list, so the form can't be used
 * to find out who has signed up.
 */
const router = Router();

/** Stored with each signup, so the list records exactly what people agreed to. Keep in step with SIGNUP_CONSENT_TEXT in app/components/LandingPage.tsx. */
export const MARKETING_SIGNUP_CONSENT_TEXT =
  'Trip-planning tips and launch news, now and then. Unsubscribe any time.';

const signupBody = z.object({
  email: z.string().trim().min(3).max(254).email(),
  // Hidden from people; a bot that fills every field fills this one too.
  website: z.string().max(200).optional(),
  source: z.string().trim().max(40).regex(/^[a-z0-9_-]*$/i).optional(),
});

const clientIp = (req: any): string => String(req.ip || req.socket?.remoteAddress || 'unknown');

router.post('/signups', async (req, res) => {
  const parsed = signupBody.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Please enter a valid email address.' });
  try {
    await reserveHttpRateLimitOrThrow({ name: 'marketing_signup', identity: `ip:${clientIp(req)}`, limit: 5, windowMs: 10 * 60_000 });
    if (parsed.data.website) return res.json({ ok: true });
    const { created } = await addMarketingSignup({
      email: parsed.data.email,
      source: parsed.data.source || 'homepage',
      consentText: MARKETING_SIGNUP_CONSENT_TEXT,
    });
    if (created) logInfo('[marketing] new email signup');
    return res.json({ ok: true });
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
    logError('[marketing] email signup failed', error);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

const unsubscribePage = (message: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WanderBunnies</title></head>
<body style="font-family:sans-serif;max-width:480px;margin:80px auto;padding:0 20px;text-align:center;color:#111827">
<h1 style="font-size:24px">WanderBunnies</h1><p>${message}</p><p><a href="/">Back to WanderBunnies</a></p></body></html>`;

// The link in every marketing email. GET so it works with one click from any mail app.
router.get('/unsubscribe', async (req, res) => {
  const token = String(req.query.token ?? '').trim();
  res.setHeader('Cache-Control', 'no-store');
  if (!token || token.length > 100) return res.status(400).type('html').send(unsubscribePage('This unsubscribe link is not valid.'));
  try {
    const found = await unsubscribeMarketingSignup(token);
    if (!found) return res.status(404).type('html').send(unsubscribePage('This unsubscribe link is not valid.'));
    return res.type('html').send(unsubscribePage('You are unsubscribed and will not get any more tips or launch emails.'));
  } catch (error) {
    logError('[marketing] unsubscribe failed', error);
    return res.status(500).type('html').send(unsubscribePage('Something went wrong. Please try the link again.'));
  }
});

export default router;
