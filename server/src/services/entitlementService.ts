import { clearCohortCache, isInFeatureCohort } from './featureCohorts';
import {
  getUserRole, setUserRole, writeAuditLog,
  getFeatureFlag, listFeatureFlags, setFeatureFlag,
  getCurrentUserTier, listTiers, getTierLimitValue, setUserTier,
  listFeatures, listTierEntitlements, upsertTierEntitlement,
  incrementUsageCounter, countActiveTripsForUser, countGroupMembers,
  appendUsageEvent,
  ensureCurrentUserTier, reserveGenerationIdempotency, getGenerationIdempotency,
  completeGenerationIdempotency, failGenerationIdempotency, countReservedOrCompletedUsage,
  getAdminSetting, setAdminSetting,
} from '../db';
import { UserRole, TierKey } from '../types';
import { logInfo, logError } from '../logger';
import { incrementMetric } from '../metrics';
import { getEnvValue } from '../env';
import { getFeatureFlagSeeds } from '../config/featureFlags';
import { EntitlementError } from '../errors';

const ADMIN_BOOTSTRAP_EMAILS = ['bryan.duerk@gmail.com', 'tristan.duerk@gmail.com'];
const SEEDED_TIER_BY_EMAIL: Record<string, TierKey> = {
  'vduerk@gmail.com': 'premium',
  'jobs.duerk@gmail.com': 'free',
};
const ADMIN_DEFAULT_TIER: TierKey = 'pro';

export const getSeededTierForEmail = (email: string | null | undefined): TierKey => {
  const normalized = String(email ?? '').trim().toLowerCase();
  return SEEDED_TIER_BY_EMAIL[normalized] ?? 'free';
};

/**
 * Called at every auth success path. Grants admin role on first login for bootstrap email addresses.
 * Idempotent: safe to call repeatedly; audit event written only on first grant.
 */
export const ensureAdminBootstrap = async (userId: string, email: string): Promise<void> => {
  const normalized = email.trim().toLowerCase();
  if (!ADMIN_BOOTSTRAP_EMAILS.includes(normalized)) return;

  const currentRole = await getUserRole(userId);
  if (currentRole !== 'admin') {
    await setUserRole(userId, 'admin');
    await writeAuditLog({
      actorUserId: null,
      targetUserId: userId,
      action: 'ADMIN_BOOTSTRAP_GRANTED',
      afterState: { email: normalized, role: 'admin' },
      reason: 'Automatic bootstrap grant on first login',
    });
    logInfo(`[entitlement] Admin bootstrap granted to ${normalized}`);
  }

  const currentTier = await getCurrentUserTier(userId);
  if (currentTier?.tierKey !== ADMIN_DEFAULT_TIER) {
    await setUserTier(userId, ADMIN_DEFAULT_TIER, 'system', null, 'Admin users are automatically assigned Pro tier');
  }
};

/**
 * Returns the user's current role from the database.
 * Used at token issuance to ensure JWT carries a fresh role.
 */
export const getUserRoleForToken = async (userId: string): Promise<UserRole> => {
  return getUserRole(userId);
};

/**
 * Seeds feature flags from the YAML config file into the database.
 * Only inserts flags that do not already exist — existing DB values are never overwritten.
 * Called once at startup after initDb().
 */
