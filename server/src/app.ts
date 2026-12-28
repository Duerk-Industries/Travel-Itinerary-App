console.log('Backend starting... WanderBunnies v1.0.0');
import agentRoutes from './routes/agentRoutes';
import { mountAgentEndpoints } from './agents/mount';
import itineraryDraftRoutes, { ITINERARY_DRAFT_BODY_LIMIT } from './routes/itineraryDraftRoutes';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import * as Sentry from '@sentry/node';
import './expressAsyncPatch';
import authRoutes from './routes/authRoutes';
import transferRoutes from './routes/transferRoutes';
import webAuthRoutes from './routes/webAuthRoutes';
import tripRoutes from './routes/tripRoutes';
import tripTemplateRoutes from './routes/tripTemplateRoutes';
import templateImageRoutes from './routes/templateImageRoutes';
import adminTripTemplateRoutes from './routes/adminTripTemplateRoutes';
import itineraryRoutes from './routes/itineraryRoutes';
import itineraryDataRoutes from './routes/itineraryDataRoutes';
import traitRoutes from './routes/traitRoutes';
import lodgingRoutes from './routes/lodgingRoutes';
import activityRoutes from './routes/activityRoutes';
import carRentalRoutes from './routes/carRentalRoutes';
import accountRoutes, { groupsRouter } from './routes/accountRoutes';
import analyticsRoutes from './routes/analyticsRoutes';
import { trackItemSaved } from './analytics/itemSavedTracker';
import { confirmEditedItem } from './services/tripDateShiftService';
import placeRoutes from './routes/placeRoutes';
import expenseRoutes from './routes/expenseRoutes';
import paymentRoutes from './routes/ledgerPaymentRoutes';
import adminRoutes from './routes/adminRoutes';
import adminBillingRoutes from './routes/adminBillingRoutes';
import ingestionRoutes from './routes/ingestionRoutes';
import ingestionAdminRoutes from './routes/ingestionAdminRoutes';
import ingestionWebhookRoutes from './routes/ingestionWebhookRoutes';
import stripeWebhookRoutes from './routes/stripeWebhookRoutes';
import billingRoutes from './routes/billingRoutes';
import ingestionGmailOAuthRoutes from './routes/ingestionGmailOAuthRoutes';
import internalIngestionWorkerRoutes from './routes/internalIngestionWorkerRoutes';
import internalBillingRoutes from './routes/internalBillingRoutes';
import internalDeployRoutes from './routes/internalDeployRoutes';
import internalBlogWorkerRoutes from './routes/internalBlogWorkerRoutes';
import prometheusRoutes from './routes/prometheusRoutes';
import staticMapRoutes from './routes/staticMapRoutes';
import getYourGuideRoutes from './routes/getYourGuideRoutes';
import blogRoutes from './routes/blogRoutes';
import blogAuthoringRoutes from './routes/blogAuthoringRoutes';
import blogEngagementRoutes from './routes/blogEngagementRoutes';
import blogStorageRoutes from './routes/blogStorageRoutes';
import plaidIntegrationRoutes from './routes/plaidIntegrationRoutes';
import blogImportRoutes from './routes/blogImportRoutes';
import googlePhotosRoutes from './routes/googlePhotosRoutes';
import blogPublicationRoutes from './routes/blogPublicationRoutes';
import publicBlogRoutes from './routes/publicBlogRoutes';
import marketingRoutes from './routes/marketingRoutes';
import adminMarketingRoutes from './routes/adminMarketingRoutes';
import blogIndexingRoutes from './routes/blogIndexingRoutes';
import blogSitemapRoutes from './routes/blogSitemapRoutes';
import blogSocialRoutes from './routes/blogSocialRoutes';
import blogModalityRoutes from './routes/blogModalityRoutes';
import blogInsightRoutes from './routes/blogInsightRoutes';
import blogAiDraftRoutes, { accountAiDraftRouter } from './routes/blogAiDraftRoutes';
import notificationRoutes from './routes/notificationRoutes';
import safetyRoutes from './routes/safetyRoutes';
import { accountBlogFollowRouter, peopleRouter } from './routes/blogFollowRoutes';
import { accountAudienceListRouter } from './routes/audienceListRoutes';
import { accountSavedPlaceRouter } from './routes/savedPlaceRoutes';
import homeFeedRoutes from './routes/homeFeedRoutes';
import storyRoutes from './routes/storyRoutes';
import { privacyPolicyHtml } from './legal/privacyPolicyHtml';
import dataTransferRoutes from './routes/dataTransferRoutes';

