import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { createHash } from 'crypto';
import { atomicIncrementApiUsageIfUnderLimit } from '../db';
import { getEnvValue, isLocalEnv } from '../env';
import { getApiCacheSetting } from '../config/apiLimits';

const PROVIDER = 'HTTP_RATE_LIMIT';

const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
};

// Jest sets NODE_ENV=test; Playwright/local dev signal via E2E_MODE or
// isLocalEnv() instead (see env.ts) — both must bypass production limits or
// a handful of parallel e2e workers trips real rate limiting within seconds.
const testSafeDefault = (productionDefault: number): number =>
  process.env.NODE_ENV === 'test' || isLocalEnv() ? 100_000 : productionDefault;

export class HttpRateLimitExceededError extends Error {
  public readonly limit: number;
  public readonly used: number;
  public readonly retryAfterSeconds: number;

  constructor(params: { limit: number; used: number; retryAfterSeconds: number }) {
    super('Too many requests. Please try again later.');
    this.name = 'HttpRateLimitExceededError';
    this.limit = params.limit;
    this.used = params.used;
    this.retryAfterSeconds = params.retryAfterSeconds;
  }
}

export const formatRateLimitWindowKey = (windowMs: number, nowMs = Date.now()): string => {
  const safeWindowMs = Math.max(1, Math.floor(windowMs));
  return String(Math.floor(nowMs / safeWindowMs));
};

export const hashRateLimitIdentity = (identity: string): string =>
  createHash('sha256').update(identity).digest('hex').slice(0, 32);

const buildCaller = (name: string, identity: string): string =>
  `${name}:${hashRateLimitIdentity(identity)}`.slice(0, 200);

export const reserveHttpRateLimitOrThrow = async (params: {
  name: string;
  identity: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
  /** How much of the limit this uses; 1 when left out. Taken all together or not at all. */
  units?: number;
}): Promise<void> => {
  const windowMs = Math.max(1, Math.floor(params.windowMs));
  const limit = Math.max(1, Math.floor(params.limit));
  const nowMs = params.nowMs ?? Date.now();
  const windowKey = `${params.name}:${formatRateLimitWindowKey(windowMs, nowMs)}`;
  const result = await atomicIncrementApiUsageIfUnderLimit({
    provider: PROVIDER,
    caller: buildCaller(params.name, params.identity),
    scope: 'caller',
    windowKey,
    limit,
    ...(params.units ? { units: params.units } : {}),
  });
  if (!result.allowed) {
    const currentWindowStartedAt = Math.floor(nowMs / windowMs) * windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((currentWindowStartedAt + windowMs - nowMs) / 1000));
    throw new HttpRateLimitExceededError({ limit, used: result.newCount, retryAfterSeconds });
  }
};

const clientIp = (req: Request): string => String(req.ip || req.socket.remoteAddress || 'unknown');

export const reserveRequestRateLimits = async (params: {
  name: string;
  identities: Array<string | null | undefined>;
  limit: number;
  windowMs: number;
}): Promise<void> => {
  const identities = Array.from(
    new Set(params.identities.map((identity) => String(identity ?? '').trim()).filter(Boolean)),
  );
  for (const identity of identities) {
    await reserveHttpRateLimitOrThrow({
      name: params.name,
      identity,
      limit: params.limit,
      windowMs: params.windowMs,
    });
  }
};

export const reserveItineraryGenerationRateLimit = async (
  userId: string,
  ip: string | null | undefined,
): Promise<void> => {
  await reserveRequestRateLimits({
    name: 'itinerary_generation',
    identities: [`user:${userId}`, ip ? `ip:${ip}` : null],
    limit: parsePositiveInt(process.env.ITINERARY_RATE_LIMIT_MAX, testSafeDefault(10)),
    windowMs: parsePositiveInt(process.env.ITINERARY_RATE_LIMIT_WINDOW_MS, 10 * 60 * 1000),
  });
};