export const seedEntitlementDefaults = async (): Promise<void> => {
  const seeds = getFeatureFlagSeeds();
  if (Object.keys(seeds).length === 0) return;

  const existing = await listFeatureFlags();
  const existingKeys = new Set(existing.map(f => f.key));

  for (const [key, seed] of Object.entries(seeds)) {
    if (!existingKeys.has(key)) {
      await setFeatureFlag(key, seed.enabled, null);
      logInfo(`[entitlement] Seeded feature flag: ${key} = ${seed.enabled}`);
    }
  }

  const tiers = await listTiers();
  const features = await listFeatures();
  const tierByKey = new Map(tiers.map((tier) => [tier.key, tier]));
  const featureByKey = new Map(features.map((feature) => [feature.key, feature]));
  const entitlementSeeds: Array<[TierKey, string, boolean]> = [
    ['free', 'ai_itinerary_generation', true],
    ['free', 'csv_export', true],
    ['free', 'car_rentals', true],
    ['free', 'trip_sharing', true],
    ['free', 'trip_following', true],
    ['free', 'cost_tracking', true],
    ['free', 'receipt_scanning', false],
    ['free', 'multiple_groups', true],
    ['free', 'trip_creation', true],
    ['free', 'flight_parser', false],
    ['free', 'itinerary_document_import', false],
    ['premium', 'cost_tracking', true],
    ['premium', 'receipt_scanning', true],
    ['premium', 'flight_parser', true],
    ['premium', 'itinerary_document_import', true],
    ['pro', 'cost_tracking', true],
    ['pro', 'receipt_scanning', true],
    ['pro', 'flight_parser', true],
    ['pro', 'itinerary_document_import', true],
    // Connecting an outside model is free in every tier (MCP/A2A plan §6.6, decided 2026-12-09).
    ['free', 'agent_mcp_server', true], ['premium', 'agent_mcp_server', true], ['pro', 'agent_mcp_server', true],
    ['free', 'agent_a2a_server', true], ['premium', 'agent_a2a_server', true], ['pro', 'agent_a2a_server', true],
  ];
  for (const [tierKey, featureKey, isAllowed] of entitlementSeeds) {
    const tier = tierByKey.get(tierKey);
    const feature = featureByKey.get(featureKey);
    if (!tier || !feature) continue;
    await upsertTierEntitlement(tier.id, feature.id, isAllowed);
  }

  for (const [key, value] of [
    ['shadow_parse_sample_rate_percent', '10'],
    ['shadow_parse_monthly_budget_usd', '20'],
    ['ai_aggregation_run_hour_utc', '3'],
    ['ingestion_parsing_promotion_quality_delta_min', '1'],
    ['ingestion_parsing_promotion_validation_error_max', '0'],
    ['recommendation_weight_quality_ingestion_llm_extract', '0.7'],
    ['recommendation_weight_cost_ingestion_llm_extract', '0.3'],
    ['recommendation_min_delta_threshold', '0.05'],
  ] as const) {
    if (!(await getAdminSetting(key))) {
      await setAdminSetting({ key, value, updatedBy: null });
    }
  }
};

const parseStartupFeatureFlagOverrides = (): string[] => {
  const raw = getEnvValue('STARTUP_FORCE_ENABLE_FEATURE_FLAGS', { defaultValue: '' }) || '';
  return raw
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
};

export const applyStartupFeatureFlagOverrides = async (): Promise<void> => {
  const flagsToEnable = parseStartupFeatureFlagOverrides();
  if (flagsToEnable.length === 0) {
    return;
  }

  for (const key of flagsToEnable) {
    const current = await getFeatureFlag(key);
    if (current?.enabled) {
      logInfo(`[entitlement] Startup feature flag already enabled: ${key}`);
      continue;
    }
    await setFeatureFlag(key, true, null);
    logInfo(`[entitlement] Startup feature flag override enabled: ${key}`);
  }
};

// ---------------------------------------------------------------------------
// Feature flag checks
// ---------------------------------------------------------------------------