import { loadEnv } from './env_loader';
import { getBackendUrl, getEnvFlag, getEnvValue, hasRunLocalFlag, isLocalEnv } from './env';
import { startNotificationOutboxWorker } from './services/notificationOutboxWorker';
import { runBlogBackgroundJobs } from './services/blogBackgroundWorker';
import { logError } from './logger';

// Load env vars from server/.env as the primary local source, with server/.secrets
// still supported as a backwards-compatible fallback (plus repo root fallbacks).
// .local_env files load only when RUN_LOCAL=1 is set inside that file.
const localEnvPaths = [
  path.resolve(__dirname, '../.local_env'),
  path.resolve(__dirname, '../../.local_env'),
];
for (const envPath of process.env.E2E_MODE === '1' ? [] : localEnvPaths) {
  if (hasRunLocalFlag(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
}
const envPaths = [
  path.resolve(__dirname, '../.env'),
  path.resolve(__dirname, '../../.env'),
  path.resolve(__dirname, '../.secrets'),
  path.resolve(__dirname, '../../.secrets'),
];
const loadedEnvPaths: string[] = [];
for (const envPath of process.env.E2E_MODE === '1' ? [] : envPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
    loadedEnvPaths.push(envPath);
  }
}
let envLoadedFrom: string | null = loadedEnvPaths.length === 0 ? 'process.env/default' : loadedEnvPaths.join(', ');

export { envLoadedFrom };

const app = express();

// Phase 4.5 / 6b: Background workers
if (process.env.NODE_ENV !== 'test') {
  startNotificationOutboxWorker();
  setInterval(() => {
    runBlogBackgroundJobs().catch(err => logError('[blog-worker] Background loop error', err));
  }, 3600 * 1000); // run hourly
}

export const resolveTrustProxyHops = (): number => {
  const raw = getEnvValue('TRUST_PROXY_HOPS') ?? getEnvValue('AGENT_PROXY_HOPS');
  if (!raw) return 1;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 10 ? parsed : 1;
};

app.set('trust proxy', resolveTrustProxyHops());
// Don't announce the server framework to anyone probing for known weaknesses.
app.disable('x-powered-by');

app.use('/api/ingestion/webhooks', ingestionWebhookRoutes);
app.use('/api/billing/webhooks', express.raw({ type: 'application/json' }), stripeWebhookRoutes);

// No other site may show WanderBunnies in a frame, where a person could be tricked into pressing Allow.
app.use((_req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Browsers that have seen the site over HTTPS refuse a downgraded plain-HTTP copy. Not on a local machine,
  // where the server is plain HTTP and the header would pin localhost.
  if (!isLocalEnv()) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

// Outside-assistant protocols (OAuth server, MCP): own CORS, body limits and logging, so they go
// ahead of the global cors() and express.json() below.
mountAgentEndpoints(app);

const isRunningLocally = isLocalEnv();
const webUrl = getBackendUrl('https://wander-bunnies.com') || 'https://wander-bunnies.com';

const getAllowedOrigins = () => {
  const origins = new Set<string | RegExp>();
  if (isRunningLocally) {
    origins.add(/^http:\/\/localhost(:\d+)?$/);
    origins.add(/^http:\/\/127\.0\.0\.1(:\d+)?$/);
  }
  origins.add(webUrl);
  origins.add('https://wander-bunnies.com');
  // Firebase Hosting PR preview channels (`<site>--<channel>.web.app`). They proxy /api to this
  // service, and the browser still sends their Origin on POSTs (e.g. login), so they must be
  // allowed. Only this project's site, which only repo collaborators can deploy channels to.
  origins.add(/^https:\/\/travel-itinerary-app-483623--[a-z0-9-]+\.web\.app$/);
  const allowlist = getEnvValue('AUTH_REDIRECT_URI_ALLOWLIST') || '';
  allowlist.split(/[;,]/).forEach(origin => {
    const trimmed = origin.trim();
    if (trimmed.startsWith('http')) {
      try {
        origins.add(new URL(trimmed).origin);
      } catch {}
    }
  });
  return Array.from(origins);
};

const allowedOrigins = getAllowedOrigins();

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    for (const allowedOrigin of allowedOrigins) {
      if (typeof allowedOrigin === 'string') {
        if (allowedOrigin === origin) return callback(null, true);
      } else if (allowedOrigin && allowedOrigin.test(origin)) {
        return callback(null, true);
      }
    }
    // 403 rather than the error handler's default 500, so a blocked site reads as "not allowed".
    return callback(Object.assign(new Error(`The CORS policy for this site does not allow access from the specified Origin: ${origin}`), { status: 403 }));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  // Every non-safelisted header the web app sends must be listed, or the browser blocks the request at its
  // preflight when the app and API are on different origins (as in local development).
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'Idempotency-Key', 'X-Analytics-Consent', 'X-Public-Visitor-Id', 'X-Device-Timezone', 'If-None-Match'],
  // The trip bundle's ETag and an idempotent replay marker are read by client code.
  exposedHeaders: ['X-Request-Id', 'ETag', 'Idempotent-Replayed'],
};

app.use((req, res, next) => {
  if (req.path === '/api/auth/apple/callback' && req.header('Origin') === 'https://appleid.apple.com') {
    next();
    return;
  }
  cors(corsOptions)(req, res, next);
});
app.use('/api', dataTransferRoutes);
// Template bundles are large, so this router brings its own (admin-only) JSON parser and goes first.
app.use('/api/admin/trip-templates', adminTripTemplateRoutes);
// Whole itineraries (up to 256 KiB) are posted here; body-parser skips a body that is already parsed.
app.use('/api/trips/:id/itinerary-drafts', express.json({ limit: ITINERARY_DRAFT_BODY_LIMIT }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

import { generateRequestId, runWithRequestContext, safeRequestPath } from './requestContext';
const REQUEST_ID_HEADER = 'x-request-id';
const isStructuredOutput = process.env.LOG_FORMAT === 'json' || (process.env.LOG_FORMAT !== 'text' && (process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE)));

app.use((req, res, next) => {
  const inbound = req.header(REQUEST_ID_HEADER);
  const requestId = inbound && /^[A-Za-z0-9_-]{1,100}$/.test(inbound) ? inbound : generateRequestId();
  const logPath = safeRequestPath(req.originalUrl);
  res.setHeader('X-Request-Id', requestId);
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const timestamp = new Date().toISOString();
    const line = isStructuredOutput
      ? JSON.stringify({ level: 'info', time: timestamp, channel: 'api', requestId, method: req.method, path: logPath, status: res.statusCode, durationMs: ms })
      : `[api] ${timestamp} [req=${requestId}] ${req.method} ${logPath} ${res.statusCode} ${ms}ms`;
    console.info(line);
  });
  runWithRequestContext({ requestId, method: req.method, path: logPath }, () => next());
});