// Per-user/IP burst guard for the Activities bulk-save endpoint. This is a secondary,
// identity-scoped layer alongside the ACTIVITIES_API aggregate cap in api-limits.yaml
// (reserveApiUsageOrThrow) — that cap protects the shared daily budget across all users,
// this one stops a single user/IP from exhausting it or hammering the endpoint.
/** "Find locations" sends addresses to an outside geocoder, so each person is limited even within the daily cap. */
export const reserveItemLocateRateLimit = async (
  userId: string,
  ip: string | null | undefined,
): Promise<void> => {
  await reserveRequestRateLimits({
    name: 'item_locate',
    identities: [`user:${userId}`, ip ? `ip:${ip}` : null],
    limit: parsePositiveInt(process.env.ITEM_LOCATE_RATE_LIMIT_MAX, testSafeDefault(40)),
    windowMs: parsePositiveInt(process.env.ITEM_LOCATE_RATE_LIMIT_WINDOW_MS, 10 * 60 * 1000),
  });
};

export const reserveActivitiesBulkSaveRateLimit = async (
  userId: string,
  ip: string | null | undefined,
): Promise<void> => {
  await reserveRequestRateLimits({
    name: 'activities_bulk_save',
    identities: [`user:${userId}`, ip ? `ip:${ip}` : null],
    limit: parsePositiveInt(process.env.ACTIVITIES_BULK_RATE_LIMIT_MAX, testSafeDefault(20)),
    windowMs: parsePositiveInt(process.env.ACTIVITIES_BULK_RATE_LIMIT_WINDOW_MS, 10 * 60 * 1000),
  });
};

// Phase 3 of docs/trip-blog-social-implementation-plan.md — architecture §4 step 7 ("Actor/IP
// rate limit"), the one resolution step Phase 2's blogEngagementService.ts explicitly left for
// the route layer. Reads reactionsPerMinutePerUser from caching.tripBlog (server/config/api-limits.yaml),
// not a route-local constant, per the "route-local numeric constants are forbidden" convention.
// Analytics Phase 2: clients flush at most every 30 s, so 30 batches/minute per
// account only trips on a misbehaving or malicious client.
export const reserveAnalyticsIngestRateLimit = async (userId: string): Promise<void> => {
  await reserveHttpRateLimitOrThrow({
    name: 'analytics_ingest',
    identity: `user:${userId}`,
    limit: testSafeDefault(30),
    windowMs: 60_000,
  });
};

export const reserveBlogReactionRateLimit = async (
  userId: string,
  ip: string | null | undefined,
): Promise<void> => {
  await reserveRequestRateLimits({
    name: 'blog_reaction',
    identities: [`user:${userId}`, ip ? `ip:${ip}` : null],
    limit: testSafeDefault(Number(getApiCacheSetting('tripBlog', 'reactionsPerMinutePerUser') ?? 60)),
    windowMs: 60_000,
  });
};

// Phase 4 — same shape as reserveBlogReactionRateLimit above, reading commentsPerMinutePerUser.
export const reserveBlogCommentRateLimit = async (
  userId: string,
  ip: string | null | undefined,
): Promise<void> => {
  await reserveRequestRateLimits({
    name: 'blog_comment',
    identities: [`user:${userId}`, ip ? `ip:${ip}` : null],
    limit: testSafeDefault(Number(getApiCacheSetting('tripBlog', 'commentsPerMinutePerUser') ?? 10)),
    windowMs: 60_000,
  });
};

export const reserveDataTransferRateLimit = async (
  userId: string,
  ip: string | null | undefined,
): Promise<void> => {
  await reserveRequestRateLimits({
    name: 'activity_lodging_csv_import',
    identities: [`user:${userId}`, ip ? `ip:${ip}` : null],
    limit: parsePositiveInt(process.env.ACTIVITY_LODGING_IMPORT_RATE_LIMIT_MAX, testSafeDefault(10)),
    windowMs: parsePositiveInt(process.env.ACTIVITY_LODGING_IMPORT_RATE_LIMIT_WINDOW_MS, 10 * 60 * 1000),
  });
};