// Simple 60-second in-process cache — DB is authoritative, cache reduces per-request load.
const flagCache = new Map<string, { enabled: boolean; expiresAt: number }>();
const FLAG_CACHE_TTL_MS = 60_000;
const FAIL_CLOSED_FLAGS = new Set([
  // Step 3 of docs/social-feed-and-stories-plan.md: public profiles and blog follows stay off with no DB row.
  'blog_following',
  // Step 4: with no row, list-limited posts stay hidden from followers and lists can't be used.
  'blog_audience_lists',
  // Step 5: the Home feed.
  'home_feed',
  'save_to_trip',
  'trip_stories',
  // Sends photos to an AI provider and costs money: never on without a row.
  'trip_blog_ai_drafts',
  'trip_blog_day_editor',
  'planning_optimize_order',
  // External geocoding contacts a provider and the native renderer needs a compatible binary;
  // a missing row must never turn either on (planning_geocoding still also needs reviewed config).
  'planning_geocoding', 'planning_native_map',
  'planning_web_map', 'planning_day_order', 'planning_auto_assign', 'planning_nearby', 'planning_locate_items', 'planning_trip_inspiration', 'planning_notifications', 'planning_structured_import', 'trip_bundle',
  'feature_ingest_forwarded_mailbox',
  'packing_lists_v2',
  'itinerary_block_cache',
  'itinerary_block_cache_reads',
  'itinerary_block_cache_writes',
  'itinerary_block_cache_llm_binding',
  'itinerary_block_cache_stale_revalidate',
  'itinerary_corpus_authoring',
  'itinerary_corpus_promotion',
  'itinerary_cache_prepopulation',
  'itinerary_practical_notes',
  'itinerary_road_trip_lite',
  'itinerary_day_variants',
  'itinerary_timed_route_days',
  'itinerary_live_route_conditions',
  'itinerary_live_weather_variants',
  'itinerary_anchor_schedule_verification',
  'itinerary_document_import',
  // MCP/A2A plan: every agent surface stays off until switched on, even with no DB row.
  'agent_mcp_server', 'agent_a2a_server', 'agent_direct_apply', 'agent_share_requests', 'agent_a2a_planners', 'agent_blog_photos', 'agent_blog_photo_uploads',
  // Needs Google Cloud set up first (docs/operations/feature-activation.md).
  'google_photos_picker',
  // Explicitly "off until infra is provisioned" — see feature-flags.yaml's description
  // (GOOGLE_STATIC_MAPS_API_KEY / GOOGLE_MAPS_API_KEY). An unseeded DB row must default
  // to off, not on, or a deployment whose seeding pass hasn't caught up yet silently
  // exposes the map before anyone's decided to turn it on.
  'trip_day_map',
  // Phase 2 of docs/trip-blog-social-implementation-plan.md — the trip blog social layer writes
  // user-generated content (reactions, comments, mentions) into a new schema; the general
  // fail-open convention would let a missing DB row silently turn commenting *on* rather than
  // off, which is the wrong default for a write surface with no moderation history yet. See
  // docs/trip-blog-social-architecture.md §9.1.
  'trip_blog_social_layer',
  'trip_blog_reactions',
  'trip_blog_comments',
  'trip_blog_mentions',
  'trip_blog_public_engagement',
  'trip_blog_day_map_render',
  'notifications_in_app',
  'notifications_outbox_enabled',
  'notifications_push',
  // Blocking accounts without a declared date of birth would lock out app
  // builds that predate the prompt, so an unseeded row must default to off.
  'age_gate_enforcement',
  'analytics_collection_enabled',
  'diagnostics_user_linked_enabled',
  'notifications_web_push',
  'notifications_email',
  'trip_blog_caption_ai',
  'trip_blog_audio',
  'trip_blog_audio_transcription',
  'trip_blog_mobile_share_ios',
  'trip_blog_mobile_share_android',
  'trip_blog_search',
  'trip_blog_places',
  'trip_blog_offline_queue',
  'trip_blog_trip_awards',
  'trip_blog_keepsake_export',
  'trip_blog_nudges',
  // Completion prompts create a new notification and authoring entry point; do not expose that
  // workflow on deployments where its feature-flag seed has not arrived yet.
  'activity_recap',
  // Unlike ai_assistant_guide (read-only Q&A, fail-open), this flag gates the
  // on-device assistant proposing real mutations (addActivity/updateItineraryStatus).
  // An unseeded DB row must not silently enable AI-driven writes on a fresh or
  // misconfigured deployment.
  'ai_assistant_actions',
  // MCP/A2A plan Phase 1: drafts replace the generator's direct writes and add a new apply path
  // into live trips. A deployment whose seed has not arrived must keep today's behavior.
  'itinerary_drafts',
]);

/**
 * Returns whether a feature flag is enabled.
 * Checks DB with a 60-second in-process TTL cache.
 * Preserves the platform's fail-open behavior for established flags, while
 * rollout-sensitive cache/provider flags fail closed when their DB row is absent.
 */