const publicDir = path.join(__dirname, '..', 'public');
const loginPath = path.join(publicDir, 'login.html');
const webIndexPath = path.join(publicDir, 'index.html');
const hasWebApp = fs.existsSync(webIndexPath);

app.get('/login', (_req, res) => res.sendFile(loginPath));
// Serve both published privacy URLs from the generated notice. The .html URL
// must also work when the web export has not been copied into server/public.
app.get(['/privacy', '/privacy.html'], (_req, res) => res.type('html').send(privacyPolicyHtml));
// Stable extensionless URLs for the public legal pages (store listings, Play Console
// deletion URL, footers). Registered before the SPA fallback so they never resolve
// to the app shell.
const LEGAL_PAGE_ALIASES: Record<string, string> = {
  '/privacy-choices': '/privacy-choices.html',
  '/delete-account': '/delete-account.html',
  '/cookies': '/cookies.html',
  '/terms': '/terms.html',
};
for (const [alias, target] of Object.entries(LEGAL_PAGE_ALIASES)) {
  app.get(alias, (_req, res) => res.redirect(301, target));
}
app.get('/api/diagnostics/google-client-id', (_req, res) => {
  const clientId = getEnvValue('GOOGLE_CLIENT_ID') || '';
  res.json({ configured: Boolean(clientId), last6: clientId.trim().slice(-6) || null });
});
app.get('/api/healthz', (_req, res) => {
  // Production binds early for platform liveness. Browser tests additionally
  // need DB migrations and seed data to finish before their first request.
  const ready = !getEnvFlag('E2E_MODE') || app.locals.e2eReady === true;
  res.status(ready ? 200 : 503).json({ ok: ready, sha: getEnvValue('GIT_SHA') ?? null, revision: getEnvValue('K_REVISION') ?? null });
});