export const authLoginRateLimit: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  const identifier = String(req.body?.identifier ?? req.body?.email ?? '').trim().toLowerCase();
  try {
    await reserveRequestRateLimits({
      name: 'auth_login',
      identities: [`ip:${clientIp(req)}`, identifier ? `identifier:${identifier}` : null],
      limit: parsePositiveInt(process.env.AUTH_LOGIN_RATE_LIMIT_MAX, testSafeDefault(10)),
      windowMs: parsePositiveInt(process.env.AUTH_LOGIN_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    });
    next();
  } catch (err) {
    if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: err.message });
      return;
    }
    next(err);
  }
};

const authSafeDefault = (productionDefault: number): number => {
  if (getEnvValue('NODE_ENV') === 'test') return 100_000;
  const production = getEnvValue('NODE_ENV') === 'production' ||
    getEnvValue('APP_ENV') === 'production' || Boolean(getEnvValue('K_SERVICE'));
  return production ? productionDefault : testSafeDefault(productionDefault);
};

/** Shared namespaces across web, device and legacy aliases prevent quota bypass. */
const authAdmission = (name: string, prefix: string): RequestHandler => async (req, res, next) => {
  const rawRecipient = name === 'auth_register' ? req.body?.email : req.body?.identifier ?? req.body?.email;
  const recipient = typeof rawRecipient === 'string' ? rawRecipient.trim().toLowerCase() : '';
  try {
    await reserveRequestRateLimits({
      name, identities: [`ip:${clientIp(req)}`, recipient ? `recipient:${recipient}` : null],
      limit: parsePositiveInt(getEnvValue(`${prefix}_MAX`), authSafeDefault(10)),
      windowMs: parsePositiveInt(getEnvValue(`${prefix}_WINDOW_MS`), 15 * 60_000),
    });
    next();
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
      res.status(429).json({ error: error.message });
      return;
    }
    next(error);
  }
};

export const authRegistrationRateLimit = authAdmission('auth_register', 'AUTH_REGISTER_RATE_LIMIT');
export const authConfirmationRateLimit = authAdmission('auth_confirmation', 'AUTH_CONFIRMATION_RATE_LIMIT');

export const passwordResetRateLimit = authAdmission('auth_password_reset', 'AUTH_PASSWORD_RESET_RATE_LIMIT');

/** One reset email per account per minute, whichever address or username was typed. */
export const reservePasswordResetCooldown = (recipient: string): Promise<void> =>
  reserveHttpRateLimitOrThrow({
    name: 'auth_password_reset_cooldown', identity: recipient, limit: authSafeDefault(1), windowMs: 60_000,
  }).then(() => undefined);

/** Resolve aliases before reserving a cooldown so one recipient cannot be emailed through several names. */
export const reserveConfirmationCooldown = async (recipient: string): Promise<void> => {
  await reserveHttpRateLimitOrThrow({
    name: 'auth_confirmation_cooldown', identity: recipient.trim().toLowerCase(),
    limit: parsePositiveInt(getEnvValue('AUTH_CONFIRMATION_COOLDOWN_MAX'), authSafeDefault(1)),
    windowMs: parsePositiveInt(getEnvValue('AUTH_CONFIRMATION_COOLDOWN_MS'), 60_000),
  });
};

export const accountPasswordRateLimit: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  const userId = String((req as any).user?.userId ?? '').trim();
  try {
    await reserveRequestRateLimits({
      name: 'account_password',
      identities: [`ip:${clientIp(req)}`, userId ? `user:${userId}` : null],
      limit: parsePositiveInt(process.env.AUTH_PASSWORD_RATE_LIMIT_MAX, testSafeDefault(5)),
      windowMs: parsePositiveInt(process.env.AUTH_PASSWORD_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    });
    next();
  } catch (err) {
    if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: err.message });
      return;
    }
    next(err);
  }
};