export const isFeatureEnabled = async (key: string, userId?: string, _role?: string): Promise<boolean> => {
  const cached = flagCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.enabled && await isInFeatureCohort(key, userId);
  }
  const flag = await getFeatureFlag(key);
  // New write/provider features are explicit rollout flags; an absent row
  // must not accidentally expose them on an older deployment.
  const enabled = flag?.enabled ?? (FAIL_CLOSED_FLAGS.has(key) ? false : true);
  flagCache.set(key, { enabled, expiresAt: Date.now() + FLAG_CACHE_TTL_MS });
  return enabled && await isInFeatureCohort(key, userId);
};

// Raw rows, for callers whose default for a missing row differs from isFeatureEnabled's. Same 60-second lifetime.
const flagRowCache = new Map<string, { flag: Awaited<ReturnType<typeof getFeatureFlag>>; expiresAt: number }>();

/** A feature flag's row (null when absent), cached like isFeatureEnabled so polled endpoints don't read it each time. */
export const getCachedFeatureFlag = async (key: string): Promise<Awaited<ReturnType<typeof getFeatureFlag>>> => {
  const cached = flagRowCache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.flag;
  const flag = await getFeatureFlag(key);
  flagRowCache.set(key, { flag, expiresAt: Date.now() + FLAG_CACHE_TTL_MS });
  return flag;
};

export const clearFeatureFlagCacheForTesting = (): void => {
  if (process.env.NODE_ENV === 'test') {
    flagCache.clear();
    flagRowCache.clear();
    clearCohortCache();
  }
};

// ---------------------------------------------------------------------------
// Tier resolution
// ---------------------------------------------------------------------------

/**
 * Returns the active tier key for a user. Defaults to 'free' if no row exists.
 */
export const getUserTierKey = async (userId: string): Promise<TierKey> => {
  await ensureCurrentUserTier(userId, 'free');
  const userTier = await getCurrentUserTier(userId);
  return (userTier?.tierKey ?? 'free') as TierKey;
};

// ---------------------------------------------------------------------------
// Limit resolution — rank-based inheritance
// ---------------------------------------------------------------------------

// Tier data rarely changes; cache the full list for 5 minutes.
let tiersCache: { tiers: Awaited<ReturnType<typeof listTiers>>; expiresAt: number } | null = null;
const TIERS_CACHE_TTL_MS = 5 * 60_000;

const getCachedTiers = async () => {
  if (tiersCache && Date.now() < tiersCache.expiresAt) return tiersCache.tiers;
  const tiers = await listTiers();
  tiersCache = { tiers, expiresAt: Date.now() + TIERS_CACHE_TTL_MS };
  return tiers;
};

/**
 * Resolves the effective limit value for a user and limit key using tier rank inheritance.
 * Walks from the user's tier rank down to rank 1, returning the first explicit row found.
 * Returns -1 for unlimited, null if no limit row exists anywhere in the inheritance chain.
 */
export const getEffectiveLimit = async (userId: string, limitKey: string): Promise<number | null> => {
  await ensureCurrentUserTier(userId, 'free');
  const userTier = await getCurrentUserTier(userId);
  if (!userTier) return null;

  const allTiers = await getCachedTiers();
  const userTierRank = allTiers.find(t => t.id === userTier.tierId)?.rank ?? 0;

  // Walk from user's rank down to lowest rank (highest rank = most permissive)
  const eligibleTiers = allTiers
    .filter(t => t.rank <= userTierRank)
    .sort((a, b) => b.rank - a.rank);

  for (const tier of eligibleTiers) {
    const value = await getTierLimitValue(tier.id, limitKey);
    if (value !== null) return value;
  }
  return null;
};

export const getLimit = async (userId: string, limitKey: string): Promise<number | null> => {
  const limit = await getEffectiveLimit(userId, limitKey);
  return limit === -1 ? Number.POSITIVE_INFINITY : limit;
};

// ---------------------------------------------------------------------------
// Tier entitlement checks
// ---------------------------------------------------------------------------

// Cache feature list (features table) for 5 minutes — stable data.
let featuresCache: { features: Awaited<ReturnType<typeof listFeatures>>; expiresAt: number } | null = null;
const FEATURES_CACHE_TTL_MS = 5 * 60_000;