if (!hasWebApp) {
  app.get('/', (_req, res) => res.sendFile(loginPath));
}

// The offline-shell worker must always be revalidated, or a bad version could outlive its fix.
const staticOptions: Parameters<typeof express.static>[1] = {
  setHeaders: (res, filePath) => {
    if (path.basename(filePath) === 'sw.js') {
      res.setHeader('Cache-Control', 'no-cache, max-age=0');
      res.setHeader('Service-Worker-Allowed', '/');
    }
  },
};
app.use(express.static(publicDir, staticOptions));
// In local server-only runs the Expo export is not copied to server/public yet.
// Keep the profile's public legal links reachable from their checked-in pages.
const appPublicDir = path.join(__dirname, '..', '..', 'app', 'public');
if (fs.existsSync(appPublicDir)) app.use(express.static(appPublicDir, staticOptions));

import passport from 'passport';
import { initPassport, createToken, createOAuthState, createOAuthNonce, decodeOAuthState, authenticate } from './auth';
import { assertSafeAuthSecretConfig } from './authConfig';
import { ensureCurrentUserTier, ensureDefaultGroupForUser, ensureWebPasswordAccountForOAuth, findOrCreateAppleUser, getUserRole } from './db';
import { ensureAdminBootstrap, getSeededTierForEmail } from './services/entitlementService';
import { getAuthFlag } from './config/authFlags';
import { isAppleOAuthConfigured, exchangeAppleAuthorizationCode, verifyAppleIdToken, parseAppleUserPayload } from './appleAuth';
import { requireAdmin } from './middleware/requireAdmin';
import { appendAuthCodeToRedirect, isSignInChallenge, consumeRedirectTokenExchangeCode, createRedirectTokenExchangeCode, isRedirectUriAllowed, resolveAndValidateRedirectUri } from './redirects';
import { assertNoPubliclyExposedServerSecrets } from './secrets';
import { canarySafeMode } from './middleware/canarySafeMode';
import { secretsEqual } from './utils/secretCompare';

assertSafeAuthSecretConfig();
assertNoPubliclyExposedServerSecrets();
initPassport();
app.use(passport.initialize());
app.use(canarySafeMode);

// wander-bunnies.com reaches Cloud Run through Firebase Hosting, which strips every cookie except
// `__session`. Google's callback URL is on that domain, so any other name never arrives and every
// Google sign-in fails the nonce check (googleOAuthRoutes.test.ts guards the name).
const GOOGLE_OAUTH_NONCE_COOKIE = '__session';
const APPLE_OAUTH_NONCE_COOKIE = 'apple_oauth_nonce';

const getRequestCookie = (req: express.Request, name: string): string | undefined => {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const prefix = `${name}=`;
  const value = header.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  if (!value) return undefined;
  try {
    return decodeURIComponent(value.slice(prefix.length));
  } catch {
    return undefined;
  }
};

const setGoogleOAuthNonceCookie = (res: express.Response, nonce: string): void => {
  res.cookie(GOOGLE_OAUTH_NONCE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: 'lax',
    secure: !isLocalEnv(),
    maxAge: 10 * 60 * 1000,
    path: '/',
  });
};

const clearGoogleOAuthNonceCookie = (res: express.Response): void => {
  res.clearCookie(GOOGLE_OAUTH_NONCE_COOKIE, { path: '/' });
};

const googleOAuthConfigured = Boolean(getEnvValue('GOOGLE_CLIENT_ID') && getEnvValue('GOOGLE_CLIENT_SECRET'));

app.get('/api/auth/google', (req, res, next) => {
  if (!googleOAuthConfigured) return res.status(503).json({ error: 'Google OAuth not configured' });
  const rawRedirectUri = typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri : undefined;
  const { redirectUri, error } = resolveAndValidateRedirectUri(rawRedirectUri, webUrl);
  if (error) return res.status(400).json({ error });
  const nonce = createOAuthNonce();
  const state = createOAuthState({ redirectUri, nonce, challenge: isSignInChallenge(req.query.challenge) ? req.query.challenge : undefined });
  setGoogleOAuthNonceCookie(res, nonce);
  passport.authenticate('google', { scope: ['profile', 'email'], state })(req, res, next);
});