/** Sharing a transfer emails whatever address was typed, so each person is limited. */
export const reserveTransferShareRateLimit = (userId: string, ip?: string | null): Promise<void> => reserveRequestRateLimits({
  name: 'transfer_share', identities: [`user:${userId}`, ip ? `ip:${ip}` : null],
  limit: testSafeDefault(20), windowMs: 60 * 60_000,
});

/** Only called after cheap request validation and trip authorization. */
export const reserveMapRenderRateLimit = (userId: string, ip?: string | null): Promise<void> => reserveRequestRateLimits({
  name: 'map_render', identities: [`user:${userId}`, ip ? `ip:${ip}` : null], limit: 30, windowMs: 5 * 60_000,
});

const userSafetySetting = (setting: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('userSafety', setting));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** Reports go to a person for review, so each account is limited (api-limits.yaml caching.userSafety). */
export const reserveContentReportRateLimit = (userId: string): Promise<void> => reserveRequestRateLimits({
  name: 'content_report', identities: [`user:${userId}`],
  limit: testSafeDefault(userSafetySetting('reportsPerDayPerUser', 20)), windowMs: 24 * 60 * 60_000,
});

/** Follows and unfollows together (api-limits.yaml caching.blogFollowing). */
export const reserveBlogFollowRateLimit = (userId: string): Promise<void> => reserveRequestRateLimits({
  name: 'blog_follow', identities: [`user:${userId}`],
  limit: testSafeDefault((() => { const value = Number(getApiCacheSetting('blogFollowing', 'followChangesPerHourPerUser')); return Number.isFinite(value) && value > 0 ? value : 60; })()),
  windowMs: 60 * 60_000,
});

/** Every change to a person's audience lists together (api-limits.yaml caching.audienceLists). */
export const reserveAudienceListRateLimit = (userId: string): Promise<void> => {
  const value = Number(getApiCacheSetting('audienceLists', 'changesPerHourPerUser'));
  return reserveRequestRateLimits({
    name: 'audience_list', identities: [`user:${userId}`],
    limit: testSafeDefault(Number.isFinite(value) && value > 0 ? value : 300), windowMs: 60 * 60_000,
  });
};

export const reserveHomeFeedRateLimit = (userId: string): Promise<void> => {
  const value = Number(getApiCacheSetting('homeFeed', 'readsPerMinutePerUser'));
  return reserveRequestRateLimits({
    name: 'home_feed', identities: [`user:${userId}`],
    limit: testSafeDefault(Number.isFinite(value) && value > 0 ? value : 30), windowMs: 60_000,
  });
};

/** Places saved to a trip or for later, together (api-limits.yaml caching.savedPlaces). */
export const reserveSavePlaceRateLimit = (userId: string): Promise<void> => {
  const value = Number(getApiCacheSetting('savedPlaces', 'savesPerHourPerUser'));
  return reserveRequestRateLimits({
    name: 'save_place', identities: [`user:${userId}`],
    limit: testSafeDefault(Number.isFinite(value) && value > 0 ? value : 60), windowMs: 60 * 60_000,
  });
};

const storySetting = (key: string, fallback: number): number => {
  const value = Number(getApiCacheSetting('stories', key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
/** Story photos posted per person per day (api-limits.yaml caching.stories). */
export const reserveStoryPhotoLimit = (userId: string, photos: number): Promise<void> => reserveHttpRateLimitOrThrow({
  name: 'story_photo', identity: `user:${userId}`, limit: storySetting('photosPerDayPerUser', 20), windowMs: 24 * 60 * 60_000, units: photos,
});
export const reserveStoryReadRateLimit = (userId: string): Promise<void> => reserveRequestRateLimits({
  name: 'story_read', identities: [`user:${userId}`], limit: testSafeDefault(storySetting('readsPerMinutePerUser', 30)), windowMs: 60_000,
});

export const reserveUserBlockRateLimit = (userId: string): Promise<void> => reserveRequestRateLimits({
  name: 'user_block', identities: [`user:${userId}`],
  limit: testSafeDefault(userSafetySetting('blocksPerHourPerUser', 60)), windowMs: 60 * 60_000,
});