const getCachedFeatures = async () => {
  if (featuresCache && Date.now() < featuresCache.expiresAt) return featuresCache.features;
  const features = await listFeatures();
  featuresCache = { features, expiresAt: Date.now() + FEATURES_CACHE_TTL_MS };
  return featuresCache.features;
};

/**
 * Returns whether a user is entitled to use a feature based on their tier.
 * Checks both the feature flag (deployment toggle) and tier entitlement.
 *
 * - Feature flag: admin is NOT exempt — if the flag is off, nobody uses it.
 * - Tier entitlement: admin bypasses (always allowed when flag is on).
 *
 * Throws EntitlementError on denial; returns void on success.
 */
export const assertCanUseFeature = async (
  userId: string,
  featureKey: string,
  role: UserRole
): Promise<void> => {
  // 1. Feature flag — no bypass, even for admins.
  const flagEnabled = await isFeatureEnabled(featureKey, userId, role);
  if (!flagEnabled) {
    incrementMetric('feature_access_denied', { featureKey, reason: 'flag_disabled' });
    throw new EntitlementError('FEATURE_DISABLED', `Feature '${featureKey}' is currently disabled`, { featureKey });
  }

  // 2. Tier entitlement — admin bypasses.
  if (role === 'admin') return;

  const features = await getCachedFeatures();
  const feature = features.find(f => f.key === featureKey);
  if (!feature) {
    // Unknown feature key — fail-open. No explicit deny configured means allowed.
    return;
  }

  await ensureCurrentUserTier(userId, 'free');
  const userTier = await getCurrentUserTier(userId);
  if (!userTier) return; // No tier row — treat as free; if free has no explicit deny, allow by default.

  const allTiers = await getCachedTiers();
  const userTierRank = allTiers.find(t => t.id === userTier.tierId)?.rank ?? 0;
  const eligibleTiers = allTiers
    .filter((tier) => tier.rank <= userTierRank)
    .sort((a, b) => b.rank - a.rank);
  let resolvedAllowance: boolean | null = null;
  for (const tier of eligibleTiers) {
    const entitlements = await listTierEntitlements(tier.id);
    const entry = entitlements.find((item) => item.featureId === feature.id);
    if (entry) {
      resolvedAllowance = entry.isAllowed;
      break;
    }
  }

  if (resolvedAllowance === false) {
    incrementMetric('feature_access_denied', { featureKey, reason: 'tier_not_entitled' });
    throw new EntitlementError(
      'FEATURE_NOT_ENTITLED',
      `Your current plan does not include access to '${featureKey}'`,
      { featureKey }
    );
  }
};

export const canUseFeature = async (userId: string, featureKey: string, role: UserRole = 'user'): Promise<boolean> => {
  try {
    await assertCanUseFeature(userId, featureKey, role);
    return true;
  } catch (err) {
    if (err instanceof EntitlementError) return false;
    throw err;
  }
};

// ---------------------------------------------------------------------------
// Active trip limit
// ---------------------------------------------------------------------------

/**
 * Checks whether a user can create a new active trip.
 * Admin bypasses the trip count limit.
 * Throws EntitlementError if the limit is reached.
 */
export const assertUnderActiveTripLimit = async (userId: string, role: UserRole): Promise<void> => {
  if (role === 'admin') return;

  const limit = await getEffectiveLimit(userId, 'max_active_trips');
  if (limit === null || limit === -1) return; // No limit or unlimited

  const current = await countActiveTripsForUser(userId);
  if (current >= limit) {
    throw new EntitlementError(
      'TIER_LIMIT_REACHED',
      `You have reached the active trip limit of ${limit} for your current plan`,
      { limitKey: 'max_active_trips' }
    );
  }
};

// ---------------------------------------------------------------------------
// Traveler limit
// ---------------------------------------------------------------------------

/**
 * Checks whether a user can add another member to a group (trip traveler limit).
 * Admin bypasses the check.
 * Throws EntitlementError if the limit is reached.
 */