app.post('/api/auth/exchange', (req, res) => {
  const code = String(req.body?.code ?? '').trim();
  if (!code) return res.status(400).json({ error: 'code is required' });
  const exchanged = consumeRedirectTokenExchangeCode(code, req.body?.verifier);
  if (!exchanged) return res.status(400).json({ error: 'Invalid exchange code' });
  res.json(exchanged);
});

app.get('/api/auth/google/callback', async (req, res, next) => {
  const rawState = typeof req.query.state === 'string' ? req.query.state : undefined;
  const state = rawState ? decodeOAuthState(rawState) : null;
  const cookieNonce = getRequestCookie(req, GOOGLE_OAUTH_NONCE_COOKIE);
  clearGoogleOAuthNonceCookie(res);
  // Every sign-in starts at /api/auth/google, which binds a signed state nonce to an HttpOnly cookie.
  if (!state || !state.nonce || !secretsEqual(cookieNonce, state.nonce)) {
    redirectToLoginWithError(req, res, webUrl, 'google_callback_failed');
    return;
  }
  const redirectUri = state?.redirectUri && isRedirectUriAllowed(state.redirectUri, webUrl)
    ? state.redirectUri
    : undefined;
  passport.authenticate('google', { session: false }, async (err: any, user: any) => {
    if (err || !user) return redirectToLoginWithError(req, res, webUrl, 'google_login_failed');
    try {
      await ensureDefaultGroupForUser(user.id, user.email);
      await ensureCurrentUserTier(user.id, getSeededTierForEmail(user.email));
      const { requiresPasswordSetup } = await ensureWebPasswordAccountForOAuth(user.id, user.email, user.firstName, user.lastName, user.provider);
      await ensureAdminBootstrap(user.id, user.email);
      const role = await getUserRole(user.id);
      const token = createToken({ userId: user.id, email: user.email, provider: user.provider, role });
      const authCode = createRedirectTokenExchangeCode({ token, requirePasswordSetup: requiresPasswordSetup, challenge: state.challenge });
      if (redirectUri) {
        res.redirect(appendAuthCodeToRedirect(redirectUri, authCode));
        return;
      }
      res.redirect(`/login?auth_code=${encodeURIComponent(authCode)}`);
    } catch (e) {
      redirectToLoginWithError(req, res, webUrl, 'google_post_login_failed');
    }
  })(req, res, next);
});

// Restored after the "more fixes" rewrite silently dropped this entire block (app/auth-audit
// pass) — Apple Sign-In has no other mount point, so its absence 404'd every request rather than
// erroring loudly, which is exactly why appleOAuthRoutes.test.ts existed to catch it.
const redirectToLoginWithError = (req: express.Request, res: express.Response, webUrl: string, code: string) => {
  const rawState =
    typeof req.query.state === 'string'
      ? req.query.state
      : typeof req.body?.state === 'string'
        ? req.body.state
        : undefined;
  const state = rawState ? decodeOAuthState(rawState) : null;
  let redirectUri = state?.redirectUri;
  if (redirectUri && !isRedirectUriAllowed(redirectUri, webUrl)) {
    redirectUri = undefined;
  }
  const fallback = new URL('/login', webUrl);
  const nextUrl = new URL(redirectUri ?? fallback.toString());
  nextUrl.searchParams.set('auth_error', code);
  res.redirect(nextUrl.toString());
};

const appleOAuthConfigured = () => isAppleOAuthConfigured() && getAuthFlag('appleOAuthEnabled');

const setAppleOAuthNonceCookie = (res: express.Response, nonce: string): void => {
  res.cookie(APPLE_OAUTH_NONCE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: isLocalEnv() ? 'lax' : 'none',
    secure: !isLocalEnv(),
    maxAge: 10 * 60 * 1000,
    path: '/',
  });
};

const clearAppleOAuthNonceCookie = (res: express.Response): void => {
  res.clearCookie(APPLE_OAUTH_NONCE_COOKIE, { path: '/' });
};