export const assertUnderTravelerLimit = async (userId: string, groupId: string, role: UserRole): Promise<void> => {
  if (role === 'admin') return;

  const limit = await getEffectiveLimit(userId, 'max_travelers_per_trip');
  if (limit === null || limit === -1) return; // No limit or unlimited

  const current = await countGroupMembers(groupId);
  if (current >= limit) {
    throw new EntitlementError(
      'TIER_LIMIT_REACHED',
      `You have reached the traveler limit of ${limit} for your current plan`,
      { limitKey: 'max_travelers_per_trip' }
    );
  }
};

// ---------------------------------------------------------------------------
// AI generation counter
// ---------------------------------------------------------------------------

/**
 * Atomically increments the AI generation counter for a user within a billing window.
 * Admin bypasses the limit check (counter is still incremented for observability).
 * Throws EntitlementError if the limit is reached (non-admin only).
 *
 * @param userId      User performing the generation
 * @param windowKey   UTC billing window key, e.g. "2026-03"
 * @param role        User role — admin bypasses limit
 */
export const assertAndIncrementGenerationCount = async (
  userId: string,
  windowKey: string,
  role: UserRole
): Promise<void> => {
  const limit = await getEffectiveLimit(userId, 'ai_itinerary_generations_per_month');
  if (role === 'admin' || limit === null || limit === -1) return;
  const current = await countReservedOrCompletedUsage(userId, 'ai_itinerary_generations', windowKey);
  if (current > limit) {
    throw new EntitlementError(
      'TIER_LIMIT_REACHED',
      `You have reached the AI itinerary generation limit of ${limit} for this month`,
      { limitKey: 'ai_itinerary_generations_per_month' }
    );
  }
};

export const recordUsage = async (
  userId: string,
  usageKey: string,
  amount = 1,
  metadata?: { windowKey?: string | null; [key: string]: unknown }
): Promise<void> => {
  const windowKey = metadata?.windowKey ?? 'all-time';
  await incrementUsageCounter(userId, usageKey, windowKey, amount);
  if (windowKey !== 'all-time') {
    await incrementUsageCounter(userId, usageKey, 'all-time', amount);
  }
  await appendUsageEvent(userId, usageKey, amount, metadata ?? null);
};

export const reserveGenerationUsage = async (params: {
  userId: string;
  tripId: string;
  role: UserRole;
  windowKey: string;
  idempotencyKey: string;
}): Promise<
  | { status: 'reserved'; key: string }
  | { status: 'completed'; responseBody: Record<string, unknown> | null }
  | { status: 'pending' }
> => {
  const existing = await getGenerationIdempotency(params.idempotencyKey);
  if (existing?.userId === params.userId) {
    if (existing.status === 'completed') {
      return { status: 'completed', responseBody: existing.responseBody ?? null };
    }
    if (existing.status === 'pending') {
      return { status: 'pending' };
    }
  }
  const reservation = await reserveGenerationIdempotency({
    key: params.idempotencyKey,
    userId: params.userId,
    tripId: params.tripId,
    usageKey: 'ai_itinerary_generations',
    windowKey: params.windowKey,
    ttlSeconds: 3600,
  });
  if (!reservation.created) {
    const current = reservation.record;
    if (current?.userId === params.userId && current.status === 'completed') {
      return { status: 'completed', responseBody: current.responseBody ?? null };
    }
    return { status: 'pending' };
  }
  try {
    await assertAndIncrementGenerationCount(params.userId, params.windowKey, params.role);
  } catch (err) {
    await failGenerationUsage(params.idempotencyKey, (err as Error).message);
    throw err;
  }
  return { status: 'reserved', key: params.idempotencyKey };
};

export const finalizeGenerationUsage = async (params: {
  userId: string;
  windowKey: string;
  idempotencyKey: string;
  responseBody: Record<string, unknown>;
}): Promise<void> => {
  await completeGenerationIdempotency(params.idempotencyKey, params.responseBody);
  await recordUsage(params.userId, 'ai_itinerary_generations', 1, { windowKey: params.windowKey });
};

export const failGenerationUsage = async (idempotencyKey: string, errorMessage: string): Promise<void> => {
  try {
    await failGenerationIdempotency(idempotencyKey, errorMessage);
  } catch (err) {
    logError('[entitlement] Failed to mark generation reservation as failed', err);
  }
};