app.get('/api/auth/apple', (req, res) => {
  if (!appleOAuthConfigured()) {
    res.status(503).json({ error: 'Apple OAuth is not configured on the server.' });
    return;
  }
  const rawRedirectUri = typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri : undefined;
  const { redirectUri, error } = resolveAndValidateRedirectUri(rawRedirectUri, webUrl);
  if (error) {
    res.status(400).json({ error });
    return;
  }
  const nonce = createOAuthNonce();
  const state = createOAuthState({ redirectUri, nonce, challenge: isSignInChallenge(req.query.challenge) ? req.query.challenge : undefined });
  setAppleOAuthNonceCookie(res, nonce);
  const authorizeUrl = new URL('https://appleid.apple.com/auth/authorize');
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('response_mode', 'form_post');
  authorizeUrl.searchParams.set('client_id', getEnvValue('APPLE_CLIENT_ID') || '');
  authorizeUrl.searchParams.set('redirect_uri', getEnvValue('APPLE_CALLBACK_URL') || '');
  authorizeUrl.searchParams.set('scope', 'name email');
  authorizeUrl.searchParams.set('nonce', nonce);
  authorizeUrl.searchParams.set('state', state);
  res.redirect(authorizeUrl.toString());
});

// Apple uses response_mode=form_post, so the callback arrives as a POST with a
// form-encoded body (code, state, and — first authorization only — user).
app.post('/api/auth/apple/callback', async (req, res) => {
  if (!appleOAuthConfigured()) {
    res.status(503).json({ error: 'Apple OAuth is not configured on the server.' });
    return;
  }
  const code = typeof req.body?.code === 'string' ? req.body.code : undefined;
  const stateRaw = typeof req.body?.state === 'string' ? req.body.state : undefined;
  const state = stateRaw ? decodeOAuthState(stateRaw) : null;
  const cookieNonce = getRequestCookie(req, APPLE_OAUTH_NONCE_COOKIE);
  if (!stateRaw || !state || !state.nonce || !secretsEqual(cookieNonce, state.nonce)) {
    logError('[auth] Apple OAuth callback missing or invalid state');
    clearAppleOAuthNonceCookie(res);
    redirectToLoginWithError(req, res, webUrl, 'apple_callback_failed');
    return;
  }
  let redirectUri = state?.redirectUri;
  if (redirectUri && !isRedirectUriAllowed(redirectUri, webUrl)) {
    redirectUri = undefined;
  }

  if (req.body?.error) {
    logError('[auth] Apple OAuth callback returned an error', { error: req.body.error });
    clearAppleOAuthNonceCookie(res);
    redirectToLoginWithError(req, res, webUrl, 'apple_callback_failed');
    return;
  }
  if (!code) {
    logError('[auth] Apple OAuth callback missing code');
    clearAppleOAuthNonceCookie(res);
    redirectToLoginWithError(req, res, webUrl, 'apple_callback_failed');
    return;
  }

  try {
    const { idToken } = await exchangeAppleAuthorizationCode(code);
    const claims = await verifyAppleIdToken(idToken, state.nonce);
    const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
    const { firstName, lastName } = parseAppleUserPayload(
      typeof req.body?.user === 'string' ? req.body.user : undefined
    );
    const user = await findOrCreateAppleUser({
      appleId: claims.sub,
      email: claims.email,
      emailVerified,
      firstName,
      lastName,
    });

    await ensureDefaultGroupForUser(user.id, user.email);
    await ensureCurrentUserTier(user.id, getSeededTierForEmail(user.email));
    // ensureWebPasswordAccountForOAuth still backs this account with a (randomly-seeded,
    // never-shown) web_users row for a possible future email/password fallback login — that part
    // is unchanged. What must never happen for Apple is *forcing* the "Set Your Password" prompt
    // on the client: Sign in with Apple already completes authentication via the Authentication
    // Services framework, and Apple's HIG explicitly forbids requiring any additional
    // account-creation step (password included) afterward — App Store Guideline 4 rejected this
    // exact flow. Unlike the Google callback below, this always reports false regardless of what
    // ensureWebPasswordAccountForOAuth returns.
    await ensureWebPasswordAccountForOAuth(
      user.id,
      user.email,
      user.firstName,
      user.lastName,
      user.provider
    );
    await ensureAdminBootstrap(user.id, user.email);
    const role = await getUserRole(user.id);
    const token = createToken({ userId: user.id, email: user.email, provider: user.provider, role });
    const authCode = createRedirectTokenExchangeCode({ token, requirePasswordSetup: false, challenge: state.challenge });
    clearAppleOAuthNonceCookie(res);
    if (redirectUri) {
      const next = new URL(appendAuthCodeToRedirect(redirectUri, authCode));
      res.redirect(next.toString());
      return;
    }
    res.redirect(`/login?auth_code=${encodeURIComponent(authCode)}`);
  } catch (callbackErr: any) {
    clearAppleOAuthNonceCookie(res);
    logError('[auth] Apple OAuth post-login setup failed', {
      name: callbackErr?.name,
      message: callbackErr?.message,
    });
    redirectToLoginWithError(req, res, webUrl, 'apple_post_login_failed');
  }
});

app.use(['/api/auth', '/api/web-auth'], (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});
app.use('/api/auth', authRoutes);
app.use('/api/auth', webAuthRoutes);
app.use('/api/web-auth', webAuthRoutes);
app.use('/api/transfers', trackItemSaved('transfer'), confirmEditedItem('transfer'), transferRoutes);
// Backward-compatible alias for older clients/tests still calling flights endpoints — do not remove.
app.use('/api/flights', trackItemSaved('transfer'), confirmEditedItem('transfer'), transferRoutes);
app.use('/api/groups', groupsRouter);
app.use('/api/trips/:id/itinerary-drafts', itineraryDraftRoutes);
app.use('/api/agents', agentRoutes);
app.use('/api/trips', tripRoutes);
app.use('/api/trip-templates', tripTemplateRoutes);
app.use('/api/template-images', templateImageRoutes);
app.use('/api/trips', blogRoutes);
app.use('/api/trips', blogAuthoringRoutes);
app.use('/api/trips', blogEngagementRoutes);
app.use('/api/trips', blogImportRoutes);
app.use('/api/trips', blogPublicationRoutes);
app.use('/api/trips', blogIndexingRoutes);
app.use('/api/trips', blogSocialRoutes);
app.use('/api/trips', blogModalityRoutes);
app.use('/api/trips', blogInsightRoutes);
app.use('/api/trips', blogAiDraftRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/safety', safetyRoutes);
app.use('/api/people', peopleRouter);
app.use('/api/feed', homeFeedRoutes);
app.use('/api/stories', storyRoutes);
app.use('/api/account', accountBlogFollowRouter);
app.use('/api/account', accountAudienceListRouter);
app.use('/api/account', accountSavedPlaceRouter);
app.use('/api/account', accountAiDraftRouter);
app.use('/public/blog', publicBlogRoutes);
app.use('/api/marketing', marketingRoutes);
app.use('/', blogSitemapRoutes);
app.use('/api/itinerary', itineraryRoutes);
app.use('/api/itineraries', itineraryDataRoutes);
app.use('/api/traits', traitRoutes);
app.use('/api/lodgings', trackItemSaved('lodging'), confirmEditedItem('lodging'), lodgingRoutes);
app.use('/api/places', placeRoutes);
app.use('/api/maps', staticMapRoutes);
app.use('/api/affiliate', getYourGuideRoutes);
app.use('/api/activities', trackItemSaved('activity'), confirmEditedItem('activity'), activityRoutes);
app.use('/api/car-rentals', trackItemSaved('car_rental'), carRentalRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/account', blogStorageRoutes);
app.use('/api/plaid', plaidIntegrationRoutes);
app.use('/api/expenses', trackItemSaved('expense'), expenseRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/internal/ingestion', internalIngestionWorkerRoutes);
app.use('/api/internal/billing', internalBillingRoutes);
app.use('/api/internal/deploy', internalDeployRoutes);
app.use('/api/internal/blog', internalBlogWorkerRoutes);
app.use('/api/ingestion/gmail', ingestionGmailOAuthRoutes);
app.use('/api/photos/google', googlePhotosRoutes);
app.use('/api/ingestion', ingestionRoutes);
app.use('/api/admin', authenticate, requireAdmin, adminRoutes);
app.use('/api/admin/billing', authenticate, requireAdmin, adminBillingRoutes);
app.use('/api/admin/marketing', authenticate, requireAdmin, adminMarketingRoutes);
app.use('/api/admin/ingestion', authenticate, requireAdmin, ingestionAdminRoutes);
app.use('/metrics', prometheusRoutes);

if (hasWebApp) {
  app.get(['/app', '/app/*', '/'], (_req, res) => res.sendFile(webIndexPath));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api') || req.path === '/login') return res.status(404).end();
    res.sendFile(webIndexPath);
  });
}

Sentry.setupExpressErrorHandler(app);

app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err?.status || 500;
  res.status(status).json({ error: status >= 500 ? 'Internal server error.' : err.message });
});

export { app };
