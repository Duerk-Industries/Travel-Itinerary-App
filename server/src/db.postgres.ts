import { MEMBER_ITEM_RULES, planMemberRemoval } from './utils/memberRemoval';
import { validateSpendBatch, validateActualSpend } from './utils/apiSpendValidation';
import { memoryPlanningRevision, trackMemoryPlanningWrites } from './services/planningMemoryRevision';
import { AsyncLocalStorage } from 'async_hooks';
// server/src/db.ts
import type {
  AnalyticsEventRecord,
  ContentReport,
  ContentReportState,
  ContentReportTargetKind,
  UserBlock,
  AudienceList,
  BlogFollow,
  ErasureScope,
  ErasureTombstone,
  JobLease,
  PrivacyChoiceEventRecord,
  PrivacyErasureJob,
  PrivacyPreferences,
  PrivacyPreferenceUpdate,
  PrivacyRightsRequest,
  ProviderCostLedgerEntry,
  ProviderInvoiceRecord,
  UserAgeVerificationRecord,
  UserItineraryMetricSummary,
} from './types';
import { scrubIdentity } from './utils/scrubIdentity';
import { classifyEmailOwnership, emailTakenError, isGoogleEmailConfirmed, isUnclaimedFamilyProfile, type EmailOwnership } from './utils/emailOwnership';
import { Pool, PoolClient } from 'pg';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'crypto';
import {
  Flight,
  Group,
  GroupMember,
  Trait,
  Trip,
  User,
  UserRole,
  WebUser,
  Lodging,
  Activity,
  CarRental,
  Itinerary,
  ItineraryDetail,
  ItineraryDetailKind,
  ItineraryChecklistItem,
  PlaceDetailsCache,
  LocationRecord,
  AttractionCatalogEntry,
  AttractionShortlistBlob,
  ItineraryPlanCacheEntry,
  AttractionDurationMetadata,
  TripActivity,
  TripActivityType,
  TripComment,
  Tier,
  Feature,
  TierEntitlement,
  TierLimit,
  UserTier,
  FeatureFlag,
  UsageCounter,
  AuditLogEntry,
  AuditAction,
  TripChatMessage,
  TripMessageRead,
  PackingListItem,
  PackingListTraveler,
  TripPackingList,
  PackingPreset,
  PackingPresetPreference,
  PackingListV2Trip,
  PackingListV2DisplayGroup,
  PackingListV2SourceKind,
  BillingCustomer,
  BillingNotification,
  BillingTrialUsage,
  BillingSubscription,
  StripeWebhookEvent,
  BillingPlanKey,
  BillingSubscriptionStatus,
  BillingSubscriptionScope,
  WebhookProcessingStatus,
  BillingPlanConfig,
  BillingPriceHistory,
  AiProviderConfig,
  AdminSetting,
  AiAnalyticsMetric,
  AiAnalyticsMetricTable,
  AiAnalyticsPeriodType,
  AiExperiment,
  AiExperimentAssignment,
  AiAbTestMetric,
  AiProviderCertification,
  AiRecommendation,
  ItineraryGenerationMetrics,
  ItineraryComparison,
} from './types';
import { logError, logInfo } from './logger';
import { getEnvFlag, getEnvValue } from './env';
import { downloadAirportDatasetForDailyRefresh } from './apis/airportDatasetCallers';
import { AIRPORT_SEARCH_RESULT_LIMIT, mergeAirportSearchResults, normalizeAirportDataset } from './services/airportCatalog';
import fs from 'fs';
import path from 'path';
import { getReservedUsernames } from './config/authFlags';
import { getApiLimitsConfig } from './config/apiLimits';
import { DEFAULT_PACKING_LIST_ITEMS } from './config/defaultPackingList';
import { normalizePackingLabel } from './utils/packingListNormalize';
import { orderDayActivities } from './utils/dayOrder';
import { ActivityBlockSchema, LocationProfileSchema, type ActivityBlock, type LocationProfile } from './schemas/itineraryCacheSchemas';


type PoolCtor = typeof Pool;
let PoolFactory: PoolCtor = Pool;
let pool: Pool | null = null;
type QueryRunner = Pick<Pool, 'query'>;

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const formatDate = (value: any, format?: string) => {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, typeof format === 'string' && /HH/i.test(format) ? 19 : 10);
};
const FOLLOW_CODE_LENGTH = 6;
const FOLLOW_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TRIP_SHARE_TOKEN_BYTES = 24;
const normalizeEmail = (value: string): string => value.trim().toLowerCase();
const normalizeLoginIdentifier = (value: string): string => value.trim().toLowerCase();
const isEmailLikeIdentifier = (value: string): boolean => value.includes('@');
const USERNAME_MAX_LEN = 30;
const USERNAME_ALLOWED_REGEX = /^[a-z0-9_-]{1,30}$/;

const normalizeUsername = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '')
    .slice(0, USERNAME_MAX_LEN);

const extractEmailLocalPart = (email: string): string => {
  const normalized = normalizeEmail(email);
  const local = normalized.split('@')[0] ?? normalized;
  return normalizeUsername(local);
};

const buildUsernameBase = (firstName: string, lastName: string, email: string): string => {
  const combined = normalizeUsername(`${firstName}${lastName}`);
  if (combined.length > 0) return combined;
  const local = extractEmailLocalPart(email);
  if (local.length > 0) return local;
  return 'user';
};

const appendUsernameSuffix = (base: string, suffix: number): string => {
  const suffixText = String(suffix);
  const maxBaseLength = USERNAME_MAX_LEN - suffixText.length;
  const truncatedBase = base.slice(0, Math.max(1, maxBaseLength));
  return `${truncatedBase}${suffixText}`;
};

const isReservedUsername = (value: string): boolean => {
  const reserved = getReservedUsernames();
  return reserved.includes(value.toLowerCase());
};

const isUsernameAvailable = async (p: QueryRunner, normalizedUsername: string, excludeUserId?: string): Promise<boolean> => {
  const { rows } = await p.query<{ id: string }>(
    `SELECT id
     FROM users
     WHERE username_normalized = $1
       AND ($2::uuid IS NULL OR id <> $2)
     LIMIT 1`,
    [normalizedUsername, excludeUserId ?? null]
  );
  return rows.length === 0;
};

const generateUniqueUsername = async (
  p: QueryRunner,
  firstName: string,
  lastName: string,
  email: string,
  preferredUsername?: string,
  excludeUserId?: string
): Promise<string> => {
  const normalizedPreferred = preferredUsername ? normalizeUsername(preferredUsername) : '';
  let base = normalizedPreferred || buildUsernameBase(firstName, lastName, email);
  if (!base) base = 'user';

  let candidate = base.slice(0, USERNAME_MAX_LEN);
  let counter = 2;
  while (
    !USERNAME_ALLOWED_REGEX.test(candidate) ||
    isReservedUsername(candidate) ||
    !(await isUsernameAvailable(p, candidate, excludeUserId))
  ) {
    candidate = appendUsernameSuffix(base, counter);
    counter += 1;
    if (counter > 100000) {
      throw new Error('Unable to generate a unique username');
    }
  }
  return candidate;
};

const generateFollowCode = (): string => {
  const bytes = randomBytes(FOLLOW_CODE_LENGTH);
  let out = '';
  for (let i = 0; i < FOLLOW_CODE_LENGTH; i += 1) {
    out += FOLLOW_CODE_CHARS[bytes[i] % FOLLOW_CODE_CHARS.length];
  }
  return out;
};

const generateTripShareToken = (): string => randomBytes(TRIP_SHARE_TOKEN_BYTES).toString('base64url');

const TRIP_ACTIVITY_TYPES: TripActivityType[] = [
  'TRIP_CREATED',
  'FOLLOW_ADDED',
  'FOLLOW_REMOVED',
  'ITINERARY_ITEM_ADDED',
  'ITINERARY_ITEM_UPDATED',
  'ITINERARY_ITEM_DELETED',
  'FLIGHT_ADDED',
  'LODGING_ADDED',
  'TOUR_ADDED',
  'NOTE_ADDED',
  'ITINERARY_DRAFT_SHARED',
];

const normalizePackingText = (value: string): string => value.trim().replace(/\s+/g, ' ');

const normalizePackingKey = (category: string, label: string): string =>
  `${normalizePackingText(category).toLowerCase()}::${normalizePackingText(label).toLowerCase()}`;

const sanitizePackingItems = (items: Array<{ id?: string; category?: unknown; label?: unknown }>): Array<{ id?: string; category: string; label: string; position: number }> => {
  const seen = new Set<string>();
  const sanitized: Array<{ id?: string; category: string; label: string; position: number }> = [];
  for (const item of Array.isArray(items) ? items : []) {
    const category = typeof item.category === 'string' ? normalizePackingText(item.category) : '';
    const label = typeof item.label === 'string' ? normalizePackingText(item.label) : '';
    if (!category || !label) continue;
    const key = normalizePackingKey(category, label);
    if (seen.has(key)) continue;
    seen.add(key);
    sanitized.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : undefined,
      category,
      label,
      position: sanitized.length,
    });
  }
  return sanitized;
};

export const setPoolFactory = (factory: PoolCtor): void => {
  PoolFactory = factory;
  // Reset to ensure new connections use the overridden Pool implementation.
  if (pool) {
    pool.end().catch(() => undefined);
    pool = null;
  }
};


const planningTransaction = new AsyncLocalStorage<PoolClient>();
/** Adapter-owned transaction context: nested domain helpers use the same client. */
export const withPlanningTransaction = async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
  const active = planningTransaction.getStore();
  if (active) return work(active);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await planningTransaction.run(client, () => work(client));
    await client.query('COMMIT'); return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
};

function getPool(): Pool {
  const active = planningTransaction.getStore();
  if (active) return active as unknown as Pool;
  if (!pool) {
    const cs = getEnvValue('DATABASE_URL');


    // Fail fast with a clear error instead of the SCRAM message
    if (typeof cs !== 'string' || cs.trim().length === 0) {
      throw new Error(
        `DATABASE_URL is missing or not a string. Got type=${typeof cs}, value=${String(
          cs
        )}. Set DATABASE_URL in server/.env (or root .env) before starting the server.`
      );
    }

    if (typeof cs === 'string' && cs.startsWith('pg-mem://')) {
      const { newDb, DataType } = require('pg-mem') as typeof import('pg-mem');
      const { randomUUID } = require('crypto') as typeof import('crypto');
      const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true });
      const pgMem = db.adapters.createPg();
      db.public.registerFunction({ name: 'to_char', args: [DataType.date, DataType.text], returns: DataType.text, implementation: formatDate });
      db.public.registerFunction({ name: 'to_char', args: [DataType.timestamp, DataType.text], returns: DataType.text, implementation: formatDate });
      const leastDate = (a: Date | string | null, b: Date | string | null) => {
        if (a == null) return b;
        if (b == null) return a;
        return new Date(a).getTime() <= new Date(b).getTime() ? a : b;
      };
      db.public.registerFunction({ name: 'least', args: [DataType.timestamp, DataType.timestamp], returns: DataType.timestamp, implementation: leastDate });
      db.public.registerFunction({ name: 'least', args: [DataType.timestamptz, DataType.timestamptz], returns: DataType.timestamptz, implementation: leastDate });
      db.public.registerFunction({ name: 'trim', args: [DataType.text], returns: DataType.text, implementation: (value: string | null) => (value ?? '').trim() });
      db.public.registerFunction({
        name: 'nullif',
        args: [DataType.text, DataType.text],
        returns: DataType.text,
        implementation: (value: string | null, compare: string | null) => {
          if (value == null) return null;
          return value === compare ? null : value;
        },
      });
      db.public.registerFunction({
        name: 'replace',
        args: [DataType.text, DataType.text, DataType.text],
        returns: DataType.text,
        implementation: (value: string | null, find: string | null, replaceWith: string | null) => {
          if (value == null || find == null || replaceWith == null) return value;
          return value.split(find).join(replaceWith);
        },
      });
      // impure: without it pg-mem may evaluate the call once and reuse the same UUID for every row.
      db.public.registerFunction({ name: 'uuid_generate_v4', args: [], returns: DataType.uuid, implementation: () => randomUUID(), impure: true });
      PoolFactory = pgMem.Pool;
    }

    pool = new PoolFactory({ connectionString: cs });
    if (getEnvFlag('USE_IN_MEMORY_DB') || cs.startsWith('pg-mem://')) pool = trackMemoryPlanningWrites(pool);
  }
  return pool;
}

// Narrow query escape hatch for feature-specific repositories. Keeping this
// small and server-only avoids leaking the pool into route handlers while
// allowing independently versioned domains such as the trip blog to use the
// same transaction and adapter lifecycle.
export const queryBlog = async <T extends import('pg').QueryResultRow = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }> => {
  const result = await getPool().query<T>(sql, params as any);
  return { rows: result.rows, rowCount: result.rowCount ?? 0 };
};

// Feature repositories occasionally need several related writes to commit as one unit. Keep the
// pool private while exposing a narrowly scoped transaction runner that shares the same adapter
// lifecycle as queryBlog (including pg-mem in tests).
export const withBlogTransaction = async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const closePool = async (): Promise<void> => {
  if (pool) {
    await pool.end();
    pool = null;
  }
};

const seedUniversalPackingDefaults = async (p: QueryRunner): Promise<void> => {
  const existing = await p.query(`SELECT COUNT(*)::int as count FROM universal_packing_list_items`);
  if (Number(existing.rows[0]?.count ?? 0) > 0) return;
  for (let index = 0; index < DEFAULT_PACKING_LIST_ITEMS.length; index += 1) {
    const item = DEFAULT_PACKING_LIST_ITEMS[index];
    await p.query(
      `INSERT INTO universal_packing_list_items (id, category, label, position)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (category, label) DO NOTHING`,
      [randomUUID(), item.category, item.label, index]
    );
  }
};

const ensurePackingListForUserWithRunner = async (p: QueryRunner, userId: string): Promise<void> => {
  const existing = await p.query(`SELECT 1 FROM user_packing_list_items WHERE user_id = $1 LIMIT 1`, [userId]);
  if (existing.rowCount) return;
  const defaults = await p.query<{ category: string; label: string; position: number }>(
    `SELECT category, label, position
     FROM universal_packing_list_items
     ORDER BY position, category, label`
  );
  for (const item of defaults.rows) {
    await p.query(
      `INSERT INTO user_packing_list_items (id, user_id, category, label, position)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, category, label) DO NOTHING`,
      [randomUUID(), userId, item.category, item.label, Number(item.position ?? 0)]
    );
  }
};

const backfillUserPackingLists = async (p: QueryRunner): Promise<void> => {
  let usersWithoutLists;
  try {
    usersWithoutLists = await p.query<{ id: string }>(
      `SELECT u.id
       FROM users u
       WHERE NOT EXISTS (
         SELECT 1 FROM user_packing_list_items up WHERE up.user_id = u.id
       )`
    );
  } catch (err) {
    const message = String((err as Error)?.message ?? '');
    if (/column "?u\.id"? does not exist|column "?id"? does not exist/i.test(message)) {
      return;
    }
    throw err;
  }
  for (const user of usersWithoutLists.rows) {
    await ensurePackingListForUserWithRunner(p, user.id);
  }
};

const mergeUserPackingListIntoTripWithRunner = async (p: QueryRunner, tripId: string, userId: string): Promise<void> => {
  await ensurePackingListForUserWithRunner(p, userId);
  const existingRows = await p.query<{ category: string; label: string; position: number }>(
    `SELECT category, label, position FROM trip_packing_list_items WHERE trip_id = $1`,
    [tripId]
  );
  const existing = new Set(existingRows.rows.map((row) => normalizePackingKey(row.category, row.label)));
  let nextPosition = existingRows.rows.reduce((max, row) => Math.max(max, Number(row.position ?? 0)), -1) + 1;
  const userItems = await p.query<PackingListItem>(
    `SELECT id, category, label, position FROM user_packing_list_items WHERE user_id = $1 ORDER BY position, category, label`,
    [userId]
  );
  for (const item of userItems.rows) {
    const key = normalizePackingKey(item.category, item.label);
    if (existing.has(key)) continue;
    existing.add(key);
    await p.query(
      `INSERT INTO trip_packing_list_items (id, trip_id, category, label, normalized_label, position, source_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT DO NOTHING`,
      [randomUUID(), tripId, normalizePackingText(item.category), normalizePackingText(item.label), normalizePackingLabel(item.label), nextPosition, userId]
    );
    nextPosition += 1;
  }
};

const ensureTripPackingListWithRunner = async (p: QueryRunner, tripId: string): Promise<void> => {
  const existing = await p.query(`SELECT 1 FROM trip_packing_list_items WHERE trip_id = $1 LIMIT 1`, [tripId]);
  if (existing.rowCount) return;
  const members = await p.query<{ userId: string }>(
    `SELECT gm.user_id as "userId"
     FROM trips t
     JOIN group_members gm ON gm.group_id = t.group_id
     WHERE t.id = $1 AND gm.user_id IS NOT NULL AND gm.removed_at IS NULL
     ORDER BY gm.created_at`,
    [tripId]
  );
  for (const member of members.rows) {
    await mergeUserPackingListIntoTripWithRunner(p, tripId, member.userId);
  }
  const added = await p.query(`SELECT 1 FROM trip_packing_list_items WHERE trip_id = $1 LIMIT 1`, [tripId]);
  if (added.rowCount) return;
  await p.query(
    `INSERT INTO trip_packing_list_items (id, trip_id, category, label, position)
     SELECT uuid_generate_v4(), $1, category, label, position
     FROM universal_packing_list_items
     ORDER BY position, category, label`,
    [tripId]
  );
};

const mergeUserPackingListIntoGroupTripsWithRunner = async (p: QueryRunner, groupId: string, userId: string): Promise<void> => {
  const trips = await p.query<{ id: string }>(`SELECT id FROM trips WHERE group_id = $1`, [groupId]);
  for (const trip of trips.rows) {
    await mergeUserPackingListIntoTripWithRunner(p, trip.id, userId);
  }
};

// Initialize database schema, migrations, and seed airport data on startup.
export const initDb = async (): Promise<void> => {
  const p = getPool();

  // Skip or ignore extension creation when running against in-memory pg-mem.
  try {
    await p.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";');
  } catch (err) {
    if (process.env.USE_IN_MEMORY_DB === '1' || process.env.NODE_ENV === 'test') {
      // pg-mem doesn't support extensions; safe to skip in tests.
    } else {
      throw err;
    }
  }


  await p.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      username TEXT,
      username_normalized TEXT,
      provider TEXT NOT NULL,
      google_id TEXT,
      picture TEXT,
      first_name TEXT,
      last_name TEXT,
      email_verified BOOLEAN DEFAULT TRUE,
      email_verified_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_id TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS picture TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS username_normalized TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT TRUE;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_internal_canary BOOLEAN NOT NULL DEFAULT FALSE;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS date_of_birth DATE;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS age_verification_source TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS age_verified_at TIMESTAMPTZ;`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_normalized ON users(username_normalized);`);


  await p.query(`
    CREATE TABLE IF NOT EXISTS web_users (
      id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      email TEXT UNIQUE NOT NULL,
      first_name TEXT NOT NULL,
      middle_name TEXT,
      last_name TEXT NOT NULL,
      home_address TEXT,
      preferred_airport TEXT,
      map_preference TEXT,
      calendar_preference TEXT,
      appearance_preference TEXT,
      temperature_unit TEXT,
      time_format TEXT,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      first_login_at TIMESTAMP,
      last_login_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  // Backward compatibility if the table already exists
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS email TEXT UNIQUE;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS first_name TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS middle_name TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS last_name TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS home_address TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS preferred_airport TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS map_preference TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS calendar_preference TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS appearance_preference TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS temperature_unit TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS time_format TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS password_hash TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS salt TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS first_login_at TIMESTAMP;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMP;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS age INTEGER;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS gender TEXT;`);
  await p.query(`ALTER TABLE web_users ADD COLUMN IF NOT EXISTS password_setup_required BOOLEAN NOT NULL DEFAULT FALSE;`);

  // `email_verifications` now lives in
  // server/migrations/20260426_add_email_verifications.sql — auto-applied by
  // the runtime migration runner on boot. The drift-guard snapshot no longer
  // lists this table.

  await p.query(`
    CREATE TABLE IF NOT EXISTS user_emails (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      email_normalized TEXT NOT NULL UNIQUE,
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      is_verified BOOLEAN NOT NULL DEFAULT FALSE,
      verified_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (user_id, email_normalized)
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS user_email_verifications (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email_normalized TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      used_at TIMESTAMP
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_user_email_verifications_user ON user_email_verifications(user_id);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_user_email_verifications_email ON user_email_verifications(email_normalized);`);
  await p.query(`ALTER TABLE user_emails ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;`);
  await p.query(`ALTER TABLE user_emails ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;`);
  await p.query(`ALTER TABLE user_emails ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP;`);
  await p.query(`ALTER TABLE user_emails ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_emails_normalized ON user_emails(email_normalized);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_user_emails_user ON user_emails(user_id);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS traits (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      level INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (user_id, name)
    );
  `);
  await p.query(`ALTER TABLE traits ADD COLUMN IF NOT EXISTS level INTEGER NOT NULL DEFAULT 1;`);
  await p.query(`ALTER TABLE traits ADD COLUMN IF NOT EXISTS notes TEXT;`);
  await p.query(`ALTER TABLE traits ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_traits_user_name ON traits(user_id, name);`);


  await p.query(`
    CREATE TABLE IF NOT EXISTS groups (
      id UUID PRIMARY KEY,
      owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS group_members (
      id UUID PRIMARY KEY,
      group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      invite_email TEXT,
      claimed_at TIMESTAMP,
      removed_at TIMESTAMP,
      guest_name TEXT,
      first_name TEXT,
      last_name TEXT,
      added_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (group_id, user_id)
    );
  `);
  // Backfill columns for existing installs where group_members predates invite support.
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS invite_email TEXT;`);
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMP;`);
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS removed_at TIMESTAMP;`);
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS guest_name TEXT;`);
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS first_name TEXT;`);
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS last_name TEXT;`);
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS added_by UUID;`);
  await p.query(`ALTER TABLE group_members ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS group_invites (
      id UUID PRIMARY KEY,
      group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      trip_id UUID,
      inviter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invitee_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      invitee_email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`ALTER TABLE group_invites ALTER COLUMN invitee_user_id DROP NOT NULL;`);
  await p.query(`ALTER TABLE group_invites ADD COLUMN IF NOT EXISTS trip_id UUID;`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS family_relationships (
      id UUID PRIMARY KEY,
      requester_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      relative_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      relationship TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (requester_id, relative_id)
    );
  `);

  // `fellow_travelers` now lives in
  // server/migrations/20260426_add_fellow_travelers.sql — auto-applied by
  // the runtime migration runner on boot. The previously-required
  // `ADD COLUMN IF NOT EXISTS email` ALTER is folded into the migration's
  // CREATE TABLE since the table is now born with the column on first
  // apply. The drift-guard snapshot no longer lists this table.

  await p.query(`
    CREATE TABLE IF NOT EXISTS trips (
      id UUID PRIMARY KEY,
      group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      notes TEXT,
      destination TEXT,
      location_ids JSONB DEFAULT '[]'::jsonb,
      must_see_attractions JSONB DEFAULT '[]'::jsonb,
      start_date DATE,
      end_date DATE,
      start_month INTEGER,
      start_year INTEGER,
      duration_days INTEGER,
      currency TEXT DEFAULT 'USD',
      covered_by JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS created_by UUID;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS description TEXT;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS notes TEXT;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS destination TEXT;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS location_ids JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS must_see_attractions JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS start_date DATE;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS end_date DATE;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS start_month INTEGER;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS start_year INTEGER;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS duration_days INTEGER;`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'USD';`);
  await p.query(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS covered_by JSONB DEFAULT '{}'::jsonb;`);
  await p.query(`UPDATE trips SET currency = 'USD' WHERE currency IS NULL;`);
  await p.query(`UPDATE trips SET covered_by = '{}'::jsonb WHERE covered_by IS NULL;`);
  await p.query(`UPDATE trips SET location_ids = '[]'::jsonb WHERE location_ids IS NULL;`);
  await p.query(`UPDATE trips SET must_see_attractions = '[]'::jsonb WHERE must_see_attractions IS NULL;`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS universal_packing_list_items (
      id UUID PRIMARY KEY,
      category TEXT NOT NULL,
      label TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (category, label)
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS user_packing_list_items (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      label TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (user_id, category, label)
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_packing_list_items (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      label TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      source_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_packing_item_checks (
      item_id UUID NOT NULL REFERENCES trip_packing_list_items(id) ON DELETE CASCADE,
      traveler_id UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
      packed BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (item_id, traveler_id)
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_user_packing_user ON user_packing_list_items(user_id, position);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_packing_trip ON trip_packing_list_items(trip_id, position);`);
  await seedUniversalPackingDefaults(p);
  await backfillUserPackingLists(p);

  await p.query(`
    CREATE TABLE IF NOT EXISTS follow_codes (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TIMESTAMP,
      max_uses INTEGER,
      uses_count INTEGER NOT NULL DEFAULT 0,
      created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMP DEFAULT NOW(),
      revoked_at TIMESTAMP
    );
  `);
  await p.query(`ALTER TABLE follow_codes ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;`);
  await p.query(`ALTER TABLE follow_codes ADD COLUMN IF NOT EXISTS max_uses INTEGER;`);
  await p.query(`ALTER TABLE follow_codes ADD COLUMN IF NOT EXISTS uses_count INTEGER NOT NULL DEFAULT 0;`);
  await p.query(`ALTER TABLE follow_codes ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMP;`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_follow_codes_trip_id ON follow_codes(trip_id);`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_follow_codes_code ON follow_codes(code);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_followers (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      follower_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'follower',
      follow_code_id UUID REFERENCES follow_codes(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      last_viewed_at TIMESTAMP,
      UNIQUE (trip_id, follower_user_id)
    );
  `);
  await p.query(`ALTER TABLE trip_followers ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'follower';`);
  await p.query(`ALTER TABLE trip_followers ADD COLUMN IF NOT EXISTS follow_code_id UUID REFERENCES follow_codes(id) ON DELETE SET NULL;`);
  await p.query(`ALTER TABLE trip_followers ADD COLUMN IF NOT EXISTS last_viewed_at TIMESTAMP;`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_followers_trip_id ON trip_followers(trip_id);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_followers_user_id ON trip_followers(follower_user_id);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_share_invites (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      inviter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invitee_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      invitee_email TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      token_hash TEXT,
      expires_at TIMESTAMP,
      accepted_at TIMESTAMP,
      revoked_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES groups(id) ON DELETE CASCADE;`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS invitee_user_id UUID REFERENCES users(id) ON DELETE CASCADE;`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS role TEXT;`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS token_hash TEXT;`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMP;`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMP;`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT NOW();`);
  await p.query(`ALTER TABLE trip_share_invites ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();`);
  await p.query(`UPDATE trip_share_invites SET role = COALESCE(role, 'follower') WHERE role IS NULL;`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_share_invites_trip_id ON trip_share_invites(trip_id);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_share_invites_email ON trip_share_invites(LOWER(invitee_email));`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_share_invites_status ON trip_share_invites(status);`);
  await p.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_trip_share_invites_pending_unique
     ON trip_share_invites(trip_id, LOWER(invitee_email), role)
     WHERE status = 'pending' AND revoked_at IS NULL`
  );

  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_activity (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE trip_activity ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;`);
  await p.query(`ALTER TABLE trip_activity ADD COLUMN IF NOT EXISTS actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL;`);
  try {
    await p.query(
      `ALTER TABLE trip_activity
       ADD CONSTRAINT chk_trip_activity_type
       CHECK (type IN ('TRIP_CREATED','FOLLOW_ADDED','FOLLOW_REMOVED','ITINERARY_ITEM_ADDED','ITINERARY_ITEM_UPDATED','ITINERARY_ITEM_DELETED','FLIGHT_ADDED','LODGING_ADDED','TOUR_ADDED','NOTE_ADDED'))`
    );
  } catch (err: any) {
    const code = String(err?.code ?? '');
    const message = String(err?.message ?? '').toLowerCase();
    if (code !== '42710' && !message.includes('already exists') && !message.includes('duplicate')) {
      throw err;
    }
  }
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_activity_trip_created ON trip_activity(trip_id, created_at DESC, id DESC);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_comments (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      actor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_comments_trip_created ON trip_comments(trip_id, created_at DESC, id DESC);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_messages (
      id UUID PRIMARY KEY,
      app_id TEXT NOT NULL DEFAULT 'WanderBunnies',
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sender_name TEXT NOT NULL,
      sender_initials TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_messages_trip_created ON trip_messages(trip_id, created_at ASC, id ASC);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS message_reads (
      message_id UUID NOT NULL REFERENCES trip_messages(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at TIMESTAMP NOT NULL DEFAULT NOW(),
      PRIMARY KEY (message_id, user_id)
    );
  `);

  // `chat_read_watermarks` now lives in
  // server/migrations/20260425_add_chat_read_watermarks.sql — first proof
  // of the Priority 10 inline→migrations cutover pattern. Auto-applied by
  // the runner invoked at the end of initDb.

  await p.query(`
    CREATE TABLE IF NOT EXISTS locations (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      category TEXT,
      name TEXT NOT NULL,
      address TEXT,
      search_name TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      source_file TEXT,
      source_row_hash TEXT,
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_locations_source_type ON locations(source_type);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_locations_search_name ON locations(search_name);`);
  // Composite index for attraction catalog queries that filter by source_type + destinationKey
  await p.query(`CREATE INDEX IF NOT EXISTS idx_locations_attraction_dest_key ON locations(source_type, (LOWER(COALESCE(payload->>'destinationKey', ''))));`);
  // Partial index on category for shortlist blob lookups
  await p.query(`CREATE INDEX IF NOT EXISTS idx_locations_shortlist_blob ON locations(id) WHERE source_type = 'attraction_shortlist_blob';`);
  // Partial index for attraction duration/metadata cache lookups
  await p.query(`CREATE INDEX IF NOT EXISTS idx_locations_duration_metadata ON locations(id) WHERE source_type = 'attraction_duration_metadata';`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_locations_duration_metadata_dest_key ON locations(source_type, (LOWER(COALESCE(payload->>'destinationKey', '')))) WHERE source_type = 'attraction_duration_metadata';`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_removals (
      trip_id UUID REFERENCES trips(id) ON DELETE CASCADE,
      user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      removed_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (trip_id, user_id)
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS flights (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'Booked',
      transfer_type TEXT NOT NULL DEFAULT 'Flight',
      passenger_name TEXT NOT NULL,
      passenger_ids JSONB DEFAULT '[]'::jsonb,
      departure_date DATE NOT NULL,
      departure_location TEXT,
      departure_airport_code TEXT,
      departure_time TEXT NOT NULL,
      arrival_location TEXT,
      arrival_airport_code TEXT,
      layover_location TEXT,
      layover_location_code TEXT,
      layover_duration TEXT,
      arrival_date DATE,
      arrival_time TEXT NOT NULL,
      cost NUMERIC NOT NULL,
      carrier TEXT NOT NULL,
      flight_number TEXT NOT NULL,
      booking_reference TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS flight_shares (
      flight_id UUID REFERENCES flights(id) ON DELETE CASCADE,
      user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (flight_id, user_id)
    );
  `);

  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS departure_location TEXT;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS departure_airport_code TEXT;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS arrival_location TEXT;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS arrival_airport_code TEXT;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS layover_location_code TEXT;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS arrival_date DATE;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS trip_id UUID REFERENCES trips(id) ON DELETE SET NULL;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'Booked';`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS transfer_type TEXT NOT NULL DEFAULT 'Flight';`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS paid_by JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE flights ADD COLUMN IF NOT EXISTS passenger_ids JSONB DEFAULT '[]'::jsonb;`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS lodgings (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'Booked',
      name TEXT NOT NULL,
      check_in_date DATE NOT NULL,
      check_out_date DATE NOT NULL,
      rooms INTEGER NOT NULL DEFAULT 1,
      refund_by DATE,
      total_cost NUMERIC NOT NULL DEFAULT 0,
      cost_per_night NUMERIC NOT NULL DEFAULT 0,
      address TEXT,
      notes TEXT,
      features JSONB NOT NULL DEFAULT '[]'::jsonb,
      place_id TEXT,
      paid_by JSONB DEFAULT '[]'::jsonb,
      traveler_ids JSONB DEFAULT '[]'::jsonb,
      image_url TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS rooms INTEGER NOT NULL DEFAULT 1;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS refund_by DATE;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS total_cost NUMERIC NOT NULL DEFAULT 0;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS cost_per_night NUMERIC NOT NULL DEFAULT 0;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS address TEXT;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS place_id TEXT;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'Booked';`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS paid_by JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS traveler_ids JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE lodgings ADD COLUMN IF NOT EXISTS image_url TEXT;`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS tours (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'Booked',
      date DATE NOT NULL,
      name TEXT NOT NULL,
      start_location TEXT,
      start_time TEXT,
      duration TEXT,
      cost NUMERIC NOT NULL DEFAULT 0,
      free_cancel_by DATE,
      booked_on TEXT,
      reference TEXT,
      notes TEXT,
      paid_by JSONB DEFAULT '[]'::jsonb,
      traveler_ids JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE tours ALTER COLUMN date DROP NOT NULL;`);
  await p.query(`ALTER TABLE tours ADD COLUMN IF NOT EXISTS near_lodging_id UUID REFERENCES lodgings(id) ON DELETE SET NULL;`);
  await p.query(`ALTER TABLE tours ADD COLUMN IF NOT EXISTS paid_by JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE tours ADD COLUMN IF NOT EXISTS traveler_ids JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE tours ADD COLUMN IF NOT EXISTS booked_on TEXT;`);
  await p.query(`ALTER TABLE tours ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'Booked';`);
  await p.query(`ALTER TABLE tours ADD COLUMN IF NOT EXISTS activity_type TEXT NOT NULL DEFAULT 'Tour';`);
  await p.query(`ALTER TABLE tours ADD COLUMN IF NOT EXISTS notes TEXT;`);
  await p.query(`UPDATE tours SET activity_type = 'Tour' WHERE activity_type IS NULL OR COALESCE(activity_type, '') = '';`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS car_rentals (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trip_id UUID REFERENCES trips(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'Booked',
      pickup_location TEXT,
      pickup_date DATE,
      dropoff_location TEXT,
      dropoff_date DATE,
      reference TEXT,
      vendor TEXT,
      prepaid TEXT,
      cost NUMERIC NOT NULL DEFAULT 0,
      model TEXT,
      notes TEXT,
      paid_by JSONB DEFAULT '[]'::jsonb,
      traveler_ids JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE car_rentals ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'Booked';`);
  await p.query(`ALTER TABLE car_rentals ADD COLUMN IF NOT EXISTS paid_by JSONB DEFAULT '[]'::jsonb;`);
  await p.query(`ALTER TABLE car_rentals ADD COLUMN IF NOT EXISTS traveler_ids JSONB DEFAULT '[]'::jsonb;`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS item_votes (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      item_type TEXT NOT NULL,
      item_id UUID NOT NULL,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      value SMALLINT NOT NULL CHECK (value IN (-1, 1)),
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (item_type, item_id, user_id)
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_item_votes_trip_type_item ON item_votes(trip_id, item_type, item_id);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS airports (
      iata_code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT,
      country TEXT,
      lat DOUBLE PRECISION,
      lng DOUBLE PRECISION,
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE airports ADD COLUMN IF NOT EXISTS iata_code TEXT;`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_airports_iata_code ON airports(iata_code);`);

  // `place_details_cache` now lives in
  // server/migrations/20260426_add_place_details_cache.sql — auto-applied by
  // the runtime migration runner on boot. The drift-guard snapshot no
  // longer lists this table.
  await p.query(`
    CREATE TABLE IF NOT EXISTS place_lookup_cache (
      query_key TEXT PRIMARY KEY,
      place_id TEXT NOT NULL,
      name TEXT NOT NULL,
      likelihood NUMERIC NOT NULL DEFAULT 0,
      fetched_at TIMESTAMP NOT NULL DEFAULT NOW(),
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS itineraries (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      destination TEXT NOT NULL,
      days INTEGER NOT NULL,
      budget NUMERIC,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE itineraries ADD COLUMN IF NOT EXISTS budget NUMERIC;`);
  await p.query(`ALTER TABLE itineraries ADD COLUMN IF NOT EXISTS plan_markdown TEXT;`);
  await p.query(`
    CREATE TABLE IF NOT EXISTS itinerary_details (
      id UUID PRIMARY KEY,
      itinerary_id UUID NOT NULL REFERENCES itineraries(id) ON DELETE CASCADE,
      day INTEGER NOT NULL,
      time TEXT,
      activity TEXT NOT NULL,
      cost NUMERIC,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`ALTER TABLE itinerary_details ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW();`);

  // server/migrations/20260427_add_itinerary_detail_reactions.sql — auto-applied
  // by the runtime migration runner below. The table FKs to itinerary_details so
  // it must run after the inline create above; the migration runner handles that
  // ordering on a fresh DB by virtue of file lexical order.

  await p.query(`
    CREATE TABLE IF NOT EXISTS expenses (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expense_date DATE NOT NULL,
      category TEXT NOT NULL,
      amount NUMERIC NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      amount_in_trip_currency NUMERIC,
      exchange_rate_to_trip_currency NUMERIC,
      exchange_rate_date DATE,
      payer_ids JSONB DEFAULT '[]'::jsonb,
      for_ids JSONB DEFAULT '[]'::jsonb,
      source_type TEXT,
      source_id TEXT,
      vendor TEXT,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (source_type, source_id)
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_expenses_trip_date ON expenses(trip_id, expense_date);`);
  await p.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS amount_in_trip_currency NUMERIC;`);
  await p.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS exchange_rate_to_trip_currency NUMERIC;`);
  await p.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS exchange_rate_date DATE;`);
  await p.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS vendor TEXT;`);
  await p.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS notes TEXT;`);
  // Client-supplied operation key (owner + random id) so a retried offline create returns the original expense instead of a duplicate.
  await p.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS client_operation_id TEXT;`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_client_operation ON expenses(client_operation_id);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS trip_payments (
      id UUID PRIMARY KEY,
      trip_id UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      recorded_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payer_id UUID NOT NULL,
      receiver_id UUID NOT NULL,
      payment_date DATE NOT NULL,
      amount_cents BIGINT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      notes TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_trip_payments_trip ON trip_payments(trip_id, payment_date);`);

  // ---- Itinerary Cache v2 Tables ----
  // Moved to server/migrations/20260815_add_itinerary_cache_v2_tables.sql — see
  // migrationDriftGuard.test.ts, which enforces that new tables go into a
  // migration rather than the inline bootstrap here.

  // ---- Entitlement system tables ----

  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';`);
  try {
    await p.query(`CREATE INDEX IF NOT EXISTS idx_users_role ON users(role) WHERE role <> 'user';`);
  } catch {
    // pg-mem doesn't support partial indexes; safe to skip in tests.
  }

  await p.query(`
    CREATE TABLE IF NOT EXISTS tiers (
      id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      key          TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      rank         INTEGER NOT NULL UNIQUE,
      is_active    BOOLEAN NOT NULL DEFAULT TRUE,
      created_at   TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS features (
      id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      key             TEXT NOT NULL UNIQUE,
      description     TEXT NOT NULL DEFAULT '',
      default_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      created_at      TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS tier_entitlements (
      id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      tier_id    UUID NOT NULL REFERENCES tiers(id) ON DELETE CASCADE,
      feature_id UUID NOT NULL REFERENCES features(id) ON DELETE CASCADE,
      is_allowed BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (tier_id, feature_id)
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS tier_limits (
      id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      tier_id     UUID NOT NULL REFERENCES tiers(id) ON DELETE CASCADE,
      limit_key   TEXT NOT NULL,
      limit_value INTEGER NOT NULL,
      created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (tier_id, limit_key)
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS user_tiers (
      id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tier_id        UUID NOT NULL REFERENCES tiers(id),
      source         TEXT NOT NULL DEFAULT 'system',
      reason         TEXT,
      assigned_by    UUID REFERENCES users(id) ON DELETE SET NULL,
      effective_from TIMESTAMP NOT NULL DEFAULT NOW(),
      effective_to   TIMESTAMP,
      created_at     TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  try {
    await p.query(`
      CREATE INDEX IF NOT EXISTS idx_user_tiers_current
        ON user_tiers(user_id, effective_from DESC)
        WHERE effective_to IS NULL;
    `);
  } catch {
    // pg-mem doesn't support partial indexes; safe to skip in tests.
  }

  await p.query(`
    CREATE TABLE IF NOT EXISTS feature_flags (
      id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      key        TEXT NOT NULL UNIQUE,
      enabled    BOOLEAN NOT NULL DEFAULT FALSE,
      scope      TEXT NOT NULL DEFAULT 'global',
      updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);

  // `billing_notifications` now lives in
  // server/migrations/20260629_add_billing_notifications.sql — auto-applied
  // by the runtime migration runner on boot. The drift-guard snapshot no
  // longer lists this table.

  await p.query(`
    CREATE TABLE IF NOT EXISTS usage_counters (
      id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      metric_key TEXT NOT NULL,
      window_key TEXT NOT NULL,
      count      BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, metric_key, window_key)
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_usage_counters_user_metric ON usage_counters(user_id, metric_key, window_key);`);
  await p.query(`
    CREATE TABLE IF NOT EXISTS api_usage_counters (
      id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      provider   TEXT NOT NULL,
      caller     TEXT NOT NULL,
      scope      TEXT NOT NULL,
      window_key TEXT NOT NULL,
      count      BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (scope, provider, caller, window_key)
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_api_usage_counters_lookup ON api_usage_counters(provider, scope, caller, window_key);`);
  await p.query(`
    CREATE TABLE IF NOT EXISTS api_cost_counters (
      id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      provider      TEXT NOT NULL,
      window_key    TEXT NOT NULL,
      amount_micros BIGINT NOT NULL DEFAULT 0,
      updated_at    TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (provider, window_key)
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_api_cost_counters_lookup ON api_cost_counters(provider, window_key);`);
  await p.query(`
    CREATE TABLE IF NOT EXISTS itinerary_generation_metrics (
      id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      generation_id TEXT NOT NULL UNIQUE,
      trip_id       TEXT,
      user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
      provider      TEXT NOT NULL,
      model         TEXT NOT NULL,
      outcome       TEXT NOT NULL,
      metrics       JSONB NOT NULL,
      created_at    TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS itinerary_comparisons (
      id                          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      request_path                TEXT NOT NULL,
      gold_capture_id             TEXT,
      production_capture_id       TEXT,
      gold_item_count             INTEGER,
      production_item_count       INTEGER,
      item_count_delta            INTEGER,
      gold_days                   INTEGER,
      production_days             INTEGER,
      attraction_coverage_percent DECIMAL,
      gold_structural_issues      JSONB,
      production_structural_issues JSONB,
      created_at                  TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_itinerary_generation_metrics_created ON itinerary_generation_metrics(created_at DESC);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_itinerary_comparisons_created ON itinerary_comparisons(created_at DESC);`);
  await p.query(`
    CREATE TABLE IF NOT EXISTS usage_events (
      id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id    UUID REFERENCES users(id) ON DELETE CASCADE,
      metric_key TEXT NOT NULL,
      amount     INTEGER NOT NULL DEFAULT 1,
      metadata   JSONB,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_usage_events_user_metric_created ON usage_events(user_id, metric_key, created_at DESC);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS generation_idempotency (
      key        TEXT PRIMARY KEY,
      user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trip_id    TEXT NOT NULL,
      usage_key  TEXT,
      window_key TEXT,
      status     TEXT NOT NULL DEFAULT 'pending',
      result_ref TEXT,
      response_body JSONB,
      error_message TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMP NOT NULL
    );
  `);
  await p.query(`ALTER TABLE generation_idempotency ADD COLUMN IF NOT EXISTS usage_key TEXT;`);
  await p.query(`ALTER TABLE generation_idempotency ADD COLUMN IF NOT EXISTS window_key TEXT;`);
  await p.query(`ALTER TABLE generation_idempotency ADD COLUMN IF NOT EXISTS response_body JSONB;`);
  await p.query(`ALTER TABLE generation_idempotency ADD COLUMN IF NOT EXISTS error_message TEXT;`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_gen_idempotency_user ON generation_idempotency(user_id, created_at DESC);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_gen_idempotency_usage ON generation_idempotency(user_id, usage_key, window_key, status);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      actor_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
      target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      action         TEXT NOT NULL,
      before_state   JSONB,
      after_state    JSONB,
      reason         TEXT,
      ip_address     TEXT,
      user_agent     TEXT,
      created_at     TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_audit_log_actor   ON audit_log(actor_user_id, created_at DESC);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_audit_log_target  ON audit_log(target_user_id, created_at DESC);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_audit_log_action  ON audit_log(action, created_at DESC);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS ai_experiments (
      experiment_id       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      feature_key         TEXT NOT NULL,
      experiment_kind     TEXT NOT NULL DEFAULT 'shadow_compare',
      name                TEXT NOT NULL,
      status              TEXT NOT NULL DEFAULT 'draft',
      variants            JSONB NOT NULL,
      control_variant_id  TEXT,
      min_sample_size     INTEGER NOT NULL DEFAULT 200,
      max_duration_days   INTEGER NOT NULL DEFAULT 30,
      started_at          TIMESTAMP,
      ends_at             TIMESTAMP,
      winning_variant_id  TEXT,
      created_by          UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at          TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at          TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_ai_experiments_feature_kind_status ON ai_experiments(feature_key, experiment_kind, status);`);
  await p.query(`
    CREATE TABLE IF NOT EXISTS ai_experiment_assignments (
      assignment_key      TEXT NOT NULL,
      experiment_id       UUID NOT NULL REFERENCES ai_experiments(experiment_id) ON DELETE CASCADE,
      variant_id          TEXT NOT NULL,
      original_variant_id TEXT,
      assigned_at         TIMESTAMP NOT NULL DEFAULT NOW(),
      reassigned_at       TIMESTAMP,
      PRIMARY KEY (assignment_key, experiment_id)
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS ai_ab_test_metrics (
      experiment_id           UUID NOT NULL REFERENCES ai_experiments(experiment_id) ON DELETE CASCADE,
      variant_id              TEXT NOT NULL,
      day                     DATE NOT NULL,
      request_count           INTEGER NOT NULL DEFAULT 0,
      success_rate            DOUBLE PRECISION NOT NULL DEFAULT 0,
      avg_quality_score       DOUBLE PRECISION NOT NULL DEFAULT 0,
      avg_cost_usd            DOUBLE PRECISION NOT NULL DEFAULT 0,
      avg_latency_ms          DOUBLE PRECISION NOT NULL DEFAULT 0,
      ground_truth_agreement  DOUBLE PRECISION,
      ground_truth_signal     TEXT,
      updated_at              TIMESTAMP NOT NULL DEFAULT NOW(),
      PRIMARY KEY (experiment_id, variant_id, day)
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS ai_provider_certifications (
      provider_id             TEXT PRIMARY KEY,
      certified_at            TIMESTAMP NOT NULL DEFAULT NOW(),
      certified_by            UUID REFERENCES users(id) ON DELETE SET NULL,
      contract_suite_version  TEXT NOT NULL,
      notes                   TEXT
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS ai_recommendations (
      recommendation_id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      recommendation_type                TEXT NOT NULL,
      feature_key                        TEXT NOT NULL,
      subject_current                    JSONB NOT NULL DEFAULT '{}'::jsonb,
      subject_proposed                   JSONB NOT NULL DEFAULT '{}'::jsonb,
      rationale                          TEXT NOT NULL,
      quality_delta_estimate             DOUBLE PRECISION NOT NULL DEFAULT 0,
      cost_delta_estimate_usd_monthly    DOUBLE PRECISION NOT NULL DEFAULT 0,
      confidence                         TEXT NOT NULL DEFAULT 'low',
      supporting_evidence_ref            TEXT,
      supporting_evidence_query          JSONB,
      engine_version                     TEXT NOT NULL,
      status                             TEXT NOT NULL DEFAULT 'proposed',
      created_at                         TIMESTAMP NOT NULL DEFAULT NOW(),
      responded_by                       UUID REFERENCES users(id) ON DELETE SET NULL,
      responded_at                       TIMESTAMP,
      outcome_measured_at                TIMESTAMP,
      outcome_quality_delta              DOUBLE PRECISION,
      outcome_cost_delta_usd_monthly     DOUBLE PRECISION
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_ai_recommendations_status_created ON ai_recommendations(status, created_at DESC);`);

  // Run pending migrations BEFORE the USE_IN_MEMORY_DB cleanup block below
  // so migration-backed tables (cut over from inline CREATE TABLE) exist in
  // time for the DELETE-ALL test-isolation sweep to touch them.
  if (getEnvFlag('INGESTION_MIGRATIONS_ON_BOOT', { defaultValue: true })) {
    try {
      const { runMigrations } = require('./migrations/runner') as typeof import('./migrations/runner');
      const pathMod = require('node:path') as typeof import('node:path');
      const migrationsDir = pathMod.join(__dirname, '..', 'migrations');
      const client = { query: (sql: string, params?: unknown[]) => p.query(sql, params as any) };
      await runMigrations({ client, dir: migrationsDir, dialect: getEnvFlag('USE_IN_MEMORY_DB') || getEnvValue('DB_PROVIDER') === 'memory' || getEnvValue('DATABASE_URL')?.startsWith('pg-mem://') ? 'memory' : 'postgres' });
    } catch (err) {
      const { logError } = require('./logger') as typeof import('./logger');
      logError('[migrations] auto-apply on initDb failed', err);
      throw err;
    }
  }

  if (process.env.USE_IN_MEMORY_DB === '1') {
    // Clear data between test runs while keeping schema intact. Each DELETE
    // is best-effort: tables that haven't been created yet (e.g. because a
    // migration is disabled via INGESTION_MIGRATIONS_ON_BOOT=false) are
    // ignored so the init path stays composable across test modes.
    const del = async (tbl: string): Promise<void> => {
      try { await p.query(`DELETE FROM ${tbl}`); } catch { /* table absent, skip */ }
    };
    await del('audit_log');
    await del('ai_recommendations');
    await del('ai_provider_certifications');
    await del('ai_ab_test_metrics');
    await del('ai_experiment_assignments');
    await del('ai_experiments');
    await del('generation_idempotency');
    await del('api_spend_reservations');
    await del('api_cost_counters');
    await del('api_usage_counters');
    await del('admin_settings');
    await del('ai_provider_config');
    await del('usage_events');
    await del('usage_counters');
    await del('user_tiers');
    await del('tier_entitlements');
    await del('tier_limits');
    await del('feature_flags');
    await del('tiers');
    await del('features');
    await del('agent_grants');
    await del('oauth_records');
    await del('domain_event_outbox');
    await del('itinerary_draft_feedback');
    await del('itinerary_draft_lineage');
    await del('itinerary_draft_applications');
    await del('itinerary_draft_revisions');
    await del('itinerary_drafts');
    await del('message_reads');
    await del('trip_messages');
    await del('trip_comments');
    await del('trip_activity');
    await del('itinerary_detail_reactions');
    await del('itinerary_checklist_items');
    await del('itinerary_details');
    await del('itineraries');
    await del('tours');
    await del('car_rentals');
    await del('item_ratings');
    await del('item_votes');
    await del('lodgings');
    await del('flight_shares');
    await del('flights');
    await del('expenses');
    await del('trip_money_metadata');
    await del('trip_expense_preferences');
    await del('trips');
    await del('place_details_cache');
    await del('place_lookup_cache');
    await del('group_invites');
    await del('group_members');
    await del('groups');
    await del('traits');
    await del('family_relationships');
    await del('fellow_travelers');
    await del('user_email_verifications');
    await del('user_emails');
    await del('web_users');
    await del('users');
    await del('stripe_webhook_events');
    await del('billing_checkout_claims');
    await del('billing_subscriptions');
    await del('billing_customers');
    await del('billing_notifications');
    await del('billing_trial_usage');
  }

  // Seed tiers (individual parameterized inserts to avoid pg-mem uuid evaluation issues)
  for (const [key, displayName, rank] of [['free', 'Free', 1], ['premium', 'Premium', 2], ['pro', 'Pro', 3]] as const) {
    await p.query(
      `INSERT INTO tiers (id, key, display_name, rank) VALUES ($1, $2, $3, $4) ON CONFLICT (key) DO NOTHING`,
      [randomUUID(), key, displayName, rank]
    );
  }

  // Seed features
  const featureSeedRows: Array<[string, string, boolean]> = [
    ['ai_itinerary_generation', 'AI-powered itinerary generation',   true],
    ['csv_export',              'Export cost reports as CSV',         true],
    ['car_rentals',             'Car rental tracking',                true],
    ['trip_sharing',            'Share trips with other users',       true],
    ['trip_following',          'Follow trips as read-only observer', true],
    ['cost_tracking',           'Expense and cost tracking',          true],
    ['receipt_scanning',        'Scan receipt images into expenses',  true],
    ['multiple_groups',         'Create more than one group',         true],
    ['trip_creation',           'Create new trips',                   true],
    ['itinerary_document_import', 'Import itinerary documents',       true],
    ['agent_mcp_server',        'Connect outside AI assistants (MCP)', true],
    ['agent_a2a_server',        'Connect outside AI agents (A2A)',     true],
  ];
  for (const [key, description, defaultEnabled] of featureSeedRows) {
    await p.query(
      `INSERT INTO features (id, key, description, default_enabled) VALUES ($1, $2, $3, $4) ON CONFLICT (key) DO NOTHING`,
      [randomUUID(), key, description, defaultEnabled]
    );
  }

  const featureIdCache: Record<string, string> = {};
  const tierIdCache: Record<string, string> = {};
  for (const [key] of featureSeedRows) {
    const { rows } = await p.query<{ id: string }>(`SELECT id FROM features WHERE key = $1`, [key]);
    if (rows[0]?.id) {
      featureIdCache[key] = rows[0].id;
    }
  }

  const tierEntitlementSeeds: Array<[string, string, boolean]> = [
    ['free', 'ai_itinerary_generation', true],
    ['free', 'csv_export', true],
    ['free', 'car_rentals', true],
    ['free', 'trip_sharing', true],
    ['free', 'trip_following', true],
    ['free', 'cost_tracking', true],
    ['free', 'receipt_scanning', false],
    ['free', 'multiple_groups', true],
    ['free', 'trip_creation', true],
    ['free', 'itinerary_document_import', false],
    ['premium', 'itinerary_document_import', true],
    ['pro', 'itinerary_document_import', true],
    ['free', 'agent_mcp_server', true], ['premium', 'agent_mcp_server', true], ['pro', 'agent_mcp_server', true],
    ['free', 'agent_a2a_server', true], ['premium', 'agent_a2a_server', true], ['pro', 'agent_a2a_server', true],
    ['premium', 'cost_tracking', true],
    ['premium', 'receipt_scanning', true],
    ['pro', 'cost_tracking', true],
    ['pro', 'receipt_scanning', true],
  ];
  for (const [tierKey, featureKey, isAllowed] of tierEntitlementSeeds) {
    if (!tierIdCache[tierKey]) {
      const { rows } = await p.query<{ id: string }>(`SELECT id FROM tiers WHERE key = $1`, [tierKey]);
      if (!rows.length) continue;
      tierIdCache[tierKey] = rows[0].id;
    }
    const featureId = featureIdCache[featureKey];
    if (!featureId) continue;
    await p.query(
      `INSERT INTO tier_entitlements (id, tier_id, feature_id, is_allowed)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tier_id, feature_id) DO NOTHING`,
      [randomUUID(), tierIdCache[tierKey], featureId, isAllowed]
    );
  }

  // Seed tier limits — fetch tier IDs then insert directly (pg-mem compatible)
  const tierLimitSeeds: Array<[string, string, number]> = [
    ['free',    'max_active_trips',                    3],
    ['free',    'max_travelers_per_trip',              6],
    ['free',    'ai_itinerary_generations_per_month',  5],
    ['premium', 'max_active_trips',                    250],
    ['premium', 'max_travelers_per_trip',              200],
    ['premium', 'ai_itinerary_generations_per_month', -1],
    ['pro',     'max_active_trips',                    250],
    ['pro',     'max_travelers_per_trip',              200],
    ['pro',     'ai_itinerary_generations_per_month', -1],
  ];
  for (const [tierKey, limitKey, limitValue] of tierLimitSeeds) {
    if (!tierIdCache[tierKey]) {
      const { rows } = await p.query<{ id: string }>(`SELECT id FROM tiers WHERE key = $1`, [tierKey]);
      if (!rows.length) continue;
      tierIdCache[tierKey] = rows[0].id;
    }
    await p.query(
      `INSERT INTO tier_limits (id, tier_id, limit_key, limit_value) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tier_id, limit_key) DO NOTHING`,
      [randomUUID(), tierIdCache[tierKey], limitKey, limitValue]
    );
  }

  // Seed feature flags
  for (const key of ['ai_itinerary_generation', 'csv_export', 'car_rentals', 'trip_sharing', 'trip_following', 'cost_tracking', 'receipt_scanning', 'multiple_groups', 'trip_creation']) {
    await p.query(
      `INSERT INTO feature_flags (id, key, enabled) VALUES ($1, $2, true) ON CONFLICT (key) DO NOTHING`,
      [randomUUID(), key]
    );
  }

  // Assign free tier to all existing users without an active user_tiers row
  {
    const { rows: usersNeedingTier } = await p.query<{ id: string }>(
      `SELECT u.id
       FROM users u
       LEFT JOIN user_tiers ut ON ut.user_id = u.id AND ut.effective_to IS NULL
       WHERE ut.id IS NULL`
    );
    const { rows: freeTierRows } = await p.query<{ id: string }>(`SELECT id FROM tiers WHERE key = 'free'`);
    const freeTierId = freeTierRows[0]?.id;
    if (freeTierId) {
      for (const user of usersNeedingTier) {
        await p.query(
          `INSERT INTO user_tiers (id, user_id, tier_id, source) VALUES ($1, $2, $3, 'system')
           ON CONFLICT DO NOTHING`,
          [randomUUID(), user.id, freeTierId]
        );
      }
    }
  }

  // Backfill usernames for existing rows and ensure user_emails has a canonical primary email for each user.
  const usersWithoutUsername = await p.query<{
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  }>(
    `SELECT id,
            email,
            first_name as "firstName",
            last_name as "lastName"
     FROM users
     WHERE username_normalized IS NULL OR username_normalized = ''`
  );
  for (const user of usersWithoutUsername.rows) {
    const username = await generateUniqueUsername(
      p,
      user.firstName ?? '',
      user.lastName ?? '',
      user.email
    );
    await p.query(
      `UPDATE users
       SET username = $1,
           username_normalized = $2
       WHERE id = $3`,
      [username, username, user.id]
    );
  }

  const existingUserEmails = await p.query<{
    id: string;
    email: string;
    emailVerified: boolean | null;
    emailVerifiedAt: string | null;
  }>(
    `SELECT id,
            email,
            email_verified as "emailVerified",
            email_verified_at as "emailVerifiedAt"
     FROM users`
  );
  for (const user of existingUserEmails.rows) {
    await upsertUserEmail(p, user.id, user.email, {
      isPrimary: true,
      isVerified: Boolean(user.emailVerified ?? true),
      verifiedAt: user.emailVerifiedAt ? new Date(user.emailVerifiedAt) : null,
    }).catch((error) => {
      // Another account confirmed this address; it stays there, and startup goes on.
      if ((error as { code?: string }).code !== 'EMAIL_TAKEN') throw error;
    });
  }

  // Migration runner already fired above (right after inline bootstrap,
  // before the USE_IN_MEMORY_DB cleanup). This kept-legacy comment block
  // documents the rationale: run migrations AFTER the inline CREATE TABLE
  // IF NOT EXISTS path so the `schema_migrations` ledger stays separate
  // from the historical bootstrap. Disable via
  // INGESTION_MIGRATIONS_ON_BOOT=false when running against a DB where
  // migrations are applied out-of-band (e.g. a prod migration job).

  // Permanent canary fixture (Chapter 16 §6) used by cutover-test-to-prod.sh's
  // smoke write/cleanup. Only bootstrapped when explicitly configured — most
  // environments (local/dev/CI) have no canary account and shouldn't get one.
  const canaryAccountEmail = getEnvValue('CANARY_ACCOUNT_EMAIL');
  if (canaryAccountEmail) {
    await ensureCanaryAccountBootstrap(canaryAccountEmail);
  }
};


export const findOrCreateUser = async (
  email: string,
  provider: User['provider']
): Promise<User> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  const existing = await findEmailOwner(p, normalizedEmail);
  if (existing && existing.ownership !== 'unconfirmed_extra') return existing.user;
  await releaseUnconfirmedExtraEmail(p, normalizedEmail);
  const id = randomUUID();
  const username = await generateUniqueUsername(p, '', '', normalizedEmail);
  await p.query(
    `INSERT INTO users (id, email, username, username_normalized, provider, email_verified)
     VALUES ($1, $2, $3, $4, $5, true)`,
    [id, normalizedEmail, username, username, provider]
  );
  await upsertUserEmail(p, id, normalizedEmail, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
  await ensurePackingListForUserWithRunner(p, id);
  return { id, email: normalizedEmail, provider, emailVerified: true, role: 'user' };
};

type Queryable = Pick<Pool, 'query'>;

type EmailOwner = { id: string; user: User; ownership: EmailOwnership };

/** The account holding an address, and whether it ever proved that the address is its own. */
const findEmailOwner = async (db: Queryable, email: string): Promise<EmailOwner | null> => {
  const normalized = normalizeEmail(email);
  const describe = async (user: any, addressConfirmed: boolean): Promise<EmailOwner> => {
    const firstLoginAt = user.provider === 'family'
      ? (await db.query(`SELECT first_login_at FROM web_users WHERE id = $1`, [user.id])).rows[0]?.first_login_at
      : null;
    return {
      id: user.id,
      user,
      ownership: classifyEmailOwnership({
        isAccountEmail: normalizeEmail(String(user.email ?? '')) === normalized,
        addressConfirmed,
        accountConfirmed: user.email_verified,
        unclaimedFamilyProfile: isUnclaimedFamilyProfile({
          provider: user.provider, googleId: user.google_id, appleId: user.apple_id, firstLoginAt,
        }),
      }),
    };
  };
  const listed = await db.query(`SELECT user_id, is_verified FROM user_emails WHERE email_normalized = $1 LIMIT 1`, [normalized]);
  let owner: EmailOwner | null = null;
  if (listed.rows.length) {
    const { rows } = await db.query(`SELECT * FROM users WHERE id = $1`, [listed.rows[0].user_id]);
    if (rows.length) owner = await describe(rows[0], Boolean(listed.rows[0].is_verified));
  }
  if (owner && owner.ownership !== 'unconfirmed_extra') return owner;
  // An account whose main address this is comes before one that merely lists it.
  const main = await db.query(`SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1`, [normalized]);
  return main.rows.length ? describe(main.rows[0], false) : owner;
};

/** Takes an address off an account that added it but never confirmed it, so its real owner can use it. */
const releaseUnconfirmedExtraEmail = async (db: Queryable, email: string, keepForUserId?: string): Promise<void> => {
  const normalized = normalizeEmail(email);
  const { rows } = await db.query(`SELECT user_id FROM user_emails WHERE email_normalized = $1 LIMIT 1`, [normalized]);
  if (!rows.length || rows[0].user_id === keepForUserId) return;
  const owner = await findEmailOwner(db, normalized);
  if (!owner || owner.id !== rows[0].user_id || owner.ownership === 'unconfirmed_extra') {
    await db.query(`DELETE FROM user_emails WHERE email_normalized = $1`, [normalized]);
  }
};

/**
 * Hands an account nobody confirmed to the person who just proved they own its address. Whoever created it may have
 * been somebody else: its password, sessions, pending links and declared age stop counting.
 */
const takeOverUnconfirmedAccount = async (
  db: Queryable,
  owner: EmailOwner,
  provider: User['provider'],
  names: { firstName?: string; lastName?: string }
): Promise<void> => {
  const salt = randomBytes(16).toString('hex');
  await db.query(
    `UPDATE web_users
     SET password_hash = $2, salt = $3, password_setup_required = FALSE, sessions_valid_after = $4,
         first_name = COALESCE($5, first_name), last_name = COALESCE($6, last_name)
     WHERE id = $1`,
    [owner.id, hashPassword(randomBytes(32).toString('hex'), salt), salt, Date.now(), names.firstName || null, names.lastName || null]
  );
  await db.query(`UPDATE email_verifications SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`, [owner.id]);
  await db.query(`DELETE FROM password_resets WHERE user_id = $1`, [owner.id]);
  await db.query(
    `UPDATE users SET date_of_birth = NULL, age_verification_source = NULL, age_verified_at = NULL, provider = $2 WHERE id = $1`,
    [owner.id, owner.user.provider === 'family' ? provider : owner.user.provider]
  );
};

const upsertUserEmail = async (
  db: Queryable,
  userId: string,
  email: string,
  options: { isPrimary?: boolean; isVerified?: boolean; verifiedAt?: Date | null } = {}
): Promise<void> => {
  const normalizedEmail = normalizeEmail(email);
  const isPrimary = options.isPrimary ?? false;
  const isVerified = options.isVerified ?? false;
  const verifiedAt = options.verifiedAt ?? (isVerified ? new Date() : null);

  const { rows: held } = await db.query(`SELECT user_id FROM user_emails WHERE email_normalized = $1 LIMIT 1`, [normalizedEmail]);
  if (held.length && held[0].user_id !== userId) {
    // Another account's confirmed address is never reassigned, and its confirmation never carries over to this one.
    const owner = await findEmailOwner(db, normalizedEmail);
    if (owner && owner.id !== userId && owner.ownership === 'confirmed') throw emailTakenError();
    await db.query(`DELETE FROM user_emails WHERE email_normalized = $1`, [normalizedEmail]);
  }

  await db.query(
    `INSERT INTO user_emails (id, user_id, email, email_normalized, is_primary, is_verified, verified_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (email_normalized) DO UPDATE
     SET user_id = EXCLUDED.user_id,
         email = EXCLUDED.email,
         is_verified = CASE WHEN EXCLUDED.is_verified THEN TRUE ELSE user_emails.is_verified END,
         verified_at = CASE
           WHEN EXCLUDED.is_verified THEN COALESCE(EXCLUDED.verified_at, user_emails.verified_at, NOW())
           ELSE user_emails.verified_at
         END`,
    [randomUUID(), userId, email, normalizedEmail, isPrimary, isVerified, verifiedAt]
  );

  if (isPrimary) {
    await db.query(`UPDATE user_emails SET is_primary = (email_normalized = $2) WHERE user_id = $1`, [userId, normalizedEmail]);
  }
};

const ensureOwnerUserRow = async (db: Queryable, ownerId: string): Promise<void> => {
  const existing = await db.query(`SELECT id FROM users WHERE id = $1`, [ownerId]);
  if (existing.rowCount) return;
  const webUser = await db.query<{ email: string }>(`SELECT email FROM web_users WHERE id = $1`, [ownerId]);
  const email = webUser.rows[0]?.email;
  if (!email) {
    throw new Error('User not found. Please log in again.');
  }
  const username = await generateUniqueUsername(db, '', '', email);
  await db.query(
    `INSERT INTO users (id, email, username, username_normalized, provider, email_verified)
     VALUES ($1, $2, $3, $4, $5, true)`,
    [ownerId, email, username, username, 'email']
  );
  await upsertUserEmail(db, ownerId, email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
  await ensurePackingListForUserWithRunner(db, ownerId);
};

export const ensureDefaultGroupForUser = async (userId: string, email: string): Promise<void> => {
  const p = getPool();
  await ensureOwnerUserRow(p, userId);
  const { rows: webUserRows } = await p.query<{ first_name: string }>(
    `SELECT first_name FROM web_users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  const firstName = webUserRows[0]?.first_name?.trim();
  const displayName = firstName || email;
  const name = `${displayName}'s Group`;
  const legacyName = `${email}'s Group`;
  const existing = await p.query<{ id: string; name: string }>(
    `SELECT id, name FROM groups WHERE owner_id = $1 AND (name = $2 OR name = $3) LIMIT 1`,
    [userId, name, legacyName]
  );
  if (existing.rowCount) {
    if (existing.rows[0].name !== name) {
      await p.query(`UPDATE groups SET name = $1 WHERE id = $2`, [name, existing.rows[0].id]);
    }
    // ensure membership
    await p.query(
      `INSERT INTO group_members (id, group_id, user_id, added_by)
       VALUES ($1, $2, $3, $3)
       ON CONFLICT (group_id, user_id) DO NOTHING`,
      [randomUUID(), existing.rows[0].id, userId]
    );
    return;
  }
  const groupId = randomUUID();
  await p.query(`INSERT INTO groups (id, owner_id, name) VALUES ($1, $2, $3)`, [groupId, userId, name]);
  await p.query(
    `INSERT INTO group_members (id, group_id, user_id, added_by) VALUES ($1, $2, $3, $3)`,
    [randomUUID(), groupId, userId]
  );
};

export const findUserByEmail = async (email: string): Promise<User | null> => {
  // An address somebody merely added to their account, unconfirmed, stands for nobody.
  const owner = await findEmailOwner(getPool(), email);
  if (!owner || owner.ownership === 'unconfirmed_extra') return null;
  const row = owner.user as any;
  return { ...row, passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [] };
};

export const isInternalCanaryAccount = async (userId: string): Promise<boolean> => {
  const p = getPool();
  const { rows } = await p.query<{ is_internal_canary: boolean }>(
    `SELECT is_internal_canary FROM users WHERE id = $1`,
    [userId]
  );
  return rows[0]?.is_internal_canary === true;
};

export const ensureCanaryAccountBootstrap = async (email: string): Promise<{ id: string }> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  const existing = await findUserByEmail(normalizedEmail);
  if (existing) {
    await p.query(`UPDATE users SET is_internal_canary = TRUE WHERE id = $1`, [existing.id]);
    return { id: existing.id };
  }
  const id = randomUUID();
  await p.query(
    `INSERT INTO users (id, email, provider, email_verified, is_internal_canary) VALUES ($1, $2, 'email', TRUE, TRUE)`,
    [id, normalizedEmail]
  );
  await p.query(
    `INSERT INTO user_emails (id, user_id, email, email_normalized, is_primary, is_verified, verified_at) VALUES ($1, $2, $3, $4, TRUE, TRUE, NOW()) ON CONFLICT DO NOTHING`,
    [randomUUID(), id, normalizedEmail, normalizedEmail]
  );
  return { id };
};

export const findUserByIdentifier = async (identifier: string): Promise<User | null> => {
  const p = getPool();
  const normalized = normalizeLoginIdentifier(identifier);
  if (!normalized) return null;
  if (isEmailLikeIdentifier(normalized)) return findUserByEmail(normalized);
  const { rows } = await p.query<User>(`SELECT * FROM users WHERE username_normalized = $1 LIMIT 1`, [normalized]);
  const row = rows[0] as any;
  if (!row) return null;
  return { ...row, passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [] };
};

export type AccountEmail = {
  email: string;
  isPrimary: boolean;
  isVerified: boolean;
  verifiedAt: string | null;
  createdAt: string | null;
};


const hashPassword = (password: string, salt: string): string => {
  return scryptSync(password, salt, 64).toString('hex');
};


export const createWebUser = async (
  firstName: string,
  lastName: string,
  email: string,
  password: string,
  usernameInput?: string,
  dateOfBirth?: string | null
): Promise<WebUser> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);

  // Registering never sets a password on an account that exists, even one without a password: the person typing the
  // address has proved nothing yet. "Forgot password" sets one through the mailbox.
  if (await findUserByEmail(normalizedEmail)) {
    throw Object.assign(new Error('User already exists'), { code: 'USER_EXISTS' });
  }
  await releaseUnconfirmedExtraEmail(p, normalizedEmail);

  const id = randomUUID();
  const username = await generateUniqueUsername(p, firstName, lastName, normalizedEmail, usernameInput);
  await p.query(
    `INSERT INTO users (id, email, username, username_normalized, provider, email_verified, date_of_birth)
     VALUES ($1, $2, $3, $4, 'email', false, $5::date)`,
    [id, normalizedEmail, username, username, dateOfBirth ?? null]
  );

  const salt = randomBytes(16).toString('hex');
  const passwordHash = hashPassword(password, salt);
  await p.query(
    `INSERT INTO web_users (id, email, first_name, last_name, password_hash, salt, password_setup_required)
     VALUES ($1, $2, $3, $4, $5, $6, FALSE)`,
    [id, normalizedEmail, firstName, lastName, passwordHash, salt]
  );
  await upsertUserEmail(p, id, normalizedEmail, { isPrimary: true, isVerified: false });
  await ensurePackingListForUserWithRunner(p, id);

  return { id, email: normalizedEmail, firstName, lastName, emailVerified: false, dateOfBirth: dateOfBirth ?? null };
};

export const ensureWebPasswordAccountForOAuth = async (
  userId: string,
  email: string,
  firstName?: string,
  lastName?: string,
  provider?: string
): Promise<{ requiresPasswordSetup: boolean }> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  // Sign in with Apple and Sign in with Google both already authenticate the user via the
  // provider's own identity check, so neither should ever be asked to create a password here.
  const skipsPasswordSetup = provider === 'apple' || provider === 'google';
  const existing = await p.query<{ passwordSetupRequired: boolean }>(
    `SELECT password_setup_required as "passwordSetupRequired" FROM web_users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  if (existing.rows.length) {
    await upsertUserEmail(p, userId, normalizedEmail, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
    await ensurePackingListForUserWithRunner(p, userId);
    return { requiresPasswordSetup: skipsPasswordSetup ? false : Boolean(existing.rows[0].passwordSetupRequired) };
  }

  const salt = randomBytes(16).toString('hex');
  const randomSecret = randomBytes(32).toString('hex');
  const passwordHash = hashPassword(randomSecret, salt);
  const requiresPasswordSetup = !skipsPasswordSetup;
  await p.query(
    `INSERT INTO web_users (id, email, first_name, last_name, password_hash, salt, password_setup_required)
     VALUES ($1, $2, COALESCE($3, ''), COALESCE($4, ''), $5, $6, $7)`,
    [userId, normalizedEmail, firstName ?? '', lastName ?? '', passwordHash, salt, requiresPasswordSetup]
  );
  await upsertUserEmail(p, userId, normalizedEmail, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
  await ensurePackingListForUserWithRunner(p, userId);
  return { requiresPasswordSetup };
};


export const verifyWebUserCredentials = async (
  identifier: string,
  password: string
): Promise<WebUser | null> => {
  const p = getPool();
  const normalizedIdentifier = normalizeLoginIdentifier(identifier);
  if (!normalizedIdentifier) return null;
  const loginWithEmail = isEmailLikeIdentifier(normalizedIdentifier);


  const { rows } = await p.query<{
    id: string;
    email: string;
    first_name: string;
    last_name: string;
    passwordHash: string;
    salt: string;
    emailVerified: boolean;
  }>(
    `SELECT wu.id,
            wu.email,
            wu.first_name,
            wu.last_name,
            wu.password_hash as "passwordHash",
            wu.salt,
            COALESCE(u.email_verified, TRUE) as "emailVerified"
     FROM web_users wu
     JOIN users u ON u.id = wu.id
     LEFT JOIN user_emails ue
       ON ue.user_id = u.id
      AND ue.email_normalized = $1
     WHERE ($2::boolean = true AND ue.email_normalized IS NOT NULL)
        OR ($2::boolean = false AND u.username_normalized = $1)
     LIMIT 1`,
    [normalizedIdentifier, loginWithEmail]
  );


  if (!rows.length) return null;


  const [{ id, email, first_name, last_name, passwordHash, salt, emailVerified }] = rows;
  const providedHash = hashPassword(password, salt);


  const storedBuffer = Buffer.from(passwordHash, 'hex');
  const providedBuffer = Buffer.from(providedHash, 'hex');


  if (
    storedBuffer.length === providedBuffer.length &&
    timingSafeEqual(storedBuffer, providedBuffer)
  ) {
    return { id, email, firstName: first_name, lastName: last_name, emailVerified };
  }


  return null;
};

export const getUserById = async (userId: string): Promise<User | null> => {
  const p = getPool();
  const { rows } = await p.query<User>(
    `SELECT id, email, username, username_normalized as "username_normalized",
            provider, google_id as "google_id", apple_id as "apple_id",
            picture, first_name as "firstName", last_name as "lastName",
            email_verified as "emailVerified", email_verified_at as "emailVerifiedAt",
            role, is_internal_canary as "is_internal_canary"
     FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  return rows[0] ?? null;
};

export const recordWebUserLogin = async (userId: string): Promise<{ firstLogin: boolean }> => {
  const p = getPool();
  const { rows } = await p.query<{ firstLogin: boolean }>(
    `
    WITH current AS (
      SELECT first_login_at FROM web_users WHERE id = $1
    ),
    updated AS (
      UPDATE web_users
      SET last_login_at = NOW(),
          first_login_at = COALESCE(first_login_at, NOW())
      WHERE id = $1
      RETURNING first_login_at
    )
    SELECT COALESCE(current.first_login_at IS NULL, false) as "firstLogin" FROM current
    `,
    [userId]
  );
  return { firstLogin: rows[0]?.firstLogin ?? false };
};

export const createEmailVerification = async (
  userId: string,
  ttlHours = 24
): Promise<{ token: string; expiresAt: string }> => {
  const p = getPool();
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  await p.query(
    `INSERT INTO email_verifications (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [randomUUID(), userId, tokenHash, expiresAt]
  );
  return { token, expiresAt: expiresAt.toISOString() };
};

export const getPendingEmailVerification = async (
  userId: string
): Promise<{ id: string; expiresAt: string } | null> => {
  const p = getPool();
  const { rows } = await p.query<{ id: string; expiresAt: string }>(
    `SELECT id, expires_at as "expiresAt"
     FROM email_verifications
     WHERE user_id = $1 AND used_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId]
  );
  return rows[0] ?? null;
};

export const consumeEmailVerificationToken = async (
  token: string
): Promise<{ id: string; userId: string; email: string; expiresAt: string } | null> => {
  const p = getPool();
  const tokenHash = hashToken(token);
  const { rows } = await p.query<{ id: string; userId: string; email: string; expiresAt: string }>(
    `SELECT ev.id,
            ev.user_id as "userId",
            u.email as "email",
            ev.expires_at as "expiresAt"
     FROM email_verifications ev
     JOIN users u ON u.id = ev.user_id
     WHERE ev.token_hash = $1 AND ev.used_at IS NULL
     LIMIT 1`,
    [tokenHash]
  );
  return rows[0] ?? null;
};

export const markEmailVerificationUsed = async (verificationId: string): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE email_verifications SET used_at = NOW() WHERE id = $1`, [verificationId]);
};

export const markUserEmailVerified = async (userId: string): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE users SET email_verified = true, email_verified_at = NOW() WHERE id = $1`, [userId]);
  await p.query(
    `UPDATE user_emails
     SET is_verified = TRUE,
         verified_at = COALESCE(verified_at, NOW())
     WHERE user_id = $1
       AND (is_primary = TRUE OR email_normalized = (SELECT LOWER(email) FROM users WHERE id = $1))`,
    [userId]
  );
};

export const listUserEmails = async (userId: string): Promise<AccountEmail[]> => {
  const p = getPool();
  const { rows } = await p.query<{
    email: string;
    isPrimary: boolean;
    isVerified: boolean;
    verifiedAt: string | null;
    createdAt: string | null;
  }>(
    `SELECT email,
            is_primary as "isPrimary",
            is_verified as "isVerified",
            verified_at as "verifiedAt",
            created_at as "createdAt"
     FROM user_emails
     WHERE user_id = $1
     ORDER BY is_primary DESC, created_at ASC, email ASC`,
    [userId]
  );
  return rows;
};

export const addUserEmail = async (userId: string, email: string): Promise<AccountEmail> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  const owner = await findEmailOwner(p, normalizedEmail);
  if (owner && owner.id !== userId && owner.ownership !== 'unconfirmed_extra') {
    const err = new Error('Email is already associated with another account');
    (err as any).code = 'EMAIL_TAKEN';
    throw err;
  }

  await releaseUnconfirmedExtraEmail(p, normalizedEmail, userId);
  await upsertUserEmail(p, userId, normalizedEmail, { isPrimary: false, isVerified: false, verifiedAt: null });
  const { rows } = await p.query<{
    email: string;
    isPrimary: boolean;
    isVerified: boolean;
    verifiedAt: string | null;
    createdAt: string | null;
  }>(
    `SELECT email,
            is_primary as "isPrimary",
            is_verified as "isVerified",
            verified_at as "verifiedAt",
            created_at as "createdAt"
     FROM user_emails
     WHERE user_id = $1 AND email_normalized = $2
     LIMIT 1`,
    [userId, normalizedEmail]
  );
  return rows[0];
};

export const createUserEmailVerification = async (
  userId: string,
  email: string,
  ttlHours = 24
): Promise<{ token: string; expiresAt: string }> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  const owned = await p.query(
    `SELECT 1
     FROM user_emails
     WHERE user_id = $1 AND email_normalized = $2
     LIMIT 1`,
    [userId, normalizedEmail]
  );
  if (!owned.rowCount) {
    const err = new Error('Email is not associated with this account');
    (err as any).code = 'EMAIL_NOT_FOUND';
    throw err;
  }
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  await p.query(
    `INSERT INTO user_email_verifications (id, user_id, email_normalized, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [randomUUID(), userId, normalizedEmail, tokenHash, expiresAt]
  );
  return { token, expiresAt: expiresAt.toISOString() };
};

export const consumeUserEmailVerificationToken = async (
  token: string
): Promise<{ id: string; userId: string; email: string; expiresAt: string } | null> => {
  const p = getPool();
  const tokenHash = hashToken(token);
  const { rows } = await p.query<{ id: string; userId: string; email: string; expiresAt: string }>(
    `SELECT uv.id,
            uv.user_id as "userId",
            ue.email as "email",
            uv.expires_at as "expiresAt"
     FROM user_email_verifications uv
     JOIN user_emails ue
       ON ue.user_id = uv.user_id
      AND ue.email_normalized = uv.email_normalized
     WHERE uv.token_hash = $1
       AND uv.used_at IS NULL
     LIMIT 1`,
    [tokenHash]
  );
  return rows[0] ?? null;
};

export const markUserEmailVerificationUsed = async (verificationId: string): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE user_email_verifications SET used_at = NOW() WHERE id = $1`, [verificationId]);
};

export const markAccountEmailVerified = async (userId: string, email: string): Promise<void> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  await p.query(
    `UPDATE user_emails
     SET is_verified = TRUE,
         verified_at = COALESCE(verified_at, NOW())
     WHERE user_id = $1 AND email_normalized = $2`,
    [userId, normalizedEmail]
  );
};

export const setPrimaryUserEmail = async (userId: string, email: string): Promise<AccountEmail[]> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  const { rows } = await p.query<{ isVerified: boolean }>(
    `SELECT is_verified as "isVerified"
     FROM user_emails
     WHERE user_id = $1 AND email_normalized = $2
     LIMIT 1`,
    [userId, normalizedEmail]
  );
  if (!rows.length || !rows[0].isVerified) {
    const err = new Error('Email must be linked and verified before it can be set as primary');
    (err as any).code = 'EMAIL_NOT_VERIFIED';
    throw err;
  }
  await p.query(`UPDATE user_emails SET is_primary = (email_normalized = $2) WHERE user_id = $1`, [userId, normalizedEmail]);
  await p.query(`UPDATE users SET email = $2, email_verified = TRUE, email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1`, [
    userId,
    normalizedEmail,
  ]);
  await p.query(`UPDATE web_users SET email = $2 WHERE id = $1`, [userId, normalizedEmail]);
  return listUserEmails(userId);
};

export const removeUserEmail = async (userId: string, email: string): Promise<AccountEmail[]> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  const { rows } = await p.query<{ isPrimary: boolean }>(
    `SELECT is_primary as "isPrimary"
     FROM user_emails
     WHERE user_id = $1 AND email_normalized = $2
     LIMIT 1`,
    [userId, normalizedEmail]
  );
  if (!rows.length) {
    const err = new Error('Email not found on this account');
    (err as any).code = 'EMAIL_NOT_FOUND';
    throw err;
  }
  if (rows[0].isPrimary) {
    const err = new Error('Primary email cannot be deleted');
    (err as any).code = 'PRIMARY_EMAIL_IMMUTABLE';
    throw err;
  }
  const verifiedRemaining = await p.query<{ count: string }>(
    `SELECT COUNT(*)::text as count
     FROM user_emails
     WHERE user_id = $1 AND is_verified = TRUE AND email_normalized <> $2`,
    [userId, normalizedEmail]
  );
  if (Number(verifiedRemaining.rows[0]?.count ?? 0) < 1) {
    const err = new Error('At least one verified email must remain on the account');
    (err as any).code = 'LAST_VERIFIED_EMAIL_REQUIRED';
    throw err;
  }
  await p.query(`DELETE FROM user_email_verifications WHERE user_id = $1 AND email_normalized = $2 AND used_at IS NULL`, [userId, normalizedEmail]);
  await p.query(`DELETE FROM user_emails WHERE user_id = $1 AND email_normalized = $2`, [userId, normalizedEmail]);
  return listUserEmails(userId);
};

export const deleteUserRecord = async (userId: string): Promise<void> => {
  const p = getPool();
  // Their Stories stop showing now. The clean-up job deletes the photos, then the record (storyService.ts).
  await p.query(`UPDATE stories SET state = 'removing', expires_at = NOW() WHERE author_user_id = $1`, [userId]);
  await p.query(`DELETE FROM web_users WHERE id = $1`, [userId]);
  await p.query(`DELETE FROM users WHERE id = $1`, [userId]);
};

export const getWebUserProfile = async (
  userId: string
): Promise<{
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  homeAddress?: string | null;
  preferredAirport?: string | null;
  mapPreference?: 'google' | 'apple' | 'waze' | null;
  calendarPreference?: 'google' | 'apple' | null;
  appearancePreference?: 'light' | 'dark' | 'auto' | null;
  temperatureUnit?: 'fahrenheit' | 'celsius' | null;
  timeFormat?: '12h' | '24h' | null;
} | null> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string;
    email: string;
    first_name: string;
    last_name: string;
    home_address: string | null;
    preferred_airport: string | null;
    map_preference: string | null;
    calendar_preference: string | null;
    appearance_preference: string | null;
    temperature_unit: string | null;
    time_format: string | null;
  }>(
    `SELECT id, email, first_name, last_name, home_address, preferred_airport, map_preference, calendar_preference, appearance_preference, temperature_unit, time_format FROM web_users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  if (rows.length) {
    const row = rows[0];
    return {
      id: row.id,
      email: row.email,
      firstName: row.first_name,
      lastName: row.last_name,
      homeAddress: row.home_address ?? null,
      preferredAirport: row.preferred_airport ?? null,
      mapPreference: row.map_preference === 'google' || row.map_preference === 'apple' || row.map_preference === 'waze' ? row.map_preference : null,
      calendarPreference: row.calendar_preference === 'google' || row.calendar_preference === 'apple' ? row.calendar_preference : null,
      appearancePreference: row.appearance_preference === 'light' || row.appearance_preference === 'dark' || row.appearance_preference === 'auto' ? row.appearance_preference : null,
      temperatureUnit: row.temperature_unit === 'fahrenheit' || row.temperature_unit === 'celsius' ? row.temperature_unit : null,
      timeFormat: row.time_format === '12h' || row.time_format === '24h' ? row.time_format : null,
    };
  }

  const { rows: userRows } = await p.query<{ id: string; email: string; first_name: string; last_name: string }>(
    `SELECT id, email, first_name, last_name FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  if (userRows.length) {
    const row = userRows[0];
    return { id: row.id, email: row.email, firstName: row.first_name, lastName: row.last_name };
  }

  return null;
};

export const updateWebUserProfile = async (
  userId: string,
  updates: {
    firstName?: string;
    lastName?: string;
    email?: string;
    homeAddress?: string;
    preferredAirport?: string;
    mapPreference?: string;
    calendarPreference?: string;
    appearancePreference?: string;
    temperatureUnit?: string;
    timeFormat?: string;
  }
): Promise<{
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  homeAddress?: string | null;
  preferredAirport?: string | null;
  mapPreference?: 'google' | 'apple' | 'waze' | null;
  calendarPreference?: 'google' | 'apple' | null;
  appearancePreference?: 'light' | 'dark' | 'auto' | null;
  temperatureUnit?: 'fahrenheit' | 'celsius' | null;
  timeFormat?: '12h' | '24h' | null;
}> => {
  const p = getPool();
  const client = await p.connect();
  const normalizedEmailUpdate = updates.email ? normalizeEmail(updates.email) : null;
  try {
    await client.query('BEGIN');
    if (normalizedEmailUpdate) {
      const emailInUse = await client.query<{ userId: string }>(
        `SELECT user_id as "userId"
         FROM user_emails
         WHERE email_normalized = $1
         LIMIT 1`,
        [normalizedEmailUpdate]
      );
      if (emailInUse.rowCount && emailInUse.rows[0].userId !== userId) {
        const err = new Error('Email already in use');
        (err as any).code = 'EMAIL_TAKEN';
        throw err;
      }
      const linked = await client.query<{ isVerified: boolean }>(
        `SELECT is_verified as "isVerified"
         FROM user_emails
         WHERE user_id = $1 AND email_normalized = $2
         LIMIT 1`,
        [userId, normalizedEmailUpdate]
      );
      if (!linked.rowCount || !linked.rows[0].isVerified) {
        const err = new Error('Email must be linked and verified before setting it as primary');
        (err as any).code = 'EMAIL_NOT_VERIFIED';
        throw err;
      }
    }

    const normalizedMapPreference =
      updates.mapPreference === 'google' || updates.mapPreference === 'apple' || updates.mapPreference === 'waze'
        ? updates.mapPreference
        : null;
    const normalizedCalendarPreference = updates.calendarPreference === 'google' || updates.calendarPreference === 'apple' ? updates.calendarPreference : null;
    const normalizedAppearancePreference =
      updates.appearancePreference === 'light' || updates.appearancePreference === 'dark' || updates.appearancePreference === 'auto'
        ? updates.appearancePreference
        : null;
    const normalizedTemperatureUnit =
      updates.temperatureUnit === 'fahrenheit' || updates.temperatureUnit === 'celsius'
        ? updates.temperatureUnit
        : null;
    const normalizedTimeFormat = updates.timeFormat === '12h' || updates.timeFormat === '24h' ? updates.timeFormat : null;

    const { rows } = await client.query(
      `
      UPDATE web_users
      SET
        first_name = COALESCE($2, first_name),
        last_name = COALESCE($3, last_name),
        home_address = CASE WHEN $4::text IS NULL THEN home_address ELSE NULLIF($4::text, '') END,
        preferred_airport = CASE WHEN $5::text IS NULL THEN preferred_airport ELSE NULLIF($5::text, '') END,
        map_preference = CASE WHEN $6::text IS NULL THEN map_preference ELSE NULLIF($6::text, '') END,
        appearance_preference = CASE WHEN $7::text IS NULL THEN appearance_preference ELSE NULLIF($7::text, '') END,
        temperature_unit = CASE WHEN $8::text IS NULL THEN temperature_unit ELSE NULLIF($8::text, '') END,
        calendar_preference = COALESCE($9::text, calendar_preference),
        time_format = COALESCE($10::text, time_format)
      WHERE id = $1
      RETURNING
        id,
        email,
        first_name as "firstName",
        last_name as "lastName",
        home_address as "homeAddress",
        preferred_airport as "preferredAirport",
        map_preference as "mapPreference",
        calendar_preference as "calendarPreference",
        appearance_preference as "appearancePreference",
        temperature_unit as "temperatureUnit",
        time_format as "timeFormat"
    `,
      [
        userId,
        updates.firstName ?? null,
        updates.lastName ?? null,
        typeof updates.homeAddress === 'string' ? updates.homeAddress.trim() : null,
        typeof updates.preferredAirport === 'string' ? updates.preferredAirport.trim() : null,
        normalizedMapPreference,
        normalizedAppearancePreference,
        normalizedTemperatureUnit,
        normalizedCalendarPreference,
        normalizedTimeFormat,
      ]
    );

    if (!rows.length) {
      throw new Error('User not found');
    }

    if (normalizedEmailUpdate) {
      await client.query(`UPDATE user_emails SET is_primary = (email_normalized = $2) WHERE user_id = $1`, [userId, normalizedEmailUpdate]);
      await client.query(`UPDATE users SET email = $2, email_verified = TRUE, email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1`, [
        userId,
        normalizedEmailUpdate,
      ]);
      await client.query(`UPDATE web_users SET email = $2 WHERE id = $1`, [userId, normalizedEmailUpdate]);
      rows[0].email = normalizedEmailUpdate;
    }

    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const updateWebUserPassword = async (
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query<{
    password_hash: string;
    salt: string;
  }>(
    `SELECT password_hash, salt
     FROM web_users
     WHERE id = $1
     LIMIT 1`,
    [userId]
  );
  if (!rows.length) {
    throw new Error('User not found');
  }
  const { password_hash, salt } = rows[0];
  const expected = Buffer.from(password_hash, 'hex');
  const provided = Buffer.from(hashPassword(currentPassword, salt), 'hex');
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    const err = new Error('Invalid current password');
    (err as any).code = 'INVALID_PASSWORD';
    throw err;
  }

  const newSalt = randomBytes(16).toString('hex');
  const newHash = hashPassword(newPassword, newSalt);
  // Sessions issued before this moment stop working (auth.ts).
  await p.query(`UPDATE web_users SET password_hash = $1, salt = $2, password_setup_required = FALSE, sessions_valid_after = $4 WHERE id = $3`, [newHash, newSalt, userId, Date.now()]);
};

const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

/** Starts a password reset for the account's current main address. Only the newest link works; only its hash is kept. */
export const createPasswordReset = async (userId: string, email: string, ttlMs = PASSWORD_RESET_TTL_MS): Promise<{ token: string }> => {
  const token = randomBytes(32).toString('base64url');
  await getPool().query(
    `INSERT INTO password_resets (user_id, email, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE
     SET email = EXCLUDED.email, token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at, created_at = NOW()`,
    [userId, normalizeEmail(email), hashToken(token), Date.now() + ttlMs]
  );
  return { token };
};

/**
 * Sets a new password with a reset link, once. Following the link proves the person reads mail at the account's
 * address, so it also confirms the address. Null when the link is unknown, used, expired or for an older address.
 */
export const completePasswordReset = async (token: string, newPassword: string): Promise<{ userId: string; email: string } | null> => {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `DELETE FROM password_resets WHERE token_hash = $1 RETURNING user_id, email, expires_at`,
      [hashToken(token)]
    );
    const reset = rows[0];
    const user = reset ? (await client.query(`SELECT * FROM users WHERE id = $1`, [reset.user_id])).rows[0] : null;
    if (!user || Number(reset.expires_at) <= Date.now() || reset.email !== normalizeEmail(String(user.email ?? ''))) {
      await client.query('COMMIT');
      return null;
    }
    const salt = randomBytes(16).toString('hex');
    const passwordHash = hashPassword(newPassword, salt);
    const webUser = (await client.query(`SELECT first_login_at FROM web_users WHERE id = $1`, [user.id])).rows[0];
    if (webUser) {
      await client.query(
        `UPDATE web_users SET password_hash = $2, salt = $3, password_setup_required = FALSE, sessions_valid_after = $4 WHERE id = $1`,
        [user.id, passwordHash, salt, Date.now()]
      );
    } else {
      await client.query(
        `INSERT INTO web_users (id, email, first_name, last_name, password_hash, salt, password_setup_required, sessions_valid_after)
         VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7)`,
        [user.id, reset.email, user.first_name ?? '', user.last_name ?? '', passwordHash, salt, Date.now()]
      );
    }
    const unclaimedFamilyProfile = isUnclaimedFamilyProfile({
      provider: user.provider, googleId: user.google_id, appleId: user.apple_id, firstLoginAt: webUser?.first_login_at,
    });
    await client.query(
      `UPDATE users SET email_verified = TRUE, email_verified_at = NOW(), provider = $2 WHERE id = $1`,
      [user.id, unclaimedFamilyProfile ? 'email' : user.provider]
    );
    if (user.email_verified === false || unclaimedFamilyProfile) {
      // An age declared before the address was confirmed may be somebody else's.
      await client.query(
        `UPDATE users SET date_of_birth = NULL, age_verification_source = NULL, age_verified_at = NULL WHERE id = $1`,
        [user.id]
      );
    }
    await releaseUnconfirmedExtraEmail(client, reset.email, user.id);
    await upsertUserEmail(client, user.id, reset.email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
    await client.query('COMMIT');
    return { userId: user.id, email: reset.email };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/** Ends every session issued before now (auth.ts). */
export const endUserSessions = async (userId: string): Promise<void> => {
  await getPool().query(`UPDATE web_users SET sessions_valid_after = $2 WHERE id = $1`, [userId, Date.now()]);
};

export const setInitialWebUserPassword = async (userId: string, newPassword: string): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query<{ passwordSetupRequired: boolean }>(
    `SELECT password_setup_required as "passwordSetupRequired" FROM web_users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  if (!rows.length) {
    throw new Error('User not found');
  }
  if (!rows[0].passwordSetupRequired) {
    const err = new Error('Initial password setup is not required');
    (err as any).code = 'PASSWORD_SETUP_NOT_REQUIRED';
    throw err;
  }
  const salt = randomBytes(16).toString('hex');
  const passwordHash = hashPassword(newPassword, salt);
  await p.query(
    `UPDATE web_users
     SET password_hash = $1, salt = $2, password_setup_required = FALSE
     WHERE id = $3`,
    [passwordHash, salt, userId]
  );
};

export const isPasswordSetupRequired = async (userId: string): Promise<boolean> => {
  const p = getPool();
  const { rows } = await p.query<{ passwordSetupRequired: boolean }>(
    `SELECT password_setup_required as "passwordSetupRequired" FROM web_users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  return Boolean(rows[0]?.passwordSetupRequired);
};

/** What authentication checks on every request: a pending password setup, and when older sessions were ended (epoch ms). */
export const getSessionSecurity = async (userId: string): Promise<{ passwordSetupRequired: boolean; sessionsValidAfter: number | null }> => {
  const { rows } = await getPool().query<{ passwordSetupRequired: boolean; sessionsValidAfter: string | number | null }>(
    `SELECT password_setup_required as "passwordSetupRequired", sessions_valid_after as "sessionsValidAfter" FROM web_users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  const after = rows[0]?.sessionsValidAfter;
  return { passwordSetupRequired: Boolean(rows[0]?.passwordSetupRequired), sessionsValidAfter: after == null ? null : Number(after) };
};

export const hasUserDateOfBirth = async (userId: string): Promise<boolean> => {
  const p = getPool();
  const { rows } = await p.query<{ dateOfBirth: unknown }>(
    `SELECT date_of_birth as "dateOfBirth" FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  return rows[0]?.dateOfBirth != null;
};

/** Whether this user's new trip blogs may be published publicly by default (opt-out; defaults to true). */
export const getUserBlogDefaultPublic = async (userId: string): Promise<boolean> => {
  const p = getPool();
  const { rows } = await p.query<{ value: boolean | null }>(
    `SELECT blog_default_public AS value FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  return rows[0]?.value !== false;
};

export const setUserBlogDefaultPublic = async (userId: string, value: boolean): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE users SET blog_default_public = $2 WHERE id = $1`, [userId, value]);
};

/** The assistant id this user picked in their profile, or null. */
export const getUserPreferredAssistant = async (userId: string): Promise<string | null> => {
  const p = getPool();
  const { rows } = await p.query<{ value: string | null }>(`SELECT preferred_assistant AS value FROM users WHERE id = $1 LIMIT 1`, [userId]);
  return rows[0]?.value ?? null;
};

export const setUserPreferredAssistant = async (userId: string, assistantId: string | null): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE users SET preferred_assistant = $2 WHERE id = $1`, [userId, assistantId]);
};

/** Records a declared date of birth once; an already-declared value is never overwritten. */
export const setUserDateOfBirth = async (userId: string, dateOfBirth: string): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE users SET date_of_birth = COALESCE(date_of_birth, $2::date) WHERE id = $1`,
    [userId, dateOfBirth]
  );
};

/** True when the account has confirmed 16+ by any method (declared date of birth or Apple age range). */
export const isUserAgeVerified = async (userId: string): Promise<boolean> => {
  const p = getPool();
  const { rows } = await p.query<{ dateOfBirth: unknown; source: string | null }>(
    `SELECT date_of_birth as "dateOfBirth", age_verification_source as "source" FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  return rows[0]?.dateOfBirth != null || Boolean(rows[0]?.source);
};

/** Records how 16+ was first confirmed; a later confirmation never overwrites the original. */
export const recordUserAgeVerification = async (userId: string, source: string): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE users
        SET age_verification_source = COALESCE(age_verification_source, $2),
            age_verified_at = COALESCE(age_verified_at, NOW())
      WHERE id = $1`,
    [userId, source]
  );
};

export const deleteWebUserAndCleanup = async (userId: string): Promise<void> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');

    // Move ownership to another member for shared groups; solo groups will be deleted via cascade when the user is removed.
    const { rows: ownedGroups } = await client.query<{ id: string }>(
      `
      SELECT id
      FROM groups
      WHERE owner_id = $1
    `,
      [userId]
    );
    for (const g of ownedGroups) {
      const { rows } = await client.query<{ userId: string }>(
        `
        SELECT user_id as "userId"
        FROM group_members
        WHERE group_id = $1 AND user_id <> $2
        ORDER BY created_at ASC
        LIMIT 1
      `,
        [g.id, userId]
      );
      const newOwner = rows[0]?.userId ?? null;
      if (newOwner) {
        await client.query(`UPDATE groups SET owner_id = $2 WHERE id = $1`, [g.id, newOwner]);
      }
    }

    // Ensure memberships added by this user are retained by reassigning added_by to the new owner (or the member themself).
    const { rows: membershipsAddedByUser } = await client.query<{
      groupId: string;
      userId: string | null;
      addedBy: string | null;
    }>(
      `
      SELECT group_id as "groupId", user_id as "userId", added_by as "addedBy"
      FROM group_members
      WHERE added_by = $1
    `,
      [userId]
    );
    for (const membership of membershipsAddedByUser) {
      const { rows } = await client.query<{ ownerId: string | null }>(
        `SELECT owner_id as "ownerId" FROM groups WHERE id = $1 LIMIT 1`,
        [membership.groupId]
      );
      const nextAddedBy = rows[0]?.ownerId ?? membership.userId ?? membership.addedBy;
      if (nextAddedBy && nextAddedBy !== membership.addedBy) {
        await client.query(
          `
          UPDATE group_members
          SET added_by = $3
          WHERE group_id = $1 AND (
            (user_id = $2) OR
            (user_id IS NULL AND $2 IS NULL)
          )
        `,
          [membership.groupId, membership.userId, nextAddedBy]
        );
      }
    }

    // Trips where this user is the only non-guest member should be removed entirely.
    const { rows: memberGroups } = await client.query<{ groupId: string }>(
      `SELECT group_id as "groupId" FROM group_members WHERE user_id = $1`,
      [userId]
    );
    const tripIds: string[] = [];
    for (const membership of memberGroups) {
      const { rows: otherMembers } = await client.query<{ count: string }>(
        `
        SELECT COUNT(*)::text as "count"
        FROM group_members
        WHERE group_id = $1
          AND user_id <> $2
      `,
        [membership.groupId, userId]
      );
      if (Number(otherMembers[0]?.count ?? '0') > 0) {
        continue;
      }
      const { rows: groupTrips } = await client.query<{ id: string }>(
        `SELECT id FROM trips WHERE group_id = $1`,
        [membership.groupId]
      );
      tripIds.push(...groupTrips.map((trip) => trip.id));
    }
    if (tripIds.length) {
      await client.query(`DELETE FROM flights WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
      await client.query(`DELETE FROM lodgings WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
      await client.query(`DELETE FROM tours WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
      await client.query(`DELETE FROM itineraries WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
      await client.query(`DELETE FROM trips WHERE id = ANY($1::uuid[])`, [tripIds]);
    }

    await client.query(`DELETE FROM fellow_travelers WHERE owner_id = $1`, [userId]);

    // Phase 4 of docs/trip-blog-social-implementation-plan.md — scrub this user's authored comment
    // bodies before the author_user_id FK (ON DELETE SET NULL, see the blog engagement migration)
    // anonymizes them below, so free-text PII typed into a comment does not survive account
    // deletion under an anonymous byline. The row itself is preserved as a tombstone (deleted_at
    // set, the same rendering path a self-service delete already uses) rather than removed, so any
    // threaded replies don't orphan. This only ever reaches comments on trips that are NOT already
    // gone via the DELETE FROM trips above — that cascade already took their comments, reactions
    // and counters with it via trip_id, so the query below naturally returns nothing for them.
    // Reaction rows (blog_reactions.user_id, ON DELETE CASCADE) disappear entirely when the user
    // row is deleted a few lines down — matching "delete reactions" rather than anonymizing them,
    // since a reaction carries no free text to scrub. Both kinds of rows are collected here, before
    // they change, so their (trip, target, audience) counters can be recomputed once the deletion
    // below actually lands — recomputeCounterRow itself lives in blog/postgresEngagementRepository.ts,
    // which imports queryBlog/withBlogTransaction from this file, so it is inlined here rather than
    // imported back in to avoid a circular import.
    const targetColumnFor = (kind: string) => (kind === 'day' ? 'blog_day_id' : kind === 'item' ? 'blog_item_id' : 'asset_id');
    const { rows: affectedFromReactions } = await client.query<{ trip_id: string; target_kind: string; target_id: string; audience: string }>(
      `SELECT trip_id, target_kind, COALESCE(blog_day_id, blog_item_id, asset_id)::text AS target_id, audience FROM blog_reactions WHERE user_id = $1`,
      [userId]
    );
    const { rows: affectedFromComments } = await client.query<{ trip_id: string; target_kind: string; target_id: string; audience: string }>(
      `SELECT trip_id, target_kind, COALESCE(blog_day_id, blog_item_id, asset_id)::text AS target_id, audience FROM blog_comments WHERE author_user_id = $1`,
      [userId]
    );
    // Excludes any target on a trip this same call is about to hard-delete via the `DELETE FROM
    // trips` above (a solo-member trip) — that cascade already removes the target's counter row
    // entirely, so recomputing it here would either be wasted work or, worse, a write against a
    // trip_id that no longer exists. Filtered in JS (not `trip_id <> ALL($n::uuid[])`) since
    // pg-mem does not reliably support ANY/ALL over a uuid[] parameter (see project notes).
    const deletedTripIds = new Set(tripIds);
    const affectedCounterTargets = new Map<string, { tripId: string; targetKind: string; targetId: string; audience: string }>();
    for (const row of [...affectedFromReactions, ...affectedFromComments]) {
      if (deletedTripIds.has(row.trip_id)) continue;
      affectedCounterTargets.set(`${row.target_kind}:${row.target_id}:${row.audience}`, { tripId: row.trip_id, targetKind: row.target_kind, targetId: row.target_id, audience: row.audience });
    }
    await client.query(
      `UPDATE blog_comments SET body = NULL, deleted_at = COALESCE(deleted_at, NOW()) WHERE author_user_id = $1`,
      [userId]
    );

    // Remove auth rows last so cascades clean up related data.
    await client.query(`DELETE FROM web_users WHERE id = $1`, [userId]);
    await client.query(`DELETE FROM users WHERE id = $1`, [userId]);

    // Recompute counters for every target this user had reacted to or commented on, now that the
    // reaction rows are actually gone and the comment bodies are scrubbed — the same aggregate
    // queries recomputeCounterRow runs, kept in sync manually since it can't be imported here.
    for (const target of affectedCounterTargets.values()) {
      const column = targetColumnFor(target.targetKind);
      const reactionRows = await client.query(
        `SELECT emoji, COUNT(*)::int AS count FROM blog_reactions WHERE ${column} = $1 AND audience = $2 GROUP BY emoji`,
        [target.targetId, target.audience]
      );
      const counts: Record<string, number> = {};
      let total = 0;
      for (const row of reactionRows.rows as { emoji: string; count: number }[]) {
        counts[row.emoji] = Number(row.count);
        total += Number(row.count);
      }
      const commentRows = await client.query(
        `SELECT COUNT(*)::int AS count FROM blog_comments WHERE ${column} = $1 AND audience = $2 AND deleted_at IS NULL AND hidden_at IS NULL`,
        [target.targetId, target.audience]
      );
      const commentCount = Number((commentRows.rows[0] as { count: number } | undefined)?.count ?? 0);
      await client.query(
        `INSERT INTO blog_engagement_counters (target_kind, target_id, trip_id, audience, reaction_counts, reaction_total, comment_count, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, NOW())
         ON CONFLICT (target_kind, target_id, audience) DO UPDATE
           SET reaction_counts = $5::jsonb, reaction_total = $6, comment_count = $7, updated_at = NOW()`,
        [target.targetKind, target.targetId, target.tripId, target.audience, JSON.stringify(counts), total, commentCount]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};


// Insert a new flight row, normalizing airport codes and returning the created flight.
export const insertFlight = async (
  flight: Omit<Flight, 'id' | 'sharedWith'>
): Promise<Flight> => {
  const p = getPool();

  // Only an airport code (three-letter IATA code) is upper-cased; a place name such as "Tokyo Station" keeps its case.
  const normalizeCode = (code?: string | null) => (code ? (/^[A-Za-z]{3}$/.test(code.trim()) ? code.trim().toUpperCase() : code) : null);
  const departureCode = normalizeCode(flight.departureLocation ?? flight.departureAirportCode);
  const arrivalCode = normalizeCode(flight.arrivalLocation ?? flight.arrivalAirportCode);
  const layoverCode = normalizeCode(flight.layoverLocation ?? flight.layoverLocationCode);


  const id = randomUUID();
  const query = `INSERT INTO flights (
    id, user_id, trip_id, status, transfer_type, passenger_name, passenger_ids, departure_date, departure_location, departure_airport_code, departure_time,
    arrival_location, arrival_airport_code, layover_location, layover_location_code, layover_duration,
    arrival_date, arrival_time, cost, carrier, flight_number, booking_reference, paid_by
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
  RETURNING
    id,
    user_id as "userId",
    trip_id as "tripId",
    status,
    transfer_type as "transferType",
    passenger_name as "passengerName",
    passenger_ids,
    departure_date as "departureDate",
    departure_location as "departureLocation",
    departure_airport_code as "departureAirportCode",
    departure_time as "departureTime",
    arrival_location as "arrivalLocation",
    arrival_airport_code as "arrivalAirportCode",
    layover_location as "layoverLocation",
    layover_location_code as "layoverLocationCode",
    layover_duration as "layoverDuration",
    arrival_date as "arrivalDate",
    arrival_time as "arrivalTime",
    cost,
    carrier,
    flight_number as "flightNumber",
    booking_reference as "bookingReference",
    paid_by`;


  const values = [
    id,
    flight.userId,
    flight.tripId,
    flight.status,
    (flight as any).transferType ?? 'Flight',
    flight.passengerName,
    JSON.stringify(flight.passengerIds ?? []),
    flight.departureDate,
    departureCode,
    departureCode,
    flight.departureTime,
    arrivalCode,
    arrivalCode,
    layoverCode,
    layoverCode,
    flight.layoverDuration ?? null,
    flight.arrivalDate ?? flight.departureDate,
    flight.arrivalTime,
    flight.cost,
    flight.carrier,
    flight.flightNumber,
    flight.bookingReference,
    JSON.stringify(flight.paidBy ?? []),
  ];

  const { rows } = await p.query<Flight>(query, values);
  const row = rows[0] as any;
  return {
    ...(row as Flight),
    paidBy: Array.isArray(row.paid_by) ? row.paid_by : [],
    passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [],
    passengerName: (row as any).passengerName ?? row.passenger_name ?? flight.passengerName,
    arrivalDate: (row as any).arrivalDate ?? row.arrival_date ?? flight.arrivalDate ?? flight.departureDate,
  };
};


export const deleteFlight = async (flightId: string, userId: string): Promise<void> => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';
  if (useInMemory) {
    const { rows } = await p.query(
      `
        SELECT f.id
        FROM flights f
        JOIN trips t ON t.id = f.trip_id
        JOIN group_members gm ON gm.group_id = t.group_id
        WHERE f.id = $1
          AND gm.user_id = $2
      `,
      [flightId, userId]
    );
    if (!rows.length) return;
    await p.query(
      `
        DELETE FROM flights
        WHERE id = $1
      `,
      [flightId]
    );
    return;
  }
  await p.query(
    `
      DELETE FROM flights f
      USING trips t
      WHERE f.id = $1
        AND t.id = f.trip_id
        -- allow deletion by any member of the trip's group
        AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $2
        )
    `,
    [flightId, userId]
  );
};

export const updateFlight = async (
  flightId: string,
  userId: string,
  updates: Partial<Flight>
): Promise<Flight> => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';
  // Only an airport code (three-letter IATA code) is upper-cased; a place name such as "Tokyo Station" keeps its case.
  const normalizeCode = (code?: string | null) => (code ? (/^[A-Za-z]{3}$/.test(code.trim()) ? code.trim().toUpperCase() : code) : null);
  const departureCode = normalizeCode(updates.departureLocation ?? updates.departureAirportCode);
  const arrivalCode = normalizeCode(updates.arrivalLocation ?? updates.arrivalAirportCode);
  const layoverCode = normalizeCode(updates.layoverLocation ?? updates.layoverLocationCode);
  const safePaidBy = Array.isArray(updates.paidBy) ? updates.paidBy.filter(Boolean) : null;
  const normalizedPassengerIds = Array.isArray(updates.passengerIds)
    ? updates.passengerIds.map((id: any) => String(id))
    : null;

  if (useInMemory) {
    const { rows } = await p.query(
      `UPDATE flights
       SET passenger_name = COALESCE($1, passenger_name),
           status = COALESCE($2, status),
           transfer_type = COALESCE($3, transfer_type),
           departure_date = COALESCE($4, departure_date),
           departure_location = COALESCE($5, departure_location),
           departure_airport_code = COALESCE($6, departure_airport_code),
           departure_time = COALESCE($7, departure_time),
           arrival_location = COALESCE($8, arrival_location),
           arrival_airport_code = COALESCE($9, arrival_airport_code),
           layover_location = COALESCE($10, layover_location),
           layover_location_code = COALESCE($11, layover_location_code),
           layover_duration = COALESCE($12, layover_duration),
           arrival_date = COALESCE($13, arrival_date),
           arrival_time = COALESCE($14, arrival_time),
           cost = COALESCE($15, cost),
           carrier = COALESCE($16, carrier),
           flight_number = COALESCE($17, flight_number),
           booking_reference = COALESCE($18, booking_reference),
           paid_by = COALESCE($19::jsonb, paid_by),
           passenger_ids = COALESCE($20::jsonb, passenger_ids)
      WHERE id = $21 AND user_id = $22
      RETURNING *`,
      [
        updates.passengerName ?? null,
        updates.status ?? null,
        (updates as any).transferType ?? null,
        updates.departureDate ?? null,
        departureCode,
        departureCode,
        updates.departureTime ?? null,
        arrivalCode,
        arrivalCode,
        layoverCode,
        layoverCode,
        updates.layoverDuration ?? null,
        updates.arrivalDate ?? null,
        updates.arrivalTime ?? null,
        typeof updates.cost === 'number' ? updates.cost : null,
        updates.carrier ?? null,
        updates.flightNumber ?? null,
        updates.bookingReference ?? null,
        Array.isArray(updates.paidBy) ? JSON.stringify(safePaidBy ?? []) : null,
        normalizedPassengerIds ? JSON.stringify(normalizedPassengerIds) : null,
        flightId,
        userId,
      ]
    );
    if (!rows.length) throw new Error('Flight not found');
    const row = rows[0] as any;
    const tripId = row.tripId ?? row.trip_id ?? updates.tripId ?? null;
    return {
      ...(row as Flight),
      tripId,
      departureDate: (row as any).departureDate ?? row.departure_date ?? updates.departureDate ?? null,
      paidBy: Array.isArray(row.paid_by) ? row.paid_by : [],
      passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [],
      passengerName: (row as any).passengerName ?? row.passenger_name,
      arrivalDate: (row as any).arrivalDate ?? row.arrival_date ?? updates.arrivalDate ?? null,
    };
  }

  const { rows } = await p.query<Flight>(
    `UPDATE flights f
     SET passenger_name = COALESCE($1, f.passenger_name),
         status = COALESCE($2, f.status),
         transfer_type = COALESCE($3, f.transfer_type),
         departure_date = COALESCE($4, f.departure_date),
         departure_location = COALESCE($5, f.departure_location),
         departure_airport_code = COALESCE($6, f.departure_airport_code),
         departure_time = COALESCE($7, f.departure_time),
         arrival_location = COALESCE($8, f.arrival_location),
         arrival_airport_code = COALESCE($9, f.arrival_airport_code),
         layover_location = COALESCE($10, f.layover_location),
         layover_location_code = COALESCE($11, f.layover_location_code),
         layover_duration = COALESCE($12, f.layover_duration),
         arrival_date = COALESCE($13, f.arrival_date),
         arrival_time = COALESCE($14, f.arrival_time),
         cost = COALESCE($15, f.cost),
         carrier = COALESCE($16, f.carrier),
         flight_number = COALESCE($17, f.flight_number),
         booking_reference = COALESCE($18, f.booking_reference),
         paid_by = COALESCE($19::jsonb, f.paid_by),
         passenger_ids = COALESCE($20::jsonb, f.passenger_ids)
    FROM trips t
    WHERE f.id = $21
      AND t.id = f.trip_id
      -- allow edits by any member of the trip's group
      AND t.group_id IN (SELECT group_id FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $22)
    RETURNING f.*`,
    [
      updates.passengerName,
      updates.status ?? null,
      (updates as any).transferType ?? null,
      updates.departureDate,
      departureCode,
      departureCode,
      updates.departureTime,
      arrivalCode,
      arrivalCode,
      layoverCode,
      layoverCode,
      updates.layoverDuration ?? null,
      updates.arrivalDate ?? null,
      updates.arrivalTime ?? null,
      typeof updates.cost === 'number' ? updates.cost : null,
      updates.carrier ?? null,
      updates.flightNumber ?? null,
      updates.bookingReference ?? null,
      Array.isArray(updates.paidBy) ? JSON.stringify(safePaidBy ?? []) : null,
      normalizedPassengerIds ? JSON.stringify(normalizedPassengerIds) : null,
      flightId,
      userId,
    ]
  );
  if (!rows.length) throw new Error('Flight not found');
  const row = rows[0] as any;
  const tripId = row.tripId ?? row.trip_id ?? updates.tripId ?? null;
  return {
    ...(row as Flight),
    tripId,
    departureDate: (row as any).departureDate ?? row.departure_date ?? updates.departureDate ?? null,
    paidBy: Array.isArray(row.paid_by) ? row.paid_by : [],
    passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [],
    passengerName: (row as any).passengerName ?? row.passenger_name,
    arrivalDate: (row as any).arrivalDate ?? row.arrival_date ?? updates.arrivalDate ?? null,
  };
};

export const ensureUserInTrip = async (tripId: string, userId: string): Promise<{ groupId: string } | null> => {
  const p = getPool();
  const { rows } = await p.query<{ groupId: string }>(
    `SELECT t.group_id as "groupId"
     FROM trips t
     JOIN group_members gm ON gm.group_id = t.group_id AND gm.user_id = $2 AND gm.removed_at IS NULL
     WHERE t.id = $1
       AND NOT EXISTS (
         SELECT 1 FROM trip_removals tr WHERE tr.trip_id = $1 AND tr.user_id = $2
       )`,
    [tripId, userId]
  );
  return rows[0] ?? null;
};

export const ensureUserCanReadTrip = async (
  tripId: string,
  userId: string
): Promise<{ groupId: string; access: 'member' | 'follower' } | null> => {
  const p = getPool();
  const { rows } = await p.query<{ groupId: string; access: 'member' | 'follower' }>(
    `SELECT t.group_id as "groupId", 'member'::text as "access"
     FROM trips t
     JOIN group_members gm ON gm.group_id = t.group_id AND gm.user_id = $2 AND gm.removed_at IS NULL
     WHERE t.id = $1
       AND NOT EXISTS (
         SELECT 1 FROM trip_removals tr WHERE tr.trip_id = $1 AND tr.user_id = $2
       )
     UNION
     SELECT t.group_id as "groupId", 'follower'::text as "access"
     FROM trips t
     JOIN trip_followers tf ON tf.trip_id = t.id AND tf.follower_user_id = $2
     WHERE t.id = $1
     LIMIT 1`,
    [tripId, userId]
  );
  return rows[0] ?? null;
};

// Phase 2 of docs/trip-blog-social-implementation-plan.md — a narrower, purpose-built check than
// ensureUserCanReadTrip's combined member/follower resolution above: "is this specifically a
// follower of this trip" (not a member), used by blogEngagementService.resolveEngagementTarget to
// distinguish follower-authored engagement from traveler-authored, and by the follower-only nudge
// paths in later phases. A plain join, not the NOT EXISTS pattern ensureUserInTrip above uses —
// followers have no equivalent "removal" record to exclude.
export const ensureUserFollowsTrip = async (tripId: string, userId: string): Promise<boolean> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT 1 FROM trip_followers WHERE trip_id = $1 AND follower_user_id = $2 LIMIT 1`,
    [tripId, userId]
  );
  return rows.length > 0;
};

// Phase 4 of docs/trip-blog-social-implementation-plan.md — moderation (hide/unhide a comment) is
// a trip-owner-or-admin action, not a membership-based one (architecture §4: "Admin access is
// deliberately narrower than trip-owner access... The moderation endpoint... cannot be used to
// react, comment, set covers or publish"). Ownership is the group's owner_id, not group
// membership — a group can have several members but exactly one owner.
export const ensureUserOwnsTrip = async (tripId: string, userId: string): Promise<boolean> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT 1 FROM trips t JOIN groups g ON g.id = t.group_id WHERE t.id = $1 AND g.owner_id = $2 LIMIT 1`,
    [tripId, userId]
  );
  return rows.length > 0;
};

export const writeActivity = async (
  tripId: string,
  actorUserId: string | null,
  type: TripActivityType,
  title: string,
  summary: string,
  metadata: Record<string, any> = {}
): Promise<TripActivity> => {
  if (!TRIP_ACTIVITY_TYPES.includes(type)) {
    throw new Error(`Unsupported activity type: ${type}`);
  }
  const p = getPool();
  const { rows } = await p.query<TripActivity>(
    `INSERT INTO trip_activity (id, trip_id, actor_user_id, type, title, summary, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     RETURNING id,
               trip_id as "tripId",
               actor_user_id as "actorUserId",
               type,
               title,
               summary,
               metadata,
               created_at as "createdAt"`,
    [randomUUID(), tripId, actorUserId, type, title.trim(), summary.trim(), JSON.stringify(metadata ?? {})]
  );
  return rows[0];
};

export const listTripActivity = async (
  tripId: string,
  options?: { limit?: number; cursor?: { createdAt: string; id: string } | null }
): Promise<{ events: TripActivity[]; nextCursor: string | null }> => {
  const p = getPool();
  const limit = Math.min(Math.max(Number(options?.limit ?? 20), 1), 100);
  const cursorCreatedAt = options?.cursor?.createdAt ?? null;
  const cursorId = options?.cursor?.id ?? null;
  const { rows } = await p.query<TripActivity>(
    `SELECT id,
            trip_id as "tripId",
            actor_user_id as "actorUserId",
            type,
            title,
            summary,
            metadata,
            created_at as "createdAt"
     FROM trip_activity
     WHERE trip_id = $1
       AND (
         $2::timestamp IS NULL
         OR created_at < $2::timestamp
         OR (created_at = $2::timestamp AND id < $3)
       )
     ORDER BY created_at DESC, id DESC
     LIMIT $4`,
    [tripId, cursorCreatedAt, cursorId, limit + 1]
  );

  const hasNext = rows.length > limit;
  const events = hasNext ? rows.slice(0, limit) : rows;
  const last = events[events.length - 1];
  const nextCursor = hasNext && last ? `${new Date(last.createdAt).toISOString()}::${last.id}` : null;
  return { events, nextCursor };
};

export const listTripComments = async (tripId: string): Promise<TripComment[]> => {
  const p = getPool();
  const { rows } = await p.query<TripComment>(
    `SELECT c.id,
            c.trip_id as "tripId",
            c.actor_user_id as "actorUserId",
            c.body,
            c.created_at as "createdAt",
            CASE
              WHEN COALESCE(wu.first_name, '') <> '' OR COALESCE(wu.last_name, '') <> ''
                THEN CONCAT(COALESCE(wu.first_name, ''), CASE WHEN COALESCE(wu.last_name, '') <> '' THEN CONCAT(' ', wu.last_name) ELSE '' END)
              ELSE u.email
            END as "authorName",
            u.email as "authorEmail"
     FROM trip_comments c
     JOIN users u ON u.id = c.actor_user_id
     LEFT JOIN web_users wu ON wu.id = c.actor_user_id
     WHERE c.trip_id = $1
     ORDER BY c.created_at ASC, c.id ASC`,
    [tripId]
  );
  return rows;
};

export const addTripComment = async (
  tripId: string,
  actorUserId: string,
  body: string
): Promise<TripComment> => {
  const p = getPool();
  const text = String(body ?? '').trim();
  if (!text) throw new Error('Comment body is required');
  const { rows } = await p.query<TripComment>(
    `INSERT INTO trip_comments (id, trip_id, actor_user_id, body)
     VALUES ($1, $2, $3, $4)
     RETURNING id,
               trip_id as "tripId",
               actor_user_id as "actorUserId",
               body,
               created_at as "createdAt"`,
    [randomUUID(), tripId, actorUserId, text]
  );
  const created = rows[0];
  const withAuthor = await listTripComments(tripId);
  return withAuthor.find((comment) => comment.id === created.id) ?? created;
};

export const getTripFollowCode = async (
  userId: string,
  tripId: string
): Promise<{ id: string; tripId: string; code: string; status: string; createdAt: string }> => {
  const p = getPool();
  const owner = await p.query(
    `SELECT 1
     FROM trips t
     JOIN groups g ON g.id = t.group_id
     WHERE t.id = $1 AND g.owner_id = $2
     LIMIT 1`,
    [tripId, userId]
  );
  if (!owner.rowCount) throw new Error('Not authorized to manage follow codes');

  const existing = await p.query<{ id: string; tripId: string; code: string; status: string; createdAt: string }>(
    `SELECT id,
            trip_id as "tripId",
            code,
            status,
            created_at as "createdAt"
     FROM follow_codes
     WHERE trip_id = $1
       AND status = 'active'
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > NOW()::timestamp)
     ORDER BY created_at DESC
     LIMIT 1`,
    [tripId]
  );
  if (existing.rowCount) return existing.rows[0];

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateFollowCode();
    const id = randomUUID();
    try {
      const { rows } = await p.query<{ id: string; tripId: string; code: string; status: string; createdAt: string }>(
        `INSERT INTO follow_codes (id, trip_id, code, status, created_by)
         VALUES ($1, $2, $3, 'active', $4)
         RETURNING id,
                   trip_id as "tripId",
                   code,
                   status,
                   created_at as "createdAt"`,
        [id, tripId, code, userId]
      );
      return rows[0];
    } catch (err: any) {
      if (String(err?.code) !== '23505') throw err;
    }
  }

  throw new Error('Unable to create follow code. Try again.');
};

export const followTripByCode = async (
  userId: string,
  inviteCode: string
): Promise<{ trip: { id: string; name: string; destination?: string | null }; inviterName: string | null; alreadyFollowing: boolean }> => {
  const p = getPool();
  const code = String(inviteCode ?? '').trim().toUpperCase();
  if (!code) throw new Error('inviteCode is required');

  const codeRow = await p.query<{
    id: string;
    tripId: string;
    maxUses: number | null;
    usesCount: number;
  }>(
    `SELECT id,
            trip_id as "tripId",
            max_uses as "maxUses",
            uses_count as "usesCount"
     FROM follow_codes
     WHERE code = $1
       AND status = 'active'
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > NOW()::timestamp)
     LIMIT 1`,
    [code]
  );
  if (!codeRow.rowCount) throw new Error('Invalid or expired follow code');

  const followCode = codeRow.rows[0];

  // Block members from following their own trip — they already have full access.
  const { rowCount: memberCheck } = await p.query(
    `SELECT 1
     FROM trips t
     JOIN group_members gm ON gm.group_id = t.group_id AND gm.user_id = $2 AND gm.removed_at IS NULL
     WHERE t.id = $1
     LIMIT 1`,
    [followCode.tripId, userId]
  );
  if (memberCheck) throw new Error('You are already a member of this trip and cannot follow it.');

  const inserted = await p.query(
    `INSERT INTO trip_followers (id, trip_id, follower_user_id, follow_code_id, role)
     VALUES ($1, $2, $3, $4, 'follower')
     ON CONFLICT (trip_id, follower_user_id) DO NOTHING`,
    [randomUUID(), followCode.tripId, userId, followCode.id]
  );
  const alreadyFollowing = !inserted.rowCount;

  if (!alreadyFollowing) {
    await p.query(
      `UPDATE follow_codes
       SET uses_count = uses_count + 1
       WHERE id = $1
         AND (max_uses IS NULL OR uses_count < max_uses)`,
      [followCode.id]
    );
  }

  const tripRow = await p.query<{ id: string; name: string; destination: string | null; inviterName: string | null }>(
    `SELECT t.id,
            t.name,
            t.destination,
            CASE
              WHEN COALESCE(wu.first_name, '') <> '' OR COALESCE(wu.last_name, '') <> ''
                THEN CONCAT(COALESCE(wu.first_name, ''), CASE WHEN COALESCE(wu.last_name, '') <> '' THEN CONCAT(' ', wu.last_name) ELSE '' END)
              ELSE u.email
            END as "inviterName"
     FROM trips t
     JOIN groups g ON g.id = t.group_id
     JOIN users u ON u.id = g.owner_id
     LEFT JOIN web_users wu ON wu.id = g.owner_id
     WHERE t.id = $1
     LIMIT 1`,
    [followCode.tripId]
  );
  if (!tripRow.rowCount) throw new Error('Trip not found');

  if (!alreadyFollowing) {
    await writeActivity(
      followCode.tripId,
      userId,
      'FOLLOW_ADDED',
      'New follower',
      'A user started following this trip.',
      { inviteCode: code, followerUserId: userId }
    );
  }

  return {
    trip: {
      id: tripRow.rows[0].id,
      name: tripRow.rows[0].name,
      destination: tripRow.rows[0].destination,
    },
    inviterName: tripRow.rows[0].inviterName,
    alreadyFollowing,
  };
};

export const listFollowedTrips = async (
  userId: string
): Promise<Array<{ tripId: string; tripName: string; destination?: string | null; inviterName?: string | null }>> => {
  const p = getPool();
  // Uses LEFT JOIN + IS NULL rather than `NOT EXISTS (...)` — pg-mem (the
  // in-memory adapter used in tests) fails to resolve the outer alias in a
  // correlated NOT EXISTS subquery here with "column ... does not exist".
  const { rows } = await p.query(
    `SELECT t.id as "tripId",
            t.name as "tripName",
            t.destination,
            CASE
              WHEN COALESCE(wu.first_name, '') <> '' OR COALESCE(wu.last_name, '') <> ''
                THEN CONCAT(COALESCE(wu.first_name, ''), CASE WHEN COALESCE(wu.last_name, '') <> '' THEN CONCAT(' ', wu.last_name) ELSE '' END)
              ELSE u.email
            END as "inviterName"
     FROM trip_followers tf
     JOIN trips t ON t.id = tf.trip_id
     JOIN groups g ON g.id = t.group_id
     JOIN users u ON u.id = g.owner_id
     LEFT JOIN web_users wu ON wu.id = g.owner_id
     LEFT JOIN group_members gm ON gm.group_id = t.group_id AND gm.user_id = $1 AND gm.removed_at IS NULL
     WHERE tf.follower_user_id = $1
       AND gm.user_id IS NULL
     ORDER BY tf.created_at DESC`,
    [userId]
  );
  return rows as Array<{ tripId: string; tripName: string; destination?: string | null; inviterName?: string | null }>;
};

export const unfollowTrip = async (userId: string, tripId: string): Promise<void> => {
  const p = getPool();
  const removed = await p.query(`DELETE FROM trip_followers WHERE trip_id = $1 AND follower_user_id = $2`, [tripId, userId]);
  if (removed.rowCount) {
    await writeActivity(
      tripId,
      userId,
      'FOLLOW_REMOVED',
      'Follower left',
      'A user unfollowed this trip.',
      { followerUserId: userId }
    );
  }
};

const getTripOwnerContext = async (
  client: Pool | PoolClient,
  tripId: string,
  userId: string
): Promise<{ tripId: string; groupId: string } | null> => {
  const { rows } = await client.query<{ tripId: string; groupId: string }>(
    `SELECT t.id as "tripId", t.group_id as "groupId"
     FROM trips t
     JOIN groups g ON g.id = t.group_id
     WHERE t.id = $1 AND g.owner_id = $2
     LIMIT 1`,
    [tripId, userId]
  );
  return rows[0] ?? null;
};

export const listTripShareInvites = async (
  userId: string,
  tripId: string
): Promise<
  Array<{
    id: string;
    tripId: string;
    inviteeEmail: string;
    inviteeUserId: string | null;
    role: 'member' | 'follower';
    status: 'pending' | 'accepted' | 'revoked' | 'expired';
    expiresAt: string | null;
    acceptedAt: string | null;
    createdAt: string;
    updatedAt: string;
  }>
> => {
  const p = getPool();
  const context = await getTripOwnerContext(p, tripId, userId);
  if (!context) throw new Error('Not authorized to manage trip sharing');
  const { rows } = await p.query<{
    id: string;
    tripId: string;
    inviteeEmail: string;
    inviteeUserId: string | null;
    role: 'member' | 'follower';
    status: 'pending' | 'accepted' | 'revoked' | 'expired';
    expiresAt: string | null;
    acceptedAt: string | null;
    createdAt: string;
    updatedAt: string;
  }>(
    `SELECT id,
            trip_id as "tripId",
            invitee_email as "inviteeEmail",
            invitee_user_id as "inviteeUserId",
            role,
            status,
            expires_at as "expiresAt",
            accepted_at as "acceptedAt",
            created_at as "createdAt",
            updated_at as "updatedAt"
     FROM trip_share_invites
     WHERE trip_id = $1
     ORDER BY created_at DESC`,
    [tripId]
  );
  return rows;
};

export const listChatMentionableUsers = async (tripId: string, userId: string): Promise<import('./types').ChatMentionableUser[]> => {
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view trip chat participants');
  const { rows } = await getPool().query<{ userId: string; role: 'traveler' | 'follower' }>(
    `SELECT user_id as "userId", 'traveler'::text as role FROM group_members
     WHERE group_id = $1 AND removed_at IS NULL AND user_id IS NOT NULL
     UNION SELECT follower_user_id as "userId", 'follower'::text as role FROM trip_followers WHERE trip_id = $2
     ORDER BY role DESC`,
    [access.groupId, tripId]
  );
  const users = new Map<string, import('./types').ChatMentionableUser>();
  for (const row of rows) {
    if (users.has(row.userId) || !(await ensureUserCanReadTrip(tripId, row.userId))) continue;
    const profile = await getUserById(row.userId);
    const web = await getWebUserProfile(row.userId);
    const displayName = [web?.firstName, web?.lastName].filter(Boolean).join(' ').trim() || profile?.email?.split('@')[0] || 'Traveler';
    users.set(row.userId, { ...row, displayName });
  }
  return [...users.values()];
};

export const listTripFollowers = async (userId: string, tripId: string) => {
  const p = getPool();
  const context = await getTripOwnerContext(p, tripId, userId);
  if (!context) throw new Error('Not authorized to manage trip sharing');
  const { rows } = await p.query(
    `SELECT tf.follower_user_id as "userId",
            COALESCE(wu.first_name, '') as "firstName",
            COALESCE(wu.last_name, '') as "lastName",
            u.email,
            tf.created_at as "createdAt"
     FROM trip_followers tf
     JOIN users u ON u.id = tf.follower_user_id
     LEFT JOIN web_users wu ON wu.id = tf.follower_user_id
     WHERE tf.trip_id = $1
     ORDER BY tf.created_at DESC`,
    [tripId]
  );
  return rows;
};

export const removeTripFollower = async (userId: string, tripId: string, followerUserId: string): Promise<void> => {
  const p = getPool();
  const context = await getTripOwnerContext(p, tripId, userId);
  if (!context) throw new Error('Not authorized to manage trip sharing');
  const removed = await p.query(
    `DELETE FROM trip_followers WHERE trip_id = $1 AND follower_user_id = $2`,
    [tripId, followerUserId]
  );
  if (!removed.rowCount) throw new Error('Follower not found');
  await writeActivity(tripId, userId, 'FOLLOW_REMOVED', 'Follower removed', 'A trip owner removed a follower.', { followerUserId });
};

// ---- User safety: blocks, reports and posting suspension (docs/social-feed-and-stories-plan.md, step 1).

export const createUserBlock = async (blockerUserId: string, blockedUserId: string): Promise<boolean> => {
  const p = getPool();
  const existing = await p.query('SELECT 1 FROM user_blocks WHERE blocker_user_id = $1 AND blocked_user_id = $2', [blockerUserId, blockedUserId]);
  if (existing.rows.length) return false;
  try {
    await p.query('INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)', [blockerUserId, blockedUserId]);
    return true;
  } catch (err: any) {
    if (err?.code === '23505' || /duplicate|unique/i.test(String(err?.message ?? ''))) return false;
    throw err;
  }
};

export const deleteUserBlock = async (blockerUserId: string, blockedUserId: string): Promise<boolean> => {
  const removed = await getPool().query('DELETE FROM user_blocks WHERE blocker_user_id = $1 AND blocked_user_id = $2', [blockerUserId, blockedUserId]);
  return Boolean(removed.rowCount);
};

export const listUserBlocksBy = async (blockerUserId: string): Promise<UserBlock[]> => {
  const { rows } = await getPool().query<{ blocker_user_id: string; blocked_user_id: string; created_at: Date | string }>(
    'SELECT blocker_user_id, blocked_user_id, created_at FROM user_blocks WHERE blocker_user_id = $1 ORDER BY created_at DESC',
    [blockerUserId]
  );
  return rows.map((row) => ({ blockerUserId: String(row.blocker_user_id), blockedUserId: String(row.blocked_user_id), createdAt: new Date(row.created_at).toISOString() }));
};

/** Both directions: people this user blocked, and people who blocked this user. */
export const listBlockRelations = async (userId: string): Promise<{ blocked: string[]; blockedBy: string[] }> => {
  const p = getPool();
  const [blocked, blockedBy] = await Promise.all([
    p.query<{ id: string }>('SELECT blocked_user_id AS id FROM user_blocks WHERE blocker_user_id = $1', [userId]),
    p.query<{ id: string }>('SELECT blocker_user_id AS id FROM user_blocks WHERE blocked_user_id = $1', [userId]),
  ]);
  return { blocked: blocked.rows.map((row) => String(row.id)), blockedBy: blockedBy.rows.map((row) => String(row.id)) };
};

/**
 * Removes `followerUserId` from every trip owned by `ownerUserId`. Used when one of them blocks the
 * other. `actorUserId` is whoever blocked, so the trip activity says who acted.
 */
export const removeTripFollowsForBlock = async (ownerUserId: string, followerUserId: string, actorUserId: string): Promise<string[]> => {
  const p = getPool();
  const { rows } = await p.query<{ trip_id: string }>(
    `SELECT tf.trip_id FROM trip_followers tf
     JOIN trips t ON t.id = tf.trip_id
     JOIN groups g ON g.id = t.group_id
     WHERE tf.follower_user_id = $1 AND g.owner_id = $2`,
    [followerUserId, ownerUserId]
  );
  const tripIds = Array.from(new Set(rows.map((row) => String(row.trip_id))));
  for (const tripId of tripIds) {
    await p.query('DELETE FROM trip_followers WHERE trip_id = $1 AND follower_user_id = $2', [tripId, followerUserId]);
    if (actorUserId === followerUserId) {
      await writeActivity(tripId, actorUserId, 'FOLLOW_REMOVED', 'Follower left', 'A user unfollowed this trip.', { followerUserId });
    } else {
      await writeActivity(tripId, actorUserId, 'FOLLOW_REMOVED', 'Follower removed', 'A trip owner removed a follower.', { followerUserId });
    }
  }
  return tripIds;
};

type ContentReportRow = {
  id: string; target_kind: string; target_id: string; trip_id: string | null; target_user_id: string | null;
  reporter_user_id: string; reason: string; detail: string | null; state: string; created_at: Date | string;
  resolved_at: Date | string | null; resolved_by_user_id: string | null; resolution: string | null;
};

const mapContentReportRow = (row: ContentReportRow): ContentReport => ({
  id: String(row.id),
  targetKind: row.target_kind as ContentReportTargetKind,
  targetId: String(row.target_id),
  tripId: row.trip_id == null ? null : String(row.trip_id),
  targetUserId: row.target_user_id == null ? null : String(row.target_user_id),
  reporterUserId: String(row.reporter_user_id),
  reason: row.reason as ContentReport['reason'],
  detail: row.detail ?? null,
  state: row.state as ContentReportState,
  createdAt: new Date(row.created_at).toISOString(),
  resolvedAt: toIsoOrNull(row.resolved_at),
  resolvedByUserId: row.resolved_by_user_id ?? null,
  resolution: row.resolution ?? null,
});

export type NewContentReport = Pick<ContentReport, 'targetKind' | 'targetId' | 'tripId' | 'targetUserId' | 'reporterUserId' | 'reason' | 'detail'>;

/** Returns false when this person already reported this target. */
export const createContentReport = async (report: NewContentReport): Promise<boolean> => {
  const p = getPool();
  const targetKey = `${report.targetKind}:${report.targetId}`;
  const id = `${targetKey}:${report.reporterUserId}`;
  const existing = await p.query('SELECT 1 FROM content_reports WHERE id = $1', [id]);
  if (existing.rows.length) return false;
  try {
    await p.query(
      `INSERT INTO content_reports (id, target_kind, target_id, target_key, trip_id, target_user_id, reporter_user_id, reason, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, report.targetKind, report.targetId, targetKey, report.tripId, report.targetUserId, report.reporterUserId, report.reason, report.detail]
    );
    return true;
  } catch (err: any) {
    if (err?.code === '23505' || /duplicate|unique/i.test(String(err?.message ?? ''))) return false;
    throw err;
  }
};

export const listContentReports = async (options: { state: ContentReportState; limit: number }): Promise<ContentReport[]> => {
  const { rows } = await getPool().query<ContentReportRow>(
    'SELECT * FROM content_reports WHERE state = $1 ORDER BY created_at DESC LIMIT $2',
    [options.state, options.limit]
  );
  return rows.map(mapContentReportRow);
};

export const listContentReportsForTarget = async (targetKind: ContentReportTargetKind, targetId: string): Promise<ContentReport[]> => {
  const { rows } = await getPool().query<ContentReportRow>(
    'SELECT * FROM content_reports WHERE target_key = $1 ORDER BY created_at DESC',
    [`${targetKind}:${targetId}`]
  );
  return rows.map(mapContentReportRow);
};

/** Closes every open report on one target. Returns how many were closed. */
export const resolveContentReports = async (
  targetKind: ContentReportTargetKind,
  targetId: string,
  update: { state: Exclude<ContentReportState, 'open'>; resolvedByUserId: string; resolution: string }
): Promise<number> => {
  const result = await getPool().query(
    `UPDATE content_reports SET state = $2, resolved_at = NOW(), resolved_by_user_id = $3, resolution = $4
     WHERE target_key = $1 AND state = 'open'`,
    [`${targetKind}:${targetId}`, update.state, update.resolvedByUserId, update.resolution]
  );
  return result.rowCount ?? 0;
};

/** Copies open reports from the older comment-only table, so the admin queue sees them. Safe to repeat. */
export const importLegacyCommentReports = async (): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ comment_id: string; reporter_user_id: string; reason: string; detail: string | null; trip_id: string; author_user_id: string | null }>(
    `SELECT r.comment_id, r.reporter_user_id, r.reason, r.detail, c.trip_id, c.author_user_id
     FROM blog_comment_reports r JOIN blog_comments c ON c.id = r.comment_id
     WHERE r.state = 'open'`
  );
  let imported = 0;
  for (const row of rows) {
    const created = await createContentReport({
      targetKind: 'comment', targetId: String(row.comment_id), tripId: String(row.trip_id),
      targetUserId: row.author_user_id == null ? null : String(row.author_user_id),
      reporterUserId: String(row.reporter_user_id), reason: row.reason as ContentReport['reason'], detail: row.detail ?? null,
    });
    if (created) imported += 1;
  }
  return imported;
};

export const setUserPostingSuspended = async (userId: string, suspended: boolean): Promise<boolean> => {
  const result = await getPool().query(
    `UPDATE users SET posting_suspended_at = ${suspended ? 'COALESCE(posting_suspended_at, NOW())' : 'NULL'} WHERE id = $1`,
    [userId]
  );
  return Boolean(result.rowCount);
};

export const getUserPostingSuspendedAt = async (userId: string): Promise<string | null> => {
  const { rows } = await getPool().query<{ posting_suspended_at: Date | string | null }>(
    'SELECT posting_suspended_at FROM users WHERE id = $1',
    [userId]
  );
  return toIsoOrNull(rows[0]?.posting_suspended_at ?? null);
};

// ---- Blog follows (docs/social-feed-and-stories-plan.md, step 3). Separate from trip_followers.

export const createBlogFollow = async (followerUserId: string, followedUserId: string): Promise<boolean> => {
  const p = getPool();
  const existing = await p.query('SELECT 1 FROM blog_follows WHERE follower_user_id = $1 AND followed_user_id = $2', [followerUserId, followedUserId]);
  if (existing.rows.length) return false;
  try {
    await p.query('INSERT INTO blog_follows (follower_user_id, followed_user_id) VALUES ($1, $2)', [followerUserId, followedUserId]);
    return true;
  } catch (err: any) {
    if (err?.code === '23505' || /duplicate|unique/i.test(String(err?.message ?? ''))) return false;
    throw err;
  }
};

export const deleteBlogFollow = async (followerUserId: string, followedUserId: string): Promise<boolean> => {
  const removed = await getPool().query('DELETE FROM blog_follows WHERE follower_user_id = $1 AND followed_user_id = $2', [followerUserId, followedUserId]);
  return Boolean(removed.rowCount);
};

export const isBlogFollowing = async (followerUserId: string, followedUserId: string): Promise<boolean> => {
  const { rows } = await getPool().query('SELECT 1 FROM blog_follows WHERE follower_user_id = $1 AND followed_user_id = $2', [followerUserId, followedUserId]);
  return rows.length > 0;
};

export const countBlogFollowing = async (followerUserId: string): Promise<number> => {
  const { rows } = await getPool().query<{ count: string | number }>('SELECT COUNT(*) AS count FROM blog_follows WHERE follower_user_id = $1', [followerUserId]);
  return Number(rows[0]?.count ?? 0);
};

const blogFollowRow = (row: { follower_user_id: string; followed_user_id: string; created_at: Date | string; post_alerts?: boolean }): BlogFollow => ({
  followerUserId: String(row.follower_user_id), followedUserId: String(row.followed_user_id), createdAt: new Date(row.created_at).toISOString(), postAlerts: row.post_alerts === true,
});

export const getBlogFollow = async (followerUserId: string, followedUserId: string): Promise<BlogFollow | null> => {
  const { rows } = await getPool().query<any>(
    'SELECT follower_user_id, followed_user_id, created_at, post_alerts FROM blog_follows WHERE follower_user_id = $1 AND followed_user_id = $2', [followerUserId, followedUserId]);
  return rows[0] ? blogFollowRow(rows[0]) : null;
};

/** False when the person is not followed. */
export const setBlogFollowPostAlerts = async (followerUserId: string, followedUserId: string, postAlerts: boolean): Promise<boolean> => {
  const updated = await getPool().query('UPDATE blog_follows SET post_alerts = $3 WHERE follower_user_id = $1 AND followed_user_id = $2', [followerUserId, followedUserId, postAlerts]);
  return Boolean(updated.rowCount);
};

/** Followers who want alerts about this person, a page at a time. */
export const listPostAlertFollowerIds = async (followedUserId: string, afterFollowerId: string, limit: number): Promise<string[]> => {
  const { rows } = await getPool().query<{ follower_user_id: string }>(
    `SELECT follower_user_id FROM blog_follows WHERE followed_user_id = $1 AND post_alerts = TRUE${afterFollowerId ? ' AND follower_user_id > $3' : ''}
     ORDER BY follower_user_id LIMIT $2`, afterFollowerId ? [followedUserId, limit, afterFollowerId] : [followedUserId, limit]);
  return rows.map((row) => String(row.follower_user_id));
};

/** People this user blog-follows, newest first. */
export const listBlogFollowing = async (followerUserId: string, limit: number): Promise<BlogFollow[]> => {
  const { rows } = await getPool().query<any>(
    'SELECT follower_user_id, followed_user_id, created_at, post_alerts FROM blog_follows WHERE follower_user_id = $1 ORDER BY created_at DESC LIMIT $2',
    [followerUserId, Math.max(1, Math.floor(limit))]
  );
  return rows.map(blogFollowRow);
};

/** People who blog-follow this user, newest first. */
export const listBlogFollowers = async (followedUserId: string, limit: number): Promise<BlogFollow[]> => {
  const { rows } = await getPool().query<any>(
    'SELECT follower_user_id, followed_user_id, created_at FROM blog_follows WHERE followed_user_id = $1 ORDER BY created_at DESC LIMIT $2',
    [followedUserId, Math.max(1, Math.floor(limit))]
  );
  return rows.map(blogFollowRow);
};

// ---- Audience lists (docs/social-feed-and-stories-plan.md, step 4). Every write takes the owner's
// id, so nobody can change or learn about someone else's list.

const loadAudienceLists = async (ownerUserId: string): Promise<AudienceList[]> => {
  const p = getPool();
  const { rows } = await p.query<{ id: string; name: string; created_at: Date | string }>(
    'SELECT id, name, created_at FROM audience_lists WHERE owner_user_id = $1 ORDER BY created_at ASC', [ownerUserId]);
  if (!rows.length) return [];
  const members = await p.query<{ list_id: string; member_user_id: string }>(
    'SELECT m.list_id, m.member_user_id FROM audience_list_members m JOIN audience_lists l ON l.id = m.list_id WHERE l.owner_user_id = $1 ORDER BY m.created_at ASC', [ownerUserId]);
  return rows.map((row) => ({
    id: String(row.id), ownerUserId, name: String(row.name),
    memberUserIds: members.rows.filter((member) => String(member.list_id) === String(row.id)).map((member) => String(member.member_user_id)),
    createdAt: toIsoOrNull(row.created_at) ?? '',
  }));
};

export const listAudienceLists = async (ownerUserId: string): Promise<AudienceList[]> => loadAudienceLists(ownerUserId);

export const createAudienceList = async (ownerUserId: string, name: string, maxLists: number): Promise<AudienceList | 'limit' | 'duplicate'> => {
  const existing = await loadAudienceLists(ownerUserId);
  if (existing.some((list) => list.name.toLowerCase() === name.toLowerCase())) return 'duplicate';
  if (existing.length >= maxLists) return 'limit';
  const id = randomUUID();
  await getPool().query('INSERT INTO audience_lists (id, owner_user_id, name) VALUES ($1, $2, $3)', [id, ownerUserId, name]);
  return (await loadAudienceLists(ownerUserId)).find((list) => list.id === id)!;
};

export const renameAudienceList = async (ownerUserId: string, listId: string, name: string): Promise<'ok' | 'missing' | 'duplicate'> => {
  const existing = await loadAudienceLists(ownerUserId);
  if (!existing.some((list) => list.id === listId)) return 'missing';
  if (existing.some((list) => list.id !== listId && list.name.toLowerCase() === name.toLowerCase())) return 'duplicate';
  await getPool().query('UPDATE audience_lists SET name = $3 WHERE id = $1 AND owner_user_id = $2', [listId, ownerUserId, name]);
  return 'ok';
};

export const addAudienceListMember = async (ownerUserId: string, listId: string, memberUserId: string, maxMembers: number): Promise<'ok' | 'missing' | 'limit'> => {
  const list = (await loadAudienceLists(ownerUserId)).find((candidate) => candidate.id === listId);
  if (!list) return 'missing';
  if (list.memberUserIds.includes(memberUserId)) return 'ok';
  if (list.memberUserIds.length >= maxMembers) return 'limit';
  try {
    await getPool().query('INSERT INTO audience_list_members (list_id, member_user_id) VALUES ($1, $2)', [listId, memberUserId]);
  } catch (err: any) {
    if (!(err?.code === '23505' || /duplicate|unique/i.test(String(err?.message ?? '')))) throw err;
  }
  return 'ok';
};

export const removeAudienceListMember = async (ownerUserId: string, listId: string, memberUserId: string): Promise<'ok' | 'missing'> => {
  const list = (await loadAudienceLists(ownerUserId)).find((candidate) => candidate.id === listId);
  if (!list) return 'missing';
  await getPool().query('DELETE FROM audience_list_members WHERE list_id = $1 AND member_user_id = $2', [listId, memberUserId]);
  return 'ok';
};

/** Takes one person off all of another person's lists (blocking does this both ways). */
export const removeFromAudienceLists = async (ownerUserId: string, memberUserId: string): Promise<void> => {
  await getPool().query(
    'DELETE FROM audience_list_members WHERE member_user_id = $2 AND list_id IN (SELECT id FROM audience_lists WHERE owner_user_id = $1)',
    [ownerUserId, memberUserId]
  );
};

/** The lists a person is on, with each list's owner. Used only to decide what they may see. */
export const listAudienceMemberships = async (memberUserId: string): Promise<Array<{ listId: string; ownerUserId: string }>> => {
  const { rows } = await getPool().query<{ id: string; owner_user_id: string }>(
    'SELECT l.id, l.owner_user_id FROM audience_list_members m JOIN audience_lists l ON l.id = m.list_id WHERE m.member_user_id = $1', [memberUserId]);
  return rows.map((row) => ({ listId: String(row.id), ownerUserId: String(row.owner_user_id) }));
};

/**
 * Deletes a list. Blog items left with no list become travelers-only, never followers, and the
 * number of those is returned so the author can be told. null: no such list.
 */
export const deleteAudienceList = async (ownerUserId: string, listId: string): Promise<{ postsNowTravelersOnly: number } | null> =>
  withBlogTransaction(async (client) => {
    const owned = await client.query('SELECT id FROM audience_lists WHERE id = $1 AND owner_user_id = $2', [listId, ownerUserId]);
    if (!owned.rows.length) return null;
    const items = await client.query<{ id: string; trip_id: string; audience_list_ids: unknown; deleted_at: Date | null }>(
      "SELECT id, trip_id, audience_list_ids, deleted_at FROM blog_items WHERE author_user_id = $1 AND audience = 'lists'", [ownerUserId]);
    const trips = new Set<string>();
    let postsNowTravelersOnly = 0;
    for (const item of items.rows) {
      const ids = Array.isArray(item.audience_list_ids) ? item.audience_list_ids.map(String) : [];
      if (!ids.includes(listId)) continue;
      const rest = ids.filter((id) => id !== listId);
      await client.query('UPDATE blog_items SET audience = $2, audience_list_ids = $3::jsonb, updated_at = NOW() WHERE id = $1',
        [item.id, rest.length ? 'lists' : 'travelers', JSON.stringify(rest)]);
      trips.add(String(item.trip_id));
      if (!rest.length && item.deleted_at == null) postsNowTravelersOnly += 1;
    }
    for (const tripId of trips) await client.query('UPDATE trip_blogs SET content_revision = content_revision + 1, updated_at = NOW() WHERE trip_id = $1', [tripId]);
    await client.query('DELETE FROM audience_list_members WHERE list_id = $1', [listId]);
    await client.query('DELETE FROM audience_lists WHERE id = $1', [listId]);
    return { postsNowTravelersOnly };
  });

export const createTripShareInvite = async (
  inviterId: string,
  tripId: string,
  inviteeEmailRaw: string,
  role: 'member' | 'follower',
  expiresInDays = 14
): Promise<{
  invite: {
    id: string;
    tripId: string;
    inviteeEmail: string;
    inviteeUserId: string | null;
    role: 'member' | 'follower';
    status: 'pending' | 'accepted';
    createdAt: string;
  };
  token?: string;
  autoApplied: boolean;
}> => {
  const p = getPool();
  const email = normalizeEmail(inviteeEmailRaw);
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const context = await getTripOwnerContext(client, tripId, inviterId);
    if (!context) throw new Error('Not authorized to manage trip sharing');

    const duplicate = await client.query<{
      id: string;
      tripId: string;
      inviteeEmail: string;
      inviteeUserId: string | null;
      role: 'member' | 'follower';
      status: 'pending' | 'accepted';
      createdAt: string;
    }>(
      `SELECT id,
              trip_id as "tripId",
              invitee_email as "inviteeEmail",
              invitee_user_id as "inviteeUserId",
              role,
              status,
              created_at as "createdAt"
       FROM trip_share_invites
       WHERE trip_id = $1
         AND LOWER(invitee_email) = LOWER($2)
         AND role = $3
         AND status = 'pending'
         AND revoked_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [tripId, email, role]
    );
    if (duplicate.rowCount) {
      await client.query('COMMIT');
      return { invite: duplicate.rows[0], autoApplied: false };
    }

    const userRow = await client.query<{ id: string }>(`SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`, [email]);
    const userId = userRow.rows[0]?.id ?? null;
    const token = generateTripShareToken();
    const tokenHash = hashToken(token);
    const status: 'pending' = 'pending';
    const expiresAt = new Date(Date.now() + Math.max(1, expiresInDays) * 24 * 60 * 60 * 1000);

    const { rows } = await client.query<{
      id: string;
      tripId: string;
      inviteeEmail: string;
      inviteeUserId: string | null;
      role: 'member' | 'follower';
      status: 'pending' | 'accepted';
      createdAt: string;
    }>(
      `INSERT INTO trip_share_invites
       (id, trip_id, group_id, inviter_id, invitee_user_id, invitee_email, role, status, token_hash, expires_at, accepted_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, NOW())
       RETURNING id,
                 trip_id as "tripId",
                 invitee_email as "inviteeEmail",
                 invitee_user_id as "inviteeUserId",
                 role,
                 status,
                 created_at as "createdAt"`,
      [randomUUID(), tripId, context.groupId, inviterId, userId, email, role, status, tokenHash, expiresAt]
    );

    await client.query('COMMIT');
    return { invite: rows[0], token, autoApplied: false };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const acceptTripShareInvite = async (
  userId: string,
  emailRaw: string,
  token: string
): Promise<{ tripId: string; role: 'member' | 'follower' }> => {
  const p = getPool();
  const email = normalizeEmail(emailRaw);
  const tokenHash = hashToken(token);
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const inviteRows = await client.query<{
      id: string;
      tripId: string;
      groupId: string;
      inviteeEmail: string;
      role: 'member' | 'follower';
      status: 'pending' | 'accepted' | 'revoked' | 'expired';
      expiresAt: string | null;
    }>(
      `SELECT id,
              trip_id as "tripId",
              group_id as "groupId",
              invitee_email as "inviteeEmail",
              role,
              status,
              expires_at as "expiresAt"
       FROM trip_share_invites
       WHERE token_hash = $1
       LIMIT 1`,
      [tokenHash]
    );
    if (!inviteRows.rowCount) throw new Error('Invite not found');
    const invite = inviteRows.rows[0];
    if (invite.status !== 'pending') throw new Error('Invite is no longer pending');
    if (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) {
      await client.query(
        `UPDATE trip_share_invites
         SET status = 'expired', updated_at = NOW()
         WHERE id = $1`,
        [invite.id]
      );
      await client.query('COMMIT');
      throw new Error('Invite has expired');
    }
    if (normalizeEmail(invite.inviteeEmail) !== email) throw new Error('Invite email does not match this account');

    if (invite.role === 'member') {
      await client.query(
        `INSERT INTO group_members (id, group_id, user_id, added_by)
         SELECT $1, $2, $3, inviter_id
         FROM trip_share_invites
         WHERE id = $4
         ON CONFLICT (group_id, user_id) DO UPDATE
         SET removed_at = NULL`,
        [randomUUID(), invite.groupId, userId, invite.id]
      );
      await client.query(`DELETE FROM trip_followers WHERE trip_id = $1 AND follower_user_id = $2`, [invite.tripId, userId]);
    } else {
      const isMember = await client.query(
        `SELECT 1
         FROM group_members
         WHERE group_id = $1 AND user_id = $2 AND removed_at IS NULL
         LIMIT 1`,
        [invite.groupId, userId]
      );
      if (!isMember.rowCount) {
        await client.query(
          `INSERT INTO trip_followers (id, trip_id, follower_user_id, role)
           VALUES ($1, $2, $3, 'follower')
           ON CONFLICT (trip_id, follower_user_id) DO NOTHING`,
          [randomUUID(), invite.tripId, userId]
        );
      }
    }

    await client.query(
      `UPDATE trip_share_invites
       SET status = 'accepted',
           invitee_user_id = $2,
           accepted_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [invite.id, userId]
    );
    if (invite.role === 'member') {
      await mergeUserPackingListIntoTripWithRunner(client, invite.tripId, userId);
    }

    await client.query('COMMIT');
    return { tripId: invite.tripId, role: invite.role };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const listPendingTripShareInvitesForUser = async (
  userId: string,
  emailRaw?: string | null
): Promise<
  Array<{
    id: string;
    tripId: string;
    tripName: string;
    destination?: string | null;
    inviteeEmail: string;
    role: 'member' | 'follower';
    status: 'pending';
    createdAt: string;
    expiresAt: string | null;
    inviterEmail?: string | null;
    inviterFirstName?: string | null;
    inviterLastName?: string | null;
  }>
> => {
  const p = getPool();
  const email = normalizeEmail(emailRaw ?? '');
  const { rows } = await p.query(
    `SELECT tsi.id,
            tsi.trip_id as "tripId",
            t.name as "tripName",
            t.destination,
            tsi.invitee_email as "inviteeEmail",
            tsi.role,
            tsi.status,
            tsi.created_at as "createdAt",
            tsi.expires_at as "expiresAt",
            inviter.email as "inviterEmail",
            wu.first_name as "inviterFirstName",
            wu.last_name as "inviterLastName"
     FROM trip_share_invites tsi
     JOIN trips t ON t.id = tsi.trip_id
     JOIN users inviter ON inviter.id = tsi.inviter_id
     LEFT JOIN web_users wu ON wu.id = tsi.inviter_id
     WHERE tsi.status = 'pending'
       AND tsi.revoked_at IS NULL
       AND (tsi.expires_at IS NULL OR tsi.expires_at > NOW()::timestamp)
       AND (tsi.invitee_user_id = $1 OR ($2 <> '' AND LOWER(tsi.invitee_email) = $2))
     ORDER BY tsi.created_at DESC`,
    [userId, email]
  );
  return rows as Array<{
    id: string;
    tripId: string;
    tripName: string;
    destination?: string | null;
    inviteeEmail: string;
    role: 'member' | 'follower';
    status: 'pending';
    createdAt: string;
    expiresAt: string | null;
    inviterEmail?: string | null;
    inviterFirstName?: string | null;
    inviterLastName?: string | null;
  }>;
};

export const acceptTripShareInviteById = async (
  userId: string,
  emailRaw: string,
  inviteId: string
): Promise<{ tripId: string; role: 'member' | 'follower' }> => {
  const p = getPool();
  const email = normalizeEmail(emailRaw);
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const inviteRows = await client.query<{
      id: string;
      tripId: string;
      groupId: string;
      inviteeEmail: string;
      role: 'member' | 'follower';
      status: 'pending' | 'accepted' | 'revoked' | 'expired';
      expiresAt: string | null;
    }>(
      `SELECT id,
              trip_id as "tripId",
              group_id as "groupId",
              invitee_email as "inviteeEmail",
              role,
              status,
              expires_at as "expiresAt"
       FROM trip_share_invites
       WHERE id = $1
         AND (invitee_user_id = $2 OR LOWER(invitee_email) = LOWER($3))
       LIMIT 1`,
      [inviteId, userId, email]
    );
    if (!inviteRows.rowCount) throw new Error('Invite not found');
    const invite = inviteRows.rows[0];
    if (invite.status !== 'pending') throw new Error('Invite is no longer pending');
    if (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) {
      await client.query(
        `UPDATE trip_share_invites
         SET status = 'expired', updated_at = NOW()
         WHERE id = $1`,
        [invite.id]
      );
      await client.query('COMMIT');
      throw new Error('Invite has expired');
    }
    if (normalizeEmail(invite.inviteeEmail) !== email) throw new Error('Invite email does not match this account');

    if (invite.role === 'member') {
      await client.query(
        `INSERT INTO group_members (id, group_id, user_id, added_by)
         SELECT $1, $2, $3, inviter_id
         FROM trip_share_invites
         WHERE id = $4
         ON CONFLICT (group_id, user_id) DO UPDATE
         SET removed_at = NULL`,
        [randomUUID(), invite.groupId, userId, invite.id]
      );
      await client.query(`DELETE FROM trip_followers WHERE trip_id = $1 AND follower_user_id = $2`, [invite.tripId, userId]);
    } else {
      const isMember = await client.query(
        `SELECT 1
         FROM group_members
         WHERE group_id = $1 AND user_id = $2 AND removed_at IS NULL
         LIMIT 1`,
        [invite.groupId, userId]
      );
      if (!isMember.rowCount) {
        await client.query(
          `INSERT INTO trip_followers (id, trip_id, follower_user_id, role)
           VALUES ($1, $2, $3, 'follower')
           ON CONFLICT (trip_id, follower_user_id) DO NOTHING`,
          [randomUUID(), invite.tripId, userId]
        );
      }
    }

    await client.query(
      `UPDATE trip_share_invites
       SET status = 'accepted',
           invitee_user_id = $2,
           accepted_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [invite.id, userId]
    );
    if (invite.role === 'member') {
      await mergeUserPackingListIntoTripWithRunner(client, invite.tripId, userId);
    }

    await client.query('COMMIT');
    return { tripId: invite.tripId, role: invite.role };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const rejectTripShareInvite = async (userId: string, emailRaw: string, inviteId: string): Promise<void> => {
  const p = getPool();
  const email = normalizeEmail(emailRaw);
  const result = await p.query(
    `UPDATE trip_share_invites
     SET status = 'revoked',
         revoked_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
       AND status = 'pending'
       AND revoked_at IS NULL
       AND (invitee_user_id = $2 OR LOWER(invitee_email) = LOWER($3))`,
    [inviteId, userId, email]
  );
  if (!result.rowCount) {
    throw new Error('Invite not found');
  }
};

export const revokeTripShareInvite = async (userId: string, tripId: string, inviteId: string): Promise<void> => {
  const p = getPool();
  const context = await getTripOwnerContext(p, tripId, userId);
  if (!context) throw new Error('Not authorized to manage trip sharing');
  await p.query(
    `UPDATE trip_share_invites
     SET status = 'revoked', revoked_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND trip_id = $2 AND status = 'pending'`,
    [inviteId, tripId]
  );
};

export const updateTripDetails = async (
  userId: string,
  tripId: string,
  updates: {
    description?: string | null;
    notes?: string | null;
    destination?: string | null;
    locationIds?: string[];
    mustSeeAttractions?: string[];
    startDate?: string | null;
    endDate?: string | null;
    startMonth?: number | null;
    startYear?: number | null;
    durationDays?: number | null;
    dateMode?: 'range' | 'month';
    currency?: string | null;
  }
): Promise<Trip> => {
  const p = getPool();
  const membership = await ensureUserInTrip(tripId, userId);
  if (!membership) throw new Error('Not authorized to update this trip');
  const hasDescription = Object.prototype.hasOwnProperty.call(updates, 'description');
  const hasNotes = Object.prototype.hasOwnProperty.call(updates, 'notes');

  const { rows } = await p.query<Trip>(
    `UPDATE trips
     SET description = CASE WHEN $13::boolean THEN $1::text ELSE description END,
         notes = CASE WHEN $14::boolean THEN $15::text ELSE notes END,
         destination = COALESCE($2, destination),
         location_ids = COALESCE($3::jsonb, location_ids),
         start_date = CASE WHEN $7 = 'range' THEN $4::date WHEN $7 = 'month' THEN NULL ELSE start_date END,
         end_date = CASE WHEN $7 = 'range' THEN $5::date WHEN $7 = 'month' THEN NULL ELSE end_date END,
         start_month = CASE WHEN $7 = 'month' THEN $8::int WHEN $7 = 'range' THEN NULL ELSE start_month END,
         start_year = CASE WHEN $7 = 'month' THEN $9::int WHEN $7 = 'range' THEN NULL ELSE start_year END,
         duration_days = CASE WHEN $7 = 'month' THEN $10::int WHEN $7 = 'range' THEN NULL ELSE duration_days END,
         currency = COALESCE($11, currency),
         must_see_attractions = COALESCE($12::jsonb, must_see_attractions)
     WHERE id = $6
     RETURNING created_by as "createdBy", id,
       group_id as "groupId",
       name,
       description,
       notes,
       destination,
       COALESCE(location_ids, '[]'::jsonb) as "locationIds",
       COALESCE(must_see_attractions, '[]'::jsonb) as "mustSeeAttractions",
       start_date as "startDate",
       end_date as "endDate",
       start_month as "startMonth",
       start_year as "startYear",
       duration_days as "durationDays",
       currency,
       covered_by as "coveredBy",
       created_at as "createdAt"`,
    [
      updates.description ?? null,
      updates.destination ?? null,
      Array.isArray(updates.locationIds) ? JSON.stringify(updates.locationIds) : null,
      updates.startDate ?? null,
      updates.endDate ?? null,
      tripId,
      updates.dateMode ?? null,
      updates.startMonth ?? null,
      updates.startYear ?? null,
      updates.durationDays ?? null,
      updates.currency ?? null,
      Array.isArray(updates.mustSeeAttractions) ? JSON.stringify(updates.mustSeeAttractions) : null,
      hasDescription,
      hasNotes,
      updates.notes ?? null,
    ]
  );
  if (!rows.length) throw new Error('Trip not found');
  return rows[0];
};

export const getTripCovering = async (userId: string, tripId: string): Promise<Record<string, string>> => {
  const p = getPool();
  const membership = await ensureUserCanReadTrip(tripId, userId);
  if (!membership) throw new Error('Not authorized to view this trip');
  const { rows } = await p.query<{ coveredBy: Record<string, string> | null }>(
    `SELECT covered_by as "coveredBy" FROM trips WHERE id = $1`,
    [tripId]
  );
  if (!rows.length) throw new Error('Trip not found');
  return rows[0].coveredBy ?? {};
};

export const updateTripCovering = async (
  userId: string,
  tripId: string,
  coveredBy: Record<string, string>
): Promise<Record<string, string>> => {
  const p = getPool();
  const membership = await ensureUserInTrip(tripId, userId);
  if (!membership) throw new Error('Not authorized to update this trip');
  const { rows } = await p.query<{ coveredBy: Record<string, string> | null }>(
    `UPDATE trips SET covered_by = $1 WHERE id = $2 RETURNING covered_by as "coveredBy"`,
    [coveredBy ?? {}, tripId]
  );
  if (!rows.length) throw new Error('Trip not found');
  return rows[0].coveredBy ?? {};
};

export const getFlightForUser = async (flightId: string, userId: string): Promise<Flight | null> => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';

  if (useInMemory) {
    const { rows } = await p.query<Flight>(
      `SELECT id,
              user_id as "userId",
              trip_id as "tripId",
              status,
              transfer_type as "transferType",
              passenger_name as "passengerName",
              COALESCE(passenger_ids, '[]'::jsonb) as passenger_ids,
              departure_date as "departureDate",
              departure_location as "departureLocation",
              departure_airport_code as "departureAirportCode",
              departure_time as "departureTime",
              arrival_location as "arrivalLocation",
              arrival_airport_code as "arrivalAirportCode",
              layover_location as "layoverLocation",
              layover_location_code as "layoverLocationCode",
              layover_duration as "layoverDuration",
              arrival_date as "arrivalDate",
              arrival_time as "arrivalTime",
              cost,
              carrier,
              flight_number as "flightNumber",
              booking_reference as "bookingReference",
              COALESCE(paid_by, '[]'::jsonb) as paid_by
       FROM flights
       WHERE id = $1 AND user_id = $2
       LIMIT 1`,
      [flightId, userId]
    );
    const row = rows[0] as any;
    if (!row) return null;
    return {
      ...(row as any),
      passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [],
      paidBy: Array.isArray(row.paid_by) ? row.paid_by : [],
      arrivalDate: (row as any).arrivalDate ?? row.arrival_date ?? null,
    };
  }

  const { rows } = await p.query<Flight>(
    `SELECT
       f.id,
       f.user_id as "userId",
       f.trip_id as "tripId",
       f.status,
       f.transfer_type as "transferType",
       f.passenger_name as "passengerName",
       f.departure_date as "departureDate",
       f.departure_location as "departureLocation",
       f.departure_airport_code as "departureAirportCode",
       f.departure_time as "departureTime",
       f.arrival_location as "arrivalLocation",
       f.arrival_airport_code as "arrivalAirportCode",
       f.layover_location as "layoverLocation",
       f.layover_location_code as "layoverLocationCode",
       f.layover_duration as "layoverDuration",
       f.arrival_date as "arrivalDate",
       f.arrival_time as "arrivalTime",
       COALESCE(f.passenger_ids, '[]'::jsonb) as passenger_ids,
       f.cost,
       f.carrier,
       f.flight_number as "flightNumber",
       f.booking_reference as "bookingReference",
       CASE
         WHEN apd.iata_code IS NOT NULL THEN
           COALESCE(NULLIF(apd.city, ''), apd.name, apd.iata_code) || ' (' || apd.iata_code || ')'
         ELSE f.departure_location
       END as "departureAirportLabel",
       CASE
         WHEN apa.iata_code IS NOT NULL THEN
           COALESCE(NULLIF(apa.city, ''), apa.name, apa.iata_code) || ' (' || apa.iata_code || ')'
         ELSE f.arrival_location
       END as "arrivalAirportLabel",
       CASE
         WHEN apl.iata_code IS NOT NULL THEN
           COALESCE(NULLIF(apl.city, ''), apl.name, apl.iata_code) || ' (' || apl.iata_code || ')'
         ELSE f.layover_location
       END as "layoverAirportLabel"
     FROM flights f
     LEFT JOIN airports apd ON apd.iata_code = f.departure_location
     LEFT JOIN airports apa ON apa.iata_code = f.arrival_location
     LEFT JOIN airports apl ON apl.iata_code = f.layover_location
     WHERE f.id = $1 AND f.user_id = $2
     LIMIT 1`,
    [flightId, userId]
  );

  const row = rows[0] as any;
  if (!row) return null;
  return {
    ...(row as Flight),
    passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [],
    paidBy: Array.isArray(row.paid_by) ? row.paid_by : [],
    arrivalDate: (row as any).arrivalDate ?? row.arrival_date ?? null,
  };
};

export const getFlightById = async (flightId: string): Promise<Flight | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT
       f.id,
       f.user_id as "userId",
       f.trip_id as "tripId",
       f.status,
       f.transfer_type as "transferType",
       f.passenger_name as "passengerName",
       COALESCE(f.passenger_ids, '[]'::jsonb) as passenger_ids,
       f.departure_date as "departureDate",
       f.arrival_date as "arrivalDate",
       f.departure_location as "departureLocation",
       f.departure_airport_code as "departureAirportCode",
       f.departure_time as "departureTime",
       f.arrival_location as "arrivalLocation",
       f.arrival_airport_code as "arrivalAirportCode",
       f.layover_location as "layoverLocation",
       f.layover_location_code as "layoverLocationCode",
       f.layover_duration as "layoverDuration",
       f.arrival_time as "arrivalTime",
       f.cost,
       f.carrier,
       f.flight_number as "flightNumber",
       f.booking_reference as "bookingReference",
       COALESCE(f.paid_by, '[]'::jsonb) as "paidBy"
     FROM flights f
     WHERE f.id = $1
     LIMIT 1`,
    [flightId]
  );
  const row = rows[0] as any;
  if (!row) return null;
  return {
    ...(row as Flight),
    passengerIds: Array.isArray(row.passenger_ids) ? row.passenger_ids : [],
    paidBy: Array.isArray(row.paidBy) ? row.paidBy : [],
  };
};


export const listFlights = async (userId: string, tripId?: string): Promise<Flight[]> => {
  // Return flights for the given trip that the requesting user can see (anyone in the trip's group).
  const p = getPool();

  if (process.env.USE_IN_MEMORY_DB === '1') {
    const { rows } = await p.query(
      `
      SELECT id,
             user_id as "userId",
             trip_id as "tripId",
             status,
             transfer_type as "transferType",
             passenger_name as "passengerName",
             COALESCE(passenger_ids, '[]'::jsonb) as passenger_ids,
             departure_date as "departureDate",
             arrival_date as "arrivalDate",
             departure_location,
             departure_airport_code,
             departure_time as "departureTime",
             arrival_location,
             arrival_airport_code,
             arrival_time as "arrivalTime",
             layover_location,
             layover_location_code,
             layover_duration,
             carrier,
             flight_number as "flightNumber",
             booking_reference as "bookingReference",
             cost,
             COALESCE(paid_by, '[]'::jsonb) as "paidBy"
      FROM flights
      WHERE ($2::uuid IS NULL OR trip_id = $2)
        AND trip_id IN (
          SELECT t.id
          FROM trips t
          JOIN group_members gm ON gm.group_id = t.group_id
          WHERE gm.user_id = $1
            AND gm.removed_at IS NULL
          UNION
          SELECT tf.trip_id
          FROM trip_followers tf
          WHERE tf.follower_user_id = $1
        )
      ORDER BY departure_date DESC
      `,
      [userId, tripId ?? null]
    );
    return rows as any;
  }

  const { rows } = await p.query<Flight>(
    `SELECT f.*,
      t.group_id as "groupId",
      ARRAY(
        SELECT us.email
        FROM flight_shares fs
        JOIN users us ON fs.user_id = us.id
        WHERE fs.flight_id = f.id
      ) as "sharedWith",
      EXISTS (
        SELECT 1
        FROM group_members gm
        LEFT JOIN users u ON gm.user_id = u.id
        LEFT JOIN web_users wu ON gm.user_id = wu.id
        WHERE gm.group_id = t.group_id
          AND (
            EXISTS (
              SELECT 1
              FROM jsonb_array_elements_text(COALESCE(f.passenger_ids, '[]'::jsonb)) pid(val)
              WHERE gm.id = pid.val::uuid
            )
            OR LOWER(gm.guest_name) = LOWER(f.passenger_name)
            OR LOWER(u.email) = LOWER(f.passenger_name)
            OR LOWER(CONCAT(wu.first_name, ' ', wu.last_name)) = LOWER(f.passenger_name)
          )
      ) as "passengerInGroup",
      CASE
        WHEN apd.iata_code IS NOT NULL THEN
          COALESCE(NULLIF(apd.city, ''), apd.name, apd.iata_code) || ' (' || apd.iata_code || ')'
        ELSE f.departure_location
      END as departure_airport_label,
      CASE
        WHEN apa.iata_code IS NOT NULL THEN
          COALESCE(NULLIF(apa.city, ''), apa.name, apa.iata_code) || ' (' || apa.iata_code || ')'
        ELSE f.arrival_location
      END as arrival_airport_label,
      CASE
        WHEN apl.iata_code IS NOT NULL THEN
          COALESCE(NULLIF(apl.city, ''), apl.name, apl.iata_code) || ' (' || apl.iata_code || ')'
        ELSE f.layover_location
      END as layover_airport_label,
      COALESCE(f.paid_by, '[]'::jsonb) as "paidBy",
      COALESCE(f.passenger_ids, '[]'::jsonb) as passenger_ids
     FROM flights f
     JOIN trips t ON f.trip_id = t.id
     LEFT JOIN airports apd ON apd.iata_code = f.departure_location
     LEFT JOIN airports apa ON apa.iata_code = f.arrival_location
     LEFT JOIN airports apl ON apl.iata_code = f.layover_location
     WHERE ($2::uuid IS NULL OR f.trip_id = $2)
       -- authorize by shared trip membership or explicit trip following
       AND (
         EXISTS (
           SELECT 1 FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $1 AND gm.removed_at IS NULL
         )
         OR EXISTS (
           SELECT 1 FROM trip_followers tf WHERE tf.trip_id = t.id AND tf.follower_user_id = $1
         )
       )
     ORDER BY f.departure_date DESC`,
    [userId, tripId ?? null]
  );


  return rows.map((r: any) => ({
    ...(r as Flight),
    paidBy: Array.isArray(r.paidBy) ? r.paidBy : [],
    passengerIds: Array.isArray(r.passenger_ids) ? r.passenger_ids : [],
    arrivalDate: (r as any).arrivalDate ?? (r as any).arrival_date ?? null,
  }));
};

export const listLodgings = async (userId: string, tripId?: string | null): Promise<Lodging[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT l.id,
             l.user_id as "userId",
             l.trip_id as "tripId",
             l.status,
             l.name,
             l.check_in_date as "checkInDate", l.check_in_time as "checkInTime", l.check_out_time as "checkOutTime",
             l.check_out_date as "checkOutDate",
             l.rooms,
             l.refund_by as "refundBy",
             l.total_cost as "totalCost",
             l.cost_per_night as "costPerNight",
             l.address, l.lat, l.lng, l.geo_city as "geoCity", l.coordinate_source as "coordinateSource",
             l.notes,
             COALESCE(l.features, '[]'::jsonb) as features,
             l.place_id as "placeId",
             COALESCE(l.paid_by, '[]'::jsonb) as "paid_by",
             COALESCE(l.traveler_ids, '[]'::jsonb) as "traveler_ids",
             l.image_url as "imageUrl",
             l.created_at as "createdAt"
      FROM lodgings l
      JOIN trips t ON l.trip_id = t.id
      LEFT JOIN group_members gm
        ON gm.group_id = t.group_id
       AND gm.user_id = $1
       AND gm.removed_at IS NULL
      LEFT JOIN trip_followers tf
        ON tf.trip_id = t.id
       AND tf.follower_user_id = $1
      WHERE ($2::uuid IS NULL OR l.trip_id = $2)
        AND (gm.id IS NOT NULL OR tf.id IS NOT NULL)
      ORDER BY l.check_in_date ASC
    `,
    [userId, tripId ?? null]
  );
  return rows.map((r: any) => {
    const paidBy = Array.isArray(r.paid_by) ? r.paid_by : [];
    const travelerIds = Array.isArray(r.traveler_ids) ? r.traveler_ids : [];
    return {
      ...(r as Lodging),
      paid_by: paidBy,
      paidBy,
      traveler_ids: travelerIds,
      travelerIds,
    } as Lodging & { paidBy: string[]; travelerIds: string[] };
  });
};

export const getLodgingById = async (lodgingId: string): Promise<(Lodging & { tripId?: string; paidBy?: string[]; travelerIds?: string[] }) | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT l.id,
             l.user_id as "userId",
             l.trip_id as "tripId",
             l.status,
             l.name,
             l.check_in_date as "checkInDate", l.check_in_time as "checkInTime", l.check_out_time as "checkOutTime",
             l.check_out_date as "checkOutDate",
             l.rooms,
             l.refund_by as "refundBy",
             l.total_cost as "totalCost",
             l.cost_per_night as "costPerNight",
             l.address, l.lat, l.lng, l.geo_city as "geoCity", l.coordinate_source as "coordinateSource",
             l.notes,
             COALESCE(l.features, '[]'::jsonb) as features,
             l.place_id as "placeId",
             COALESCE(l.paid_by, '[]'::jsonb) as "paid_by",
             COALESCE(l.traveler_ids, '[]'::jsonb) as "traveler_ids",
             l.image_url as "imageUrl",
             l.created_at as "createdAt"
      FROM lodgings l
      WHERE l.id = $1
      LIMIT 1
    `,
    [lodgingId]
  );
  const row = rows[0] as any;
  if (!row) return null;
  const paidBy = Array.isArray(row.paid_by) ? row.paid_by : [];
  const travelerIds = Array.isArray(row.traveler_ids) ? row.traveler_ids : [];
  return {
    ...(row as any),
    paid_by: paidBy,
    paidBy,
    traveler_ids: travelerIds,
    travelerIds,
  };
};

export const insertLodging = async (lodging: {
  currency?: string | null;
  userId: string;
  tripId: string;
  status: string;
  name: string;
  checkInDate: string;
  checkOutDate: string;
  rooms: number;
  refundBy?: string | null;
  totalCost: number;
  costPerNight: number;
  address?: string;
  notes?: string | null;
  features?: string[];
  place_id?: string;
  paid_by?: string[];
  traveler_ids?: string[];
  imageUrl?: string | null;
}): Promise<Lodging> => {
  const p = getPool();
  const id = randomUUID();

  if (lodging.place_id) {
    const { ensureLodgingLocation } = require('./services/lodgingLocationService');
    await ensureLodgingLocation(lodging.place_id, lodging.name, lodging.address);
  }

  const { rows } = await p.query(
    `
      INSERT INTO lodgings (
        id, user_id, trip_id, status, name, check_in_date, check_out_date, rooms, refund_by, total_cost, cost_per_night, address, notes, features, place_id, paid_by, traveler_ids, image_url
      )
      VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
      RETURNING id,
                user_id as "userId",
                trip_id as "tripId",
                status,
                name,
                check_in_date as "checkInDate", check_in_time as "checkInTime", check_out_time as "checkOutTime",
                check_out_date as "checkOutDate",
                rooms,
                refund_by as "refundBy",
                total_cost as "totalCost",
                cost_per_night as "costPerNight",
                address,
                notes,
                COALESCE(features, '[]'::jsonb) as features,
                place_id as "placeId",
                COALESCE(paid_by, '[]'::jsonb) as "paid_by",
                COALESCE(traveler_ids, '[]'::jsonb) as "traveler_ids",
                image_url as "imageUrl",
                created_at as "createdAt"
    `,
    [
      id,
      lodging.userId,
      lodging.tripId,
      lodging.status,
      lodging.name,
      lodging.checkInDate,
      lodging.checkOutDate,
      lodging.rooms,
      lodging.refundBy ?? null,
      lodging.totalCost,
      lodging.costPerNight,
      lodging.address ?? '',
      lodging.notes ?? null,
      JSON.stringify(lodging.features ?? []),
      lodging.place_id ?? null,
      JSON.stringify(lodging.paid_by ?? []),
      JSON.stringify(lodging.traveler_ids ?? []),
      lodging.imageUrl ?? '',
    ]
  );
  const row = rows[0] as any;
  const paidBy = Array.isArray(row.paid_by) ? row.paid_by : [];
  const travelerIds = Array.isArray(row.traveler_ids) ? row.traveler_ids : [];
  return {
    ...(row as Lodging),
    paid_by: paidBy,
    paidBy,
    traveler_ids: travelerIds,
    travelerIds,
  } as Lodging & { paidBy: string[]; travelerIds: string[] };
};

// Delete a lodging row when the caller belongs to the trip's group.
export const deleteLodging = async (lodgingId: string, userId: string): Promise<void> => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';
  if (useInMemory) {
    const { rows } = await p.query(
      `
        SELECT l.id
        FROM lodgings l
        JOIN trips t ON t.id = l.trip_id
        JOIN group_members gm ON gm.group_id = t.group_id
        WHERE l.id = $1
          AND gm.user_id = $2
      `,
      [lodgingId, userId]
    );
    if (!rows.length) return;
    await p.query(`DELETE FROM lodgings WHERE id = $1`, [lodgingId]);
    return;
  }
  await p.query(
    `
      DELETE FROM lodgings l
      USING trips t
      WHERE l.id = $1
        AND t.id = l.trip_id
        -- allow deletion by any member of the trip's group
        AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $2
        )
    `,
    [lodgingId, userId]
  );
};

// Update lodging fields when the caller belongs to the trip's group.
export const updateLodging = async (
  lodgingId: string,
  userId: string,
  updates: Partial<Lodging>
): Promise<Lodging | null> => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';

  // Editing needs access to the trip the lodging is in, and to the trip it is moved to.
  const { rows: current } = await p.query<{ trip_id: string }>(`SELECT trip_id FROM lodgings WHERE id = $1`, [lodgingId]);
  if (!current.length || !(await ensureUserInTrip(current[0].trip_id, userId))) return null;
  if (updates.trip_id && updates.trip_id !== current[0].trip_id && !(await ensureUserInTrip(updates.trip_id, userId))) return null;

  if (updates.place_id) {
    const { ensureLodgingLocation } = require('./services/lodgingLocationService');
    await ensureLodgingLocation(updates.place_id, updates.name || '', updates.address);
  }

  const baseParams = [
    lodgingId,
    userId,
    updates.name ?? null,
    updates.status ?? null,
    updates.check_in_date ?? null,
    updates.check_out_date ?? null,
    updates.rooms ?? null,
    typeof updates.refund_by === 'undefined' ? null : updates.refund_by,
    updates.total_cost ?? null,
    updates.cost_per_night ?? null,
    updates.address ?? null,
    Object.prototype.hasOwnProperty.call(updates, 'notes') ? updates.notes : null,
    Object.prototype.hasOwnProperty.call(updates, 'features') ? JSON.stringify(updates.features ?? []) : null,
    updates.place_id ?? null,
    updates.imageUrl ?? null,
    typeof updates.paid_by !== 'undefined' ? JSON.stringify(updates.paid_by ?? []) : null,
    typeof updates.traveler_ids !== 'undefined' ? JSON.stringify(updates.traveler_ids ?? []) : null,
    updates.trip_id ?? null,
  ];

  const { rows } = await p.query<Lodging>(
    useInMemory
      ? `
        UPDATE lodgings
        SET
          name = COALESCE($3, name),
          status = COALESCE($4, status),
          check_in_date = COALESCE($5, check_in_date),
          check_out_date = COALESCE($6, check_out_date),
          rooms = COALESCE($7, rooms),
          refund_by = COALESCE($8, refund_by),
          total_cost = COALESCE($9, total_cost),
          cost_per_night = COALESCE($10, cost_per_night),
          lat = CASE WHEN $11 IS NOT NULL AND ($11 <> address OR address IS NULL) THEN NULL ELSE lat END,
          lng = CASE WHEN $11 IS NOT NULL AND ($11 <> address OR address IS NULL) THEN NULL ELSE lng END,
          coordinate_source = CASE WHEN $11 IS NOT NULL AND ($11 <> address OR address IS NULL) THEN NULL ELSE coordinate_source END,
          address = COALESCE($11, address),
          notes = COALESCE($12, notes),
          features = COALESCE($13::jsonb, features),
          place_id = COALESCE($14, place_id),
          image_url = COALESCE($15, image_url),
          paid_by = COALESCE($16::jsonb, paid_by),
          traveler_ids = COALESCE($17::jsonb, traveler_ids),
          trip_id = COALESCE($18, trip_id)
        WHERE id = $1
        RETURNING
          id,
          user_id as "userId",
          trip_id as "tripId",
          status,
          name,
          check_in_date as "checkInDate", check_in_time as "checkInTime", check_out_time as "checkOutTime",
          check_out_date as "checkOutDate",
          rooms,
          refund_by as "refundBy",
          total_cost as "totalCost",
          cost_per_night as "costPerNight",
          address,
          notes,
          COALESCE(features, '[]'::jsonb) as features,
          place_id as "placeId",
          COALESCE(paid_by, '[]'::jsonb) as "paid_by",
          COALESCE(traveler_ids, '[]'::jsonb) as "traveler_ids",
          image_url as "imageUrl",
          created_at as "createdAt"
      `
      : `
        UPDATE lodgings l
        SET
          name = COALESCE($3, l.name),
          status = COALESCE($4, l.status),
          check_in_date = COALESCE($5, l.check_in_date),
          check_out_date = COALESCE($6, l.check_out_date),
          rooms = COALESCE($7, l.rooms),
          refund_by = COALESCE($8, l.refund_by),
          total_cost = COALESCE($9, l.total_cost),
          cost_per_night = COALESCE($10, l.cost_per_night),
          lat = CASE WHEN $11 IS NOT NULL AND ($11 <> l.address OR l.address IS NULL) THEN NULL ELSE l.lat END,
          lng = CASE WHEN $11 IS NOT NULL AND ($11 <> l.address OR l.address IS NULL) THEN NULL ELSE l.lng END,
          coordinate_source = CASE WHEN $11 IS NOT NULL AND ($11 <> l.address OR l.address IS NULL) THEN NULL ELSE l.coordinate_source END,
          address = COALESCE($11, l.address),
          notes = COALESCE($12, l.notes),
          features = COALESCE($13::jsonb, l.features),
          place_id = COALESCE($14, l.place_id),
          image_url = COALESCE($15, l.image_url),
          paid_by = COALESCE($16::jsonb, l.paid_by),
          traveler_ids = COALESCE($17::jsonb, l.traveler_ids),
          trip_id = COALESCE($18, l.trip_id)
        FROM trips t
        WHERE l.id = $1
          AND t.id = COALESCE($18, l.trip_id)
          -- allow edits by any member of the trip's group
          AND t.group_id IN (SELECT group_id FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $2)
        RETURNING
          l.id,
          l.user_id as "userId",
          l.trip_id as "tripId",
          l.status,
          l.name,
          l.check_in_date as "checkInDate", l.check_in_time as "checkInTime", l.check_out_time as "checkOutTime",
          l.check_out_date as "checkOutDate",
          l.rooms,
          l.refund_by as "refundBy",
          l.total_cost as "totalCost",
          l.cost_per_night as "costPerNight",
          l.address,
          l.notes,
          COALESCE(l.features, '[]'::jsonb) as features,
          l.place_id as "placeId",
          COALESCE(l.paid_by, '[]'::jsonb) as "paid_by",
          COALESCE(l.traveler_ids, '[]'::jsonb) as "traveler_ids",
          l.image_url as "imageUrl",
          l.created_at as "createdAt"
      `,
    baseParams
  );
  if (!rows.length) return null;
  const row = rows[0] as any;
  const paidBy = Array.isArray(row.paid_by) ? row.paid_by : [];
  const travelerIds = Array.isArray(row.traveler_ids) ? row.traveler_ids : [];
  return {
    ...(row as Lodging),
    paid_by: paidBy,
    paidBy,
    traveler_ids: travelerIds,
    travelerIds,
  } as Lodging & { paidBy: string[]; travelerIds: string[] };
};
export const listActivities = async (userId: string, tripId?: string): Promise<Activity[]> => {
  // Return tours for the given trip that the requesting user can see (anyone in the trip's group).
  const p = getPool();
  const { rows } = await p.query<Activity>(
    `
    SELECT
      tu.id,
      tu.user_id as "userId",
      tu.trip_id as "tripId",
      tu.status,
      COALESCE(NULLIF(tu.activity_type, ''), 'Tour') as "activityType",
      COALESCE(to_char(tu.date, 'YYYY-MM-DD'), '') as date,
      tu.near_lodging_id as "nearLodgingId",
      tu.name,
      tu.start_location as "startLocation",
      tu.lat, tu.lng, tu.geo_city as "geoCity", tu.coordinate_source as "coordinateSource", tu.catalog_id as "catalogId", tu.day_position as "dayPosition", tu.day_order_pinned as "dayOrderPinned",
      tu.start_time as "startTime",
      tu.duration,
      tu.cost::numeric as cost,
      to_char(tu.free_cancel_by, 'YYYY-MM-DD') as "freeCancelBy",
      tu.booked_on as "bookedOn",
      tu.reference,
      tu.notes,
      COALESCE(tu.paid_by, '[]'::jsonb) as "paidBy",
      COALESCE(tu.traveler_ids, '[]'::jsonb) as "travelerIds",
      tu.created_at as "createdAt"
    FROM tours tu
    JOIN trips t ON tu.trip_id = t.id
    LEFT JOIN group_members gm
      ON gm.group_id = t.group_id
     AND gm.user_id = $1
     AND gm.removed_at IS NULL
    LEFT JOIN trip_followers tf
      ON tf.trip_id = t.id
     AND tf.follower_user_id = $1
    WHERE ($2::uuid IS NULL OR tu.trip_id = $2)
      AND (gm.id IS NOT NULL OR tf.id IS NOT NULL)
    ORDER BY tu.date ASC, tu.created_at DESC
    `,
    [userId, tripId ?? null]
  );
  return rows.map((r) => ({
    ...r,
    paidBy: Array.isArray((r as any).paidBy) ? (r as any).paidBy : [],
    travelerIds: Array.isArray((r as any).travelerIds) ? (r as any).travelerIds : [],
  }));
};

export const getActivityById = async (id: string): Promise<Activity | null> => {
  const p = getPool();
  const { rows } = await p.query<Activity>(
    `
    SELECT
      tu.id,
      tu.user_id as "userId",
      tu.trip_id as "tripId",
      tu.status,
      COALESCE(NULLIF(tu.activity_type, ''), 'Tour') as "activityType",
      COALESCE(to_char(tu.date, 'YYYY-MM-DD'), '') as date,
      tu.near_lodging_id as "nearLodgingId",
      tu.name,
      tu.start_location as "startLocation",
      tu.lat, tu.lng, tu.geo_city as "geoCity", tu.coordinate_source as "coordinateSource", tu.catalog_id as "catalogId", tu.day_position as "dayPosition", tu.day_order_pinned as "dayOrderPinned",
      tu.start_time as "startTime",
      tu.duration,
      tu.cost::numeric as cost,
      to_char(tu.free_cancel_by, 'YYYY-MM-DD') as "freeCancelBy",
      tu.booked_on as "bookedOn",
      tu.reference,
      tu.notes,
      COALESCE(tu.paid_by, '[]'::jsonb) as "paidBy",
      COALESCE(tu.traveler_ids, '[]'::jsonb) as "travelerIds",
      tu.created_at as "createdAt"
    FROM tours tu
    WHERE tu.id = $1
    LIMIT 1
    `,
    [id]
  );
  if (!rows.length) return null;
  const row = rows[0];
  return {
    ...row,
    paidBy: Array.isArray((row as any).paidBy) ? (row as any).paidBy : [],
    travelerIds: Array.isArray((row as any).travelerIds) ? (row as any).travelerIds : [],
  };
};

export const insertActivity = async (activity: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity> => {
  const p = getPool();
  const id = randomUUID();
  const paidBy = JSON.stringify(activity.paidBy ?? []);
  const travelerIds = JSON.stringify(activity.travelerIds ?? []);
  const { rows } = await p.query<Activity>(
    `
    INSERT INTO tours (
      id, user_id, trip_id, status, activity_type, date, name, start_location, start_time, duration, cost, free_cancel_by, booked_on, reference, notes, paid_by, traveler_ids, near_lodging_id
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
    )
    RETURNING
      id,
      user_id as "userId",
      trip_id as "tripId",
      status,
      COALESCE(NULLIF(activity_type, ''), 'Tour') as "activityType",
      COALESCE(to_char(date, 'YYYY-MM-DD'), '') as date,
      near_lodging_id as "nearLodgingId",
      name,
      start_location as "startLocation",
      lat, lng, geo_city as "geoCity", coordinate_source as "coordinateSource", catalog_id as "catalogId", day_position as "dayPosition", day_order_pinned as "dayOrderPinned",
      start_time as "startTime",
      duration,
      cost::numeric as cost,
      to_char(free_cancel_by, 'YYYY-MM-DD') as "freeCancelBy",
      booked_on as "bookedOn",
      reference,
      notes,
      COALESCE(paid_by, '[]'::jsonb) as "paidBy",
      COALESCE(traveler_ids, '[]'::jsonb) as "travelerIds",
      created_at as "createdAt"
    `,
    [
      id,
      activity.userId,
      activity.tripId,
      activity.status,
      activity.activityType ?? 'Tour',
      activity.date || null,
      activity.name,
      activity.startLocation,
      activity.startTime,
      activity.duration,
      activity.cost,
      activity.freeCancelBy ?? null,
      activity.bookedOn,
      activity.reference,
      activity.notes ?? '',
      paidBy,
      travelerIds,
      activity.nearLodgingId ?? null,
    ]
  );
  const row = rows[0];
  const created = {
    ...row,
    paidBy: Array.isArray((row as any).paidBy) ? (row as any).paidBy : [],
    travelerIds: Array.isArray((row as any).travelerIds) ? (row as any).travelerIds : [],
  };
  // TOUR_ADDED was a defined-but-dead TripActivityType before this -- no caller
  // ever wrote one, so activity adds (manual or assistant-driven) produced no
  // trip-activity-feed entry despite the type existing. Placed here, not in the
  // route handler, matching how every other writeActivity call in this file
  // lives inside the adapter function that performs the actual write (see
  // addItineraryDetail/followTripByCode above), not in a route.
  await writeActivity(created.tripId, created.userId, 'TOUR_ADDED', 'Activity added', created.name, {
    activityId: created.id,
  });
  return created;
};

export type DayOrderOutcome =
  | { ok: true; order: string[] }
  | { ok: false; reason: 'forbidden' | 'stale' | 'mismatch'; currentOrder: string[] };

// Sets the visit order of ALL of one trip's activities on one date, atomically.
// `expectedIds` is the order the caller was looking at; if the day has changed underneath them
// (a tripmate reordered, added or removed a stop) nothing is written and the current order is returned.
// Only this day's rows are touched, so other days keep their positions.
export const reorderActivitiesForDay = async (
  userId: string,
  tripId: string,
  date: string,
  orderedIds: string[],
  expectedIds: string[],
  pins?: { pinnedIds: string[]; expectedPinnedIds: string[] }
): Promise<DayOrderOutcome> =>
  withPlanningTransaction(async (client) => {
    if (!(await ensureUserInTrip(tripId, userId))) return { ok: false, reason: 'forbidden', currentOrder: [] };
    const { rows } = await client.query<{ id: string; name: string | null; startTime: string | null; dayPosition: number | null; dayOrderPinned: boolean }>(
      `SELECT id, name, start_time as "startTime", day_position as "dayPosition", day_order_pinned as "dayOrderPinned"
       FROM tours
       WHERE trip_id = $1 AND date = $2::date
       FOR UPDATE`,
      [tripId, date]
    );
    const current = orderDayActivities(rows.map((row) => ({ ...row, id: String(row.id) })));
    const currentOrder = current.map((row) => row.id);
    if (currentOrder.length !== expectedIds.length || currentOrder.some((id, index) => id !== expectedIds[index])) {
      return { ok: false, reason: 'stale', currentOrder };
    }
    const sameSet = orderedIds.length === currentOrder.length && new Set(orderedIds).size === orderedIds.length
      && orderedIds.every((id) => currentOrder.includes(id));
    if (!sameSet) return { ok: false, reason: 'mismatch', currentOrder };
    if (pins) {
      const currentPins = current.filter(row => row.dayOrderPinned).map(row => row.id).sort();
      if (JSON.stringify(currentPins) !== JSON.stringify([...pins.expectedPinnedIds].sort())) return { ok: false, reason: 'stale', currentOrder };
      if (new Set(pins.pinnedIds).size !== pins.pinnedIds.length || pins.pinnedIds.some(id => !currentOrder.includes(id))) return { ok: false, reason: 'mismatch', currentOrder };
    }
    const positionById = new Map(current.map((row) => [row.id, row.dayPosition ?? null]));
    for (let index = 0; index < orderedIds.length; index += 1) {
      const id = orderedIds[index]!;
      if (pins) await client.query('UPDATE tours SET day_position=$1,day_order_pinned=$4 WHERE id=$2 AND trip_id=$3', [index, id, tripId, pins.pinnedIds.includes(id)]);
      else if (positionById.get(id) !== index) await client.query(`UPDATE tours SET day_position = $1 WHERE id = $2 AND trip_id = $3`, [index, id, tripId]);
    }
    return { ok: true, order: orderedIds };
  });

export const updateActivity = async (id: string, userId: string, activity: Partial<Activity>): Promise<Activity | null> => {
  const p = getPool();
  const current = await getActivityById(id);
  if (!current) return null;
  const membership = await ensureUserInTrip(current.tripId, userId);
  if (!membership) return null;
  const paidBy = typeof activity.paidBy !== 'undefined' ? JSON.stringify(activity.paidBy ?? []) : undefined;
  const travelerIds =
    typeof activity.travelerIds !== 'undefined' ? JSON.stringify(activity.travelerIds ?? []) : undefined;
  const hasFreeCancelBy = Object.prototype.hasOwnProperty.call(activity, 'freeCancelBy');
  const { rows } = await p.query<Activity>(
    `
    UPDATE tours
    SET
      status = COALESCE($3, status),
      activity_type = COALESCE($4, activity_type),
      day_position = CASE WHEN $18 AND ($5::date <> date OR ($5 IS NULL AND date IS NOT NULL) OR ($5 IS NOT NULL AND date IS NULL)) THEN NULL ELSE day_position END,
      day_order_pinned = CASE WHEN $18 AND ($5::date <> date OR ($5 IS NULL AND date IS NOT NULL) OR ($5 IS NOT NULL AND date IS NULL)) THEN FALSE ELSE day_order_pinned END,
      date = CASE WHEN $18 THEN $5::date ELSE date END,
      near_lodging_id = CASE WHEN $20 THEN $19::uuid ELSE near_lodging_id END,
      name = COALESCE($6, name),
      lat = CASE WHEN $7 IS NOT NULL AND $7 <> start_location THEN NULL ELSE lat END,
      lng = CASE WHEN $7 IS NOT NULL AND $7 <> start_location THEN NULL ELSE lng END,
      coordinate_source = CASE WHEN $7 IS NOT NULL AND $7 <> start_location THEN NULL ELSE coordinate_source END,
      start_location = COALESCE($7, start_location),
      start_time = COALESCE($8, start_time),
      duration = COALESCE($9, duration),
      cost = COALESCE($10, cost),
      free_cancel_by = CASE WHEN $17 THEN $11::date ELSE free_cancel_by END,
      booked_on = COALESCE($12, booked_on),
      reference = COALESCE($13, reference),
      notes = COALESCE($14, notes),
      paid_by = COALESCE($15::jsonb, paid_by),
      traveler_ids = COALESCE($16::jsonb, traveler_ids)
    WHERE id = $1 AND trip_id = $2
    RETURNING
      id,
      user_id as "userId",
      trip_id as "tripId",
      status,
      COALESCE(NULLIF(activity_type, ''), 'Tour') as "activityType",
      COALESCE(to_char(date, 'YYYY-MM-DD'), '') as date,
      near_lodging_id as "nearLodgingId",
      name,
      start_location as "startLocation",
      lat, lng, geo_city as "geoCity", coordinate_source as "coordinateSource", catalog_id as "catalogId", day_position as "dayPosition", day_order_pinned as "dayOrderPinned",
      start_time as "startTime",
      duration,
      cost::numeric as cost,
      to_char(free_cancel_by, 'YYYY-MM-DD') as "freeCancelBy",
      booked_on as "bookedOn",
      reference,
      notes,
      COALESCE(paid_by, '[]'::jsonb) as "paidBy",
      COALESCE(traveler_ids, '[]'::jsonb) as "travelerIds",
      created_at as "createdAt"
    `,
    [
      id,
      current.tripId,
      activity.status ?? null,
      activity.activityType ?? null,
      activity.date || null,
      activity.name ?? null,
      activity.startLocation ?? null,
      activity.startTime ?? null,
      activity.duration ?? null,
      activity.cost ?? null,
      activity.freeCancelBy ?? null,
      activity.bookedOn ?? null,
      activity.reference ?? null,
      activity.notes ?? null,
      paidBy ?? null,
      travelerIds ?? null,
      hasFreeCancelBy,
      activity.date !== undefined,
      activity.nearLodgingId ?? null,
      activity.nearLodgingId !== undefined,
    ]
  );
  if (!rows.length) return null;
  const row = rows[0];
  return {
    ...row,
    paidBy: Array.isArray((row as any).paidBy) ? (row as any).paidBy : [],
    travelerIds: Array.isArray((row as any).travelerIds) ? (row as any).travelerIds : [],
  };
};

export const deleteActivity = async (tourId: string, userId: string): Promise<boolean> => {
  const p = getPool();
  const current = await getActivityById(tourId);
  if (!current) return false;
  const membership = await ensureUserInTrip(current.tripId, userId);
  if (!membership) return false;
  const result = await p.query(`DELETE FROM tours WHERE id = $1 AND trip_id = $2`, [tourId, current.tripId]);
  return Boolean(result.rowCount);
};

export const listCarRentals = async (userId: string, tripId?: string): Promise<CarRental[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT c.id,
             c.user_id as "userId",
             c.trip_id as "tripId",
             c.status,
             c.lat, c.lng, c.dropoff_lat as "dropoffLat", c.dropoff_lng as "dropoffLng", c.geo_city as "geoCity", c.coordinate_source as "coordinateSource",
             c.pickup_location as "pickupLocation",
             to_char(c.pickup_date, 'YYYY-MM-DD') as "pickupDate", c.pickup_time as "pickupTime", c.dropoff_time as "dropoffTime",
             c.dropoff_location as "dropoffLocation",
             to_char(c.dropoff_date, 'YYYY-MM-DD') as "dropoffDate",
             c.reference,
             c.vendor,
             c.prepaid,
             c.cost::numeric as cost,
             c.model,
             c.notes,
             COALESCE(c.paid_by, '[]'::jsonb) as "paidBy",
             COALESCE(c.traveler_ids, '[]'::jsonb) as "travelerIds",
             c.created_at as "createdAt"
      FROM car_rentals c
      JOIN trips t ON c.trip_id = t.id
      LEFT JOIN group_members gm
        ON gm.group_id = t.group_id
       AND gm.user_id = $1
       AND gm.removed_at IS NULL
      LEFT JOIN trip_followers tf
        ON tf.trip_id = t.id
       AND tf.follower_user_id = $1
      WHERE ($2::uuid IS NULL OR c.trip_id = $2)
        AND (gm.id IS NOT NULL OR tf.id IS NOT NULL)
      ORDER BY c.pickup_date ASC, c.created_at DESC
    `,
    [userId, tripId ?? null]
  );
  return rows.map((row: any) => ({
    ...(row as CarRental),
    paidBy: Array.isArray(row.paidBy) ? row.paidBy : [],
    travelerIds: Array.isArray(row.travelerIds) ? row.travelerIds : [],
  }));
};

export const getCarRentalById = async (id: string): Promise<CarRental | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT c.id,
             c.user_id as "userId",
             c.trip_id as "tripId",
             c.status,
             c.lat, c.lng, c.dropoff_lat as "dropoffLat", c.dropoff_lng as "dropoffLng", c.geo_city as "geoCity", c.coordinate_source as "coordinateSource",
             c.pickup_location as "pickupLocation",
             to_char(c.pickup_date, 'YYYY-MM-DD') as "pickupDate", c.pickup_time as "pickupTime", c.dropoff_time as "dropoffTime",
             c.dropoff_location as "dropoffLocation",
             to_char(c.dropoff_date, 'YYYY-MM-DD') as "dropoffDate",
             c.reference,
             c.vendor,
             c.prepaid,
             c.cost::numeric as cost,
             c.model,
             c.notes,
             COALESCE(c.paid_by, '[]'::jsonb) as "paidBy",
             COALESCE(c.traveler_ids, '[]'::jsonb) as "travelerIds",
             c.created_at as "createdAt"
      FROM car_rentals c
      WHERE c.id = $1
      LIMIT 1
    `,
    [id]
  );
  if (!rows.length) return null;
  const row = rows[0] as any;
  return {
    ...(row as CarRental),
    paidBy: Array.isArray(row.paidBy) ? row.paidBy : [],
    travelerIds: Array.isArray(row.travelerIds) ? row.travelerIds : [],
  };
};

export type ItemCoordinateKind = 'lodging' | 'activity' | 'car_rental';
export type ItemCoordinates = {
  lat?: number | null;
  lng?: number | null;
  coordinateSource: 'catalog' | 'airport' | 'manual' | 'geocoder';
  /** Car rentals only: the drop-off point. */
  dropoffLat?: number | null;
  dropoffLng?: number | null;
};

/** Stores coordinates (and where they came from) on a lodging, activity or car rental the caller can edit. */
export const setItemCoordinates = async (
  userId: string,
  kind: ItemCoordinateKind,
  itemId: string,
  coordinates: ItemCoordinates
): Promise<boolean> => {
  const p = getPool();
  const table = kind === 'lodging' ? 'lodgings' : kind === 'activity' ? 'tours' : 'car_rentals';
  // Item ids are UUIDs; anything else cannot exist (and would make Postgres reject the query).
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(itemId)) return false;
  const { rows } = await p.query<{ trip_id: string }>(`SELECT trip_id FROM ${table} WHERE id = $1`, [itemId]);
  if (!rows.length) return false;
  if (!(await ensureUserInTrip(rows[0].trip_id, userId))) throw new Error('Not authorized to update this trip');
  if (kind === 'car_rental') {
    await p.query(
      `UPDATE car_rentals SET lat = $2, lng = $3, dropoff_lat = $4, dropoff_lng = $5, coordinate_source = $6 WHERE id = $1`,
      [itemId, coordinates.lat ?? null, coordinates.lng ?? null, coordinates.dropoffLat ?? null, coordinates.dropoffLng ?? null, coordinates.coordinateSource]
    );
  } else {
    await p.query(
      `UPDATE ${table} SET lat = $2, lng = $3, coordinate_source = $4 WHERE id = $1`,
      [itemId, coordinates.lat ?? null, coordinates.lng ?? null, coordinates.coordinateSource]
    );
  }
  return true;
};

export const insertCarRental = async (rental: Omit<CarRental, 'id' | 'createdAt'>): Promise<CarRental> => {
  const p = getPool();
  const id = randomUUID();
  const { rows } = await p.query(
    `
      INSERT INTO car_rentals (
        id, user_id, trip_id, status, pickup_location, pickup_date, dropoff_location, dropoff_date,
        reference, vendor, prepaid, cost, model, notes, paid_by, traveler_ids
      )
      VALUES (
        $1, $2, $3, $4, $5, NULLIF($6, '')::date, $7, NULLIF($8, '')::date, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb
      )
      RETURNING id,
                user_id as "userId",
                trip_id as "tripId",
                status,
                pickup_location as "pickupLocation",
                to_char(pickup_date, 'YYYY-MM-DD') as "pickupDate", pickup_time as "pickupTime", dropoff_time as "dropoffTime",
                dropoff_location as "dropoffLocation",
                to_char(dropoff_date, 'YYYY-MM-DD') as "dropoffDate",
                reference,
                vendor,
                prepaid,
                cost::numeric as cost,
                model,
                notes,
                COALESCE(paid_by, '[]'::jsonb) as "paidBy",
                COALESCE(traveler_ids, '[]'::jsonb) as "travelerIds",
                created_at as "createdAt"
    `,
    [
      id,
      rental.userId,
      rental.tripId,
      rental.status,
      rental.pickupLocation ?? '',
      rental.pickupDate ?? '',
      rental.dropoffLocation ?? '',
      rental.dropoffDate ?? '',
      rental.reference ?? '',
      rental.vendor ?? '',
      rental.prepaid ?? '',
      Number(rental.cost) || 0,
      rental.model ?? '',
      rental.notes ?? '',
      JSON.stringify(rental.paidBy ?? []),
      JSON.stringify(rental.travelerIds ?? []),
    ]
  );
  const row = rows[0] as any;
  return {
    ...(row as CarRental),
    paidBy: Array.isArray(row.paidBy) ? row.paidBy : [],
    travelerIds: Array.isArray(row.travelerIds) ? row.travelerIds : [],
  };
};

export const updateCarRental = async (id: string, userId: string, updates: Partial<CarRental>): Promise<CarRental | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      UPDATE car_rentals
      SET
        status = COALESCE($3, car_rentals.status),
        lat = CASE WHEN $4 IS NOT NULL AND ($4 <> car_rentals.pickup_location OR car_rentals.pickup_location IS NULL) THEN NULL ELSE car_rentals.lat END,
        lng = CASE WHEN $4 IS NOT NULL AND ($4 <> car_rentals.pickup_location OR car_rentals.pickup_location IS NULL) THEN NULL ELSE car_rentals.lng END,
        dropoff_lat = CASE WHEN $6 IS NOT NULL AND ($6 <> car_rentals.dropoff_location OR car_rentals.dropoff_location IS NULL) THEN NULL ELSE car_rentals.dropoff_lat END,
        dropoff_lng = CASE WHEN $6 IS NOT NULL AND ($6 <> car_rentals.dropoff_location OR car_rentals.dropoff_location IS NULL) THEN NULL ELSE car_rentals.dropoff_lng END,
        pickup_location = COALESCE($4, car_rentals.pickup_location),
        pickup_date = COALESCE(NULLIF($5, '')::date, car_rentals.pickup_date),
        dropoff_location = COALESCE($6, car_rentals.dropoff_location),
        dropoff_date = COALESCE(NULLIF($7, '')::date, car_rentals.dropoff_date),
        reference = COALESCE($8, car_rentals.reference),
        vendor = COALESCE($9, car_rentals.vendor),
        prepaid = COALESCE($10, car_rentals.prepaid),
        cost = COALESCE($11, car_rentals.cost),
        model = COALESCE($12, car_rentals.model),
        notes = COALESCE($13, car_rentals.notes),
        paid_by = COALESCE($14::jsonb, car_rentals.paid_by),
        traveler_ids = COALESCE($15::jsonb, car_rentals.traveler_ids)
      WHERE car_rentals.id = $1
        AND car_rentals.trip_id IN (
          SELECT t.id FROM trips t
          JOIN group_members gm ON gm.group_id = t.group_id
          WHERE gm.user_id = $2
            AND gm.removed_at IS NULL
        )
      RETURNING car_rentals.id,
                car_rentals.user_id as "userId",
                car_rentals.trip_id as "tripId",
                car_rentals.status,
                car_rentals.lat, car_rentals.lng, car_rentals.dropoff_lat as "dropoffLat", car_rentals.dropoff_lng as "dropoffLng", car_rentals.geo_city as "geoCity", car_rentals.coordinate_source as "coordinateSource",
             car_rentals.pickup_location as "pickupLocation",
                to_char(car_rentals.pickup_date, 'YYYY-MM-DD') as "pickupDate", car_rentals.pickup_time as "pickupTime", car_rentals.dropoff_time as "dropoffTime",
                car_rentals.dropoff_location as "dropoffLocation",
                to_char(car_rentals.dropoff_date, 'YYYY-MM-DD') as "dropoffDate",
                car_rentals.reference,
                car_rentals.vendor,
                car_rentals.prepaid,
                car_rentals.cost::numeric as cost,
                car_rentals.model,
                car_rentals.notes,
                COALESCE(car_rentals.paid_by, '[]'::jsonb) as "paidBy",
                COALESCE(car_rentals.traveler_ids, '[]'::jsonb) as "travelerIds",
                car_rentals.created_at as "createdAt"
    `,
    [
      id,
      userId,
      updates.status ?? null,
      updates.pickupLocation ?? null,
      updates.pickupDate ?? null,
      updates.dropoffLocation ?? null,
      updates.dropoffDate ?? null,
      updates.reference ?? null,
      updates.vendor ?? null,
      updates.prepaid ?? null,
      typeof updates.cost === 'undefined' ? null : Number(updates.cost),
      updates.model ?? null,
      updates.notes ?? null,
      typeof updates.paidBy === 'undefined' ? null : JSON.stringify(updates.paidBy ?? []),
      typeof updates.travelerIds === 'undefined' ? null : JSON.stringify(updates.travelerIds ?? []),
    ]
  );
  if (!rows.length) return null;
  const row = rows[0] as any;
  return {
    ...(row as CarRental),
    paidBy: Array.isArray(row.paidBy) ? row.paidBy : [],
    travelerIds: Array.isArray(row.travelerIds) ? row.travelerIds : [],
  };
};

export const deleteCarRental = async (id: string, userId: string): Promise<void> => {
  const p = getPool();
  // Avoid DELETE ... USING and any subquery correlated to the DELETE target
  // — pg-mem's parser (used for the memory DB adapter/tests) supports
  // neither; a non-correlated `trip_id IN (...)` subquery works identically
  // on real Postgres.
  await p.query(
    `
      DELETE FROM car_rentals
      WHERE id = $1
        AND trip_id IN (
          SELECT t.id FROM trips t
          JOIN group_members gm ON gm.group_id = t.group_id
          WHERE gm.user_id = $2
            AND gm.removed_at IS NULL
        )
    `,
    [id, userId]
  );
};

type VoteItemType = 'flight' | 'lodging' | 'activity' | 'car_rental';
type ReactionKind = 'vote' | 'rating';
const reactionItemTypeKey = (itemType: VoteItemType, kind: ReactionKind): string =>
  kind === 'rating' ? `${itemType}:rating` : itemType;

export const castItemVote = async (
  userId: string,
  tripId: string,
  itemType: VoteItemType,
  itemId: string,
  value: 1 | -1,
  kind: ReactionKind = 'vote'
): Promise<void> => {
  const p = getPool();
  const itemTypeKey = reactionItemTypeKey(itemType, kind);
  await p.query(
    `
      INSERT INTO item_votes (id, trip_id, item_type, item_id, user_id, value, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
      ON CONFLICT (item_type, item_id, user_id)
      DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `,
    [randomUUID(), tripId, itemTypeKey, itemId, userId, value]
  );
};

export type ItemVoteSummary = {
  netVotes: number;
  userVote: -1 | 1 | null;
  upVotes: number;
  downVotes: number;
  // Who voted each way, so clients can show voter avatars next to the counts.
  upVoterIds: string[];
  downVoterIds: string[];
};

const emptyVoteSummary = (): ItemVoteSummary => ({ netVotes: 0, userVote: null, upVotes: 0, downVotes: 0, upVoterIds: [], downVoterIds: [] });

export const getItemVoteSummaries = async (
  userId: string,
  tripId: string,
  itemType: VoteItemType,
  itemIds: string[],
  kind: ReactionKind = 'vote'
): Promise<Record<string, ItemVoteSummary>> => {
  const normalizedIds = Array.from(new Set((itemIds ?? []).map((id) => String(id).trim()).filter(Boolean)));
  if (!normalizedIds.length) return {};
  const p = getPool();
  const itemTypeKey = reactionItemTypeKey(itemType, kind);
  // One row per vote, totalled below — keeps voter ids available without array_agg/FILTER.
  const { rows } = await p.query(
    `
      SELECT item_id::text as "itemId",
             user_id::text as "userId",
             value::int as "value"
      FROM item_votes
      WHERE trip_id = $1
        AND item_type = $2
        AND item_id = ANY($3::uuid[])
    `,
    [tripId, itemTypeKey, normalizedIds]
  );
  const result: Record<string, ItemVoteSummary> = {};
  normalizedIds.forEach((id) => {
    result[id] = emptyVoteSummary();
  });
  const requestedIdByKey = new Map(normalizedIds.map((id) => [id.toLowerCase(), id]));
  rows.forEach((row: any) => {
    const itemId = String(row.itemId);
    const resultKey = requestedIdByKey.get(itemId.toLowerCase()) ?? itemId;
    const summary = result[resultKey] ?? (result[resultKey] = emptyVoteSummary());
    const value = Number(row.value) === -1 ? -1 : 1;
    summary.netVotes += value;
    if (value === 1) {
      summary.upVotes += 1;
      summary.upVoterIds.push(String(row.userId));
    } else {
      summary.downVotes += 1;
      summary.downVoterIds.push(String(row.userId));
    }
    if (String(row.userId) === String(userId)) summary.userVote = value;
  });
  return result;
};

export type StarRatingItem = { itemId: string; providerKey: string };
export type StarRatingSummary = {
  /** Mean stars across every traveler's rating of this item's provider; null until someone has rated it. */
  average: number | null;
  /** How many ratings the average is over. Internal: not sent to clients yet. */
  count: number;
  /** Ratings of 3 or more stars minus ratings below 3, the net thumbs that builds from before star ratings show. */
  net: number;
  /** What the requesting traveler gave this item (1-5), or null. */
  userStars: number | null;
};

/** Saves or changes a traveler's 1-5 star rating of an item, remembering when they last changed it. */
export const castStarRating = async (
  userId: string,
  tripId: string,
  itemType: VoteItemType,
  itemId: string,
  providerKey: string,
  stars: number,
  changedAt: Date = new Date()
): Promise<void> => {
  await getPool().query(
    `
      INSERT INTO item_star_ratings (user_id, item_type, item_id, trip_id, provider_key, stars, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
      ON CONFLICT (user_id, item_type, item_id)
      DO UPDATE SET stars = EXCLUDED.stars, provider_key = EXCLUDED.provider_key, updated_at = EXCLUDED.updated_at
    `,
    [userId, itemType, itemId, tripId, providerKey, stars, changedAt]
  );
};

export type LegacyThumbRating = { id: string; userId: string; tripId: string; itemType: VoteItemType; itemId: string; thumb: 1 | -1; changedAt: Date };

const LEGACY_RATING_TYPES = ['flight:rating', 'lodging:rating', 'activity:rating', 'car_rental:rating'];

/** Thumb ratings from before star ratings, for converting them (a thumb up becomes 5 stars, down becomes 1). */
export const listLegacyThumbRatings = async (limit = 500): Promise<LegacyThumbRating[]> => {
  const { rows } = await getPool().query(
    `SELECT id::text as "id", user_id::text as "userId", trip_id::text as "tripId", item_type as "itemType",
            item_id::text as "itemId", value::int as "value", updated_at as "changedAt"
     FROM item_votes WHERE item_type IN ($1, $2, $3, $4) LIMIT ${Math.max(1, Math.floor(limit))}`,
    LEGACY_RATING_TYPES
  );
  return rows.map((row: any) => ({
    id: String(row.id),
    userId: String(row.userId),
    tripId: String(row.tripId),
    itemType: String(row.itemType).replace(':rating', '') as VoteItemType,
    itemId: String(row.itemId),
    thumb: Number(row.value) === -1 ? -1 : 1,
    changedAt: row.changedAt ? new Date(row.changedAt) : new Date(),
  }));
};

/** Whether the traveler has already starred this item, so a converted thumb never overwrites a newer star rating. */
export const hasStarRating = async (userId: string, itemType: VoteItemType, itemId: string): Promise<boolean> => {
  const { rows } = await getPool().query(
    'SELECT 1 as "found" FROM item_star_ratings WHERE user_id = $1 AND item_type = $2 AND item_id = $3',
    [userId, itemType, itemId]
  );
  return rows.length > 0;
};

export const deleteLegacyThumbRatings = async (ids: string[]): Promise<void> => {
  for (const id of ids) await getPool().query('DELETE FROM item_votes WHERE id = $1', [id]);
};

export type LegacyItemRating = { userId: string; tripId: string; itemType: VoteItemType; itemId: string; stars: number; changedAt: Date };

/** Whole-star ratings kept per item in `item_ratings` before ratings were averaged by provider, for moving them over. */
export const listLegacyItemRatings = async (limit = 500): Promise<LegacyItemRating[]> => {
  const { rows } = await getPool().query(
    `SELECT user_id::text as "userId", trip_id::text as "tripId", item_type as "itemType", item_id::text as "itemId",
            stars::int as "stars", updated_at as "changedAt"
     FROM item_ratings LIMIT ${Math.max(1, Math.floor(limit))}`
  );
  return rows.map((row: any) => ({
    userId: String(row.userId),
    tripId: String(row.tripId),
    itemType: String(row.itemType) as VoteItemType,
    itemId: String(row.itemId),
    stars: Number(row.stars),
    changedAt: row.changedAt ? new Date(row.changedAt) : new Date(),
  }));
};

export const deleteLegacyItemRating = async (userId: string, itemType: VoteItemType, itemId: string): Promise<void> => {
  await getPool().query('DELETE FROM item_ratings WHERE user_id = $1 AND item_type = $2 AND item_id = $3', [userId, itemType, itemId]);
};

export const getStarRatingSummaries = async (
  userId: string,
  itemType: VoteItemType,
  items: StarRatingItem[]
): Promise<Record<string, StarRatingSummary>> => {
  const result: Record<string, StarRatingSummary> = {};
  items.forEach(({ itemId }) => { result[itemId] = { average: null, count: 0, net: 0, userStars: null }; });
  if (!items.length) return result;
  const p = getPool();
  const providerKeys = Array.from(new Set(items.map((item) => item.providerKey)));
  const providerMarks = providerKeys.map((_, index) => `$${index + 2}`).join(', ');
  const { rows: providerRows } = await p.query(
    `SELECT provider_key as "providerKey", AVG(stars)::float as "average", COUNT(*)::int as "count",
            SUM(CASE WHEN stars >= 3 THEN 1 ELSE -1 END)::int as "net"
     FROM item_star_ratings WHERE item_type = $1 AND provider_key IN (${providerMarks}) GROUP BY provider_key`,
    [itemType, ...providerKeys]
  );
  const byProvider = new Map<string, { average: number; count: number; net: number }>(
    providerRows.map((row: any) => [String(row.providerKey), { average: Number(row.average), count: Number(row.count), net: Number(row.net) }])
  );
  const itemIds = items.map((item) => item.itemId);
  const itemMarks = itemIds.map((_, index) => `$${index + 3}`).join(', ');
  const { rows: ownRows } = await p.query(
    `SELECT item_id as "itemId", stars::int as "stars" FROM item_star_ratings WHERE item_type = $1 AND user_id = $2 AND item_id IN (${itemMarks})`,
    [itemType, userId, ...itemIds]
  );
  const own = new Map<string, number>(ownRows.map((row: any) => [String(row.itemId), Number(row.stars)]));
  items.forEach(({ itemId, providerKey }) => {
    const provider = byProvider.get(providerKey);
    result[itemId] = { average: provider?.average ?? null, count: provider?.count ?? 0, net: provider?.net ?? 0, userStars: own.get(itemId) ?? null };
  });
  return result;
};

export type ActivityImageCacheEntry = { url: string | null; credit: string; pageUrl: string; checkedAt: Date };

/** What was found for each activity-name key already looked up; a null `url` means nothing suitable was found. */
export const getActivityImageCache = async (keys: string[]): Promise<Record<string, ActivityImageCacheEntry>> => {
  const unique = Array.from(new Set(keys.filter(Boolean)));
  if (!unique.length) return {};
  const { rows } = await getPool().query(
    `SELECT cache_key as "key", image_url as "url", credit, page_url as "pageUrl", checked_at as "checkedAt"
     FROM activity_image_cache WHERE cache_key IN (${unique.map((_, index) => `$${index + 1}`).join(', ')})`,
    unique
  );
  return Object.fromEntries(rows.map((row: any) => [String(row.key), {
    url: row.url ? String(row.url) : null, credit: String(row.credit ?? ''), pageUrl: String(row.pageUrl ?? ''), checkedAt: new Date(row.checkedAt),
  }]));
};

export const saveActivityImageCache = async (key: string, image: { url: string; credit: string; pageUrl: string } | null): Promise<void> => {
  await getPool().query(
    `INSERT INTO activity_image_cache (cache_key, image_url, credit, page_url, checked_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (cache_key) DO UPDATE SET image_url = EXCLUDED.image_url, credit = EXCLUDED.credit, page_url = EXCLUDED.page_url, checked_at = EXCLUDED.checked_at`,
    [key, image?.url ?? null, image?.credit ?? null, image?.pageUrl ?? null, new Date()]
  );
};

export const getItineraryDetailContext = async (
  detailId: string
): Promise<{ tripId: string; itineraryId: string } | null> => {
  const p = getPool();
  const { rows } = await p.query<{ tripId: string; itineraryId: string }>(
    `SELECT i.trip_id as "tripId", d.itinerary_id as "itineraryId"
     FROM itinerary_details d
     JOIN itineraries i ON i.id = d.itinerary_id
     WHERE d.id = $1`,
    [detailId]
  );
  return rows[0] ?? null;
};

export const castItineraryDetailReaction = async (
  userId: string,
  tripId: string,
  detailId: string,
  value: 1 | -1
): Promise<void> => {
  const p = getPool();
  await p.query(
    `
      INSERT INTO itinerary_detail_reactions (id, trip_id, detail_id, user_id, value, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
      ON CONFLICT (detail_id, user_id)
      DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `,
    [randomUUID(), tripId, detailId, userId, value]
  );
};

export const clearItineraryDetailReaction = async (
  userId: string,
  detailId: string
): Promise<void> => {
  const p = getPool();
  await p.query(
    `DELETE FROM itinerary_detail_reactions WHERE detail_id = $1 AND user_id = $2`,
    [detailId, userId]
  );
};

export const getItineraryDetailReactionSummaries = async (
  userId: string,
  detailIds: string[]
): Promise<Record<string, { score: number; upCount: number; downCount: number; userValue: 1 | -1 | null }>> => {
  const normalizedIds = Array.from(new Set((detailIds ?? []).map((id) => String(id).trim()).filter(Boolean)));
  const result: Record<string, { score: number; upCount: number; downCount: number; userValue: 1 | -1 | null }> = {};
  normalizedIds.forEach((id) => {
    result[id] = { score: 0, upCount: 0, downCount: 0, userValue: null };
  });
  if (!normalizedIds.length) return result;
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT detail_id::text as "detailId",
             COALESCE(SUM(value), 0)::int as "score",
             COALESCE(SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END), 0)::int as "upCount",
             COALESCE(SUM(CASE WHEN value = -1 THEN 1 ELSE 0 END), 0)::int as "downCount",
             MAX(CASE WHEN user_id = $1 THEN value ELSE NULL END)::int as "userValue"
      FROM itinerary_detail_reactions
      WHERE detail_id = ANY($2::uuid[])
      GROUP BY detail_id
    `,
    [userId, normalizedIds]
  );
  rows.forEach((row: any) => {
    result[row.detailId] = {
      score: Number(row.score) || 0,
      upCount: Number(row.upCount) || 0,
      downCount: Number(row.downCount) || 0,
      userValue: row.userValue === 1 || row.userValue === -1 ? row.userValue : null,
    };
  });
  return result;
};

const resolveTripCurrency = async (tripId: string): Promise<string> => {
  const p = getPool();
  const { rows } = await p.query<{ currency: string | null }>(`SELECT currency FROM trips WHERE id = $1`, [tripId]);
  return rows[0]?.currency ?? 'USD';
};

export const listExpenses = async (userId: string, tripId?: string | null): Promise<any[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT e.id,
             e.trip_id as "tripId",
             e.group_id as "groupId",
             e.user_id as "userId",
             to_char(e.expense_date, 'YYYY-MM-DD') as "expenseDate",
             e.category,
             e.amount::numeric as amount,
             e.currency,
             e.amount_in_trip_currency::numeric as "amountInTripCurrency",
             e.exchange_rate_to_trip_currency::numeric as "exchangeRateToTripCurrency",
             to_char(e.exchange_rate_date, 'YYYY-MM-DD') as "exchangeRateDate",
             COALESCE(e.payer_ids, '[]'::jsonb) as "payerIds",
             COALESCE(e.for_ids, '[]'::jsonb) as "forIds",
             e.for_shares as "forShares",
             e.source_type as "sourceType",
             e.source_id as "sourceId",
             e.vendor,
             e.notes,
             e.created_at as "createdAt"
      FROM expenses e
      JOIN trips t ON e.trip_id = t.id
      WHERE ($2::uuid IS NULL OR e.trip_id = $2)
        AND t.group_id IN (SELECT group_id FROM group_members WHERE user_id = $1)
      ORDER BY e.expense_date ASC, e.created_at DESC
    `,
    [userId, tripId ?? null]
  );
  const normalizeJsonArray = (value: any): string[] => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
      } catch (err) {
        return [];
      }
    }
    if (value && typeof value === 'object') {
      const keys = Object.keys(value);
      const numericKeys = keys.filter((key) => String(Number(key)) === key);
      if (numericKeys.length === keys.length) {
        return numericKeys
          .sort((a, b) => Number(a) - Number(b))
          .map((key) => value[key])
          .filter(Boolean);
      }
    }
    return [];
  };
  return rows.map((row: any) => ({
    ...row,
    payerIds: normalizeJsonArray(row.payerIds),
    forIds: normalizeJsonArray(row.forIds),
  }));
};

export const insertExpense = async (expense: {
  userId: string;
  tripId: string;
  groupId: string;
  expenseDate: string;
  category: string;
  amount: number;
  currency?: string | null;
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  exchangeRateDate?: string | null;
  payerIds?: string[];
  forIds?: string[];
  forShares?: Record<string, number> | null;
  sourceType?: string | null;
  sourceId?: string | null;
  vendor?: string | null;
  notes?: string | null;
  clientOperationId?: string | null;
}): Promise<any> => {
  const p = getPool();
  const id = randomUUID();
  const tripCurrency = await resolveTripCurrency(expense.tripId);
  const currency = expense.currency ?? tripCurrency;
  const amountInTripCurrency =
    expense.amountInTripCurrency ??
    (currency === tripCurrency ? expense.amount ?? 0 : null);
  const exchangeRateToTripCurrency =
    expense.exchangeRateToTripCurrency ??
    (currency === tripCurrency ? 1 : null);
  const { rows } = await p.query(
    `
      INSERT INTO expenses (
        id, trip_id, group_id, user_id, expense_date, category, amount, currency, amount_in_trip_currency, exchange_rate_to_trip_currency, exchange_rate_date,
        payer_ids, for_ids, source_type, source_id, vendor, notes, client_operation_id, for_shares
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::date, $12::jsonb, $13::jsonb, $14, $15, $16, $17, $18, $19::jsonb
      )
      RETURNING
        id,
        trip_id as "tripId",
        group_id as "groupId",
        user_id as "userId",
        to_char(expense_date, 'YYYY-MM-DD') as "expenseDate",
        category,
        amount::numeric as amount,
        currency,
        amount_in_trip_currency::numeric as "amountInTripCurrency",
        exchange_rate_to_trip_currency::numeric as "exchangeRateToTripCurrency",
        to_char(exchange_rate_date, 'YYYY-MM-DD') as "exchangeRateDate",
        COALESCE(payer_ids, '[]'::jsonb) as "payerIds",
        COALESCE(for_ids, '[]'::jsonb) as "forIds",
        for_shares as "forShares",
        source_type as "sourceType",
        source_id as "sourceId",
        vendor,
        notes,
        created_at as "createdAt"
    `,
    [
      id,
      expense.tripId,
      expense.groupId,
      expense.userId,
      expense.expenseDate,
      expense.category,
      expense.amount ?? 0,
      currency,
      amountInTripCurrency,
      exchangeRateToTripCurrency,
      expense.exchangeRateDate ?? null,
      JSON.stringify(expense.payerIds ?? []),
      JSON.stringify(expense.forIds ?? []),
      expense.sourceType ?? null,
      expense.sourceId ?? null,
      expense.vendor ?? null,
      expense.notes ?? null,
      expense.clientOperationId ?? null,
      expense.forShares ? JSON.stringify(expense.forShares) : null,
    ]
  );
  const row = rows[0] as any;
  return {
    ...row,
    payerIds: Array.isArray(row.payerIds) ? row.payerIds : [],
    forIds: Array.isArray(row.forIds) ? row.forIds : [],
  };
};

const getExpenseByClientOperation = async (clientOperationId: string): Promise<any | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT id,
             trip_id as "tripId",
             group_id as "groupId",
             user_id as "userId",
             to_char(expense_date, 'YYYY-MM-DD') as "expenseDate",
             category,
             amount::numeric as amount,
             currency,
             amount_in_trip_currency::numeric as "amountInTripCurrency",
             exchange_rate_to_trip_currency::numeric as "exchangeRateToTripCurrency",
             to_char(exchange_rate_date, 'YYYY-MM-DD') as "exchangeRateDate",
             COALESCE(payer_ids, '[]'::jsonb) as "payerIds",
             COALESCE(for_ids, '[]'::jsonb) as "forIds",
             for_shares as "forShares",
             source_type as "sourceType",
             source_id as "sourceId",
             vendor,
             notes,
             created_at as "createdAt"
      FROM expenses
      WHERE client_operation_id = $1
      LIMIT 1
    `,
    [clientOperationId]
  );
  const row = rows[0] as any;
  if (!row) return null;
  return {
    ...row,
    payerIds: Array.isArray(row.payerIds) ? row.payerIds : [],
    forIds: Array.isArray(row.forIds) ? row.forIds : [],
  };
};

// Create-once by (owner, operation id). The unique index makes concurrent retries race safely: the
// loser re-reads and returns the winner's row as a replay instead of failing or duplicating.
export const insertExpenseIdempotent = async (
  expense: Parameters<typeof insertExpense>[0],
  clientOperationId: string
): Promise<{ expense: any; replayed: boolean }> => {
  const existing = await getExpenseByClientOperation(clientOperationId);
  if (existing) return { expense: existing, replayed: true };
  try {
    const created = await insertExpense({ ...expense, clientOperationId });
    return { expense: created, replayed: false };
  } catch (err) {
    const raced = await getExpenseByClientOperation(clientOperationId);
    if (raced) return { expense: raced, replayed: true };
    throw err;
  }
};

export const updateExpense = async (
  expenseId: string,
  userId: string,
  expense: {
    tripId: string;
    expenseDate: string;
    category: string;
    amount: number;
    currency?: string | null;
    amountInTripCurrency?: number | null;
    exchangeRateToTripCurrency?: number | null;
    exchangeRateDate?: string | null;
    payerIds?: string[];
    forIds?: string[];
    forShares?: Record<string, number> | null;
    vendor?: string | null;
    notes?: string | null;
  }
): Promise<any | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      UPDATE expenses
      SET expense_date = $4,
          category = $5,
          amount = $6,
          currency = COALESCE($7, currency),
          amount_in_trip_currency = $8,
          exchange_rate_to_trip_currency = $9,
          exchange_rate_date = $10::date,
          payer_ids = $11::jsonb,
          for_ids = $12::jsonb,
          vendor = $13,
          notes = $14,
          for_shares = $15::jsonb
      WHERE id = $1
        AND trip_id = $2
        AND source_type IS NULL
        AND group_id IN (SELECT group_id FROM group_members WHERE user_id = $3)
      RETURNING id,
                trip_id as "tripId",
                group_id as "groupId",
                user_id as "userId",
                to_char(expense_date, 'YYYY-MM-DD') as "expenseDate",
                category,
                amount::numeric as amount,
                currency,
                amount_in_trip_currency::numeric as "amountInTripCurrency",
                exchange_rate_to_trip_currency::numeric as "exchangeRateToTripCurrency",
                to_char(exchange_rate_date, 'YYYY-MM-DD') as "exchangeRateDate",
                COALESCE(payer_ids, '[]'::jsonb) as "payerIds",
                COALESCE(for_ids, '[]'::jsonb) as "forIds",
                for_shares as "forShares",
                source_type as "sourceType",
                source_id as "sourceId",
                vendor,
                notes,
                created_at as "createdAt"
    `,
    [
      expenseId,
      expense.tripId,
      userId,
      expense.expenseDate,
      expense.category,
      expense.amount ?? 0,
      expense.currency ?? null,
      expense.amountInTripCurrency ?? null,
      expense.exchangeRateToTripCurrency ?? null,
      expense.exchangeRateDate ?? null,
      JSON.stringify(expense.payerIds ?? []),
      JSON.stringify(expense.forIds ?? []),
      expense.vendor ?? null,
      expense.notes ?? null,
      expense.forShares ? JSON.stringify(expense.forShares) : null,
    ]
  );
  const row = rows[0] as any;
  if (!row) return null;
  return {
    ...row,
    payerIds: Array.isArray(row.payerIds) ? row.payerIds : [],
    forIds: Array.isArray(row.forIds) ? row.forIds : [],
  };
};

export const upsertExpenseForSource = async (expense: {
  userId: string;
  tripId: string;
  groupId: string;
  expenseDate: string;
  category: string;
  amount: number;
  currency?: string | null;
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  exchangeRateDate?: string | null;
  payerIds?: string[];
  forIds?: string[];
  sourceType: string;
  sourceId: string;
  vendor?: string | null;
  notes?: string | null;
}): Promise<any> => {
  const p = getPool();
  const tripCurrency = await resolveTripCurrency(expense.tripId);
  const currency = expense.currency ?? tripCurrency;
  const amountInTripCurrency =
    expense.amountInTripCurrency ??
    (currency === tripCurrency ? expense.amount ?? 0 : null);
  const exchangeRateToTripCurrency =
    expense.exchangeRateToTripCurrency ??
    (currency === tripCurrency ? 1 : null);
  const { rows } = await p.query(
    `
      INSERT INTO expenses (
        id, trip_id, group_id, user_id, expense_date, category, amount, currency, amount_in_trip_currency, exchange_rate_to_trip_currency, exchange_rate_date,
        payer_ids, for_ids, source_type, source_id, vendor, notes
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::date, $12::jsonb, $13::jsonb, $14, $15, $16, $17
      )
      ON CONFLICT (source_type, source_id)
      DO UPDATE SET
        trip_id = EXCLUDED.trip_id,
        group_id = EXCLUDED.group_id,
        user_id = EXCLUDED.user_id,
        expense_date = EXCLUDED.expense_date,
        category = EXCLUDED.category,
        amount = EXCLUDED.amount,
        currency = EXCLUDED.currency,
        amount_in_trip_currency = EXCLUDED.amount_in_trip_currency,
        exchange_rate_to_trip_currency = EXCLUDED.exchange_rate_to_trip_currency,
        exchange_rate_date = EXCLUDED.exchange_rate_date,
        payer_ids = EXCLUDED.payer_ids,
        for_ids = EXCLUDED.for_ids,
        vendor = EXCLUDED.vendor,
        notes = EXCLUDED.notes
      RETURNING
        id,
        trip_id as "tripId",
        group_id as "groupId",
        user_id as "userId",
        to_char(expense_date, 'YYYY-MM-DD') as "expenseDate",
        category,
        amount::numeric as amount,
        currency,
        amount_in_trip_currency::numeric as "amountInTripCurrency",
        exchange_rate_to_trip_currency::numeric as "exchangeRateToTripCurrency",
        to_char(exchange_rate_date, 'YYYY-MM-DD') as "exchangeRateDate",
        COALESCE(payer_ids, '[]'::jsonb) as "payerIds",
        COALESCE(for_ids, '[]'::jsonb) as "forIds",
        for_shares as "forShares",
        source_type as "sourceType",
        source_id as "sourceId",
        vendor,
        notes,
        created_at as "createdAt"
    `,
    [
      randomUUID(),
      expense.tripId,
      expense.groupId,
      expense.userId,
      expense.expenseDate,
      expense.category,
      expense.amount ?? 0,
      currency,
      amountInTripCurrency,
      exchangeRateToTripCurrency,
      expense.exchangeRateDate ?? null,
      JSON.stringify(expense.payerIds ?? []),
      JSON.stringify(expense.forIds ?? []),
      expense.sourceType,
      expense.sourceId,
      expense.vendor ?? null,
      expense.notes ?? null,
    ]
  );
  const row = rows[0] as any;
  return {
    ...row,
    payerIds: Array.isArray(row.payerIds) ? row.payerIds : [],
    forIds: Array.isArray(row.forIds) ? row.forIds : [],
  };
};

export const deleteExpense = async (expenseId: string, userId: string): Promise<void> => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';
  if (useInMemory) {
    await p.query(`DELETE FROM expenses WHERE id = $1`, [expenseId]);
    return;
  }
  await p.query(
    `
      DELETE FROM expenses e
      USING trips t
      WHERE e.id = $1
        AND t.id = e.trip_id
        AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $2
        )
    `,
    [expenseId, userId]
  );
};

export const deleteExpenseForSource = async (sourceType: string, sourceId: string, userId: string): Promise<void> => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';
  if (useInMemory) {
    await p.query(`DELETE FROM expenses WHERE source_type = $1 AND source_id = $2`, [sourceType, sourceId]);
    return;
  }
  await p.query(
    `
      DELETE FROM expenses e
      USING trips t
      WHERE e.source_type = $1
        AND e.source_id = $2
        AND t.id = e.trip_id
        AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $3
        )
    `,
    [sourceType, sourceId, userId]
  );
};

export const listTripPayments = async (userId: string, tripId: string): Promise<any[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT tp.id,
             tp.trip_id as "tripId",
             tp.group_id as "groupId",
             tp.recorded_by as "recordedBy",
             tp.payer_id as "payerId",
             tp.receiver_id as "receiverId",
             to_char(tp.payment_date, 'YYYY-MM-DD') as "paymentDate",
             tp.amount_cents as "amountCents",
             tp.currency,
             tp.notes,
             tp.created_at as "createdAt"
      FROM trip_payments tp
      JOIN trips t ON tp.trip_id = t.id
      WHERE tp.trip_id = $2
        AND t.group_id IN (SELECT group_id FROM group_members WHERE user_id = $1)
      ORDER BY tp.payment_date DESC, tp.created_at DESC
    `,
    [userId, tripId]
  );
  return rows.map((row: any) => ({
    ...row,
    amountCents: Number(row.amountCents) || 0,
  }));
};

export const insertTripPayment = async (payment: {
  tripId: string;
  groupId: string;
  recordedBy: string;
  payerId: string;
  receiverId: string;
  paymentDate: string;
  amountCents: number;
  currency?: string | null;
  notes?: string | null;
}): Promise<any> => {
  const p = getPool();
  const id = randomUUID();
  const tripCurrency = await resolveTripCurrency(payment.tripId);
  const currency = payment.currency ?? tripCurrency ?? 'USD';
  const { rows } = await p.query(
    `
      INSERT INTO trip_payments (
        id, trip_id, group_id, recorded_by, payer_id, receiver_id, payment_date, amount_cents, currency, notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10)
      RETURNING
        id,
        trip_id as "tripId",
        group_id as "groupId",
        recorded_by as "recordedBy",
        payer_id as "payerId",
        receiver_id as "receiverId",
        to_char(payment_date, 'YYYY-MM-DD') as "paymentDate",
        amount_cents as "amountCents",
        currency,
        notes,
        created_at as "createdAt"
    `,
    [
      id,
      payment.tripId,
      payment.groupId,
      payment.recordedBy,
      payment.payerId,
      payment.receiverId,
      payment.paymentDate,
      payment.amountCents,
      currency,
      payment.notes ?? null,
    ]
  );
  const row = rows[0] as any;
  return { ...row, amountCents: Number(row.amountCents) || 0 };
};

export const deleteTripPayment = async (paymentId: string, userId: string): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query<{ id: string; tripId: string }>(
    `SELECT id, trip_id AS "tripId" FROM trip_payments WHERE id = $1 LIMIT 1`,
    [paymentId]
  );
  if (!rows.length) throw new Error('Payment not found');
  const authorized = await ensureUserInTrip(rows[0].tripId, userId);
  if (!authorized) throw new Error('Payment not found');
  await p.query(`DELETE FROM trip_payments WHERE id = $1`, [paymentId]);
};


export const shareFlight = async (
  flightId: string,
  ownerId: string,
  sharedEmail: string
): Promise<void> => {
  const p = getPool();


  const flight = await p.query(`SELECT 1 FROM flights WHERE id = $1 AND user_id = $2`, [flightId, ownerId]);
  if (!flight.rowCount) throw new Error('Flight not found');


  // Only someone who already has an account gets a stored share. Typing an address must never create one.
  const user = await findUserByEmail(sharedEmail);
  if (!user) return;

  await p.query(
    `INSERT INTO flight_shares (flight_id, user_id)
     VALUES ($1, $2)
     ON CONFLICT (flight_id, user_id) DO NOTHING`,
    [flightId, user.id]
  );
};

export const listGroupMembers = async (
  groupId: string,
  userId: string
): Promise<
  Array<{
    id: string;
    userId?: string | null;
    guestName?: string;
    email?: string;
    firstName?: string;
    lastName?: string;
    preferredAirport?: string | null;
    isGroupOwner?: boolean;
    status?: string;
    removedAt?: string | null;
  }>
> => {
  const p = getPool();
  const membership = await p.query(
    `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2 AND removed_at IS NULL`,
    [groupId, userId]
  );
  if (!membership.rowCount) throw new Error('Not authorized to view members');

  const { rows } = await p.query(
    `SELECT gm.id,
            gm.user_id as "userId",
            gm.guest_name as "guestName",
            COALESCE(u.email, gm.invite_email) as "email",
            COALESCE(gm.first_name, wu.first_name, wu_pending.first_name) as "firstName",
            COALESCE(gm.last_name, wu.last_name, wu_pending.last_name) as "lastName",
            COALESCE(wu.preferred_airport, wu_pending.preferred_airport) as "preferredAirport",
            CASE WHEN gm.user_id = g.owner_id THEN true ELSE false END as "isGroupOwner",
            gm.removed_at as "removedAt",
            CASE
              WHEN gm.removed_at IS NOT NULL THEN 'removed'
              WHEN gm.user_id IS NULL THEN 'pending'
              WHEN gm.invite_email IS NOT NULL AND gm.claimed_at IS NULL THEN 'pending'
              ELSE 'active'
            END as status
     FROM group_members gm
     JOIN groups g ON g.id = gm.group_id
     LEFT JOIN users u ON gm.user_id = u.id
     LEFT JOIN web_users wu ON gm.user_id = wu.id
     LEFT JOIN users u_pending ON gm.user_id IS NULL AND LOWER(u_pending.email) = LOWER(gm.invite_email)
     LEFT JOIN web_users wu_pending ON u_pending.id = wu_pending.id
     WHERE gm.group_id = $1 AND gm.removed_at IS NULL
     ORDER BY gm.created_at DESC`,
    [groupId]
  );
  const { rows: inviteRows } = await p.query(
    `SELECT gi.id,
            u.id as "userId",
            gi.invitee_email as "guestName",
            gi.invitee_email as "email",
            wu.first_name as "firstName",
            wu.last_name as "lastName",
            wu.preferred_airport as "preferredAirport",
            CASE WHEN u.id = g.owner_id THEN true ELSE false END as "isGroupOwner",
            gi.status
     FROM group_invites gi
     JOIN groups g ON g.id = gi.group_id
     LEFT JOIN users u ON LOWER(u.email) = LOWER(gi.invitee_email)
     LEFT JOIN web_users wu ON u.id = wu.id
     WHERE gi.group_id = $1 AND gi.status = 'pending'
     ORDER BY gi.created_at DESC`,
    [groupId]
  );
  const combined = [...rows, ...inviteRows];
  combined.forEach((m) => {
    if (!m.firstName && !m.lastName && m.guestName) {
      const parts = m.guestName.trim().split(/\s+/);
      if (parts.length >= 2) {
        m.firstName = parts[0];
        m.lastName = parts.slice(1).join(' ');
      }
    }
  });
  return combined;
};

export const listGroupsForUser = async (
  userId: string,
  sort: 'created' | 'name' = 'created'
): Promise<Array<Group & { members: GroupMember[]; invites: { id: string; inviteeEmail: string; status: string }[] }>> => {
  const p = getPool();
  const orderBy = sort === 'name' ? 'g.name ASC' : 'g.created_at DESC';

  const groupsResult = await p.query<Group>(
    `SELECT g.id, g.owner_id as "ownerId", g.name, g.created_at as "createdAt"
     FROM groups g
     JOIN group_members gm ON gm.group_id = g.id
     WHERE gm.user_id = $1 AND gm.removed_at IS NULL
     GROUP BY g.id, g.owner_id, g.name, g.created_at
     ORDER BY ${orderBy}`,
    [userId]
  );

  const groupIds = groupsResult.rows.map((g) => g.id);
  if (!groupIds.length) return [];

  const membersResult = await p.query<GroupMember>(
    `SELECT gm.id,
            gm.group_id as "groupId",
            gm.user_id as "userId",
            gm.guest_name as "guestName",
            COALESCE(gm.first_name, wu.first_name, wu_pending.first_name, u.first_name, u_pending.first_name) as "firstName",
            COALESCE(gm.last_name, wu.last_name, wu_pending.last_name, u.last_name, u_pending.last_name) as "lastName",
            gm.added_by as "addedBy",
            gm.created_at as "createdAt",
            COALESCE(wu.email, wu_pending.email, u.email, u_pending.email, gm.invite_email) as "userEmail",
            COALESCE(wu.email, wu_pending.email, u.email, u_pending.email, gm.invite_email) as "email"
     FROM group_members gm
     LEFT JOIN web_users wu ON gm.user_id = wu.id
     LEFT JOIN users u ON gm.user_id = u.id
     LEFT JOIN users u_pending ON gm.user_id IS NULL AND LOWER(u_pending.email) = LOWER(gm.invite_email)
     LEFT JOIN web_users wu_pending ON u_pending.id = wu_pending.id
     WHERE gm.group_id = ANY($1::uuid[])
     ORDER BY gm.created_at DESC`,
    [groupIds]
  );

  const invitesResult = await p.query<{ id: string; groupId: string; inviteeEmail: string; status: string }>(
    `SELECT gi.id, gi.group_id as "groupId", gi.invitee_email as "inviteeEmail", gi.status
     FROM group_invites gi
     WHERE gi.group_id = ANY($1::uuid[]) AND gi.status = 'pending'`,
    [groupIds]
  );

  const allUsers =
    process.env.USE_IN_MEMORY_DB === '1'
      ? ((await p.query<{ id: string; email: string }>('SELECT id, email FROM users'))).rows
      : [];

  return groupsResult.rows.map((g) => {
    let members = membersResult.rows
      .filter((m) => m.groupId === g.id)
      .map((m) => ({
        ...m,
        userEmail: (m as any).userEmail ?? null,
        email: (m as any).userEmail ?? null,
      }));

    if (process.env.USE_IN_MEMORY_DB === '1') {
      const userEmails = new Set(members.map((m) => m.userEmail).filter(Boolean));
      for (const u of allUsers as any[]) {
        if (!userEmails.has(u.email)) {
          members.push({
            id: u.id,
            groupId: g.id,
            userId: u.id,
            guestName: null,
            firstName: null,
            lastName: null,
            addedBy: g.ownerId,
            createdAt: new Date().toISOString(),
            userEmail: u.email,
            email: u.email,
          } as any);
        }
      }
    }

    return {
      ...g,
      members,
      invites: invitesResult.rows.filter((i) => i.groupId === g.id),
    };
  });
};

export const addGroupMember = async (
  ownerId: string,
  groupId: string,
  member: { email?: string; guestName?: string; firstName?: string; lastName?: string }
): Promise<{ inviteId?: string; email?: string }> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows: groupRows } = await client.query(
      `SELECT 1 FROM groups g
       WHERE g.id = $1
         AND (g.owner_id = $2 OR EXISTS (
           SELECT 1 FROM group_members gm WHERE gm.group_id = $1 AND gm.user_id = $2 AND gm.removed_at IS NULL
         ))`,
      [groupId, ownerId]
    );
    if (!groupRows.length) throw new Error('Group not found or not a member');

    const emailValue = member.email && member.email.trim();
    if (emailValue) {
      const normalizedEmail = emailValue.toLowerCase();
      const user = await findUserByEmail(normalizedEmail);
      const firstName = member.firstName?.trim() || null;
      const lastName = member.lastName?.trim() || null;
      if (user) {
        const { rowCount: activeMember } = await client.query(
          `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2 AND removed_at IS NULL LIMIT 1`,
          [groupId, user.id]
        );
        if (activeMember) {
          await client.query('COMMIT');
          return {};
        }

        const existingPending = await client.query(
          `SELECT id FROM group_members WHERE group_id = $1 AND invite_email = $2`,
          [groupId, normalizedEmail]
        );
        if (!existingPending.rowCount) {
          await client.query(
            `INSERT INTO group_members (id, group_id, invite_email, guest_name, first_name, last_name, added_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT DO NOTHING`,
            [randomUUID(), groupId, normalizedEmail, member.guestName ?? null, firstName, lastName, ownerId]
          );
        } else {
          await client.query(
            `UPDATE group_members
             SET removed_at = NULL,
                 guest_name = COALESCE($1, guest_name),
                 first_name = COALESCE($2, first_name),
                 last_name = COALESCE($3, last_name)
             WHERE id = $4`,
            [member.guestName ?? null, firstName, lastName, existingPending.rows[0].id]
          );
        }

        const existingInvite = await client.query(
          `SELECT id FROM group_invites WHERE group_id = $1 AND LOWER(invitee_email) = LOWER($2) AND status = 'pending'`,
          [groupId, normalizedEmail]
        );
        if (existingInvite.rowCount) {
          await client.query('COMMIT');
          return { inviteId: existingInvite.rows[0].id, email: normalizedEmail };
        }

        const inviteId = randomUUID();
        await client.query(
          `INSERT INTO group_invites (id, group_id, inviter_id, invitee_user_id, invitee_email, status)
           VALUES ($1, $2, $3, $4, $5, 'pending')
           ON CONFLICT DO NOTHING`,
          [inviteId, groupId, ownerId, user.id, normalizedEmail]
        );
        await client.query('COMMIT');
        return { inviteId, email: normalizedEmail };
      }

      const existingPending = await client.query(
        `SELECT id FROM group_members WHERE group_id = $1 AND invite_email = $2`,
        [groupId, normalizedEmail]
      );
      if (!existingPending.rowCount) {
        await client.query(
          `INSERT INTO group_members (id, group_id, invite_email, guest_name, first_name, last_name, added_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT DO NOTHING`,
          [randomUUID(), groupId, normalizedEmail, member.guestName ?? null, firstName, lastName, ownerId]
        );
      } else {
        await client.query(
          `UPDATE group_members
           SET removed_at = NULL,
               guest_name = COALESCE($1, guest_name),
               first_name = COALESCE($2, first_name),
               last_name = COALESCE($3, last_name)
           WHERE id = $4`,
          [member.guestName ?? null, firstName, lastName, existingPending.rows[0].id]
        );
      }

      const existingInvite = await client.query(
        `SELECT id FROM group_invites WHERE group_id = $1 AND LOWER(invitee_email) = LOWER($2) AND status = 'pending'`,
        [groupId, normalizedEmail]
      );
      if (existingInvite.rowCount) {
        await client.query('COMMIT');
        return { inviteId: existingInvite.rows[0].id, email: normalizedEmail };
      }

      const inviteId = randomUUID();
      await client.query(
        `INSERT INTO group_invites (id, group_id, inviter_id, invitee_user_id, invitee_email, status)
         VALUES ($1, $2, $3, $4, $5, 'pending')
         ON CONFLICT DO NOTHING`,
        [inviteId, groupId, ownerId, null, normalizedEmail]
      );
      await client.query('COMMIT');
      return { inviteId, email: normalizedEmail };
    }

    if (member.guestName && member.guestName.trim()) {
      const firstName = member.firstName?.trim() || null;
      const lastName = member.lastName?.trim() || null;
      await client.query(
        `INSERT INTO group_members (id, group_id, guest_name, first_name, last_name, added_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), groupId, member.guestName.trim(), firstName, lastName, ownerId]
      );
      await client.query('COMMIT');
      return {};
    }

    throw new Error('Provide an email or guest name');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const removeGroupMember = async (
  requesterId: string,
  groupId: string,
  memberId: string
): Promise<void> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows: groupRows } = await client.query(
      `SELECT owner_id as "ownerId" FROM groups WHERE id = $1`,
      [groupId]
    );
    if (!groupRows.length) throw new Error('Group not found');

    const { rowCount: isAuthorized } = await client.query(
      `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`,
      [groupId, requesterId]
    );
    if (!isAuthorized) throw new Error('Not authorized to remove members');

    const { rows: memberRows } = await client.query(
      `SELECT user_id as "userId" FROM group_members WHERE id = $1 AND group_id = $2`,
      [memberId, groupId]
    );
    if (!memberRows.length) throw new Error('Member not found');
    if (memberRows[0].userId === groupRows[0].ownerId) throw new Error('Owner cannot be removed');

    await client.query(
      `UPDATE group_members SET removed_at = NOW() WHERE id = $1 AND group_id = $2`,
      [memberId, groupId]
    );

    const { rows: requesterRows } = await client.query(
      `SELECT id FROM group_members WHERE group_id = $1 AND user_id = $2 AND removed_at IS NULL`,
      [groupId, requesterId]
    );

    const { rows: remainingMemberRows } = await client.query(
      `SELECT id FROM group_members WHERE group_id = $1 AND removed_at IS NULL`,
      [groupId]
    );
    const remainingIds = remainingMemberRows.map((r) => r.id);
    const { rows: tripRows } = await client.query(`SELECT id FROM trips WHERE group_id = $1`, [groupId]);
    const tripIds = tripRows.map((r) => r.id);
    const fallbackPayerId = requesterRows[0]?.id ?? remainingIds[0] ?? null;

    for (const tripId of tripIds) {
      await removeMemberFromTripItems(client, tripId, memberId, { leaving: false, fallbackPayerId });
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const removeGroupInvite = async (ownerId: string, inviteId: string): Promise<void> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT gi.group_id as "groupId", g.owner_id as "ownerId"
       FROM group_invites gi
       JOIN groups g ON gi.group_id = g.id
       WHERE gi.id = $1
       FOR UPDATE`,
      [inviteId]
    );
    if (!rows.length || rows[0].ownerId !== ownerId) {
      throw new Error('Invite not found or not authorized');
    }
    await client.query(`DELETE FROM group_invites WHERE id = $1`, [inviteId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const deleteGroup = async (ownerId: string, groupId: string): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT owner_id as "ownerId" FROM groups WHERE id = $1`, [groupId]);
  if (!rows.length || rows[0].ownerId !== ownerId) throw new Error('Group not found or not authorized');
  await p.query(`DELETE FROM groups WHERE id = $1`, [groupId]);
};

export const listTrips = async (userId: string): Promise<Array<Trip & { groupName: string }>> => {
  const p = getPool();
  if (process.env.USE_IN_MEMORY_DB === '1') {
    const { rows } = await p.query(
       `SELECT t.id,
              t.created_by as "createdBy",
              t.group_id as "groupId",
              t.name,
              t.description,
              t.notes,
              t.destination,
              COALESCE(t.location_ids, '[]'::jsonb) as "locationIds",
              COALESCE(t.must_see_attractions, '[]'::jsonb) as "mustSeeAttractions",
              t.start_date as "startDate",
              t.end_date as "endDate",
              t.start_month as "startMonth",
              t.start_year as "startYear",
              t.duration_days as "durationDays",
              t.currency as "currency",
              t.covered_by as "coveredBy",
              t.created_at as "createdAt",
              g.name as "groupName"
       FROM trips t
       JOIN groups g ON t.group_id = g.id
       LEFT JOIN trip_removals tr ON tr.trip_id = t.id AND tr.user_id = $1
       WHERE t.group_id IN (SELECT group_id FROM group_members WHERE user_id = $1 AND removed_at IS NULL)
         AND tr.trip_id IS NULL
       ORDER BY t.created_at DESC`,
      [userId]
    );
    return rows;
  }
  const { rows } = await p.query(
    `SELECT t.id,
              t.created_by as "createdBy",
            t.group_id as "groupId",
            t.name,
            t.description,
            t.notes,
            t.destination,
            COALESCE(t.location_ids, '[]'::jsonb) as "locationIds",
            COALESCE(t.must_see_attractions, '[]'::jsonb) as "mustSeeAttractions",
            t.start_date as "startDate",
            t.end_date as "endDate",
            t.start_month as "startMonth",
            t.start_year as "startYear",
            t.duration_days as "durationDays",
            t.currency as "currency",
            t.covered_by as "coveredBy",
            t.created_at as "createdAt",
            g.name as "groupName"
     FROM trips t
     JOIN groups g ON t.group_id = g.id
     LEFT JOIN trip_removals tr ON tr.trip_id = t.id AND tr.user_id = $1
     WHERE EXISTS (
       SELECT 1 FROM group_members gm WHERE gm.group_id = t.group_id AND gm.user_id = $1 AND gm.removed_at IS NULL
     )
       AND tr.trip_id IS NULL
     ORDER BY t.created_at DESC`,
    [userId]
  );
  return rows;
};

/** Extra options for createTrip. Agents create trips with a fixed id (a retry finds it) and must never reactivate a removed member. */
export interface CreateTripOptions {
  tripId?: string;
  requireActiveMember?: boolean;
}

export const createTrip = async (
  userId: string,
  groupId: string,
  name: string,
  details?: {
    description?: string | null;
    notes?: string | null;
    destination?: string | null;
    locationIds?: string[];
    mustSeeAttractions?: string[];
    startDate?: string | null;
    endDate?: string | null;
    startMonth?: number | null;
    startYear?: number | null;
    durationDays?: number | null;
    currency?: string | null;
  },
  options?: CreateTripOptions
): Promise<Trip> => {
  const p = getPool();
  const existing = await p.query(
    `SELECT id, removed_at FROM group_members WHERE group_id = $1 AND user_id = $2 LIMIT 1`,
    [groupId, userId]
  );
  if (options?.requireActiveMember && (!existing.rowCount || (existing.rows[0] as any).removed_at)) {
    throw new Error('Not an active member of this group');
  }
  if (existing.rowCount) {
    const removedAt = (existing.rows[0] as any).removed_at;
    if (removedAt) {
      await p.query(
        `UPDATE group_members
           SET removed_at = NULL, invite_email = NULL, claimed_at = NOW()
         WHERE group_id = $1 AND user_id = $2`,
        [groupId, userId]
      );
    }
  } else {
    await p.query(
      `INSERT INTO group_members (id, group_id, user_id, added_by)
       VALUES ($1, $2, $3, $3)`,
      [randomUUID(), groupId, userId]
    );
  }

  const id = options?.tripId ?? randomUUID();
  const { rows } = await p.query<Trip>(
    `INSERT INTO trips (id, group_id, name, description, notes, destination, location_ids, start_date, end_date, start_month, start_year, duration_days, currency, covered_by, must_see_attractions, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     RETURNING created_by as "createdBy", id,
               group_id as "groupId",
               name,
               description,
               notes,
               destination,
               COALESCE(location_ids, '[]'::jsonb) as "locationIds",
               COALESCE(must_see_attractions, '[]'::jsonb) as "mustSeeAttractions",
               start_date as "startDate",
               end_date as "endDate",
               start_month as "startMonth",
               start_year as "startYear",
               duration_days as "durationDays",
               currency,
               covered_by as "coveredBy",
               created_at as "createdAt"`,
    [
      id,
      groupId,
      name,
      details?.description ?? null,
      details?.notes ?? null,
      details?.destination ?? null,
      JSON.stringify(Array.isArray(details?.locationIds) ? details?.locationIds : []),
      details?.startDate ?? null,
      details?.endDate ?? null,
      details?.startMonth ?? null,
      details?.startYear ?? null,
      details?.durationDays ?? null,
      details?.currency ?? 'USD',
      {},
      JSON.stringify(Array.isArray(details?.mustSeeAttractions) ? details?.mustSeeAttractions : []),
      userId,
    ]
  );
  await ensureTripPackingListWithRunner(p, id);
  return rows[0];
};

export const deleteTrip = async (userId: string, tripId: string): Promise<void> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ groupId: string }>(
      `SELECT group_id as "groupId" FROM trips WHERE id = $1 FOR UPDATE`,
      [tripId]
    );
    if (!rows.length) throw new Error('Trip not found');
    const groupId = rows[0].groupId;

    const membership = await client.query(
      `SELECT gm.id
       FROM group_members gm
       WHERE gm.group_id = $1 AND gm.user_id = $2 AND gm.removed_at IS NULL`,
      [groupId, userId]
    );
    if (!membership.rowCount) throw new Error('Not authorized to delete this trip');
    const memberId = membership.rows[0].id;

    await client.query(
      `INSERT INTO trip_removals (trip_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (trip_id, user_id) DO NOTHING`,
      [tripId, userId]
    );

    await removeMemberFromTripItems(client, tripId, memberId, { leaving: true });

    const { rows: remainingMembers } = await client.query<{ user_id: string | null }>(
      `SELECT user_id FROM group_members WHERE group_id = $1 AND removed_at IS NULL`,
      [groupId]
    );
    const { rows: removalRows } = await client.query<{ user_id: string }>(
      `SELECT user_id FROM trip_removals WHERE trip_id = $1`,
      [tripId]
    );
    const removedSet = new Set(removalRows.map((r) => r.user_id));
    const activeCount = remainingMembers.filter((m) => m.user_id && !removedSet.has(m.user_id)).length;
    if (activeCount === 0) {
      await client.query(`DELETE FROM trips WHERE id = $1`, [tripId]);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const updateTripGroup = async (userId: string, tripId: string, newGroupId: string): Promise<Trip & { groupName: string }> => {
  const p = getPool();
  const tripRow = await p.query<{ groupId: string }>(
    `SELECT group_id as "groupId" FROM trips WHERE id = $1`,
    [tripId]
  );
  if (!tripRow.rowCount) throw new Error('Trip not found');

  // Must belong to current group
  const currentMembership = await p.query(
    `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`,
    [tripRow.rows[0].groupId, userId]
  );
  if (!currentMembership.rowCount) throw new Error('Not authorized to update this trip');

  // Must belong to target group
  const targetMembership = await p.query(
    `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`,
    [newGroupId, userId]
  );
  if (!targetMembership.rowCount) throw new Error('Not a member of the target group');

  const { rows } = await p.query<Trip & { groupName: string }>(
    `UPDATE trips
     SET group_id = $1
     WHERE id = $2
     RETURNING created_by as "createdBy", id,
       group_id as "groupId",
       name,
       description,
       destination,
       COALESCE(location_ids, '[]'::jsonb) as "locationIds",
       start_date as "startDate",
       end_date as "endDate",
       start_month as "startMonth",
       start_year as "startYear",
       duration_days as "durationDays",
       currency,
       covered_by as "coveredBy",
       created_at as "createdAt",
       (SELECT name FROM groups WHERE id = $1) as "groupName"`,
    [newGroupId, tripId]
  );

  return rows[0];
};

export const createGroupWithMembers = async (
  ownerId: string,
  name: string,
  members: Array<{ email?: string; guestName?: string }>
): Promise<{ groupId: string; invites: { id: string; email: string }[] }> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await ensureOwnerUserRow(client, ownerId);
    const groupId = randomUUID();

    await client.query(
      `INSERT INTO groups (id, owner_id, name) VALUES ($1, $2, $3)`,
      [groupId, ownerId, name]
    );

    // Owner is always a member
    await client.query(
      `INSERT INTO group_members (id, group_id, user_id, added_by) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), groupId, ownerId, ownerId]
    );

    const invites: { id: string; email: string }[] = [];

    for (const member of members) {
      const guestName = member.guestName?.trim();
      if (guestName) {
        await client.query(
          `INSERT INTO group_members (id, group_id, guest_name, added_by) VALUES ($1, $2, $3, $4)`,
          [randomUUID(), groupId, guestName, ownerId]
        );
        continue;
      }

      if (member.email && member.email.trim().length) {
        const normalizedEmail = member.email.trim().toLowerCase();
        const user = await findUserByEmail(normalizedEmail);
        const inviteId = randomUUID();
        await client.query(
          `INSERT INTO group_invites (id, group_id, inviter_id, invitee_user_id, invitee_email, status)
           VALUES ($1, $2, $3, $4, $5, 'pending')
           ON CONFLICT DO NOTHING`,
          [inviteId, groupId, ownerId, user?.id ?? null, normalizedEmail]
        );
        await client.query(
          `INSERT INTO group_members (id, group_id, invite_email, guest_name, added_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT DO NOTHING`,
          [randomUUID(), groupId, normalizedEmail, guestName ?? null, ownerId]
        );
        invites.push({ id: inviteId, email: normalizedEmail });
      }
    }

    await client.query('COMMIT');
    return { groupId, invites };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const createTripWithGroupAndMembers = async (payload: {
  ownerId: string;
  tripName: string;
  description?: string | null;
  notes?: string | null;
  destination?: string | null;
  locationIds?: string[];
  mustSeeAttractions?: string[];
  startDate?: string | null;
  endDate?: string | null;
  startMonth?: number | null;
  startYear?: number | null;
  durationDays?: number | null;
  currency?: string | null;
  members: Array<{ email?: string; guestName?: string }>;
}): Promise<{ trip: Trip; groupId: string; invites: { id: string; email: string }[] }> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await ensureOwnerUserRow(client, payload.ownerId);
    const groupId = randomUUID();
    const groupName = `Trip: ${payload.tripName} Group`;

    await client.query(`INSERT INTO groups (id, owner_id, name) VALUES ($1, $2, $3)`, [
      groupId,
      payload.ownerId,
      groupName,
    ]);
    await client.query(
      `INSERT INTO group_members (id, group_id, user_id, added_by) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), groupId, payload.ownerId, payload.ownerId]
    );

    const invites: { id: string; email: string }[] = [];
    for (const member of payload.members) {
      const hasEmail = member.email && member.email.trim().length > 0;
      if (hasEmail) {
        const email = member.email!.trim().toLowerCase();
        const user = await findUserByEmail(email);
        const inviteId = randomUUID();
        await client.query(
          `INSERT INTO group_invites (id, group_id, inviter_id, invitee_user_id, invitee_email, status)
           VALUES ($1, $2, $3, $4, $5, 'pending')
           ON CONFLICT DO NOTHING`,
          [inviteId, groupId, payload.ownerId, user?.id ?? null, email]
        );
        await client.query(
          `INSERT INTO group_members (id, group_id, invite_email, added_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT DO NOTHING`,
          [randomUUID(), groupId, email, payload.ownerId]
        );
        invites.push({ id: inviteId, email });
        continue;
      }

      if (member.guestName && member.guestName.trim().length) {
        await client.query(
          `INSERT INTO group_members (id, group_id, guest_name, added_by) VALUES ($1, $2, $3, $4)`,
          [randomUUID(), groupId, member.guestName.trim(), payload.ownerId]
        );
      }
    }

    const tripId = randomUUID();
    const { rows } = await client.query<Trip>(
      `INSERT INTO trips (id, group_id, name, description, notes, destination, location_ids, start_date, end_date, start_month, start_year, duration_days, currency, must_see_attractions, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING created_by as "createdBy", id,
                 group_id as "groupId",
                 name,
                 description,
                 notes,
                 destination,
                 COALESCE(location_ids, '[]'::jsonb) as "locationIds",
                 COALESCE(must_see_attractions, '[]'::jsonb) as "mustSeeAttractions",
                 start_date as "startDate",
                 end_date as "endDate",
                 start_month as "startMonth",
                 start_year as "startYear",
                 duration_days as "durationDays",
                 currency,
                 created_at as "createdAt"`,
      [
        tripId,
        groupId,
        payload.tripName,
        payload.description ?? null,
        payload.notes ?? null,
        payload.destination ?? null,
        JSON.stringify(Array.isArray(payload.locationIds) ? payload.locationIds : []),
        payload.startDate ?? null,
        payload.endDate ?? null,
        payload.startMonth ?? null,
        payload.startYear ?? null,
        payload.durationDays ?? null,
        payload.currency ?? 'USD',
        JSON.stringify(Array.isArray(payload.mustSeeAttractions) ? payload.mustSeeAttractions : []),
        payload.ownerId,
      ]
    );

    if (invites.length) {
      const inviteIds = invites.map((inv) => inv.id);
      await client.query(`UPDATE group_invites SET trip_id = $2 WHERE id = ANY($1::uuid[])`, [inviteIds, tripId]);
    }
    await ensureTripPackingListWithRunner(client, tripId);

    await client.query('COMMIT');
    return { trip: rows[0], groupId, invites };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const listGroupInvitesForUser = async (userId: string, email: string) => {
  const p = getPool();
  const useInMemory = process.env.USE_IN_MEMORY_DB === '1';
  if (useInMemory) {
    const { rows } = await p.query(
      `SELECT gi.id,
              gi.group_id as "groupId",
              gi.trip_id as "tripId",
              gi.inviter_id as "inviterId",
              gi.invitee_user_id as "inviteeUserId",
              gi.invitee_email as "inviteeEmail",
              gi.status,
              gi.created_at as "createdAt",
              g.name as "groupName",
              u.email as "inviterEmail",
              wu.first_name as "inviterFirstName",
              wu.last_name as "inviterLastName",
              t_explicit.id as "explicitTripId",
              t_explicit.name as "explicitTripName"
       FROM group_invites gi
       JOIN groups g ON gi.group_id = g.id
       JOIN users u ON gi.inviter_id = u.id
       LEFT JOIN web_users wu ON wu.id = u.id
       LEFT JOIN trips t_explicit ON t_explicit.id = gi.trip_id
       WHERE (gi.invitee_user_id = $1 OR LOWER(gi.invitee_email) = LOWER($2)) AND gi.status = 'pending'
       ORDER BY gi.created_at DESC`,
      [userId, email]
    );

    const missingTripGroups = Array.from(
      new Set(rows.filter((row: any) => !row.tripId).map((row: any) => row.groupId))
    );
    let fallbackByGroup = new Map<string, { id: string; name: string; createdAt?: string | null }>();
    if (missingTripGroups.length) {
      const { rows: tripRows } = await p.query(
        `SELECT id, name, group_id as "groupId", created_at as "createdAt"
         FROM trips
         WHERE group_id = ANY($1::uuid[])`,
        [missingTripGroups]
      );
      for (const trip of tripRows) {
        const existing = fallbackByGroup.get(trip.groupId as string);
        if (!existing) {
          fallbackByGroup.set(trip.groupId as string, { id: trip.id, name: trip.name, createdAt: trip.createdAt });
          continue;
        }
        const existingDate = new Date(existing.createdAt ?? 0).getTime();
        const candidateDate = new Date(trip.createdAt ?? 0).getTime();
        if (candidateDate >= existingDate) {
          fallbackByGroup.set(trip.groupId as string, { id: trip.id, name: trip.name, createdAt: trip.createdAt });
        }
      }
    }

    return rows.map((row: any) => {
      const fallback = row.tripId ? null : fallbackByGroup.get(row.groupId);
      return {
        id: row.id,
        groupId: row.groupId,
        tripId: row.tripId ?? null,
        inviterId: row.inviterId,
        inviteeUserId: row.inviteeUserId ?? null,
        inviteeEmail: row.inviteeEmail,
        status: row.status,
        createdAt: row.createdAt,
        groupName: row.groupName,
        inviterEmail: row.inviterEmail,
        inviterFirstName: row.inviterFirstName,
        inviterLastName: row.inviterLastName,
        resolvedTripId: row.tripId ?? fallback?.id ?? null,
        resolvedTripName: row.tripId ? row.explicitTripName : fallback?.name ?? null,
      };
    });
  }

  const { rows } = await p.query(
    `SELECT gi.id,
            gi.group_id as "groupId",
            gi.trip_id as "tripId",
            gi.inviter_id as "inviterId",
            gi.invitee_user_id as "inviteeUserId",
            gi.invitee_email as "inviteeEmail",
            gi.status,
            gi.created_at as "createdAt",
            g.name as "groupName",
            u.email as "inviterEmail",
            wu.first_name as "inviterFirstName",
            wu.last_name as "inviterLastName",
            COALESCE(t_explicit.id, t_fallback.id) as "resolvedTripId",
            COALESCE(t_explicit.name, t_fallback.name) as "resolvedTripName"
     FROM group_invites gi
     JOIN groups g ON gi.group_id = g.id
     JOIN users u ON gi.inviter_id = u.id
     LEFT JOIN web_users wu ON wu.id = u.id
     LEFT JOIN trips t_explicit ON t_explicit.id = gi.trip_id
     LEFT JOIN LATERAL (
        SELECT id, name FROM trips WHERE group_id = gi.group_id ORDER BY created_at DESC LIMIT 1
     ) t_fallback ON t_explicit.id IS NULL
     WHERE (gi.invitee_user_id = $1 OR LOWER(gi.invitee_email) = LOWER($2)) AND gi.status = 'pending'
     ORDER BY gi.created_at DESC`,
    [userId, email]
  );
  return rows;
};

export const attachInviteToTrip = async (inviteId: string, tripId: string): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE group_invites SET trip_id = $2 WHERE id = $1`, [inviteId, tripId]);
};

/** Takes a person off one trip's items; items they were not on are untouched. See planMemberRemoval. */
const removeMemberFromTripItems = async (
  client: any,
  tripId: string,
  memberId: string,
  mode: { leaving: true } | { leaving: false; fallbackPayerId: string | null }
): Promise<void> => {
  const apply = async (
    table: string,
    peopleColumn: string,
    payersColumn: string,
    options: Parameters<typeof planMemberRemoval>[2]
  ) => {
    const { rows } = await client.query(
      `SELECT id, ${peopleColumn} as "people", ${payersColumn} as "payers" FROM ${table} WHERE trip_id = $1`,
      [tripId]
    );
    for (const row of rows as Array<{ id: string; people: unknown; payers: unknown }>) {
      const outcome = planMemberRemoval(row, memberId, options);
      if (outcome.action === 'delete') {
        await client.query(`DELETE FROM ${table} WHERE id = $1`, [row.id]);
      } else if (outcome.action === 'update') {
        await client.query(
          `UPDATE ${table} SET ${peopleColumn} = $2::jsonb, ${payersColumn} = $3::jsonb WHERE id = $1`,
          [row.id, JSON.stringify(outcome.people), JSON.stringify(outcome.payers)]
        );
      }
    }
  };
  const fallbackPayerId = mode.leaving ? null : mode.fallbackPayerId;
  await apply('flights', 'passenger_ids', 'paid_by', { ...MEMBER_ITEM_RULES.flights, fallbackPayerId });
  await apply('lodgings', 'traveler_ids', 'paid_by', { ...MEMBER_ITEM_RULES.lodgings, fallbackPayerId });
  await apply('tours', 'traveler_ids', 'paid_by', { ...MEMBER_ITEM_RULES.tours, fallbackPayerId });
  await apply('car_rentals', 'traveler_ids', 'paid_by', { ...MEMBER_ITEM_RULES.car_rentals, fallbackPayerId });
  if (mode.leaving) {
    await apply('expenses', 'for_ids', 'payer_ids', { deleteWithoutPeople: true, deleteWithoutPayers: true });
  }
};

export const rejectGroupInvite = async (inviteId: string, userId: string, email?: string): Promise<void> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{
      groupId: string;
      tripId: string | null;
      inviteeEmail: string;
    }>(
      `SELECT group_id as "groupId",
              trip_id as "tripId",
              invitee_email as "inviteeEmail"
       FROM group_invites
       WHERE id = $1 AND (invitee_user_id = $2 OR ($3 IS NOT NULL AND LOWER(invitee_email) = LOWER($3)))
       FOR UPDATE`,
      [inviteId, userId, email ?? null]
    );
    if (!rows.length) throw new Error('Invite not found');
    const invite = rows[0];

    const { rows: memberRows } = await client.query<{ id: string }>(
      `SELECT id FROM group_members
       WHERE group_id = $1
         AND removed_at IS NULL
         AND (
           user_id = $2
           OR (invite_email IS NOT NULL AND LOWER(invite_email) = LOWER($3))
         )
       LIMIT 1`,
      [invite.groupId, userId, invite.inviteeEmail]
    );
    const memberId = memberRows[0]?.id ?? null;

    const tripId = invite.tripId
      ? invite.tripId
      : (await client.query<{ id: string }>(
          `SELECT id FROM trips WHERE group_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [invite.groupId]
        )).rows[0]?.id ?? null;

    if (memberId && tripId) {
      await removeMemberFromTripItems(client, tripId, memberId, { leaving: true });
      await client.query(`UPDATE group_members SET removed_at = NOW() WHERE id = $1`, [memberId]);
    } else if (memberId) {
      await client.query(`UPDATE group_members SET removed_at = NOW() WHERE id = $1`, [memberId]);
    }

    await client.query(`DELETE FROM group_invites WHERE id = $1`, [inviteId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const acceptGroupInvite = async (inviteId: string, userId: string, email?: string): Promise<void> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id,
              group_id as "groupId",
              inviter_id as "inviterId",
              invitee_email as "inviteeEmail",
              status
       FROM group_invites
       WHERE id = $1 AND (invitee_user_id = $2 OR ($3 IS NOT NULL AND LOWER(invitee_email) = LOWER($3)))
       FOR UPDATE`,
      [inviteId, userId, email ?? null]
    );

    if (!rows.length) {
      throw new Error('Invite not found');
    }
    const invite = rows[0] as { groupId: string; inviterId: string; status: string; inviteeEmail: string };
    if (invite.status !== 'pending') {
      throw new Error('Invite already processed');
    }

    const updated = await client.query(
      `UPDATE group_members
         SET user_id = $1, invite_email = NULL, claimed_at = NOW(), removed_at = NULL
       WHERE group_id = $2 AND invite_email = (
         SELECT invitee_email FROM group_invites WHERE id = $3
       ) AND user_id IS NULL`,
      [userId, invite.groupId, inviteId]
    );
    if (!updated.rowCount) {
      await client.query(
        `INSERT INTO group_members (id, group_id, user_id, added_by, claimed_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (group_id, user_id) DO NOTHING`,
        [randomUUID(), invite.groupId, userId, invite.inviterId]
      );
    }

    await client.query(
      `UPDATE group_invites
       SET status = 'accepted', invitee_user_id = $2
       WHERE id = $1`,
      [inviteId, userId]
    );
    await mergeUserPackingListIntoGroupTripsWithRunner(client, invite.groupId, userId);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const claimInvitesForUser = async (email: string, userId: string): Promise<void> => {
  const p = getPool();
  const normalizedEmail = normalizeEmail(email);
  await p.query(
    `UPDATE group_invites
     SET invitee_user_id = $1
     WHERE invitee_user_id IS NULL AND LOWER(invitee_email) = LOWER($2)`,
    [userId, normalizedEmail]
  );
  await p.query(
    `UPDATE trip_share_invites
     SET invitee_user_id = $1,
         updated_at = NOW()
     WHERE invitee_user_id IS NULL
       AND status = 'pending'
       AND LOWER(invitee_email) = LOWER($2)
       AND (expires_at IS NULL OR expires_at > NOW()::timestamp)`,
    [userId, normalizedEmail]
  );
};

export const getAirportByIataCode = async (iataCode: string): Promise<{ iataCode: string; name: string; city: string; country: string; lat: number | null; lng: number | null } | null> => {
  const p = getPool();
  const { rows } = await p.query<any>(
    `SELECT iata_code, name, city, country, lat, lng FROM airports WHERE iata_code = $1 LIMIT 1`,
    [iataCode.toUpperCase()]
  );
  if (!rows.length) return null;
  return { iataCode: rows[0].iata_code, name: rows[0].name, city: rows[0].city ?? '', country: rows[0].country ?? '', lat: rows[0].lat, lng: rows[0].lng };
};

export const searchFlightLocations = async (userId: string, query: string): Promise<string[]> => {
  const p = getPool();
  const like = `%${query.toLowerCase()}%`;
  const { rows } = await p.query<{ label: string }>(
    `SELECT DISTINCT
        CASE
          WHEN a.iata_code IS NOT NULL THEN
            COALESCE(NULLIF(a.city, ''), a.name, a.iata_code) || ' (' || a.iata_code || ')'
          ELSE a.name
        END as label
     FROM airports a
     WHERE LOWER(a.iata_code) LIKE $1
        OR LOWER(a.city) LIKE $1
        OR LOWER(a.name) LIKE $1
     ORDER BY label
     LIMIT $2`,
    [like, AIRPORT_SEARCH_RESULT_LIMIT]
  );
  const dbResults = rows.map((r) => r.label).filter(Boolean);
  return mergeAirportSearchResults(dbResults, query);
};

const toLocationRecord = (row: any): LocationRecord => {
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  return {
    id: row.id,
    sourceType: row.sourceType,
    category: row.category ?? payload.category ?? null,
    name: row.name,
    address: row.address ?? payload.address ?? null,
    visitorCount: payload.visitorCount ?? null,
    climate: payload.climate ?? null,
    priceLevel: payload.priceLevel ?? null,
    bestMonth: payload.bestMonth ?? null,
    editorialSummary: payload.editorialSummary ?? null,
    popularityTier: payload.popularityTier ?? null,
    unesco: payload.unesco ?? null,
    rating: payload.rating ?? null,
    userRatingCount: payload.userRatingCount ?? null,
    websiteUri: payload.websiteUri ?? null,
    googleMapsUri: payload.googleMapsUri ?? null,
    keywords: Array.isArray(payload.keywords) ? payload.keywords : [],
    sourceFile: row.sourceFile ?? null,
    sourceRowHash: row.sourceRowHash ?? null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : undefined,
  };
};

const toAttractionCatalogEntry = (row: any): AttractionCatalogEntry => {
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const rawTags = Array.isArray(payload.interestTags) ? payload.interestTags : [];
  const tags = rawTags.map((tag: unknown) => String(tag).trim()).filter(Boolean) as AttractionCatalogEntry['interestTags'];
  const lat = Number(payload.lat);
  const lon = Number(payload.lon);
  return {
    id: row.id,
    destinationKey: String(payload.destinationKey ?? '').trim(),
    destinationDisplayName: String(payload.destinationDisplayName ?? '').trim(),
    country: typeof payload.country === 'string' ? payload.country : null,
    stateProvince: typeof payload.stateProvince === 'string' ? payload.stateProvince : null,
    name: row.name,
    rank: Number(payload.rank) || 999,
    activityType: String(payload.activityType ?? 'Tour') as AttractionCatalogEntry['activityType'],
    interestTags: tags,
    sourceUrl: typeof payload.sourceUrl === 'string' ? payload.sourceUrl : null,
    sourceLabel: typeof payload.sourceLabel === 'string' ? payload.sourceLabel : null,
    snippet: typeof payload.snippet === 'string' ? payload.snippet : null,
    sourceCount: Number(payload.sourceCount) || undefined,
    budgetTier:
      typeof payload.budgetTier === 'string' ? (payload.budgetTier as AttractionCatalogEntry['budgetTier']) : undefined,
    sitelinks: Number(payload.sitelinks) || null,
    qid: typeof payload.qid === 'string' ? payload.qid : null,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    popularityScore: payload.popularityScore != null && Number.isFinite(Number(payload.popularityScore)) ? Number(payload.popularityScore) : null,
    primaryTag: typeof payload.primaryTag === 'string' ? payload.primaryTag as AttractionCatalogEntry['primaryTag'] : null,
    wikipediaTitle: typeof payload.wikipediaTitle === 'string' ? payload.wikipediaTitle : null,
    wikipediaPageId: payload.wikipediaPageId != null && Number.isFinite(Number(payload.wikipediaPageId)) ? Number(payload.wikipediaPageId) : null,
    wikipediaSummary: typeof payload.wikipediaSummary === 'string' ? payload.wikipediaSummary : null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
};

const toAttractionShortlistBlob = (row: any): AttractionShortlistBlob | null => {
  const payload = row?.payload && typeof row.payload === 'object' ? row.payload : {};
  const destinationKey = String(payload.destinationKey ?? '').trim();
  const dateKey = String(payload.dateKey ?? '').trim();
  const promptBlock = String(payload.promptBlock ?? '').trim();
  if (!destinationKey || !dateKey || !promptBlock) return null;
  return {
    id: row.id,
    destinationKey,
    destinationDisplayName: String(payload.destinationDisplayName ?? '').trim(),
    dateKey,
    promptBlock,
    compact: String(payload.compact ?? ''),
    itemCount: Number(payload.itemCount) || 0,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
};

const toShortlistBlobId = (destinationKey: string, dateKey: string): string => {
  const clean = (value: string) =>
    String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  return `attr-blob:${clean(destinationKey)}:${clean(dateKey)}`.slice(0, 180);
};

const toDurationMetadataId = (destinationKey: string, name: string): string => {
  const clean = (value: string) =>
    String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  return `attr-dur:${clean(destinationKey)}:${clean(name)}`.slice(0, 180);
};

const toAttractionDurationMetadata = (row: any): AttractionDurationMetadata | null => {
  const payload = row?.payload && typeof row.payload === 'object' ? row.payload : {};
  const destinationKey = String(payload.destinationKey ?? '').trim();
  const name = String(payload.name ?? '').trim();
  const estimatedDurationMinutes = Number(payload.estimatedDurationMinutes);
  if (!destinationKey || !name || !Number.isFinite(estimatedDurationMinutes)) return null;
  return {
    id: row.id,
    destinationKey,
    destinationDisplayName: String(payload.destinationDisplayName ?? '').trim(),
    name,
    activityType: String(payload.activityType ?? 'Tour') as AttractionDurationMetadata['activityType'],
    estimatedDurationMinutes,
    durationSource: payload.durationSource === 'override' ? 'override' : 'heuristic',
    requiresPreOrderTickets: Boolean(payload.requiresPreOrderTickets),
    preOrderNotes: typeof payload.preOrderNotes === 'string' ? payload.preOrderNotes : null,
    description: typeof payload.description === 'string' ? payload.description : null,
    descriptionSource:
      payload.descriptionSource === 'wikipedia' || payload.descriptionSource === 'catalog_snippet'
        ? payload.descriptionSource
        : null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
};

export const searchLocations = async (
  _userId: string,
  query: string,
  sourceTypes?: Array<'country_region' | 'city'>,
  limit = 15
): Promise<LocationRecord[]> => {
  const trimmed = String(query ?? '').trim().toLowerCase();
  if (!trimmed) return [];
  const p = getPool();
  const safeLimit = Math.min(Math.max(Number(limit) || 15, 1), 50);
  const types = Array.isArray(sourceTypes) ? sourceTypes.filter(Boolean) : [];
  const pattern = `%${trimmed}%`;
  const { rows } = await p.query(
    `SELECT id,
            source_type as "sourceType",
            category,
            name,
            address,
            payload,
            source_file as "sourceFile",
            source_row_hash as "sourceRowHash",
            updated_at as "updatedAt"
       FROM locations
      WHERE (LOWER(search_name) LIKE $1 OR LOWER(name) LIKE $1 OR LOWER(COALESCE(address, '')) LIKE $1)
        ${types.length ? `AND source_type IN (${types.map((_, i) => `$${i + 4}`).join(', ')})` : ''}
      ORDER BY
        CASE WHEN LOWER(name) = $2 THEN 0 ELSE 1 END,
        name ASC
      LIMIT $3`,
    [pattern, trimmed, safeLimit, ...types]
  );
  return rows.map(toLocationRecord);
};

export const getLocationsByIds = async (_userId: string, ids: string[]): Promise<LocationRecord[]> => {
  const normalized = Array.from(new Set((ids ?? []).map((id) => String(id).trim()).filter(Boolean)));
  if (!normalized.length) return [];
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id,
            source_type as "sourceType",
            category,
            name,
            address,
            payload,
            source_file as "sourceFile",
            source_row_hash as "sourceRowHash",
            updated_at as "updatedAt"
       FROM locations
      WHERE id IN (${normalized.map((_, i) => `$${i + 1}`).join(', ')})`,
    normalized
  );
  const byId = new Map(rows.map((row: any) => [row.id, toLocationRecord(row)]));
  return normalized.map((id) => byId.get(id)).filter(Boolean) as LocationRecord[];
};

export const upsertLocation = async (data: {
  place_id: string;
  name: string;
  address?: string;
  lat?: number;
  lng?: number;
  types?: string[];
  image_url?: string | null;
}): Promise<LocationRecord> => {
  const p = getPool();
  const id = data.place_id;
  const name = data.name;
  const address = data.address ?? null;
  const searchName = name.toLowerCase();

  let sourceType = 'city';
  if (data.types?.includes('country')) sourceType = 'country_region';
  else if (data.types?.includes('administrative_area_level_1')) sourceType = 'country_region';

  const payload: any = {
    lat: data.lat,
    lng: data.lng,
    types: data.types,
    googleMapsUri: `https://www.google.com/maps/place/?q=place_id:${id}`,
  };
  if (data.image_url) {
    payload.image_url = data.image_url;
  }

  // pg-mem doesn't support jsonb concatenation (||), so we handle it manually in memory mode.
  if (process.env.USE_IN_MEMORY_DB === '1') {
    const existing = await p.query('SELECT payload FROM locations WHERE id = $1', [id]);
    if (existing.rows.length > 0) {
      const oldPayload = existing.rows[0].payload || {};
      const newPayload = { ...oldPayload, ...payload };
      await p.query(
        `UPDATE locations SET name = $2, address = $3, search_name = $4, payload = $5, updated_at = NOW() WHERE id = $1`,
        [id, name, address, searchName, JSON.stringify(newPayload)]
      );
      const { rows } = await p.query('SELECT * FROM locations WHERE id = $1', [id]);
      return toLocationRecord(rows[0]);
    }
  }

  const query = `INSERT INTO locations (id, source_type, name, address, search_name, payload, updated_at) VALUES ($1, $2, $3, $4, $5, $6, NOW()) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, search_name = EXCLUDED.search_name, payload = locations.payload || EXCLUDED.payload, updated_at = NOW() RETURNING *`;
  const { rows } = await p.query(query, [id, sourceType, name, address, searchName, JSON.stringify(payload)]);
  return toLocationRecord(rows[0]);
};

export const listAttractionCatalogEntries = async (
  _userId: string,
  destinationKey: string,
  limit = 20
): Promise<AttractionCatalogEntry[]> => {
  const key = String(destinationKey ?? '').trim().toLowerCase();
  if (!key) return [];
  const p = getPool();
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 2000);
  const { rows } = await p.query(
    `SELECT id, name, payload, updated_at as "updatedAt"
       FROM locations
      WHERE source_type = 'attraction'
        AND LOWER(COALESCE(payload->>'destinationKey', '')) = $1
      ORDER BY
        COALESCE((payload->>'rank')::int, 999) ASC,
        name ASC
      LIMIT $2`,
    [key, safeLimit]
  );
  return rows.map(toAttractionCatalogEntry);
};

export const upsertAttractionCatalogEntry = async (entry: AttractionCatalogEntry): Promise<AttractionCatalogEntry> => {
  const p = getPool();
  const payload = {
    destinationKey: entry.destinationKey,
    destinationDisplayName: entry.destinationDisplayName,
    country: entry.country ?? null,
    stateProvince: entry.stateProvince ?? null,
    rank: Number(entry.rank) || 999,
    activityType: entry.activityType,
    interestTags: Array.isArray(entry.interestTags) ? entry.interestTags : [],
    sourceUrl: entry.sourceUrl ?? null,
    sourceLabel: entry.sourceLabel ?? null,
    snippet: entry.snippet ?? null,
    sourceCount: Number(entry.sourceCount) || 1,
    budgetTier: entry.budgetTier ?? 'paid',
    sitelinks: Number(entry.sitelinks) || null,
    qid: entry.qid ?? null,
    lat: Number.isFinite(Number(entry.lat)) ? Number(entry.lat) : null,
    lon: Number.isFinite(Number(entry.lon)) ? Number(entry.lon) : null,
    popularityScore: entry.popularityScore != null && Number.isFinite(Number(entry.popularityScore)) ? Number(entry.popularityScore) : null,
    primaryTag: entry.primaryTag ?? null,
    wikipediaTitle: entry.wikipediaTitle ?? null,
    wikipediaPageId: entry.wikipediaPageId != null && Number.isFinite(Number(entry.wikipediaPageId)) ? Number(entry.wikipediaPageId) : null,
    wikipediaSummary: entry.wikipediaSummary ?? null,
    updatedAt: entry.updatedAt,
  };
  const searchName = `${entry.name} ${entry.destinationDisplayName} ${entry.country ?? ''} ${entry.stateProvince ?? ''}`.toLowerCase();
  const { rows } = await p.query(
    `INSERT INTO locations (id, source_type, category, name, address, search_name, payload, updated_at)
     VALUES ($1, 'attraction', 'attraction', $2, NULL, $3, $4::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET
       source_type = 'attraction',
       category = 'attraction',
       name = EXCLUDED.name,
       search_name = EXCLUDED.search_name,
       payload = locations.payload || EXCLUDED.payload,
       updated_at = NOW()
     RETURNING id, name, payload, updated_at as "updatedAt"`,
    [entry.id, entry.name, searchName, JSON.stringify(payload)]
  );
  return toAttractionCatalogEntry(rows[0]);
};

export const getAttractionShortlistBlob = async (
  _userId: string,
  destinationKey: string,
  dateKey: string
): Promise<AttractionShortlistBlob | null> => {
  const key = String(destinationKey ?? '').trim().toLowerCase();
  const date = String(dateKey ?? '').trim();
  if (!key || !date) return null;
  const id = toShortlistBlobId(key, date);
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, payload, updated_at as "updatedAt"
       FROM locations
      WHERE id = $1
        AND source_type = 'attraction_shortlist_blob'
      LIMIT 1`,
    [id]
  );
  if (!rows.length) return null;
  return toAttractionShortlistBlob(rows[0]);
};

export const upsertAttractionShortlistBlob = async (entry: AttractionShortlistBlob): Promise<AttractionShortlistBlob> => {
  const p = getPool();
  const payload = {
    destinationKey: entry.destinationKey,
    destinationDisplayName: entry.destinationDisplayName,
    dateKey: entry.dateKey,
    promptBlock: entry.promptBlock,
    compact: entry.compact,
    itemCount: Number(entry.itemCount) || 0,
    updatedAt: entry.updatedAt,
  };
  const searchName = `${entry.destinationDisplayName} ${entry.dateKey} attraction shortlist`.toLowerCase();
  const { rows } = await p.query(
    `INSERT INTO locations (id, source_type, category, name, address, search_name, payload, updated_at)
     VALUES ($1, 'attraction_shortlist_blob', 'attraction_shortlist_blob', $2, NULL, $3, $4::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET
       source_type = 'attraction_shortlist_blob',
       category = 'attraction_shortlist_blob',
       name = EXCLUDED.name,
       search_name = EXCLUDED.search_name,
       payload = locations.payload || EXCLUDED.payload,
       updated_at = NOW()
     RETURNING id, payload, updated_at as "updatedAt"`,
    [entry.id, entry.destinationDisplayName, searchName, JSON.stringify(payload)]
  );
  const parsed = toAttractionShortlistBlob(rows[0]);
  if (!parsed) {
    throw new Error('Failed to parse attraction shortlist blob after upsert.');
  }
  return parsed;
};

const toItineraryPlanCacheEntry = (row: any): ItineraryPlanCacheEntry | null => {
  const payload = row?.payload && typeof row.payload === 'object' ? row.payload : {};
  if (!payload.cacheKey || !['route', 'day', 'binding_plan'].includes(payload.stage) || !payload.signature || !payload.dependencyFingerprint) return null;
  return {
    id: row.id, cacheKey: String(payload.cacheKey), stage: payload.stage, signature: String(payload.signature),
    dependencyFingerprint: String(payload.dependencyFingerprint), payload: payload.value,
    compression: payload.compression,
    fragments: Array.isArray(payload.fragments) ? payload.fragments : [], expiresAt: String(payload.expiresAt),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
};

export const getItineraryPlanCacheEntry = async (cacheKey: string): Promise<ItineraryPlanCacheEntry | null> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT id, payload, updated_at as "updatedAt" FROM locations WHERE id = $1 AND source_type = 'itinerary_plan_cache' LIMIT 1`, [cacheKey]);
  return rows.length ? toItineraryPlanCacheEntry(rows[0]) : null;
};

export const upsertItineraryPlanCacheEntry = async (entry: ItineraryPlanCacheEntry): Promise<ItineraryPlanCacheEntry> => {
  const p = getPool();
  const payload = {
    cacheKey: entry.cacheKey,
    stage: entry.stage,
    signature: entry.signature,
    dependencyFingerprint: entry.dependencyFingerprint,
    value: entry.payload,
    compression: entry.compression ?? 'none',
    fragments: entry.fragments ?? [],
    expiresAt: entry.expiresAt,
  };
  const { rows } = await p.query(
    `INSERT INTO locations (id, source_type, category, name, search_name, payload, updated_at)
     VALUES ($1, 'itinerary_plan_cache', 'itinerary_plan_cache', $2, $2, $3::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
     RETURNING id, payload, updated_at as "updatedAt"`,
    [entry.id, entry.cacheKey, JSON.stringify(payload)]
  );
  const parsed = toItineraryPlanCacheEntry(rows[0]);
  if (!parsed) throw new Error('Failed to parse itinerary plan cache entry after upsert.');
  return parsed;
};

// ---------------------------------------------------------------------------
// Itinerary cache v2 corpus: authored ActivityBlocks and LocationProfiles
// (server/migrations/20260815_add_itinerary_cache_v2_tables.sql). The full
// validated object is stored as payload_json; the first-class columns exist
// so `listItineraryCacheBlocksForLocation` / catalog-summary queries don't
// need to unpack JSONB for every row.
// ---------------------------------------------------------------------------

export const upsertItineraryCacheBlock = async (block: ActivityBlock, releaseId: string): Promise<void> => {
  const parsed = ActivityBlockSchema.parse(block);
  const p = getPool();
  await p.query(
    `INSERT INTO itinerary_blocks
       (block_id, location_id, zone_id, role, category, title, payload_json, interest_weights, energy_cost, duration_typical, source, release_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12, NOW())
     ON CONFLICT (block_id) DO UPDATE SET
       location_id = EXCLUDED.location_id, zone_id = EXCLUDED.zone_id, role = EXCLUDED.role,
       category = EXCLUDED.category, title = EXCLUDED.title, payload_json = EXCLUDED.payload_json,
       interest_weights = EXCLUDED.interest_weights, energy_cost = EXCLUDED.energy_cost,
       duration_typical = EXCLUDED.duration_typical, source = EXCLUDED.source,
       release_id = EXCLUDED.release_id, updated_at = NOW()`,
    [
      parsed.block_id, parsed.location_id, parsed.zone_id, parsed.role, parsed.category, parsed.title,
      JSON.stringify(parsed), JSON.stringify(parsed.interest_weights), parsed.energy_cost,
      parsed.duration_minutes.typical, parsed.source, releaseId,
    ]
  );
};

export const listItineraryCacheBlocksForLocation = async (locationId: string, releaseId?: string): Promise<ActivityBlock[]> => {
  const p = getPool();
  const params: unknown[] = [locationId];
  let releaseClause = '';
  if (releaseId) {
    params.push(releaseId);
    releaseClause = ` AND release_id = $${params.length}`;
  }
  const { rows } = await p.query(
    `SELECT payload_json FROM itinerary_blocks WHERE location_id = $1${releaseClause} ORDER BY block_id`,
    params
  );
  return rows
    .map((row: any) => ActivityBlockSchema.safeParse(typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : row.payload_json))
    .filter((result: ReturnType<typeof ActivityBlockSchema.safeParse>): result is { success: true; data: ActivityBlock } => result.success)
    .map((result) => result.data);
};

export const countItineraryCacheBlocksByLocation = async (): Promise<Array<{ locationId: string; releaseId: string; blockCount: number }>> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT location_id as "locationId", release_id as "releaseId", COUNT(*)::int as "blockCount"
     FROM itinerary_blocks GROUP BY location_id, release_id ORDER BY location_id`
  );
  return rows;
};

export const upsertItineraryCacheLocationProfile = async (profile: LocationProfile, releaseId: string): Promise<void> => {
  const parsed = LocationProfileSchema.parse(profile);
  const p = getPool();
  await p.query(
    `INSERT INTO itinerary_location_profiles (location_id, name, location_type, payload_json, release_id, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, NOW())
     ON CONFLICT (location_id) DO UPDATE SET
       name = EXCLUDED.name, location_type = EXCLUDED.location_type, payload_json = EXCLUDED.payload_json,
       release_id = EXCLUDED.release_id, updated_at = NOW()`,
    [parsed.location_id, parsed.name, parsed.location_type, JSON.stringify(parsed), releaseId]
  );
};

export const getItineraryCacheLocationProfile = async (locationId: string): Promise<LocationProfile | null> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT payload_json FROM itinerary_location_profiles WHERE location_id = $1 LIMIT 1`, [locationId]);
  if (!rows.length) return null;
  const raw = rows[0].payload_json;
  const parsed = LocationProfileSchema.safeParse(typeof raw === 'string' ? JSON.parse(raw) : raw);
  return parsed.success ? parsed.data : null;
};

export const getAttractionDurationMetadata = async (
  _userId: string,
  destinationKey: string,
  name: string
): Promise<AttractionDurationMetadata | null> => {
  const key = String(destinationKey ?? '').trim().toLowerCase();
  const cleanName = String(name ?? '').trim().toLowerCase();
  if (!key || !cleanName) return null;
  const id = toDurationMetadataId(key, cleanName);
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, payload, updated_at as "updatedAt"
       FROM locations
      WHERE id = $1
        AND source_type = 'attraction_duration_metadata'
      LIMIT 1`,
    [id]
  );
  if (!rows.length) return null;
  return toAttractionDurationMetadata(rows[0]);
};

export const listAttractionDurationMetadataByDestination = async (
  _userId: string,
  destinationKey: string
): Promise<AttractionDurationMetadata[]> => {
  const key = String(destinationKey ?? '').trim().toLowerCase();
  if (!key) return [];
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, payload, updated_at as "updatedAt"
       FROM locations
      WHERE source_type = 'attraction_duration_metadata'
        AND LOWER(COALESCE(payload->>'destinationKey', '')) = $1`,
    [key]
  );
  return rows.map(toAttractionDurationMetadata).filter(Boolean) as AttractionDurationMetadata[];
};

// Manual cache-invalidation trigger (plan §2C "Maintainability" requirement):
// lets an operator bust the activityContext/duration-metadata cache for a
// single attraction (name + destinationKey) or an entire destination
// (destinationKey only) without a code deploy. Returns the number of rows
// removed so the caller/admin UI can confirm something actually happened.
export const deleteAttractionDurationMetadata = async (
  destinationKey: string,
  name?: string | null
): Promise<number> => {
  const key = String(destinationKey ?? '').trim().toLowerCase();
  if (!key) return 0;
  const p = getPool();
  if (name && String(name).trim()) {
    const id = toDurationMetadataId(key, String(name).trim().toLowerCase());
    const { rowCount } = await p.query(
      `DELETE FROM locations WHERE id = $1 AND source_type = 'attraction_duration_metadata'`,
      [id]
    );
    return rowCount ?? 0;
  }
  const { rowCount } = await p.query(
    `DELETE FROM locations
      WHERE source_type = 'attraction_duration_metadata'
        AND LOWER(COALESCE(payload->>'destinationKey', '')) = $1`,
    [key]
  );
  return rowCount ?? 0;
};

export const upsertAttractionDurationMetadata = async (
  entry: AttractionDurationMetadata
): Promise<AttractionDurationMetadata> => {
  const p = getPool();
  const id = toDurationMetadataId(entry.destinationKey, entry.name);
  const payload = {
    destinationKey: entry.destinationKey,
    destinationDisplayName: entry.destinationDisplayName,
    name: entry.name,
    activityType: entry.activityType,
    estimatedDurationMinutes: Number(entry.estimatedDurationMinutes) || 0,
    durationSource: entry.durationSource ?? 'heuristic',
    requiresPreOrderTickets: Boolean(entry.requiresPreOrderTickets),
    preOrderNotes: entry.preOrderNotes ?? null,
    description: entry.description ?? null,
    descriptionSource: entry.descriptionSource ?? null,
    updatedAt: entry.updatedAt,
  };
  const searchName = `${entry.name} ${entry.destinationDisplayName} attraction duration`.toLowerCase();
  const { rows } = await p.query(
    `INSERT INTO locations (id, source_type, category, name, address, search_name, payload, updated_at)
     VALUES ($1, 'attraction_duration_metadata', 'attraction_duration_metadata', $2, NULL, $3, $4::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET
       source_type = 'attraction_duration_metadata',
       category = 'attraction_duration_metadata',
       name = EXCLUDED.name,
       search_name = EXCLUDED.search_name,
       payload = locations.payload || EXCLUDED.payload,
       updated_at = NOW()
     RETURNING id, payload, updated_at as "updatedAt"`,
    [id, entry.name, searchName, JSON.stringify(payload)]
  );
  const parsed = toAttractionDurationMetadata(rows[0]);
  if (!parsed) {
    throw new Error('Failed to parse attraction duration metadata after upsert.');
  }
  return parsed;
};

const clampTraitLevel = (level?: number | null): number => {
  const parsed = Number(level);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(Math.max(Math.round(parsed), 1), 5);
};

export const listTraits = async (userId: string): Promise<Trait[]> => {
  const p = getPool();
  const { rows } = await p.query<Trait>(
    `SELECT id,
            user_id as "userId",
            name,
            level,
            notes,
            created_at as "createdAt"
     FROM traits
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId]
  );
  return rows;
};

export const createTrait = async (userId: string, name: string, level?: number, notes?: string): Promise<Trait> => {
  const p = getPool();
  const safeLevel = clampTraitLevel(level ?? null);
  try {
    const { rows } = await p.query<Trait>(
      `INSERT INTO traits (id, user_id, name, level, notes)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id as "userId", name, level, notes, created_at as "createdAt"`,
      [randomUUID(), userId, name.trim(), safeLevel, notes ?? null]
    );
    return rows[0];
  } catch (err: any) {
    if (err?.code === '23505') {
      const dup = new Error('Trait already exists for this user');
      (dup as any).code = 'TRAIT_EXISTS';
      throw dup;
    }
    throw err;
  }
};

export const updateTrait = async (
  userId: string,
  traitId: string,
  updates: { name?: string; level?: number; notes?: string | null }
): Promise<Trait> => {
  const p = getPool();
  const nextLevel = updates.level !== undefined ? clampTraitLevel(updates.level) : undefined;
  const { rows } = await p.query<Trait>(
    `UPDATE traits
     SET name = COALESCE($1, name),
         level = COALESCE($2, level),
         notes = CASE WHEN $6 THEN $3 ELSE notes END
     WHERE id = $4 AND user_id = $5
     RETURNING id, user_id as "userId", name, level, notes, created_at as "createdAt"`,
    [
      updates.name?.trim() ?? null,
      nextLevel ?? null,
      updates.notes ?? null,
      traitId,
      userId,
      updates.notes !== undefined,
    ]
  );
  if (!rows.length) throw new Error('Trait not found');
  return rows[0];
};

export const deleteTrait = async (userId: string, traitId: string): Promise<void> => {
  const p = getPool();
  const result = await p.query(`DELETE FROM traits WHERE id = $1 AND user_id = $2`, [traitId, userId]);
  if (!result.rowCount) throw new Error('Trait not found');
};

export const refreshAirportsDaily = async (): Promise<void> => {
  const p = getPool();
  let data: any[] = [];
  try {
    data = await downloadAirportDatasetForDailyRefresh();
  } catch (err) {
    logError('Failed to download airports dataset, falling back to local file', err);
    try {
      const localPath = path.resolve(__dirname, '../data/airport_codes.json');
      if (fs.existsSync(localPath)) {
        data = JSON.parse(fs.readFileSync(localPath, 'utf8'));
        logInfo(`[airports] Loaded ${Array.isArray(data) ? data.length : 0} airports from local fallback`);
      }
    } catch (localErr) {
      logError('Failed to load local airports fallback', localErr);
      return;
    }
  }

  const filtered = normalizeAirportDataset(data).map((airport) => ({
    iata_code: airport.iata_code,
    name: airport.name,
    city: airport.city,
    country: airport.country,
    lat: airport.lat,
    lng: airport.lng,
  }));

  if (!filtered.length) {
    console.warn('[airports] no records to process');
    return;
  }

  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const chunkSize = 500;
    for (let i = 0; i < filtered.length; i += chunkSize) {
      const chunk = filtered.slice(i, i + chunkSize);
      const values: any[] = [];
      const placeholders = chunk
        .map((row, idx) => {
          const base = idx * 6;
          values.push(row.iata_code, row.name, row.city, row.country, row.lat, row.lng);
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, NOW())`;
        })
        .join(',');
      await client.query(
        `INSERT INTO airports (iata_code, name, city, country, lat, lng, updated_at)
         VALUES ${placeholders}
         ON CONFLICT (iata_code) DO UPDATE SET iata_code = EXCLUDED.iata_code, name = EXCLUDED.name, city = EXCLUDED.city, country = EXCLUDED.country, lat = EXCLUDED.lat, lng = EXCLUDED.lng, updated_at = NOW()`,
        values
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    logError('Failed to refresh airports', err);
  } finally {
    client.release();
  }
};

export const searchUsersByEmail = async (
  query: string,
  requesterUserId: string
): Promise<Array<Pick<User, 'id' | 'email' | 'provider'>>> => {
  const normalized = query.trim().toLowerCase();
  if (!normalized || !requesterUserId) return [];
  const p = getPool();

  const [coMembersRes, familyRes, fellowRes] = await Promise.all([
    p.query<{ userId: string }>(
      `SELECT DISTINCT gm2.user_id AS "userId"
       FROM group_members gm1
       JOIN group_members gm2 ON gm2.group_id = gm1.group_id
       WHERE gm1.user_id = $1
         AND gm1.removed_at IS NULL
         AND gm2.user_id IS NOT NULL
         AND gm2.removed_at IS NULL`,
      [requesterUserId]
    ),
    p.query<{ requesterId: string; relativeId: string }>(
      `SELECT requester_id AS "requesterId", relative_id AS "relativeId"
       FROM family_relationships
       WHERE status = 'accepted'
         AND (requester_id = $1 OR relative_id = $1)`,
      [requesterUserId]
    ),
    p.query<{ email: string }>(
      `SELECT LOWER(email) AS email
       FROM fellow_travelers
       WHERE owner_id = $1
         AND email IS NOT NULL
         AND TRIM(email) <> ''`,
      [requesterUserId]
    ),
  ]);

  const allowedUserIds = new Set<string>([requesterUserId]);
  for (const row of coMembersRes.rows) {
    if (row.userId) allowedUserIds.add(row.userId);
  }
  for (const row of familyRes.rows) {
    if (row.requesterId) allowedUserIds.add(row.requesterId);
    if (row.relativeId) allowedUserIds.add(row.relativeId);
  }
  const fellowEmails = Array.from(new Set(fellowRes.rows.map((r) => r.email.trim()).filter(Boolean)));
  if (fellowEmails.length) {
    const emailPlaceholders = fellowEmails.map((_, idx) => `$${idx + 1}`).join(', ');
    const [byPrimary, byVerifiedAlt] = await Promise.all([
      p.query<{ id: string }>(`SELECT id FROM users WHERE LOWER(email) IN (${emailPlaceholders})`, fellowEmails),
      p.query<{ userId: string }>(
        `SELECT user_id AS "userId" FROM user_emails WHERE email_normalized IN (${emailPlaceholders}) AND is_verified = TRUE`,
        fellowEmails
      ),
    ]);
    for (const row of byPrimary.rows) allowedUserIds.add(row.id);
    for (const row of byVerifiedAlt.rows) allowedUserIds.add(row.userId);
  }

  const allowedList = Array.from(allowedUserIds);
  const idPlaceholders = allowedList.map((_, idx) => `$${idx + 1}`).join(', ');
  const [usersRes, webUsersRes, emailsRes] = await Promise.all([
    p.query<{ id: string; email: string; provider: User['provider']; firstName: string | null; lastName: string | null }>(
      `SELECT id, email, provider, first_name AS "firstName", last_name AS "lastName"
       FROM users
       WHERE id IN (${idPlaceholders})`,
      allowedList
    ),
    p.query<{ id: string; firstName: string | null; lastName: string | null }>(
      `SELECT id, first_name AS "firstName", last_name AS "lastName"
       FROM web_users
       WHERE id IN (${idPlaceholders})`,
      allowedList
    ),
    p.query<{ userId: string; email: string; isVerified: boolean }>(
      `SELECT user_id AS "userId", email, is_verified AS "isVerified"
       FROM user_emails
       WHERE user_id IN (${idPlaceholders})`,
      allowedList
    ),
  ]);

  const webById = new Map(webUsersRes.rows.map((row) => [row.id, row] as const));
  const emailsByUser = new Map<string, string[]>();
  for (const row of emailsRes.rows) {
    if (!row.isVerified && row.userId !== requesterUserId) continue;
    const list = emailsByUser.get(row.userId) ?? [];
    list.push(row.email);
    emailsByUser.set(row.userId, list);
  }

  return usersRes.rows
    .filter((u) => {
      const wu = webById.get(u.id);
      const first = (wu?.firstName ?? u.firstName ?? '').trim();
      const last = (wu?.lastName ?? u.lastName ?? '').trim();
      const fullName = `${first} ${last}`.trim();
      const haystack = [
        u.email ?? '',
        first,
        last,
        fullName,
        ...(emailsByUser.get(u.id) ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalized);
    })
    .sort((a, b) => a.id.localeCompare(b.id) || (a.email ?? '').localeCompare(b.email ?? ''))
    .slice(0, 10)
    .map((u) => ({ id: u.id, email: u.email, provider: u.provider }));
};

export const listTraitsForGroupTrip = async (
  userId: string,
  tripId: string
): Promise<Array<{ userId: string; name: string; traits: string[] }>> => {
  const p = getPool();
  const tripRows = await p.query<{ groupId: string }>(`SELECT group_id as "groupId" FROM trips WHERE id = $1`, [tripId]);
  if (!tripRows.rowCount) throw new Error('Trip not found');
  const membership = await p.query(`SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`, [
    tripRows.rows[0].groupId,
    userId,
  ]);
  if (!membership.rowCount) throw new Error('Not authorized for this trip');

  const { rows } = await p.query<
    { userId: string; email: string | null; firstName: string | null; lastName: string | null; trait: string | null }
  >(
    `SELECT gm.user_id as "userId",
            u.email,
            wu.first_name as "firstName",
            wu.last_name as "lastName",
            t.name as trait
     FROM group_members gm
     JOIN trips t2 ON t2.group_id = gm.group_id AND t2.id = $1
     LEFT JOIN users u ON u.id = gm.user_id
     LEFT JOIN web_users wu ON wu.id = gm.user_id
     LEFT JOIN traits t ON t.user_id = gm.user_id
     ORDER BY gm.created_at ASC`,
    [tripId]
  );

  const map = new Map<string, { userId: string; name: string; traits: string[] }>();
  for (const row of rows) {
    const displayName = row.firstName?.trim() || row.email || 'Traveler';
    if (!map.has(row.userId)) {
      map.set(row.userId, { userId: row.userId, name: displayName, traits: [] });
    }
    if (row.trait) {
      map.get(row.userId)!.traits.push(row.trait);
    }
  }
  return Array.from(map.values());
};

export const getUserDemographics = async (
  userId: string
): Promise<{ age: number | null; gender: string | null }> => {
  const p = getPool();
  const { rows } = await p.query<{ age: number | null; gender: string | null }>(
    `SELECT age, gender FROM web_users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  return rows[0] ?? { age: null, gender: null };
};

export const saveUserDemographics = async (
  userId: string,
  data: { age?: number | null; gender?: string | null } = {}
): Promise<void> => {
  const p = getPool();
  const { age = null, gender = null } = data;
  await p.query(
    `UPDATE web_users SET age = $1, gender = $2 WHERE id = $3`,
    [age ?? null, gender ?? null, userId]
  );
};

export const listItineraries = async (userId: string): Promise<Array<Itinerary & { tripName: string }>> => {
  const p = getPool();
  // Uses LEFT JOIN + IS NOT NULL rather than `EXISTS (...) OR EXISTS (...)`
  // with correlated subqueries against two different outer tables — pg-mem
  // (the in-memory adapter used in tests) fails to resolve the outer alias
  // in that shape with "column ... does not exist". DISTINCT guards against
  // a duplicate row in the rare case a user is both a group member and a
  // trip follower for the same trip.
  const { rows } = await p.query(
    `SELECT DISTINCT i.id,
            i.trip_id as "tripId",
            i.destination,
            i.days,
            i.budget,
            i.plan_markdown as "planMarkdown",
            i.created_at as "createdAt",
            t.name as "tripName"
     FROM itineraries i
     JOIN trips t ON t.id = i.trip_id
     JOIN groups g ON g.id = t.group_id
     LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $1 AND gm.removed_at IS NULL
     LEFT JOIN trip_followers tf ON tf.trip_id = t.id AND tf.follower_user_id = $1
     WHERE gm.user_id IS NOT NULL OR tf.follower_user_id IS NOT NULL
     ORDER BY i.created_at DESC`,
    [userId]
  );
  return rows;
};

// Sets the AI generation's narrative markdown on an itinerary record — a deliberately narrow,
// single-purpose setter (rather than folding this into updateItineraryRecord, which requires
// re-passing destination/days/budget) since itineraryAsyncService calls this once right after
// persisting the structured details/generatedItems, independent of any manual edits to those
// other fields.
export const setItineraryPlanMarkdown = async (userId: string, itineraryId: string, planMarkdown: string | null): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query<{ tripId: string }>(
    `SELECT trip_id as "tripId" FROM itineraries WHERE id = $1`,
    [itineraryId]
  );
  if (!rows.length) throw new Error('Itinerary not found');
  const membership = await ensureUserInTrip(rows[0].tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');
  await p.query(`UPDATE itineraries SET plan_markdown = $1 WHERE id = $2`, [planMarkdown, itineraryId]);
};

export const createItineraryRecord = async (
  userId: string,
  tripId: string,
  destination: string,
  days: number,
  budget?: number | null
): Promise<Itinerary & { tripName: string }> => {
  const p = getPool();
  const membership = await ensureUserInTrip(tripId, userId);
  if (!membership) throw new Error('You must belong to the trip group to save an itinerary');
  const dupe = await p.query(
    `SELECT 1 FROM itineraries
     WHERE trip_id = $1 AND LOWER(destination) = LOWER($2) AND days = $3::integer AND COALESCE(budget,0) = COALESCE($4::numeric,0)
     LIMIT 1`,
    [tripId, destination.trim(), Math.max(1, Math.round(days)), budget ?? null]
  );
  if (dupe.rowCount) {
    const err = new Error('Itinerary already exists for this trip');
    (err as any).code = 'ITINERARY_EXISTS';
    throw err;
  }
  const { rows } = await p.query(
    `INSERT INTO itineraries (id, trip_id, destination, days, budget)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, trip_id as "tripId", destination, days, budget, plan_markdown as "planMarkdown", created_at as "createdAt",
               (SELECT name FROM trips WHERE id = $2) as "tripName"`,
    [randomUUID(), tripId, destination.trim(), Math.max(1, Math.round(days)), budget ?? null]
  );
  return rows[0];
};

export const deleteItineraryRecord = async (userId: string, itineraryId: string): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query<{ tripId: string }>(
    `SELECT trip_id as "tripId" FROM itineraries WHERE id = $1`,
    [itineraryId]
  );
  if (!rows.length) throw new Error('Itinerary not found');
  const membership = await ensureUserInTrip(rows[0].tripId, userId);
  if (!membership) throw new Error('Not authorized to delete this itinerary');
  await p.query(`DELETE FROM itineraries WHERE id = $1`, [itineraryId]);
};

export const updateItineraryRecord = async (
  userId: string,
  itineraryId: string,
  destination: string,
  days: number,
  budget?: number | null
): Promise<Itinerary & { tripName: string }> => {
  const p = getPool();
  const { rows } = await p.query<{ tripId: string }>(
    `SELECT trip_id as "tripId" FROM itineraries WHERE id = $1`,
    [itineraryId]
  );
  if (!rows.length) throw new Error('Itinerary not found');
  const tripId = rows[0].tripId;
  const membership = await ensureUserInTrip(tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');

  const dupe = await p.query(
    `SELECT 1 FROM itineraries
     WHERE trip_id = $1 AND LOWER(destination) = LOWER($2) AND days = $3 AND COALESCE(budget,0) = COALESCE($4,0)
       AND id <> $5
     LIMIT 1`,
    [tripId, destination.trim(), Math.max(1, Math.round(days)), budget ?? null, itineraryId]
  );
  if (dupe.rowCount) {
    const err = new Error('Itinerary already exists for this trip');
    (err as any).code = 'ITINERARY_EXISTS';
    throw err;
  }

  const { rows: updated } = await p.query(
    `UPDATE itineraries
     SET destination = $1, days = $2, budget = $3
     WHERE id = $4
     RETURNING id, trip_id as "tripId", destination, days, budget, plan_markdown as "planMarkdown", created_at as "createdAt",
               (SELECT name FROM trips WHERE id = trip_id) as "tripName"`,
    [destination.trim(), Math.max(1, Math.round(days)), budget ?? null, itineraryId]
  );
  return updated[0];
};

export const listItineraryDetails = async (userId: string, itineraryId: string): Promise<ItineraryDetail[]> => {
  const p = getPool();
  const { rows } = await p.query<{ tripId: string }>(
    `SELECT trip_id as "tripId" FROM itineraries WHERE id = $1`,
    [itineraryId]
  );
  if (!rows.length) throw new Error('Itinerary not found');
  const membership = await ensureUserCanReadTrip(rows[0].tripId, userId);
  if (!membership) throw new Error('Not authorized to view this itinerary');
  const details = await p.query<ItineraryDetail & { kind: string; placeId: string | null; noteBody: string | null; position: number }>(
    `SELECT id,
            itinerary_id as "itineraryId",
            day,
            time,
            activity,
            cost,
            kind,
            place_id as "placeId",
            note_body as "noteBody",
            position
     FROM itinerary_details
     WHERE itinerary_id = $1
     ORDER BY day ASC,
              CASE WHEN time IS NULL THEN 1 ELSE 0 END ASC,
              time ASC,
              position ASC,
              created_at ASC`,
    [itineraryId]
  );
  if (!details.rows.length) return [];
  const detailIds = details.rows.map((d) => d.id);
  const childRes = await p.query<ItineraryChecklistItem>(
    `SELECT id,
            detail_id as "detailId",
            position,
            label,
            checked_by as "checkedBy",
            checked_at as "checkedAt",
            created_at as "createdAt"
     FROM itinerary_checklist_items
     WHERE detail_id = ANY($1::uuid[])
     ORDER BY position ASC, created_at ASC`,
    [detailIds]
  );
  const childrenByDetail = new Map<string, ItineraryChecklistItem[]>();
  for (const child of childRes.rows) {
    const list = childrenByDetail.get(child.detailId) ?? [];
    list.push(child);
    childrenByDetail.set(child.detailId, list);
  }
  return details.rows.map((row) => ({
    ...row,
    kind: (row.kind as ItineraryDetailKind) ?? 'activity',
    checklistItems: childrenByDetail.get(row.id) ?? [],
  }));
};

export const addItineraryDetail = async (
  userId: string,
  itineraryId: string,
  detail: {
    day: number;
    time?: string | null;
    activity: string;
    cost?: number | null;
    kind?: ItineraryDetailKind;
    placeId?: string | null;
    noteBody?: string | null;
    position?: number;
    checklistItems?: Array<{ label: string; position?: number }>;
  }
): Promise<ItineraryDetail> => {
  const p = getPool();
  const { rows } = await p.query<{ tripId: string }>(
    `SELECT trip_id as "tripId" FROM itineraries WHERE id = $1`,
    [itineraryId]
  );
  if (!rows.length) throw new Error('Itinerary not found');
  const membership = await ensureUserInTrip(rows[0].tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');
  const detailId = randomUUID();
  const kind: ItineraryDetailKind = detail.kind ?? 'activity';
  const { rows: inserted } = await p.query<ItineraryDetail & { kind: string; placeId: string | null; noteBody: string | null; position: number }>(
    `INSERT INTO itinerary_details (id, itinerary_id, day, time, activity, cost, kind, place_id, note_body, position, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     RETURNING id,
               itinerary_id as "itineraryId",
               day,
               time,
               activity,
               cost,
               kind,
               place_id as "placeId",
               note_body as "noteBody",
               position`,
    [
      detailId,
      itineraryId,
      Math.max(1, Math.round(detail.day)),
      detail.time ?? null,
      detail.activity.trim(),
      detail.cost ?? null,
      kind,
      detail.placeId ?? null,
      detail.noteBody ?? null,
      detail.position != null ? Math.round(detail.position) : 0,
    ]
  );

  let createdChildren: ItineraryChecklistItem[] = [];
  if (kind === 'checklist' && Array.isArray(detail.checklistItems) && detail.checklistItems.length) {
    for (let idx = 0; idx < detail.checklistItems.length; idx += 1) {
      const child = detail.checklistItems[idx];
      const label = String(child.label ?? '').trim();
      if (!label) continue;
      const position = child.position != null ? Math.round(child.position) : idx;
      const { rows: inserted } = await p.query<ItineraryChecklistItem>(
        `INSERT INTO itinerary_checklist_items (id, detail_id, position, label)
         VALUES ($1, $2, $3, $4)
         RETURNING id, detail_id as "detailId", position, label, checked_by as "checkedBy", checked_at as "checkedAt", created_at as "createdAt"`,
        [randomUUID(), detailId, position, label]
      );
      createdChildren.push(inserted[0]);
    }
  }

  await writeActivity(
    rows[0].tripId,
    userId,
    'ITINERARY_ITEM_ADDED',
    'Itinerary item added',
    inserted[0].activity,
    {
      itineraryId,
      detailId: inserted[0].id,
      day: inserted[0].day,
      time: inserted[0].time ?? null,
      cost: inserted[0].cost ?? null,
      kind,
    }
  );
  return {
    ...inserted[0],
    kind: (inserted[0].kind as ItineraryDetailKind) ?? 'activity',
    checklistItems: createdChildren,
  };
};

export const deleteItineraryDetail = async (userId: string, detailId: string): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query<{ itineraryId: string; tripId: string; activity: string; day: number; time: string | null; cost: number | null }>(
    `SELECT d.itinerary_id as "itineraryId", i.trip_id as "tripId"
            ,d.activity, d.day, d.time, d.cost
     FROM itinerary_details d
     JOIN itineraries i ON i.id = d.itinerary_id
     WHERE d.id = $1`,
    [detailId]
  );
  if (!rows.length) throw new Error('Itinerary detail not found');
  const membership = await ensureUserInTrip(rows[0].tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');
  await p.query(`DELETE FROM itinerary_details WHERE id = $1`, [detailId]);
  await writeActivity(
    rows[0].tripId,
    userId,
    'ITINERARY_ITEM_DELETED',
    'Itinerary item removed',
    rows[0].activity,
    {
      itineraryId: rows[0].itineraryId,
      detailId,
      day: rows[0].day,
      time: rows[0].time ?? null,
      cost: rows[0].cost ?? null,
    }
  );
};

export const updateItineraryDetail = async (
  userId: string,
  detailId: string,
  detail: Partial<ItineraryDetail>
): Promise<ItineraryDetail> => {
  const p = getPool();
  const { rows } = await p.query<{ itineraryId: string; tripId: string }>(
    `SELECT d.itinerary_id as "itineraryId", i.trip_id as "tripId"
     FROM itinerary_details d
     JOIN itineraries i ON i.id = d.itinerary_id
     WHERE d.id = $1`,
    [detailId]
  );
  if (!rows.length) throw new Error('Itinerary detail not found');
  const membership = await ensureUserInTrip(rows[0].tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');

  const day = detail.day != null ? Math.max(1, Math.round(detail.day)) : undefined;
  const time = detail.time ?? null;
  const activity = detail.activity?.trim();
  const cost = detail.cost != null ? Number(detail.cost) : null;
  const placeId = detail.placeId !== undefined ? detail.placeId : undefined;
  const noteBody = detail.noteBody !== undefined ? detail.noteBody : undefined;
  const position = detail.position !== undefined ? detail.position : undefined;

  if (!activity) throw new Error('Activity is required');

  const { rows: updated } = await p.query(
    `UPDATE itinerary_details
     SET day = COALESCE($1, day),
         time = $2,
         activity = $3,
         cost = $4,
         place_id = COALESCE($5, place_id),
         note_body = COALESCE($6, note_body),
          position = COALESCE($7, position),
          updated_at = NOW()
     WHERE id = $8
     RETURNING id,
               itinerary_id as "itineraryId",
               day,
               time,
               activity,
               cost,
               kind,
               place_id as "placeId",
               note_body as "noteBody",
               position`,
    [
      day ?? null,
      time,
      activity,
      cost,
      placeId !== undefined ? placeId : null,
      noteBody !== undefined ? noteBody : null,
      position !== undefined ? Math.round(position) : null,
      detailId,
    ]
  );
  await writeActivity(
    rows[0].tripId,
    userId,
    'ITINERARY_ITEM_UPDATED',
    'Itinerary item updated',
    updated[0].activity,
    {
      itineraryId: rows[0].itineraryId,
      detailId: updated[0].id,
      day: updated[0].day,
      time: updated[0].time ?? null,
      cost: updated[0].cost ?? null,
    }
  );
  return {
    ...updated[0],
    kind: (updated[0].kind as ItineraryDetailKind) ?? 'activity',
  };
};

// ---------------------------------------------------------------------------
// Checklist children for kind='checklist' itinerary details.
// ---------------------------------------------------------------------------

const loadChecklistItemContext = async (
  itemId: string
): Promise<{ tripId: string; detailId: string; itineraryId: string } | null> => {
  const p = getPool();
  const { rows } = await p.query<{ tripId: string; detailId: string; itineraryId: string }>(
    `SELECT i.trip_id as "tripId", d.id as "detailId", d.itinerary_id as "itineraryId"
     FROM itinerary_checklist_items c
     JOIN itinerary_details d ON d.id = c.detail_id
     JOIN itineraries i ON i.id = d.itinerary_id
     WHERE c.id = $1`,
    [itemId]
  );
  return rows[0] ?? null;
};

export const addItineraryChecklistItem = async (
  userId: string,
  detailId: string,
  input: { label: string; position?: number }
): Promise<ItineraryChecklistItem> => {
  const p = getPool();
  const { rows: ctx } = await p.query<{ tripId: string; kind: string }>(
    `SELECT i.trip_id as "tripId", d.kind
     FROM itinerary_details d
     JOIN itineraries i ON i.id = d.itinerary_id
     WHERE d.id = $1`,
    [detailId]
  );
  if (!ctx.length) throw new Error('Itinerary detail not found');
  if (ctx[0].kind !== 'checklist') throw new Error('Detail is not a checklist');
  const membership = await ensureUserInTrip(ctx[0].tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');
  const label = String(input.label ?? '').trim();
  if (!label) throw new Error('Label is required');

  let position = input.position;
  if (position == null) {
    const { rows } = await p.query<{ next: number }>(
      `SELECT COALESCE(MAX(position), -1) + 1 as next FROM itinerary_checklist_items WHERE detail_id = $1`,
      [detailId]
    );
    position = rows[0]?.next ?? 0;
  }

  const { rows: inserted } = await p.query<ItineraryChecklistItem>(
    `INSERT INTO itinerary_checklist_items (id, detail_id, position, label)
     VALUES ($1, $2, $3, $4)
     RETURNING id, detail_id as "detailId", position, label, checked_by as "checkedBy", checked_at as "checkedAt", created_at as "createdAt"`,
    [randomUUID(), detailId, Math.round(position), label]
  );
  return inserted[0];
};

export const updateItineraryChecklistItem = async (
  userId: string,
  itemId: string,
  patch: { label?: string; checked?: boolean; position?: number }
): Promise<ItineraryChecklistItem> => {
  const p = getPool();
  const ctx = await loadChecklistItemContext(itemId);
  if (!ctx) throw new Error('Checklist item not found');
  const membership = await ensureUserInTrip(ctx.tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');

  const sets: string[] = [];
  const params: unknown[] = [];
  let paramIdx = 1;

  if (patch.label !== undefined) {
    const label = String(patch.label ?? '').trim();
    if (!label) throw new Error('Label cannot be empty');
    sets.push(`label = $${paramIdx++}`);
    params.push(label);
  }
  if (patch.position !== undefined) {
    sets.push(`position = $${paramIdx++}`);
    params.push(Math.round(patch.position));
  }
  if (patch.checked !== undefined) {
    if (patch.checked) {
      sets.push(`checked_by = $${paramIdx++}`);
      params.push(userId);
      sets.push(`checked_at = NOW()`);
    } else {
      sets.push(`checked_by = NULL`);
      sets.push(`checked_at = NULL`);
    }
  }
  if (!sets.length) {
    const { rows } = await p.query<ItineraryChecklistItem>(
      `SELECT id, detail_id as "detailId", position, label, checked_by as "checkedBy", checked_at as "checkedAt", created_at as "createdAt"
       FROM itinerary_checklist_items WHERE id = $1`,
      [itemId]
    );
    return rows[0];
  }
  params.push(itemId);
  const { rows: updated } = await p.query<ItineraryChecklistItem>(
    `UPDATE itinerary_checklist_items
     SET ${sets.join(', ')}
     WHERE id = $${paramIdx}
     RETURNING id, detail_id as "detailId", position, label, checked_by as "checkedBy", checked_at as "checkedAt", created_at as "createdAt"`,
    params
  );
  return updated[0];
};

export const deleteItineraryChecklistItem = async (
  userId: string,
  itemId: string
): Promise<void> => {
  const p = getPool();
  const ctx = await loadChecklistItemContext(itemId);
  if (!ctx) throw new Error('Checklist item not found');
  const membership = await ensureUserInTrip(ctx.tripId, userId);
  if (!membership) throw new Error('Not authorized to edit this itinerary');
  await p.query(`DELETE FROM itinerary_checklist_items WHERE id = $1`, [itemId]);
};


// Family relationship helpers

type FamilyProfile = {
  id: string;
  email: string;
  firstName: string;
  middleName: string | null;
  lastName: string;
  provider: string;
};

const mapFamilyView = (row: any, userId: string) => {
  const direction = row.requester_id === userId ? 'outbound' : 'inbound';
  const profile: FamilyProfile = {
    id: row.other_id,
    email: row.other_email,
    firstName: row.other_first_name,
    middleName: row.other_middle_name,
    lastName: row.other_last_name,
    provider: row.other_provider,
  };
  return {
    id: row.id,
    relationship: row.relationship,
    status: row.status as 'pending' | 'accepted' | 'rejected',
    direction,
    relative: profile,
    editableProfile: profile.provider === 'family',
  };
};

export const listFamilyRelationships = async (userId: string) => {
  const p = getPool();
  const { rows } = await p.query(
    `
      SELECT fr.id,
             fr.requester_id,
             fr.relative_id,
             fr.relationship,
             fr.status,
             fr.created_at,
             u.id as other_id,
             u.email as other_email,
             u.provider as other_provider,
             wu.first_name as other_first_name,
             wu.middle_name as other_middle_name,
             wu.last_name as other_last_name
      FROM family_relationships fr
      JOIN users u ON (CASE WHEN fr.requester_id = $1 THEN fr.relative_id ELSE fr.requester_id END) = u.id
      LEFT JOIN web_users wu ON wu.id = u.id
      WHERE fr.requester_id = $1 OR (fr.relative_id = $1 AND fr.status = 'pending')
    `,
    [userId]
  );
  return rows.map((row) => mapFamilyView(row, userId));
};

export const listFellowTravelers = async (ownerId: string) => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, first_name as "firstName", last_name as "lastName", email, created_at as "createdAt"
     FROM fellow_travelers
     WHERE owner_id = $1
     ORDER BY created_at DESC`,
    [ownerId]
  );
  return rows;
};

export const createFellowTraveler = async (ownerId: string, firstName: string, lastName: string, email?: string | null) => {
  const p = getPool();
  const given = firstName.trim();
  const family = lastName.trim();
  const normalizedEmail = String(email ?? '').trim().toLowerCase() || null;
  if (!given || !family) throw new Error('firstName and lastName are required');
  const id = randomUUID();
  await p.query(
    `INSERT INTO fellow_travelers (id, owner_id, first_name, last_name, email)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (owner_id, LOWER(first_name), LOWER(last_name)) DO NOTHING`,
    [id, ownerId, given, family, normalizedEmail]
  );
  return id;
};

export const updateFellowTraveler = async (
  ownerId: string,
  travelerId: string,
  firstName: string,
  lastName: string,
  email?: string | null
) => {
  const p = getPool();
  const given = firstName.trim();
  const family = lastName.trim();
  const normalizedEmail = String(email ?? '').trim().toLowerCase() || null;
  if (!given || !family) throw new Error('firstName and lastName are required');
  const { rowCount } = await p.query(
    `UPDATE fellow_travelers
     SET first_name = $1, last_name = $2, email = $3
     WHERE id = $4 AND owner_id = $5`,
    [given, family, normalizedEmail, travelerId, ownerId]
  );
  if (!rowCount) throw new Error('Fellow traveler not found');
};

export const removeFellowTraveler = async (ownerId: string, travelerId: string) => {
  const p = getPool();
  const { rowCount } = await p.query(`DELETE FROM fellow_travelers WHERE id = $1 AND owner_id = $2`, [
    travelerId,
    ownerId,
  ]);
  if (!rowCount) throw new Error('Fellow traveler not found');
};

export const searchTripContacts = async (ownerId: string, query: string) => {
  const p = getPool();
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const like = `%${q}%`;

  const fellowResult = await p.query(
    `SELECT id,
            first_name as "firstName",
            last_name as "lastName",
            NULL::text as "email",
            'fellow' as "source"
     FROM fellow_travelers
     WHERE owner_id = $1
       AND (LOWER(first_name) LIKE $2 OR LOWER(last_name) LIKE $2 OR LOWER(first_name || ' ' || last_name) LIKE $2)
     ORDER BY created_at DESC`,
    [ownerId, like]
  );

  const memberResult = await p.query(
    `SELECT DISTINCT u.id as "id",
            wu.first_name as "firstName",
            wu.last_name as "lastName",
            u.email as "email",
            'user' as "source"
     FROM group_members gm
     JOIN group_members gm_self ON gm_self.group_id = gm.group_id AND gm_self.user_id = $1
     JOIN users u ON gm.user_id = u.id
     LEFT JOIN web_users wu ON wu.id = u.id
     WHERE gm.user_id <> $1
       AND (LOWER(wu.first_name) LIKE $2 OR LOWER(wu.last_name) LIKE $2 OR LOWER(wu.first_name || ' ' || wu.last_name) LIKE $2 OR LOWER(u.email) LIKE $2)`,
    [ownerId, like]
  );

  const combined = [...fellowResult.rows, ...memberResult.rows];
  const seen = new Set<string>();
  return combined.filter((row) => {
    const key = `${row.source}:${row.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const createFamilyRelationship = async (
  ownerId: string,
  payload: { givenName: string; middleName?: string | null; familyName: string; email: string; relationship: string }
) => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const given = (payload.givenName || '').trim();
    const family = (payload.familyName || '').trim();
    const rawEmail = (payload.email || '').trim().toLowerCase();
    const relationship = (payload.relationship || '').trim() || 'Not Applicable';
    if (!given || !family) {
      throw new Error('givenName and familyName are required');
    }

    let relativeId: string | null = null;
    let status: 'pending' | 'accepted' = 'accepted';

    if (rawEmail) {
      const owner = await findEmailOwner(client, rawEmail);
      relativeId = owner && owner.ownership !== 'unconfirmed_extra' ? owner.id : null;
      status = relativeId ? 'pending' : 'accepted';
    }
    if (relativeId === ownerId) {
      throw new Error('Cannot add yourself as a family member');
    }

    if (!relativeId) {
      relativeId = randomUUID();
      const salt = randomBytes(16).toString('hex');
      const passwordHash = hashPassword(randomBytes(12).toString('hex'), salt);
      const emailToUse = rawEmail || `family-${relativeId}@placeholder.local`;
      await client.query(`INSERT INTO users (id, email, provider) VALUES ($1, $2, 'family')`, [relativeId, emailToUse]);
      await client.query(
        `INSERT INTO web_users (id, email, first_name, middle_name, last_name, password_hash, salt)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [relativeId, emailToUse, given, payload.middleName ?? null, family, passwordHash, salt]
      );
    }

    const relationshipId = randomUUID();
    const { rows: relRows } = await client.query(
      `INSERT INTO family_relationships (id, requester_id, relative_id, relationship, status)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (requester_id, relative_id)
       DO UPDATE SET relationship = EXCLUDED.relationship, status = EXCLUDED.status
       RETURNING id, status`,
      [relationshipId, ownerId, relativeId, relationship, status]
    );

    if (status === 'accepted') {
      await client.query(
        `INSERT INTO family_relationships (id, requester_id, relative_id, relationship, status)
         VALUES ($1, $2, $3, $4, 'accepted')
         ON CONFLICT (requester_id, relative_id)
         DO UPDATE SET relationship = EXCLUDED.relationship, status = 'accepted'`,
        [randomUUID(), relativeId, ownerId, relationship]
      );
    }

    await client.query('COMMIT');
    return { id: relRows[0].id as string, status, relativeId, needsAcceptance: status === 'pending' };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const acceptFamilyRelationship = async (userId: string, relationshipId: string) => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT requester_id, relative_id, relationship, status FROM family_relationships WHERE id = $1 FOR UPDATE`,
      [relationshipId]
    );
    if (!rows.length) throw new Error('Relationship not found');
    const rel = rows[0];
    if (rel.relative_id !== userId) throw new Error('Not authorized to accept this relationship');
    if (rel.status !== 'pending') throw new Error('Relationship already handled');

    await client.query(`UPDATE family_relationships SET status = 'accepted' WHERE id = $1`, [relationshipId]);
    await client.query(
      `INSERT INTO family_relationships (id, requester_id, relative_id, relationship, status)
       VALUES ($1, $2, $3, $4, 'accepted')
       ON CONFLICT (requester_id, relative_id)
       DO UPDATE SET relationship = EXCLUDED.relationship, status = 'accepted'`,
      [randomUUID(), userId, rel.requester_id, rel.relationship]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const rejectFamilyRelationship = async (userId: string, relationshipId: string) => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT requester_id, relative_id FROM family_relationships WHERE id = $1 FOR UPDATE`,
      [relationshipId]
    );
    if (!rows.length) throw new Error('Relationship not found');
    const rel = rows[0];
    if (rel.relative_id !== userId) throw new Error('Not authorized to reject this relationship');
    await client.query(`DELETE FROM family_relationships WHERE requester_id = $1 AND relative_id = $2`, [
      rel.requester_id,
      rel.relative_id,
    ]);
    await client.query(`DELETE FROM family_relationships WHERE requester_id = $1 AND relative_id = $2`, [
      rel.relative_id,
      rel.requester_id,
    ]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const removeFamilyRelationship = async (userId: string, relationshipId: string): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query(
    'SELECT requester_id, relative_id FROM family_relationships WHERE id = $1 AND (requester_id = $2 OR relative_id = $2)',
    [relationshipId, userId]
  );
  if (!rows.length) return;
  // The link is stored once for each person; ending it ends it for both.
  await p.query(
    `DELETE FROM family_relationships
     WHERE (requester_id = $1 AND relative_id = $2) OR (requester_id = $2 AND relative_id = $1)`,
    [rows[0].requester_id, rows[0].relative_id]
  );
};

export const removeTravelerFromTrip = async (userId: string, tripId: string, travelerId: string): Promise<void> => {
  // TODO: implement for postgres
  throw new Error('removeTravelerFromTrip not implemented for postgres');
};




export const updateFamilyProfile = async (
  userId: string,
  relationshipId: string,
  updates: { givenName?: string; middleName?: string | null; familyName?: string; email?: string; relationship?: string }
) => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT requester_id, relative_id, relationship FROM family_relationships WHERE id = $1 FOR UPDATE`,
      [relationshipId]
    );
    if (!rows.length) throw new Error('Relationship not found');
    const rel = rows[0];
    if (rel.requester_id !== userId) throw new Error('Not authorized to edit this relationship');

    const relative = (await client.query(`SELECT * FROM users WHERE id = $1`, [rel.relative_id])).rows[0];
    const relativeWebUser = (await client.query(`SELECT first_login_at FROM web_users WHERE id = $1`, [rel.relative_id])).rows[0];
    // Only a profile nobody signs in to may be edited by someone else; a real person's name and address are theirs.
    if (!relative || !isUnclaimedFamilyProfile({
      provider: relative.provider, googleId: relative.google_id, appleId: relative.apple_id, firstLoginAt: relativeWebUser?.first_login_at,
    })) {
      throw new Error('Only non-user family profiles can be edited');
    }

    const emailChanged = Boolean(updates.email) && normalizeEmail(updates.email!) !== normalizeEmail(String(relative.email ?? ''));
    if (emailChanged) {
      const owner = await findEmailOwner(client, updates.email!);
      if (owner && owner.id !== rel.relative_id && owner.ownership !== 'unconfirmed_extra') throw emailTakenError();
    }

    await client.query(
      `UPDATE web_users
       SET first_name = COALESCE($2, first_name),
           middle_name = COALESCE($3, middle_name),
           last_name = COALESCE($4, last_name),
           email = COALESCE($5, email)
       WHERE id = $1`,
      [
        rel.relative_id,
        updates.givenName ?? null,
        updates.middleName ?? null,
        updates.familyName ?? null,
        updates.email ? updates.email.toLowerCase() : null,
      ]
    );
    if (emailChanged) {
      // Somebody typed this address for a relative: that proves nothing about who owns it.
      await client.query(`UPDATE users SET email = $2, email_verified = FALSE, email_verified_at = NULL WHERE id = $1`, [rel.relative_id, normalizeEmail(updates.email!)]);
      await client.query(`DELETE FROM user_emails WHERE user_id = $1`, [rel.relative_id]);
    }
    if (updates.relationship) {
      await client.query(`UPDATE family_relationships SET relationship = $2 WHERE requester_id = $1 AND relative_id = $3`, [
        userId,
        updates.relationship,
        rel.relative_id,
      ]);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};


export const getPlaceDetailsCache = async (placeId: string): Promise<PlaceDetailsCache | null> => {
  const p = getPool();
  const { rows } = await p.query<PlaceDetailsCache>(
    `SELECT place_id as "placeId", name, details, fetched_at as "fetchedAt"
     FROM place_details_cache
     WHERE place_id = $1
     LIMIT 1`,
    [placeId]
  );
  return rows[0] ?? null;
};

export const getTripGroupId = async (tripId: string): Promise<string | null> => {
  const p = getPool();
  const { rows } = await p.query<{ groupId: string }>(
    `SELECT group_id as "groupId" FROM trips WHERE id = $1 LIMIT 1`,
    [tripId]
  );
  return rows[0]?.groupId ?? null;
};

export const getTripById = async (tripId: string): Promise<Trip | null> => {
  const p = getPool();
  const { rows } = await p.query<Trip>(
    `SELECT created_by as "createdBy", id,
            group_id as "groupId",
            name,
            description,
            notes,
            destination,
            COALESCE(location_ids, '[]'::jsonb) as "locationIds",
            COALESCE(must_see_attractions, '[]'::jsonb) as "mustSeeAttractions",
            start_date as "startDate",
            end_date as "endDate",
            start_month as "startMonth",
            start_year as "startYear",
            duration_days as "durationDays",
            currency,
            covered_by as "coveredBy",
            created_at as "createdAt"
     FROM trips WHERE id = $1 LIMIT 1`,
    [tripId]
  );
  return rows[0] ?? null;
};

export const getPlaceLookupCache = async (queryKey: string): Promise<{ queryKey: string; placeId: string; name: string; likelihood: number; fetchedAt: string } | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT query_key as "queryKey",
            place_id as "placeId",
            name,
            likelihood,
            fetched_at as "fetchedAt"
     FROM place_lookup_cache
     WHERE query_key = $1
     LIMIT 1`,
    [queryKey]
  );
  return rows[0] ?? null;
};

export const upsertPlaceDetailsCache = async (entry: {
  placeId: string;
  name: string;
  details: Record<string, any>;
  fetchedAt?: string | Date;
}): Promise<void> => {
  const p = getPool();
  const fetchedAt = entry.fetchedAt ? new Date(entry.fetchedAt) : new Date();
  await p.query(
    `INSERT INTO place_details_cache (place_id, name, details, fetched_at)
     VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (place_id) DO UPDATE
     SET name = EXCLUDED.name,
         details = EXCLUDED.details,
         fetched_at = EXCLUDED.fetched_at`,
    [entry.placeId, entry.name, JSON.stringify(entry.details ?? {}), fetchedAt]
  );
};

export const upsertPlaceLookupCache = async (entry: {
  queryKey: string;
  placeId: string;
  name: string;
  likelihood: number;
  fetchedAt?: string | Date;
}): Promise<void> => {
  const p = getPool();
  const fetchedAt = entry.fetchedAt ? new Date(entry.fetchedAt) : new Date();
  await p.query(
    `INSERT INTO place_lookup_cache (query_key, place_id, name, likelihood, fetched_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (query_key) DO UPDATE
     SET place_id = EXCLUDED.place_id,
         name = EXCLUDED.name,
         likelihood = EXCLUDED.likelihood,
         fetched_at = EXCLUDED.fetched_at`,
    [entry.queryKey, entry.placeId, entry.name, entry.likelihood, fetchedAt]
  );
};


export const getUniversalPackingList = async (): Promise<PackingListItem[]> => {
  const p = getPool();
  const { rows } = await p.query<PackingListItem>(
    `SELECT id, category, label, position, created_at as "createdAt", updated_at as "updatedAt"
     FROM universal_packing_list_items
     ORDER BY position, category, label`
  );
  return rows;
};

export const replaceUniversalPackingList = async (itemsInput: Array<{ id?: string; category?: unknown; label?: unknown }>): Promise<PackingListItem[]> => {
  const p = getPool();
  const items = sanitizePackingItems(itemsInput);
  if (!items.length) throw new Error('At least one packing item is required');
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM universal_packing_list_items`);
    for (const item of items) {
      await client.query(
        `INSERT INTO universal_packing_list_items (id, category, label, position)
         VALUES ($1, $2, $3, $4)`,
        [randomUUID(), item.category, item.label, item.position]
      );
    }
    await backfillUserPackingLists(client);
    await client.query('COMMIT');
    return getUniversalPackingList();
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const getUserPackingList = async (userId: string): Promise<PackingListItem[]> => {
  const p = getPool();
  await ensurePackingListForUserWithRunner(p, userId);
  const { rows } = await p.query<PackingListItem>(
    `SELECT id, category, label, position, created_at as "createdAt", updated_at as "updatedAt"
     FROM user_packing_list_items
     WHERE user_id = $1
     ORDER BY position, category, label`,
    [userId]
  );
  return rows;
};

export const replaceUserPackingList = async (userId: string, itemsInput: Array<{ id?: string; category?: unknown; label?: unknown }>): Promise<PackingListItem[]> => {
  const p = getPool();
  const items = sanitizePackingItems(itemsInput);
  if (!items.length) throw new Error('At least one packing item is required');
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM user_packing_list_items WHERE user_id = $1`, [userId]);
    for (const item of items) {
      await client.query(
        `INSERT INTO user_packing_list_items (id, user_id, category, label, position)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), userId, item.category, item.label, item.position]
      );
    }
    await client.query('COMMIT');
    return getUserPackingList(userId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const getTripPackingList = async (userId: string, tripId: string): Promise<{ items: TripPackingList[]; travelers: PackingListTraveler[] }> => {
  const p = getPool();
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  await ensureTripPackingListWithRunner(p, tripId);
  const travelersResult = await p.query<PackingListTraveler>(
    `SELECT gm.id,
            gm.user_id as "userId",
            COALESCE(
              NULLIF(TRIM(CONCAT(COALESCE(wu.first_name, gm.first_name, ''), ' ', COALESCE(wu.last_name, gm.last_name, ''))), ''),
              gm.guest_name,
              u.email,
              gm.invite_email,
              'Traveler'
            ) as name,
            COALESCE(u.email, gm.invite_email) as email
     FROM trips t
     JOIN group_members gm ON gm.group_id = t.group_id
     LEFT JOIN users u ON u.id = gm.user_id
     LEFT JOIN web_users wu ON wu.id = gm.user_id
     WHERE t.id = $1 AND gm.removed_at IS NULL
     ORDER BY gm.created_at, name`,
    [tripId]
  );
  const itemsResult = await p.query<PackingListItem>(
    `SELECT id, category, label, position, created_at as "createdAt", updated_at as "updatedAt"
     FROM trip_packing_list_items
     WHERE trip_id = $1
     ORDER BY position, category, label`,
    [tripId]
  );
  const checks = await p.query<{ itemId: string; travelerId: string }>(
    `SELECT item_id as "itemId", traveler_id as "travelerId"
     FROM trip_packing_item_checks
     WHERE packed = TRUE AND item_id = ANY($1::uuid[])`,
    [itemsResult.rows.map((item) => item.id)]
  );
  const checkedByItem = new Map<string, string[]>();
  for (const check of checks.rows) {
    checkedByItem.set(check.itemId, [...(checkedByItem.get(check.itemId) ?? []), check.travelerId]);
  }
  return {
    travelers: travelersResult.rows,
    items: itemsResult.rows.map((item) => ({ ...item, packedBy: checkedByItem.get(item.id) ?? [] })),
  };
};

export const replaceTripPackingList = async (
  userId: string,
  tripId: string,
  itemsInput: Array<{ id?: string; category?: unknown; label?: unknown }>
): Promise<{ items: TripPackingList[]; travelers: PackingListTraveler[] }> => {
  const p = getPool();
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  const items = sanitizePackingItems(itemsInput);
  if (!items.length) throw new Error('At least one packing item is required');
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM trip_packing_list_items WHERE trip_id = $1`, [tripId]);
    for (const item of items) {
      await client.query(
        `INSERT INTO trip_packing_list_items (id, trip_id, category, label, position)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tripId, item.category, item.label, item.position]
      );
    }
    await client.query('COMMIT');
    return getTripPackingList(userId, tripId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const setTripPackingItemPacked = async (
  userId: string,
  tripId: string,
  itemId: string,
  travelerId: string,
  packed: boolean
): Promise<void> => {
  const p = getPool();
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  const valid = await p.query(
    `SELECT 1
     FROM trip_packing_list_items item
     JOIN trips t ON t.id = item.trip_id
     JOIN group_members gm ON gm.group_id = t.group_id
     WHERE item.id = $1 AND item.trip_id = $2 AND gm.id = $3 AND gm.removed_at IS NULL
     LIMIT 1`,
    [itemId, tripId, travelerId]
  );
  if (!valid.rowCount) throw new Error('Packing item or traveler not found');
  if (packed) {
    await p.query(
      `INSERT INTO trip_packing_item_checks (item_id, traveler_id, packed, updated_at)
       VALUES ($1, $2, TRUE, NOW())
       ON CONFLICT (item_id, traveler_id) DO UPDATE SET packed = TRUE, updated_at = NOW()`,
      [itemId, travelerId]
    );
  } else {
    await p.query(`DELETE FROM trip_packing_item_checks WHERE item_id = $1 AND traveler_id = $2`, [itemId, travelerId]);
  }
};

// ---------------------------------------------------------------------------
// Packing lists v2
// ---------------------------------------------------------------------------

type PackingPresetSyncInput = {
  key: string;
  label: string;
  description: string;
  gendered: boolean;
  contentHash: string;
  filename: string;
  items: Array<{ category: string; label: string; normalizedLabel: string; position: number }>;
};

type PackingV2SourceItem = {
  category: string;
  label: string;
  normalizedLabel: string;
  position: number;
};

const packingPresetFromRow = (row: any, items: PackingListItem[] = []): PackingPreset => ({
  id: row.id,
  key: row.key,
  label: row.label,
  description: row.description ?? '',
  gendered: Boolean(row.gendered),
  contentHash: row.contentHash,
  sourceFilename: row.sourceFilename,
  isActive: row.isActive !== false,
  items,
});

const packingPreferenceKeys = async (p: QueryRunner, userId: string): Promise<string[]> => {
  const result = await p.query<{ presetKeys: unknown }>(
    `SELECT preset_keys as "presetKeys" FROM user_packing_list_preferences WHERE user_id = $1`,
    [userId]
  );
  const raw = result.rows[0]?.presetKeys;
  const keys = Array.isArray(raw) ? raw.filter((key): key is string => typeof key === 'string') : [];
  return Array.from(new Set(['general', ...keys]));
};

const packingActiveMembers = async (p: QueryRunner, tripId: string): Promise<PackingListTraveler[]> => {
  const result = await p.query<PackingListTraveler>(
    `SELECT gm.id,
            gm.user_id as "userId",
            COALESCE(NULLIF(TRIM(CONCAT(COALESCE(wu.first_name, gm.first_name, ''), ' ', COALESCE(wu.last_name, gm.last_name, ''))), ''),
              gm.guest_name, u.email, gm.invite_email, 'Traveler') as name,
            COALESCE(u.email, gm.invite_email) as email
     FROM trips t
     JOIN group_members gm ON gm.group_id = t.group_id
     LEFT JOIN users u ON u.id = gm.user_id
     LEFT JOIN web_users wu ON wu.id = gm.user_id
     WHERE t.id = $1 AND gm.removed_at IS NULL
     ORDER BY gm.created_at, name`,
    [tripId]
  );
  return result.rows;
};

export const syncPackingPresetCatalogV2 = async (presets: PackingPresetSyncInput[]): Promise<PackingPreset[]> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const keys = presets.map((preset) => preset.key);
    for (const preset of presets) {
      const presetId = randomUUID();
      const existing = await client.query<{ id: string }>(`SELECT id FROM preset_packing_lists WHERE key = $1`, [preset.key]);
      const id = existing.rows[0]?.id ?? presetId;
      await client.query(
        `INSERT INTO preset_packing_lists (id, key, label, description, gendered, content_hash, source_filename, is_active, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NOW())
         ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description,
           gendered = EXCLUDED.gendered, content_hash = EXCLUDED.content_hash,
           source_filename = EXCLUDED.source_filename, is_active = TRUE, updated_at = NOW()`,
        [id, preset.key, preset.label, preset.description, preset.gendered, preset.contentHash, preset.filename]
      );
      await client.query(`DELETE FROM preset_packing_list_items WHERE preset_id = $1`, [id]);
      for (const item of preset.items) {
        await client.query(
          `INSERT INTO preset_packing_list_items (id, preset_id, category, label, normalized_label, position)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), id, item.category, item.label, item.normalizedLabel, item.position]
        );
      }
    }
    if (keys.length) {
      await client.query(`UPDATE preset_packing_lists SET is_active = FALSE, updated_at = NOW() WHERE source_filename NOT LIKE 'admin:%' AND NOT (key = ANY($1::text[]))`, [keys]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return listPackingPresetsV2(true);
};

export const listPackingPresetsV2 = async (includeInactive = false): Promise<PackingPreset[]> => {
  const p = getPool();
  const presets = await p.query<any>(
    `SELECT id, key, label, description, gendered, content_hash as "contentHash",
            source_filename as "sourceFilename", is_active as "isActive"
     FROM preset_packing_lists ${includeInactive ? '' : 'WHERE is_active = TRUE'} ORDER BY CASE key WHEN 'general' THEN 0 WHEN 'women' THEN 1 WHEN 'men' THEN 2 ELSE 3 END, label`
  );
  const items = await p.query<PackingListItem & { presetId: string }>(
    `SELECT id, preset_id as "presetId", category, label, position
     FROM preset_packing_list_items ORDER BY preset_id, position, category, label`
  );
  const byPreset = new Map<string, PackingListItem[]>();
  for (const item of items.rows) {
    const list = byPreset.get(item.presetId) ?? [];
    list.push(item);
    byPreset.set(item.presetId, list);
  }
  return presets.rows.map((row: any) => packingPresetFromRow(row, byPreset.get(row.id) ?? []));
};

export const getUserPackingPreferencesV2 = async (userId: string): Promise<PackingPresetPreference> => {
  const p = getPool();
  return { userId, presetKeys: await packingPreferenceKeys(p, userId) };
};

export const replaceUserPackingPreferencesV2 = async (
  userId: string,
  presetKeysInput: string[],
  personalItemsInput: Array<{ category?: unknown; label?: unknown }>
): Promise<{ preferences: PackingPresetPreference; items: PackingListItem[] }> => {
  const p = getPool();
  const available = new Set((await listPackingPresetsV2()).map((preset) => preset.key));
  const presetKeys = Array.from(new Set(['general', ...presetKeysInput.filter((key) => available.has(key))]));
  const items = sanitizePackingItems(personalItemsInput);
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO user_packing_list_preferences (user_id, preset_keys, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE SET preset_keys = EXCLUDED.preset_keys, updated_at = NOW()`,
      [userId, JSON.stringify(presetKeys)]
    );
    await client.query(`DELETE FROM user_packing_list_items WHERE user_id = $1`, [userId]);
    for (const item of items) {
      await client.query(
        `INSERT INTO user_packing_list_items (id, user_id, category, label, normalized_label, position)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), userId, item.category, item.label, normalizePackingLabel(item.label), item.position]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return {
    preferences: { userId, presetKeys },
    items: await getUserPackingListV2(userId),
  };
};

export const getUserPackingListV2 = async (userId: string): Promise<PackingListItem[]> => {
  const p = getPool();
  const preference = await p.query(`SELECT 1 FROM user_packing_list_preferences WHERE user_id = $1`, [userId]);
  if (!preference.rowCount) return [];
  const result = await p.query<PackingListItem>(
    `SELECT id, category, label, position, created_at as "createdAt", updated_at as "updatedAt"
     FROM user_packing_list_items WHERE user_id = $1 ORDER BY category, position, label`,
    [userId]
  );
  return result.rows;
};

const sourcePriority = (kind: PackingListV2SourceKind, presetKey?: string | null): number => {
  if (kind === 'profile_preset' && presetKey === 'general') return 0;
  if (kind === 'profile_preset' && presetKey === 'women') return 1;
  if (kind === 'profile_preset' && presetKey === 'men') return 2;
  if (kind === 'trip_preset') return 3;
  if (kind === 'trip_manual' || kind === 'legacy_manual') return 4;
  return 5;
};

const rebuildPackingTripV2 = async (client: PoolClient, tripId: string): Promise<void> => {
  const contributionRows = await client.query<any>(
    `SELECT id, source_kind as "sourceKind", source_user_id as "sourceUserId", source_preset_key as "sourcePresetKey",
            contribution_key as "contributionKey"
     FROM trip_packing_contributions WHERE trip_id = $1 AND removed_at IS NULL`,
    [tripId]
  );
  // Visit sources highest priority first (General, then Women/Men, trip presets, ...), so item
  // positions follow the General preset's own order, as on Firestore, rather than whatever
  // order the rows happen to come back in.
  contributionRows.rows.sort((a, b) =>
    sourcePriority(a.sourceKind, a.sourcePresetKey) - sourcePriority(b.sourceKind, b.sourcePresetKey) ||
    String(a.contributionKey).localeCompare(String(b.contributionKey)));
  const oldItems = await client.query<any>(
    `SELECT id, category, label, normalized_label as "normalizedLabel", position FROM trip_packing_list_items WHERE trip_id = $1`,
    [tripId]
  );
  const oldSources = await client.query<any>(
    `SELECT s.contribution_id as "contributionId", i.normalized_label as "normalizedLabel", i.category, i.label, i.position
     FROM trip_packing_item_sources s JOIN trip_packing_list_items i ON i.id = s.trip_item_id WHERE i.trip_id = $1`,
    [tripId]
  );
  const oldByContribution = new Map<string, PackingV2SourceItem[]>();
  for (const source of oldSources.rows) {
    const list = oldByContribution.get(source.contributionId) ?? [];
    list.push({ category: source.category, label: source.label, normalizedLabel: source.normalizedLabel, position: source.position });
    oldByContribution.set(source.contributionId, list);
  }
  const desiredByLabel = new Map<string, { item: PackingV2SourceItem; sourceIds: string[]; priority: number; winningSourceId: string }>();
  for (const contribution of contributionRows.rows) {
    let items: PackingV2SourceItem[] = [];
    if (contribution.sourceKind === 'profile_preset' || contribution.sourceKind === 'trip_preset') {
      const result = await client.query<any>(
        `SELECT i.category, i.label, i.normalized_label as "normalizedLabel", i.position FROM preset_packing_list_items i
         JOIN preset_packing_lists p ON p.id = i.preset_id WHERE p.key = $1 AND p.is_active = TRUE ORDER BY i.position`,
        [contribution.sourcePresetKey]
      );
      items = result.rows;
    } else if (contribution.sourceKind === 'profile_personal') {
      const result = await client.query<any>(
        `SELECT category, label, normalized_label as "normalizedLabel", position FROM user_packing_list_items WHERE user_id = $1 ORDER BY position`,
        [contribution.sourceUserId]
      );
      items = result.rows;
    } else {
      items = oldByContribution.get(contribution.id) ?? [];
    }
    for (const item of items) {
      const normalizedLabel = item.normalizedLabel || normalizePackingLabel(item.label);
      if (!normalizedLabel) continue;
      const priority = sourcePriority(contribution.sourceKind, contribution.sourcePresetKey);
      const current = desiredByLabel.get(normalizedLabel);
      if (!current || priority < current.priority) {
        desiredByLabel.set(normalizedLabel, { item: { ...item, normalizedLabel }, sourceIds: current?.sourceIds ?? [], priority, winningSourceId: contribution.id });
      }
      const winning = desiredByLabel.get(normalizedLabel);
      if (winning && !winning.sourceIds.includes(contribution.id)) winning.sourceIds.push(contribution.id);
    }
  }
  const existingByLabel = new Map<string, any>(oldItems.rows.map((item) => [item.normalizedLabel || normalizePackingLabel(item.label), item]));
  const desiredLabels = new Set(desiredByLabel.keys());
  for (const existing of oldItems.rows) {
    const normalized = existing.normalizedLabel || normalizePackingLabel(existing.label);
    if (!desiredLabels.has(normalized)) await client.query(`DELETE FROM trip_packing_list_items WHERE id = $1`, [existing.id]);
  }
  await client.query(`DELETE FROM trip_packing_item_sources WHERE trip_item_id IN (SELECT id FROM trip_packing_list_items WHERE trip_id = $1)`, [tripId]);
  let position = 0;
  for (const [normalizedLabel, entry] of desiredByLabel) {
    const existing = existingByLabel.get(normalizedLabel);
    const itemId = existing?.id ?? randomUUID();
    await client.query(
      `INSERT INTO trip_packing_list_items (id, trip_id, category, label, normalized_label, position, source_category, source_position, winning_source_id)
       VALUES ($1, $2, $3, $4, $5, $6, $3, $7, $8)
       ON CONFLICT (id) DO UPDATE SET category = EXCLUDED.category, label = EXCLUDED.label, normalized_label = EXCLUDED.normalized_label,
         position = EXCLUDED.position, source_category = EXCLUDED.source_category, source_position = EXCLUDED.source_position,
         winning_source_id = EXCLUDED.winning_source_id, updated_at = NOW()`,
      [itemId, tripId, entry.item.category, entry.item.label, normalizedLabel, position, entry.item.position, entry.winningSourceId]
    );
    const sources = new Set(entry.sourceIds);
    sources.add(entry.winningSourceId);
    for (const contributionId of sources) {
      await client.query(`INSERT INTO trip_packing_item_sources (id, trip_item_id, contribution_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [randomUUID(), itemId, contributionId]);
    }
    position += 1;
  }
};

const ensureTripPackingV2Contributions = async (client: PoolClient, userId: string, tripId: string): Promise<PackingListTraveler[]> => {
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  const members = await packingActiveMembers(client, tripId);
  const activeUserIds = members.map((member) => member.userId).filter((id): id is string => Boolean(id));
  for (const memberId of activeUserIds) {
    const keys = await packingPreferenceKeys(client, memberId);
    for (const key of keys) {
      await client.query(
        `INSERT INTO trip_packing_contributions (id, trip_id, source_kind, source_user_id, source_preset_key, contribution_key)
         VALUES ($1, $2, 'profile_preset', $3, $4, $5)
         ON CONFLICT (contribution_key) DO NOTHING`,
        [randomUUID(), tripId, memberId, key, `${tripId}:profile_preset:${memberId}:${key}`]
      );
    }
    await client.query(
      `INSERT INTO trip_packing_contributions (id, trip_id, source_kind, source_user_id, contribution_key)
       VALUES ($1, $2, 'profile_personal', $3, $4)
       ON CONFLICT (contribution_key) DO NOTHING`,
      [randomUUID(), tripId, memberId, `${tripId}:profile_personal:${memberId}`]
    );
    await client.query(
      `UPDATE trip_packing_contributions SET removed_at = NOW()
       WHERE trip_id = $1 AND source_user_id = $2 AND source_kind = 'profile_preset'
         AND NOT (source_preset_key = ANY($3::text[])) AND removed_at IS NULL`,
      [tripId, memberId, keys]
    );
  }
  await client.query(
    `UPDATE trip_packing_contributions SET removed_at = NOW()
     WHERE trip_id = $1 AND source_kind IN ('profile_preset', 'profile_personal')
       AND (source_user_id IS NULL OR NOT (source_user_id = ANY($2::uuid[]))) AND removed_at IS NULL`,
    [tripId, activeUserIds]
  );
  return members;
};

export const getPackingListV2 = async (userId: string, tripId: string): Promise<PackingListV2Trip> => {
  const p = getPool();
  const client = await p.connect();
  let travelers: PackingListTraveler[];
  try {
    await client.query('BEGIN');
    travelers = await ensureTripPackingV2Contributions(client, userId, tripId);
    // Link legacy rows once, preserving them as trip-owned content.
    const legacy = await client.query<any>(`SELECT id, source_user_id as "sourceUserId" FROM trip_packing_list_items WHERE trip_id = $1 AND winning_source_id IS NULL`, [tripId]);
    if (legacy.rowCount) {
      const activeUserIds = new Set(travelers.map((traveler) => traveler.userId).filter((id): id is string => Boolean(id)));
      const contributionIds = new Map<string, string>();
      const ensureContribution = async (sourceUserId: string | null): Promise<string> => {
        const key = sourceUserId ? `${tripId}:profile_personal:${sourceUserId}` : `${tripId}:legacy_manual`;
        const existing = contributionIds.get(key);
        if (existing) return existing;
        const id = randomUUID();
        await client.query(
          `INSERT INTO trip_packing_contributions (id, trip_id, source_kind, source_user_id, contribution_key)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (contribution_key) DO NOTHING`,
          [id, tripId, sourceUserId ? 'profile_personal' : 'legacy_manual', sourceUserId, key]
        );
        const row = await client.query<{ id: string }>(`SELECT id FROM trip_packing_contributions WHERE contribution_key = $1`, [key]);
        contributionIds.set(key, row.rows[0].id);
        return row.rows[0].id;
      };
      const contributionId = await ensureContribution(null);
      await client.query(
        `INSERT INTO trip_packing_contributions (id, trip_id, source_kind, contribution_key)
         VALUES ($1, $2, 'legacy_manual', $3) ON CONFLICT (contribution_key) DO NOTHING`,
        [contributionId, tripId, `${tripId}:legacy_manual`]
      );
      const row = await client.query<{ id: string }>(`SELECT id FROM trip_packing_contributions WHERE contribution_key = $1`, [`${tripId}:legacy_manual`]);
      for (const item of legacy.rows) {
        const sourceId = item.sourceUserId && activeUserIds.has(item.sourceUserId) ? await ensureContribution(item.sourceUserId) : row.rows[0].id;
        await client.query(`INSERT INTO trip_packing_item_sources (id, trip_item_id, contribution_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [randomUUID(), item.id, sourceId]);
      }
    }
    await rebuildPackingTripV2(client, tripId);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const catalog = await listPackingPresetsV2();
  const items = await p.query<any>(
    `SELECT i.id, i.category, i.label, i.position, i.normalized_label as "normalizedLabel",
            COALESCE(array_agg(DISTINCT c.source_user_id) FILTER (WHERE c.source_kind = 'profile_personal' AND c.source_user_id IS NOT NULL), '{}') as "personalOwnerIds",
            COALESCE(array_agg(DISTINCT ch.traveler_id) FILTER (WHERE ch.packed = TRUE), '{}') as "packedBy"
     FROM trip_packing_list_items i
     LEFT JOIN trip_packing_item_sources s ON s.trip_item_id = i.id
     LEFT JOIN trip_packing_contributions c ON c.id = s.contribution_id AND c.removed_at IS NULL
     LEFT JOIN trip_packing_item_checks ch ON ch.item_id = i.id
     WHERE i.trip_id = $1 GROUP BY i.id ORDER BY i.position`,
    [tripId]
  );
  const sourceRows = await p.query<any>(
    `SELECT s.contribution_id as "contributionId", i.id, i.category, i.label, i.position, i.normalized_label as "normalizedLabel"
     FROM trip_packing_item_sources s JOIN trip_packing_list_items i ON i.id = s.trip_item_id
     JOIN trip_packing_contributions c ON c.id = s.contribution_id AND c.removed_at IS NULL WHERE i.trip_id = $1
     ORDER BY i.position`,
    [tripId]
  );
  const contributions = await p.query<any>(`SELECT id, source_kind as "sourceKind", source_user_id as "sourceUserId", source_preset_key as "sourcePresetKey", removed_at as "removedAt" FROM trip_packing_contributions WHERE trip_id = $1`, [tripId]);
  const activeContributions = contributions.rows.filter((contribution) => !contribution.removedAt);
  const itemById = new Map(items.rows.map((item) => [item.id, item]));
  const presetByKey = new Map(catalog.map((preset) => [preset.key, preset]));
  const memberByUser = new Map(travelers.filter((member) => member.userId).map((member) => [member.userId as string, member]));
  const inputGroups: any[] = [];
  for (const contribution of activeContributions) {
    // Keep each group in list order; pg-mem does not reliably apply the query's ORDER BY to joins.
    const linked = sourceRows.rows.filter((source) => source.contributionId === contribution.id).sort((a, b) => a.position - b.position);
    if (!linked.length) continue;
    const preset = contribution.sourcePresetKey ? presetByKey.get(contribution.sourcePresetKey) : null;
    const member = contribution.sourceUserId ? memberByUser.get(contribution.sourceUserId) : null;
    const kind = contribution.sourceKind === 'profile_personal' ? 'personal' : contribution.sourceKind === 'trip_manual' || contribution.sourceKind === 'legacy_manual' ? 'trip_manual' : 'preset';
    inputGroups.push({
      id: contribution.id,
      key: contribution.sourcePresetKey ?? contribution.id,
      label: preset?.label ?? (kind === 'trip_manual' ? 'Trip additions' : member?.name ?? 'Personal list'),
      kind,
      ownerMemberId: contribution.sourceUserId ?? null,
      presetKey: contribution.sourcePresetKey ?? null,
      items: linked.map((source) => ({ ...itemById.get(source.id), ...source, packedBy: itemById.get(source.id)?.packedBy ?? [] })),
    });
  }
  const { buildPackingListDisplayGroups } = require('./utils/packingListDisplay') as typeof import('./utils/packingListDisplay');
  const groups = buildPackingListDisplayGroups(inputGroups, userId) as unknown as PackingListV2DisplayGroup[];
  return {
    groups,
    travelers,
    presets: catalog,
    currentTravelerId: travelers.find((traveler) => traveler.userId === userId)?.id ?? null,
    items: groups.flatMap((group) => group.items.map((item) => ({ ...item, category: item.category || group.label }))),
    tripPresetKeys: activeContributions.filter((contribution) => contribution.sourceKind === 'trip_preset').map((contribution) => contribution.sourcePresetKey),
    sources: [
      ...catalog.map((preset) => ({
        key: `preset:${preset.key}`,
        label: preset.label,
        kind: 'preset' as const,
        presetKey: preset.key,
        active: activeContributions.some((contribution) => (contribution.sourceKind === 'profile_preset' || contribution.sourceKind === 'trip_preset') && contribution.sourcePresetKey === preset.key),
      })),
      ...travelers.filter((traveler) => traveler.userId).map((traveler) => ({
        key: `personal:${traveler.userId}`,
        label: `${traveler.name}'s list`,
        kind: 'personal' as const,
        ownerMemberId: traveler.userId,
        active: activeContributions.some((contribution) => contribution.sourceKind === 'profile_personal' && contribution.sourceUserId === traveler.userId),
      })),
    ],
    manualItems: activeContributions
      .filter((contribution) => contribution.sourceKind === 'trip_manual' || contribution.sourceKind === 'legacy_manual')
      .flatMap((contribution) => sourceRows.rows.filter((source) => source.contributionId === contribution.id).map((source) => ({ ...itemById.get(source.id), ...source }))),
  };
};

export const addTripPackingPresetV2 = async (userId: string, tripId: string, presetKey: string): Promise<PackingListV2Trip> => {
  return setTripPackingSourceV2(userId, tripId, 'preset', presetKey, true);
};

export const removeTripPackingPresetV2 = async (userId: string, tripId: string, presetKey: string): Promise<PackingListV2Trip> => {
  return setTripPackingSourceV2(userId, tripId, 'preset', presetKey, false);
};

export const setTripPackingSourceV2 = async (
  userId: string,
  tripId: string,
  kind: 'preset' | 'personal',
  sourceKey: string,
  enabled: boolean
): Promise<PackingListV2Trip> => {
  const p = getPool();
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  if (kind === 'preset') {
    const presetKey = sourceKey.replace(/^preset:/, '');
    const preset = (await listPackingPresetsV2()).find((item) => item.key === presetKey && item.isActive);
    if (!preset) throw new Error('Packing preset not found');
    if (enabled) {
      await p.query(
        `UPDATE trip_packing_contributions SET removed_at = NULL
         WHERE trip_id = $1 AND source_kind = 'profile_preset' AND source_preset_key = $2`,
        [tripId, presetKey]
      );
      await p.query(
        `INSERT INTO trip_packing_contributions (id, trip_id, source_kind, source_preset_key, contribution_key)
         VALUES ($1, $2, 'trip_preset', $3, $4)
         ON CONFLICT (contribution_key) DO UPDATE SET removed_at = NULL`,
        [randomUUID(), tripId, presetKey, `${tripId}:trip_preset:${presetKey}`]
      );
    } else {
      await p.query(
        `UPDATE trip_packing_contributions SET removed_at = NOW()
         WHERE trip_id = $1 AND source_preset_key = $2 AND source_kind IN ('profile_preset', 'trip_preset')`,
        [tripId, presetKey]
      );
    }
  } else {
    const ownerId = sourceKey.replace(/^personal:/, '');
    if (!ownerId) throw new Error('Packing list owner is required');
    const members = await packingActiveMembers(p, tripId);
    if (!members.some((member) => member.userId === ownerId)) throw new Error('Packing list owner is not a trip member');
    const contributionKey = `${tripId}:profile_personal:${ownerId}`;
    if (enabled) {
      await p.query(
        `INSERT INTO trip_packing_contributions (id, trip_id, source_kind, source_user_id, contribution_key)
         VALUES ($1, $2, 'profile_personal', $3, $4)
         ON CONFLICT (contribution_key) DO UPDATE SET removed_at = NULL`,
        [randomUUID(), tripId, ownerId, contributionKey]
      );
    } else {
      await p.query(`UPDATE trip_packing_contributions SET removed_at = NOW() WHERE trip_id = $1 AND source_kind = 'profile_personal' AND source_user_id = $2`, [tripId, ownerId]);
    }
  }
  return getPackingListV2(userId, tripId);
};

export const removePackingPresetV2 = async (presetKey: string): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE preset_packing_lists SET is_active = FALSE, updated_at = NOW() WHERE key = $1`, [presetKey]);
};

export const reactivatePackingPresetV2 = async (presetKey: string): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE preset_packing_lists SET is_active = TRUE, updated_at = NOW() WHERE key = $1`, [presetKey]);
};

export const updatePackingPresetV2 = async (presetKey: string, patch: { label?: string; description?: string; items?: Array<{ category: string; label: string }> }): Promise<PackingPreset | null> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<any>(`SELECT id, key, label, description, gendered, content_hash as "contentHash", source_filename as "sourceFilename", is_active as "isActive" FROM preset_packing_lists WHERE key = $1`, [presetKey]);
    if (!existing.rowCount) {
      await client.query('COMMIT');
      return null;
    }
    await client.query(`UPDATE preset_packing_lists SET label = COALESCE($2, label), description = COALESCE($3, description), updated_at = NOW() WHERE key = $1`, [presetKey, patch.label ?? null, patch.description ?? null]);
    if (patch.items) {
      await client.query(`DELETE FROM preset_packing_list_items WHERE preset_id = $1`, [existing.rows[0].id]);
      const seen = new Set<string>();
      for (const item of patch.items) {
        const normalizedLabel = normalizePackingLabel(item.label);
        if (!item.category.trim() || !normalizedLabel || seen.has(normalizedLabel)) continue;
        seen.add(normalizedLabel);
        await client.query(`INSERT INTO preset_packing_list_items (id, preset_id, category, label, normalized_label, position) VALUES ($1, $2, $3, $4, $5, $6)`, [randomUUID(), existing.rows[0].id, item.category.trim(), item.label.trim(), normalizedLabel, seen.size - 1]);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return (await listPackingPresetsV2(true)).find((preset) => preset.key === presetKey) ?? null;
};

export const replaceTripPackingListV2 = async (
  userId: string,
  tripId: string,
  itemsInput: Array<{ category?: unknown; label?: unknown }>
): Promise<PackingListV2Trip> => {
  const p = getPool();
  const access = await ensureUserCanReadTrip(tripId, userId);
  if (!access) throw new Error('Not authorized to view this trip');
  const items = sanitizePackingItems(itemsInput);
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE trip_packing_contributions SET removed_at = NOW() WHERE trip_id = $1 AND source_kind = 'trip_manual'`, [tripId]);
    const contributionId = randomUUID();
    await client.query(
      `INSERT INTO trip_packing_contributions (id, trip_id, source_kind, contribution_key) VALUES ($1, $2, 'trip_manual', $3)`,
      [contributionId, tripId, `${tripId}:trip_manual:${Date.now()}`]
    );
    // Keep a temporary canonical row for the rebuild to read as the manual source.
    for (const item of items) {
      await client.query(
        `INSERT INTO trip_packing_list_items (id, trip_id, category, label, normalized_label, position)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (trip_id, normalized_label) DO UPDATE SET category = EXCLUDED.category, label = EXCLUDED.label, position = EXCLUDED.position`,
        [randomUUID(), tripId, item.category, item.label, normalizePackingLabel(item.label), item.position]
      );
    }
    const current = await client.query<any>(`SELECT id, normalized_label FROM trip_packing_list_items WHERE trip_id = $1`, [tripId]);
    for (const item of current.rows) {
      if (items.some((candidate) => normalizePackingLabel(candidate.label) === item.normalized_label)) {
        await client.query(`INSERT INTO trip_packing_item_sources (id, trip_item_id, contribution_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [randomUUID(), item.id, contributionId]);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return getPackingListV2(userId, tripId);
};

export const addTripPackingItemV2 = async (userId: string, tripId: string, itemInput: { category?: unknown; label?: unknown }): Promise<PackingListV2Trip> => {
  const current = await getPackingListV2(userId, tripId);
  const manual = current.groups.find((group) => group.kind === 'trip_manual')?.items ?? [];
  return replaceTripPackingListV2(userId, tripId, [...manual, itemInput]);
};

export const removeTripPackingItemV2 = async (userId: string, tripId: string, itemId: string): Promise<PackingListV2Trip> => {
  const current = await getPackingListV2(userId, tripId);
  const manual = (current.groups.find((group) => group.kind === 'trip_manual')?.items ?? []).filter((item) => item.id !== itemId);
  return replaceTripPackingListV2(userId, tripId, manual);
};

export const reconcileUserPackingListsV2 = async (userId: string): Promise<{ tripsReconciled: number }> => {
  const p = getPool();
  const trips = await p.query<{ id: string }>(
    `SELECT DISTINCT t.id FROM trips t JOIN group_members gm ON gm.group_id = t.group_id
     WHERE gm.user_id = $1 AND gm.removed_at IS NULL`,
    [userId]
  );
  for (const trip of trips.rows) await getPackingListV2(userId, trip.id);
  return { tripsReconciled: trips.rows.length };
};

// Backwards-compatible export; call poolClient() when you need the Pool instance.
export const poolClient = (): Pool => getPool();

/** Whether an account may take an address its sign-in provider confirmed: free, its own, or only listed by somebody else. */
const canAdoptProviderEmail = async (db: Queryable, userId: string, email: string): Promise<boolean> => {
  const owner = await findEmailOwner(db, email);
  if (owner && owner.id !== userId && owner.ownership !== 'unconfirmed_extra') return false;
  await releaseUnconfirmedExtraEmail(db, email, userId);
  return true;
};

export const findOrCreateGoogleUser = async (profile: any): Promise<User> => {
    const p = getPool();
    const { id, displayName, emails, photos, name } = profile;

    const email = normalizeEmail(String(emails?.[0]?.value ?? ''));
    if (!email) {
        throw new Error('Google profile did not return an email');
    }

    const existing = await p.query<User>(`SELECT * FROM users WHERE google_id = $1`, [id]);
    if (existing.rows.length) {
        const user = existing.rows[0];
        await p.query(`UPDATE users SET picture = $1, first_name = $2, last_name = $3 WHERE id = $4`, [photos?.[0]?.value, name?.givenName, name?.familyName, user.id]);
        if (isGoogleEmailConfirmed(profile) && await canAdoptProviderEmail(p, user.id, email)) {
            await p.query(`UPDATE users SET email = $1, email_verified = true, email_verified_at = NOW() WHERE id = $2`, [email, user.id]);
            await upsertUserEmail(p, user.id, email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
        }
        await ensurePackingListForUserWithRunner(p, user.id);
        return user;
    }

    if (!isGoogleEmailConfirmed(profile)) {
        throw new Error('Google sign-in email is not verified');
    }

    const existingByEmail = await findEmailOwner(p, email);
    if (existingByEmail && existingByEmail.ownership !== 'unconfirmed_extra') {
        const user = existingByEmail.user;
        if (existingByEmail.ownership === 'unconfirmed_account') {
            await takeOverUnconfirmedAccount(p, existingByEmail, 'google', { firstName: name?.givenName, lastName: name?.familyName });
        }
        await p.query(
            `UPDATE users SET google_id = $1, picture = $2, first_name = $3, last_name = $4, email_verified = true, email_verified_at = NOW() WHERE id = $5`,
            [id, photos?.[0]?.value, name?.givenName, name?.familyName, user.id]
        );
        await upsertUserEmail(p, user.id, email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
        await ensurePackingListForUserWithRunner(p, user.id);
        return user;
    }

    await releaseUnconfirmedExtraEmail(p, email);
    const newUserId = randomUUID();
    const username = await generateUniqueUsername(p, name?.givenName ?? '', name?.familyName ?? '', email);
    await p.query(
        `INSERT INTO users (id, email, username, username_normalized, provider, google_id, picture, first_name, last_name, email_verified, email_verified_at)
         VALUES ($1, $2, $3, $4, 'google', $5, $6, $7, $8, true, NOW())`,
        [newUserId, email, username, username, id, photos?.[0]?.value, name?.givenName, name?.familyName]
    );
    await upsertUserEmail(p, newUserId, email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
    await ensurePackingListForUserWithRunner(p, newUserId);

    return { id: newUserId, email, provider: 'google', emailVerified: true, role: 'user' };
};

export interface AppleProfile {
  appleId: string;
  email?: string;
  emailVerified: boolean;
  firstName?: string;
  lastName?: string;
}

export const findOrCreateAppleUser = async (profile: AppleProfile): Promise<User> => {
    const p = getPool();
    const { appleId, firstName, lastName, emailVerified } = profile;
    const email = profile.email ? normalizeEmail(profile.email) : undefined;

    // A matching apple_id already proves identity via the signed id_token's `sub`
    // claim, independent of email_verified — so a returning user must still be
    // able to log in even if Apple ever reports an unverified email on this
    // login. The verified-email requirement below only guards the paths that
    // use email as the identity signal: linking-by-email and new-account creation.
    const existing = await p.query<User>(`SELECT * FROM users WHERE apple_id = $1`, [appleId]);
    if (existing.rows.length) {
        const user = existing.rows[0];
        const adoptEmail = Boolean(email && emailVerified) && await canAdoptProviderEmail(p, user.id, email!);
        if (email && adoptEmail) {
            await p.query(
                `UPDATE users SET email = $1, first_name = COALESCE($2, first_name), last_name = COALESCE($3, last_name), email_verified = true, email_verified_at = NOW() WHERE id = $4`,
                [email, firstName, lastName, user.id]
            );
            await upsertUserEmail(p, user.id, email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
        }
        await ensurePackingListForUserWithRunner(p, user.id);
        return email && adoptEmail ? { ...user, email, firstName: firstName ?? user.firstName, lastName: lastName ?? user.lastName } : user;
    }

    if (email && !emailVerified) {
        throw new Error('Apple sign-in email is not verified');
    }

    if (!email) {
        throw new Error('Apple sign-in did not return an email for a new user');
    }

    const existingByEmail = await findEmailOwner(p, email);
    if (existingByEmail && existingByEmail.ownership !== 'unconfirmed_extra') {
        const user = existingByEmail.user;
        if (existingByEmail.ownership === 'unconfirmed_account') {
            await takeOverUnconfirmedAccount(p, existingByEmail, 'apple', { firstName, lastName });
        }
        await p.query(
            `UPDATE users SET apple_id = $1, first_name = COALESCE($2, first_name), last_name = COALESCE($3, last_name), email_verified = true, email_verified_at = NOW() WHERE id = $4`,
            [appleId, firstName, lastName, user.id]
        );
        await upsertUserEmail(p, user.id, email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
        await ensurePackingListForUserWithRunner(p, user.id);
        return user;
    }

    await releaseUnconfirmedExtraEmail(p, email);
    const newUserId = randomUUID();
    const username = await generateUniqueUsername(p, firstName ?? '', lastName ?? '', email);
    await p.query(
        `INSERT INTO users (id, email, username, username_normalized, provider, apple_id, first_name, last_name, email_verified, email_verified_at)
         VALUES ($1, $2, $3, $4, 'apple', $5, $6, $7, true, NOW())`,
        [newUserId, email, username, username, appleId, firstName, lastName]
    );
    await upsertUserEmail(p, newUserId, email, { isPrimary: true, isVerified: true, verifiedAt: new Date() });
    await ensurePackingListForUserWithRunner(p, newUserId);

    return { id: newUserId, email, provider: 'apple', emailVerified: true, role: 'user' };
};

export const deleteAllUsers = async (userIds: string[]): Promise<void> => {
  const p = getPool();
  await p.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
};

// ---- Entitlement system functions ----

export const getUserRole = async (userId: string): Promise<UserRole> => {
  const p = getPool();
  const { rows } = await p.query<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [userId]);
  return (rows[0]?.role ?? 'user') as UserRole;
};

export const setUserRole = async (userId: string, role: UserRole): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE users SET role = $1 WHERE id = $2`, [role, userId]);
  await p.query('UPDATE web_users SET sessions_valid_after = $2 WHERE id = $1', [userId, Date.now()]);
};

export const listTiers = async (): Promise<Tier[]> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; key: string; display_name: string; rank: number; is_active: boolean; created_at: string;
  }>(`SELECT id, key, display_name, rank, is_active, created_at FROM tiers ORDER BY rank`);
  return rows.map(r => ({
    id: r.id,
    key: r.key,
    displayName: r.display_name,
    rank: r.rank,
    isActive: r.is_active,
    createdAt: r.created_at,
  }));
};

export const getTierByKey = async (key: string): Promise<Tier | null> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; key: string; display_name: string; rank: number; is_active: boolean; created_at: string;
  }>(`SELECT id, key, display_name, rank, is_active, created_at FROM tiers WHERE key = $1`, [key]);
  if (!rows.length) return null;
  const r = rows[0];
  return { id: r.id, key: r.key, displayName: r.display_name, rank: r.rank, isActive: r.is_active, createdAt: r.created_at };
};

export const listFeatures = async (): Promise<Feature[]> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; key: string; description: string; default_enabled: boolean; created_at: string;
  }>(`SELECT id, key, description, default_enabled, created_at FROM features ORDER BY key`);
  return rows.map(r => ({
    id: r.id,
    key: r.key,
    description: r.description,
    defaultEnabled: r.default_enabled,
    createdAt: r.created_at,
  }));
};

export const listTierLimits = async (tierId: string): Promise<TierLimit[]> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; tier_id: string; limit_key: string; limit_value: number; created_at: string;
  }>(`SELECT id, tier_id, limit_key, limit_value, created_at FROM tier_limits WHERE tier_id = $1`, [tierId]);
  return rows.map(r => ({
    id: r.id,
    tierId: r.tier_id,
    limitKey: r.limit_key,
    limitValue: r.limit_value,
    createdAt: r.created_at,
  }));
};

export const upsertTierLimit = async (tierId: string, limitKey: string, limitValue: number): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO tier_limits (id, tier_id, limit_key, limit_value)
     VALUES (uuid_generate_v4(), $1, $2, $3)
     ON CONFLICT (tier_id, limit_key) DO UPDATE SET limit_value = EXCLUDED.limit_value`,
    [tierId, limitKey, limitValue]
  );
};

export const getTierLimitValue = async (tierId: string, limitKey: string): Promise<number | null> => {
  const p = getPool();
  const { rows } = await p.query<{ limit_value: number }>(
    `SELECT limit_value FROM tier_limits WHERE tier_id = $1 AND limit_key = $2`,
    [tierId, limitKey]
  );
  return rows[0]?.limit_value ?? null;
};

export const listTierEntitlements = async (tierId: string): Promise<TierEntitlement[]> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; tier_id: string; feature_id: string; is_allowed: boolean; created_at: string;
  }>(`SELECT id, tier_id, feature_id, is_allowed, created_at FROM tier_entitlements WHERE tier_id = $1`, [tierId]);
  return rows.map(r => ({
    id: r.id,
    tierId: r.tier_id,
    featureId: r.feature_id,
    isAllowed: r.is_allowed,
    createdAt: r.created_at,
  }));
};

export const upsertTierEntitlement = async (tierId: string, featureId: string, isAllowed: boolean): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO tier_entitlements (id, tier_id, feature_id, is_allowed)
     VALUES (uuid_generate_v4(), $1, $2, $3)
     ON CONFLICT (tier_id, feature_id) DO UPDATE SET is_allowed = EXCLUDED.is_allowed`,
    [tierId, featureId, isAllowed]
  );
};

export const getCurrentUserTier = async (userId: string): Promise<(UserTier & { tierKey: string }) | null> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; user_id: string; tier_id: string; source: string; reason: string | null;
    assigned_by: string | null; effective_from: string; effective_to: string | null; created_at: string;
    tier_key: string;
  }>(
    `SELECT ut.id, ut.user_id, ut.tier_id, ut.source, ut.reason, ut.assigned_by,
            ut.effective_from, ut.effective_to, ut.created_at, t.key AS tier_key
     FROM user_tiers ut
     JOIN tiers t ON t.id = ut.tier_id
     WHERE ut.user_id = $1 AND ut.effective_to IS NULL
     ORDER BY ut.effective_from DESC
     LIMIT 1`,
    [userId]
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: r.id,
    userId: r.user_id,
    tierId: r.tier_id,
    source: r.source as 'system' | 'admin',
    reason: r.reason,
    assignedBy: r.assigned_by,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    createdAt: r.created_at,
    tierKey: r.tier_key,
  };
};

export const setUserTier = async (
  userId: string,
  tierKey: string,
  source: 'system' | 'billing' | 'admin_override' | 'admin',
  assignedBy: string | null,
  reason?: string
): Promise<void> => {
  const p = getPool();
  const tier = await getTierByKey(tierKey);
  if (!tier) throw new Error(`Tier not found: ${tierKey}`);
  await p.query(
    `UPDATE user_tiers SET effective_to = NOW() WHERE user_id = $1 AND effective_to IS NULL`,
    [userId]
  );
  await p.query(
    `INSERT INTO user_tiers (id, user_id, tier_id, source, reason, assigned_by)
     VALUES (uuid_generate_v4(), $1, $2, $3, $4, $5)`,
    [userId, tier.id, source, reason ?? null, assignedBy]
  );
};

export const ensureCurrentUserTier = async (userId: string, tierKey = 'free'): Promise<void> => {
  const p = getPool();
  const { rows } = await p.query<{ id: string }>(
    `SELECT id
     FROM user_tiers
     WHERE user_id = $1 AND effective_to IS NULL
     LIMIT 1`,
    [userId]
  );
  if (rows.length) return;
  await setUserTier(userId, tierKey, 'system', null, 'Automatic default tier assignment');
};

export const upsertTier = async (key: string, displayName: string, rank: number): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO tiers (id, key, display_name, rank)
     VALUES (uuid_generate_v4(), $1, $2, $3)
     ON CONFLICT (key) DO NOTHING`,
    [key, displayName, rank],
  );
};

export const upsertFeature = async (key: string, description: string, defaultEnabled: boolean): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO features (id, key, description, default_enabled)
     VALUES (uuid_generate_v4(), $1, $2, $3)
     ON CONFLICT (key) DO NOTHING`,
    [key, description, defaultEnabled],
  );
};

const emptyPrivacyPreferences = (userId: string): PrivacyPreferences => ({
  userId, productAnalytics: null, optionalDiagnostics: null, productEpoch: 0,
  diagnosticsEpoch: 0, diagnosticPseudonym: null, revision: 0,
  noticeVersion: null, productNoticeVersion: null, diagnosticsNoticeVersion: null, updatedAt: null,
});

const mapPrivacyPreferences = (userId: string, row?: Record<string, any>): PrivacyPreferences => row ? ({
  userId,
  productAnalytics: row.product_analytics,
  optionalDiagnostics: row.optional_diagnostics,
  productEpoch: Number(row.product_epoch),
  diagnosticsEpoch: Number(row.diagnostics_epoch),
  diagnosticPseudonym: row.diagnostic_pseudonym,
  revision: Number(row.revision),
  noticeVersion: row.notice_version,
  productNoticeVersion: row.product_notice_version,
  diagnosticsNoticeVersion: row.diagnostics_notice_version,
  updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
}) : emptyPrivacyPreferences(userId);

export const getPrivacyPreferences = async (userId: string): Promise<PrivacyPreferences> => {
  const { rows } = await getPool().query(`SELECT * FROM privacy_preferences WHERE user_id = $1`, [userId]);
  return mapPrivacyPreferences(userId, rows[0]);
};

/** Compare-and-swap and the matching evidence rows commit in one transaction. */
export const updatePrivacyPreferences = async (userId: string, update: PrivacyPreferenceUpdate): Promise<PrivacyPreferences> => {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO privacy_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );
    const { rows } = await client.query(`SELECT * FROM privacy_preferences WHERE user_id = $1`, [userId]);
    const current = mapPrivacyPreferences(userId, rows[0]);
    if (current.revision !== update.revision) {
      const error = new Error('Privacy preferences changed; refresh and try again');
      (error as Error & { code?: string }).code = 'PRIVACY_REVISION_CONFLICT';
      throw error;
    }
    const productAnalytics = update.productAnalytics ?? current.productAnalytics;
    const optionalDiagnostics = update.optionalDiagnostics ?? current.optionalDiagnostics;
    const productChanged = update.productAnalytics !== undefined &&
      (productAnalytics !== current.productAnalytics || (productAnalytics && update.productNoticeVersion !== current.productNoticeVersion));
    const diagnosticsChanged = update.optionalDiagnostics !== undefined &&
      (optionalDiagnostics !== current.optionalDiagnostics || (optionalDiagnostics && update.diagnosticsNoticeVersion !== current.diagnosticsNoticeVersion));
    if (!productChanged && !diagnosticsChanged) {
      await client.query('COMMIT');
      return current;
    }
    const productEpoch = current.productEpoch + Number(productChanged);
    const diagnosticsEpoch = current.diagnosticsEpoch + Number(diagnosticsChanged);
    const diagnosticPseudonym = diagnosticsChanged
      ? (optionalDiagnostics ? randomUUID() : null)
      : current.diagnosticPseudonym;
    const result = await client.query(
      `UPDATE privacy_preferences
       SET product_analytics = $3, optional_diagnostics = $4,
           product_epoch = $5, diagnostics_epoch = $6, diagnostic_pseudonym = $7,
           revision = revision + 1, notice_version = $8,
           product_notice_version = $9, diagnostics_notice_version = $10,
           updated_at = NOW()
       WHERE user_id = $1 AND revision = $2 RETURNING *`,
      [userId, update.revision, productAnalytics, optionalDiagnostics, productEpoch,
        diagnosticsEpoch, diagnosticPseudonym,
        productChanged ? update.productNoticeVersion : (diagnosticsChanged ? update.diagnosticsNoticeVersion : current.noticeVersion),
        productChanged ? update.productNoticeVersion : current.productNoticeVersion,
        diagnosticsChanged ? update.diagnosticsNoticeVersion : current.diagnosticsNoticeVersion],
    );
    if (!result.rows.length) {
      const error = new Error('Privacy preferences changed; refresh and try again');
      (error as Error & { code?: string }).code = 'PRIVACY_REVISION_CONFLICT';
      throw error;
    }
    const next = mapPrivacyPreferences(userId, result.rows[0]);
    for (const [purpose, changed, granted, epoch] of [
      ['product_analytics', productChanged, productAnalytics, productEpoch],
      ['optional_diagnostics', diagnosticsChanged, optionalDiagnostics, diagnosticsEpoch],
    ] as const) {
      if (!changed) continue;
      await client.query(
        `INSERT INTO privacy_choice_events
          (id, user_id, purpose, granted, epoch, revision, notice_version, platform)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [randomUUID(), userId, purpose, granted, epoch, next.revision,
          purpose === 'product_analytics' ? update.productNoticeVersion : update.diagnosticsNoticeVersion, update.platform],
      );
    }
    await client.query('COMMIT');
    return next;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const getFeatureFlag = async (key: string): Promise<FeatureFlag | null> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; key: string; enabled: boolean; scope: string;
    updated_by: string | null; updated_at: string; created_at: string;
  }>(`SELECT id, key, enabled, scope, updated_by, updated_at, created_at FROM feature_flags WHERE key = $1`, [key]);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: r.id,
    key: r.key,
    enabled: r.enabled,
    scope: r.scope as 'global',
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
    createdAt: r.created_at,
  };
};

export const listFeatureFlags = async (): Promise<FeatureFlag[]> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; key: string; enabled: boolean; scope: string;
    updated_by: string | null; updated_at: string; created_at: string;
  }>(`SELECT id, key, enabled, scope, updated_by, updated_at, created_at FROM feature_flags ORDER BY key`);
  return rows.map(r => ({
    id: r.id,
    key: r.key,
    enabled: r.enabled,
    scope: r.scope as 'global',
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
    createdAt: r.created_at,
  }));
};

export const setFeatureFlag = async (key: string, enabled: boolean, updatedBy: string | null): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO feature_flags (id, key, enabled, updated_by, updated_at)
     VALUES (uuid_generate_v4(), $1, $2, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, enabled, updatedBy]
  );
};

const mapAiProviderConfigRow = (r: {
  feature_key: string;
  provider: string;
  model: string;
  enabled: boolean;
  updated_by: string | null;
  updated_at: string | Date;
}): AiProviderConfig => ({
  featureKey: r.feature_key,
  provider: r.provider,
  model: r.model,
  enabled: r.enabled,
  updatedBy: r.updated_by,
  updatedAt: new Date(r.updated_at).toISOString(),
});

export const getAiProviderConfig = async (featureKey: string): Promise<AiProviderConfig | null> => {
  const p = getPool();
  const { rows } = await p.query<{
    feature_key: string;
    provider: string;
    model: string;
    enabled: boolean;
    updated_by: string | null;
    updated_at: string;
  }>(
    `SELECT feature_key, provider, model, enabled, updated_by, updated_at
     FROM ai_provider_config
     WHERE feature_key = $1`,
    [featureKey]
  );
  return rows[0] ? mapAiProviderConfigRow(rows[0]) : null;
};

export const listAiProviderConfigs = async (): Promise<AiProviderConfig[]> => {
  const p = getPool();
  const { rows } = await p.query<{
    feature_key: string;
    provider: string;
    model: string;
    enabled: boolean;
    updated_by: string | null;
    updated_at: string;
  }>(
    `SELECT feature_key, provider, model, enabled, updated_by, updated_at
     FROM ai_provider_config
     ORDER BY feature_key`
  );
  return rows.map(mapAiProviderConfigRow);
};

export const setAiProviderConfig = async (config: {
  featureKey: string;
  provider: string;
  model: string;
  enabled: boolean;
  updatedBy: string | null;
}): Promise<AiProviderConfig> => {
  const p = getPool();
  const { rows } = await p.query<{
    feature_key: string;
    provider: string;
    model: string;
    enabled: boolean;
    updated_by: string | null;
    updated_at: string;
  }>(
    `INSERT INTO ai_provider_config (feature_key, provider, model, enabled, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (feature_key) DO UPDATE SET
       provider = EXCLUDED.provider,
       model = EXCLUDED.model,
       enabled = EXCLUDED.enabled,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING feature_key, provider, model, enabled, updated_by, updated_at`,
    [config.featureKey, config.provider, config.model, config.enabled, config.updatedBy]
  );
  return mapAiProviderConfigRow(rows[0]);
};

const mapAdminSettingRow = (r: {
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: string | Date;
}): AdminSetting => ({
  key: r.key,
  value: r.value,
  updatedBy: r.updated_by,
  updatedAt: new Date(r.updated_at).toISOString(),
});

export const getAdminSetting = async (key: string): Promise<AdminSetting | null> => {
  const p = getPool();
  const { rows } = await p.query<{
    key: string;
    value: string;
    updated_by: string | null;
    updated_at: string;
  }>(
    `SELECT key, value, updated_by, updated_at FROM admin_settings WHERE key = $1`,
    [key]
  );
  return rows[0] ? mapAdminSettingRow(rows[0]) : null;
};

export const setAdminSetting = async (setting: {
  key: string;
  value: string;
  updatedBy: string | null;
}): Promise<AdminSetting> => {
  const p = getPool();
  const { rows } = await p.query<{
    key: string;
    value: string;
    updated_by: string | null;
    updated_at: string;
  }>(
    `INSERT INTO admin_settings (key, value, updated_by, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING key, value, updated_by, updated_at`,
    [setting.key, setting.value, setting.updatedBy]
  );
  return mapAdminSettingRow(rows[0]);
};

const AI_ANALYTICS_TABLES = new Set<AiAnalyticsMetricTable>([
  'ai_daily_metrics',
  'ai_provider_metrics',
  'ai_prompt_metrics',
  'ai_parser_metrics',
  'ai_field_metrics',
  'ai_cost_metrics',
]);

const normalizeMetricDate = (value: string | Date): string => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  return date.toISOString().slice(0, 10);
};

const validateAnalyticsTable = (table: AiAnalyticsMetricTable): AiAnalyticsMetricTable => {
  if (!AI_ANALYTICS_TABLES.has(table)) throw new Error(`Unsupported AI analytics table: ${table}`);
  return table;
};

const mapAiAnalyticsRow = (
  table: AiAnalyticsMetricTable,
  row: Record<string, any>,
): AiAnalyticsMetric => {
  const dimensions: Record<string, string> = {};
  for (const key of ['feature_key', 'provider', 'model', 'caller_id', 'parser_name', 'item_type', 'field_name']) {
    if (row[key] != null) {
      dimensions[key.replace(/_([a-z])/g, (_m, c) => c.toUpperCase())] = String(row[key]);
    }
  }
  return {
    table,
    periodStart: normalizeMetricDate(row.period_start),
    periodType: row.period_type as AiAnalyticsPeriodType,
    dimensions,
    metricKey: String(row.metric_key),
    metricValue: Number(row.metric_value ?? 0),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
};

const getMetricColumns = (table: AiAnalyticsMetricTable): string[] => {
  switch (table) {
    case 'ai_daily_metrics':
      return ['feature_key'];
    case 'ai_provider_metrics':
    case 'ai_cost_metrics':
      return ['provider', 'model'];
    case 'ai_prompt_metrics':
      return ['feature_key', 'caller_id'];
    case 'ai_parser_metrics':
      return ['parser_name'];
    case 'ai_field_metrics':
      return ['item_type', 'field_name'];
    default:
      return [];
  }
};

const snakeDimensionValue = (dimensions: Record<string, string>, column: string): string => {
  const camel = column.replace(/_([a-z])/g, (_m, c) => c.toUpperCase());
  return String(dimensions[camel] ?? dimensions[column] ?? 'unknown');
};

export const upsertAiAnalyticsMetric = async (metric: Omit<AiAnalyticsMetric, 'updatedAt'>): Promise<AiAnalyticsMetric> => {
  const table = validateAnalyticsTable(metric.table);
  const p = getPool();
  const dimensionColumns = getMetricColumns(table);
  const columns = ['period_start', 'period_type', ...dimensionColumns, 'metric_key', 'metric_value'];
  const conflictColumns = ['period_start', 'period_type', ...dimensionColumns, 'metric_key'];
  const values = [
    metric.periodStart,
    metric.periodType,
    ...dimensionColumns.map((column) => snakeDimensionValue(metric.dimensions, column)),
    metric.metricKey,
    metric.metricValue,
  ];
  const placeholders = values.map((_value, index) => `$${index + 1}`).join(', ');
  const { rows } = await p.query(
    `INSERT INTO ${table} (${columns.join(', ')}, updated_at)
     VALUES (${placeholders}, NOW())
     ON CONFLICT (${conflictColumns.join(', ')}) DO UPDATE SET
       metric_value = EXCLUDED.metric_value,
       updated_at = NOW()
     RETURNING *`,
    values
  );
  return mapAiAnalyticsRow(table, rows[0]);
};

export const listAiAnalyticsMetrics = async (options: {
  table?: AiAnalyticsMetricTable;
  periodType?: AiAnalyticsPeriodType;
  periodStart?: string;
  limit?: number;
} = {}): Promise<AiAnalyticsMetric[]> => {
  const p = getPool();
  const tables = options.table ? [validateAnalyticsTable(options.table)] : Array.from(AI_ANALYTICS_TABLES);
  const limit = Math.max(1, Math.min(Number(options.limit ?? 250), 1000));
  const out: AiAnalyticsMetric[] = [];
  for (const table of tables) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (options.periodType) {
      params.push(options.periodType);
      where.push(`period_type = $${params.length}`);
    }
    if (options.periodStart) {
      params.push(options.periodStart);
      where.push(`period_start = $${params.length}`);
    }
    params.push(limit);
    const { rows } = await p.query(
      `SELECT * FROM ${table}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY period_start DESC, updated_at DESC
       LIMIT $${params.length}`,
      params
    );
    out.push(...rows.map((row) => mapAiAnalyticsRow(table, row)));
  }
  return out.sort((a, b) => b.periodStart.localeCompare(a.periodStart)).slice(0, limit);
};

const toIsoOrNull = (value: string | Date | null | undefined): string | null =>
  value == null ? null : new Date(value).toISOString();

const mapAiExperimentRow = (r: Record<string, any>): AiExperiment => ({
  experimentId: String(r.experiment_id),
  featureKey: String(r.feature_key),
  experimentKind: r.experiment_kind,
  name: String(r.name),
  status: r.status,
  variants: Array.isArray(r.variants) ? r.variants : JSON.parse(r.variants ?? '[]'),
  controlVariantId: r.control_variant_id ?? null,
  minSampleSize: Number(r.min_sample_size ?? 200),
  maxDurationDays: Number(r.max_duration_days ?? 30),
  startedAt: toIsoOrNull(r.started_at),
  endsAt: toIsoOrNull(r.ends_at),
  winningVariantId: r.winning_variant_id ?? null,
  createdBy: r.created_by ?? null,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

export const createAiExperiment = async (experiment: {
  featureKey: string;
  experimentKind?: AiExperiment['experimentKind'];
  name: string;
  variants: AiExperiment['variants'];
  controlVariantId?: string | null;
  minSampleSize?: number;
  maxDurationDays?: number;
  createdBy?: string | null;
}): Promise<AiExperiment> => {
  const p = getPool();
  const { rows } = await p.query(
    `INSERT INTO ai_experiments
       (feature_key, experiment_kind, name, variants, control_variant_id, min_sample_size, max_duration_days, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
     RETURNING *`,
    [
      experiment.featureKey,
      experiment.experimentKind ?? 'shadow_compare',
      experiment.name,
      JSON.stringify(experiment.variants),
      experiment.controlVariantId ?? null,
      experiment.minSampleSize ?? 200,
      experiment.maxDurationDays ?? 30,
      experiment.createdBy ?? null,
    ],
  );
  return mapAiExperimentRow(rows[0]);
};

export const listAiExperiments = async (options: {
  featureKey?: string;
  experimentKind?: AiExperiment['experimentKind'];
  status?: AiExperiment['status'];
  limit?: number;
} = {}): Promise<AiExperiment[]> => {
  const p = getPool();
  const params: unknown[] = [];
  const where: string[] = [];
  if (options.featureKey) {
    params.push(options.featureKey);
    where.push(`feature_key = $${params.length}`);
  }
  if (options.experimentKind) {
    params.push(options.experimentKind);
    where.push(`experiment_kind = $${params.length}`);
  }
  if (options.status) {
    params.push(options.status);
    where.push(`status = $${params.length}`);
  }
  const limit = Math.max(1, Math.min(Number(options.limit ?? 100), 500));
  params.push(limit);
  const { rows } = await p.query(
    `SELECT * FROM ai_experiments
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY created_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapAiExperimentRow);
};

export const getAiExperiment = async (experimentId: string): Promise<AiExperiment | null> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT * FROM ai_experiments WHERE experiment_id = $1`, [experimentId]);
  return rows[0] ? mapAiExperimentRow(rows[0]) : null;
};

export const updateAiExperimentStatus = async (params: {
  experimentId: string;
  status: AiExperiment['status'];
  winningVariantId?: string | null;
}): Promise<AiExperiment> => {
  const p = getPool();
  const startedExpr = params.status === 'running' ? `COALESCE(started_at, NOW())` : `started_at`;
  const { rows } = await p.query(
    `UPDATE ai_experiments
     SET status = $2,
         started_at = ${startedExpr},
         ends_at = CASE WHEN $2 = 'completed' THEN COALESCE(ends_at, NOW()) ELSE ends_at END,
         winning_variant_id = COALESCE($3, winning_variant_id),
         updated_at = NOW()
     WHERE experiment_id = $1
     RETURNING *`,
    [params.experimentId, params.status, params.winningVariantId ?? null],
  );
  if (!rows[0]) throw new Error(`AI experiment not found: ${params.experimentId}`);
  return mapAiExperimentRow(rows[0]);
};

const mapAiExperimentAssignmentRow = (r: Record<string, any>): AiExperimentAssignment => ({
  assignmentKey: String(r.assignment_key),
  experimentId: String(r.experiment_id),
  variantId: String(r.variant_id),
  originalVariantId: r.original_variant_id ?? null,
  assignedAt: new Date(r.assigned_at).toISOString(),
  reassignedAt: toIsoOrNull(r.reassigned_at),
});

export const getOrCreateAiExperimentAssignment = async (assignment: {
  assignmentKey: string;
  experimentId: string;
  variantId: string;
}): Promise<AiExperimentAssignment> => {
  const p = getPool();
  const { rows } = await p.query(
    `INSERT INTO ai_experiment_assignments (assignment_key, experiment_id, variant_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (assignment_key, experiment_id) DO UPDATE SET assignment_key = EXCLUDED.assignment_key
     RETURNING *`,
    [assignment.assignmentKey, assignment.experimentId, assignment.variantId],
  );
  return mapAiExperimentAssignmentRow(rows[0]);
};

export const reassignAiExperimentVariantToControl = async (params: {
  experimentId: string;
  variantId: string;
  controlVariantId: string;
}): Promise<number> => {
  const p = getPool();
  const result = await p.query(
    `UPDATE ai_experiment_assignments
     SET variant_id = $3,
         original_variant_id = COALESCE(original_variant_id, variant_id),
         reassigned_at = NOW()
     WHERE experiment_id = $1 AND variant_id = $2`,
    [params.experimentId, params.variantId, params.controlVariantId],
  );
  return result.rowCount ?? 0;
};

export const listAiExperimentAssignments = async (options: { experimentId?: string; limit?: number } = {}): Promise<AiExperimentAssignment[]> => {
  const p = getPool();
  const params: unknown[] = [];
  const where: string[] = [];
  if (options.experimentId) {
    params.push(options.experimentId);
    where.push(`experiment_id = $${params.length}`);
  }
  const limit = Math.max(1, Math.min(Number(options.limit ?? 500), 2000));
  params.push(limit);
  const { rows } = await p.query(
    `SELECT * FROM ai_experiment_assignments
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY assigned_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapAiExperimentAssignmentRow);
};

export const deleteCompletedAiExperimentAssignmentsOlderThan = async (cutoffIso: string): Promise<number> => {
  const p = getPool();
  const result = await p.query(
    `DELETE FROM ai_experiment_assignments a
     USING ai_experiments e
     WHERE a.experiment_id = e.experiment_id
       AND e.status = 'completed'
       AND e.ends_at IS NOT NULL
       AND e.ends_at < $1`,
    [cutoffIso],
  );
  return result.rowCount ?? 0;
};

const mapAiAbTestMetricRow = (r: Record<string, any>): AiAbTestMetric => ({
  experimentId: String(r.experiment_id),
  variantId: String(r.variant_id),
  day: normalizeMetricDate(r.day),
  requestCount: Number(r.request_count ?? 0),
  successRate: Number(r.success_rate ?? 0),
  avgQualityScore: Number(r.avg_quality_score ?? 0),
  avgCostUsd: Number(r.avg_cost_usd ?? 0),
  avgLatencyMs: Number(r.avg_latency_ms ?? 0),
  groundTruthAgreement: r.ground_truth_agreement == null ? null : Number(r.ground_truth_agreement),
  groundTruthSignal: r.ground_truth_signal ?? null,
  updatedAt: new Date(r.updated_at).toISOString(),
});

export const upsertAiAbTestMetric = async (metric: Omit<AiAbTestMetric, 'updatedAt'>): Promise<AiAbTestMetric> => {
  const p = getPool();
  const { rows } = await p.query(
    `INSERT INTO ai_ab_test_metrics
       (experiment_id, variant_id, day, request_count, success_rate, avg_quality_score, avg_cost_usd, avg_latency_ms, ground_truth_agreement, ground_truth_signal, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     ON CONFLICT (experiment_id, variant_id, day) DO UPDATE SET
       request_count = EXCLUDED.request_count,
       success_rate = EXCLUDED.success_rate,
       avg_quality_score = EXCLUDED.avg_quality_score,
       avg_cost_usd = EXCLUDED.avg_cost_usd,
       avg_latency_ms = EXCLUDED.avg_latency_ms,
       ground_truth_agreement = EXCLUDED.ground_truth_agreement,
       ground_truth_signal = EXCLUDED.ground_truth_signal,
       updated_at = NOW()
     RETURNING *`,
    [
      metric.experimentId,
      metric.variantId,
      metric.day,
      metric.requestCount,
      metric.successRate,
      metric.avgQualityScore,
      metric.avgCostUsd,
      metric.avgLatencyMs,
      metric.groundTruthAgreement ?? null,
      metric.groundTruthSignal ?? null,
    ],
  );
  return mapAiAbTestMetricRow(rows[0]);
};

export const listAiAbTestMetrics = async (options: { experimentId?: string; limit?: number } = {}): Promise<AiAbTestMetric[]> => {
  const p = getPool();
  const limit = Math.max(1, Math.min(Number(options.limit ?? 250), 1000));
  const params: unknown[] = [];
  const where: string[] = [];
  if (options.experimentId) {
    params.push(options.experimentId);
    where.push(`experiment_id = $${params.length}`);
  }
  params.push(limit);
  const { rows } = await p.query(
    `SELECT * FROM ai_ab_test_metrics
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY day DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapAiAbTestMetricRow);
};

const mapAiProviderCertificationRow = (r: Record<string, any>): AiProviderCertification => ({
  providerId: String(r.provider_id),
  certifiedAt: new Date(r.certified_at).toISOString(),
  certifiedBy: r.certified_by ?? null,
  contractSuiteVersion: String(r.contract_suite_version),
  notes: r.notes ?? null,
});

export const getAiProviderCertification = async (providerId: string): Promise<AiProviderCertification | null> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT * FROM ai_provider_certifications WHERE provider_id = $1`, [providerId]);
  return rows[0] ? mapAiProviderCertificationRow(rows[0]) : null;
};

export const listAiProviderCertifications = async (): Promise<AiProviderCertification[]> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT * FROM ai_provider_certifications ORDER BY provider_id`);
  return rows.map(mapAiProviderCertificationRow);
};

export const setAiProviderCertification = async (cert: {
  providerId: string;
  certifiedBy: string | null;
  contractSuiteVersion: string;
  notes?: string | null;
}): Promise<AiProviderCertification> => {
  const p = getPool();
  const { rows } = await p.query(
    `INSERT INTO ai_provider_certifications (provider_id, certified_at, certified_by, contract_suite_version, notes)
     VALUES ($1, NOW(), $2, $3, $4)
     ON CONFLICT (provider_id) DO UPDATE SET
       certified_at = NOW(),
       certified_by = EXCLUDED.certified_by,
       contract_suite_version = EXCLUDED.contract_suite_version,
       notes = EXCLUDED.notes
     RETURNING *`,
    [cert.providerId, cert.certifiedBy, cert.contractSuiteVersion, cert.notes ?? null],
  );
  return mapAiProviderCertificationRow(rows[0]);
};

export const deleteAiProviderCertification = async (providerId: string): Promise<void> => {
  await getPool().query(`DELETE FROM ai_provider_certifications WHERE provider_id = $1`, [providerId]);
};

const mapAiRecommendationRow = (r: Record<string, any>): AiRecommendation => ({
  recommendationId: String(r.recommendation_id),
  recommendationType: String(r.recommendation_type),
  featureKey: String(r.feature_key),
  subjectCurrent: typeof r.subject_current === 'string' ? JSON.parse(r.subject_current) : (r.subject_current ?? {}),
  subjectProposed: typeof r.subject_proposed === 'string' ? JSON.parse(r.subject_proposed) : (r.subject_proposed ?? {}),
  rationale: String(r.rationale),
  qualityDeltaEstimate: Number(r.quality_delta_estimate ?? 0),
  costDeltaEstimateUsdMonthly: Number(r.cost_delta_estimate_usd_monthly ?? 0),
  confidence: String(r.confidence ?? 'low'),
  supportingEvidenceRef: r.supporting_evidence_ref ?? null,
  supportingEvidenceQuery: typeof r.supporting_evidence_query === 'string' ? JSON.parse(r.supporting_evidence_query) : (r.supporting_evidence_query ?? null),
  engineVersion: String(r.engine_version),
  status: r.status,
  createdAt: new Date(r.created_at).toISOString(),
  respondedBy: r.responded_by ?? null,
  respondedAt: toIsoOrNull(r.responded_at),
  outcomeMeasuredAt: toIsoOrNull(r.outcome_measured_at),
  outcomeQualityDelta: r.outcome_quality_delta == null ? null : Number(r.outcome_quality_delta),
  outcomeCostDeltaUsdMonthly: r.outcome_cost_delta_usd_monthly == null ? null : Number(r.outcome_cost_delta_usd_monthly),
});

export const upsertAiRecommendation = async (rec: Partial<AiRecommendation> & {
  recommendationType: string;
  featureKey: string;
  subjectCurrent: Record<string, unknown>;
  subjectProposed: Record<string, unknown>;
  rationale: string;
  engineVersion: string;
}): Promise<AiRecommendation> => {
  const p = getPool();
  const { rows } = await p.query(
    `INSERT INTO ai_recommendations
       (recommendation_id, recommendation_type, feature_key, subject_current, subject_proposed, rationale,
        quality_delta_estimate, cost_delta_estimate_usd_monthly, confidence, supporting_evidence_ref,
        supporting_evidence_query, engine_version, status)
     VALUES (COALESCE($1::uuid, uuid_generate_v4()), $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10, $11::jsonb, $12, COALESCE($13, 'proposed'))
     ON CONFLICT (recommendation_id) DO UPDATE SET
       rationale = EXCLUDED.rationale,
       quality_delta_estimate = EXCLUDED.quality_delta_estimate,
       cost_delta_estimate_usd_monthly = EXCLUDED.cost_delta_estimate_usd_monthly,
       confidence = EXCLUDED.confidence,
       supporting_evidence_ref = EXCLUDED.supporting_evidence_ref,
       supporting_evidence_query = EXCLUDED.supporting_evidence_query
     RETURNING *`,
    [
      rec.recommendationId ?? null,
      rec.recommendationType,
      rec.featureKey,
      JSON.stringify(rec.subjectCurrent),
      JSON.stringify(rec.subjectProposed),
      rec.rationale,
      rec.qualityDeltaEstimate ?? 0,
      rec.costDeltaEstimateUsdMonthly ?? 0,
      rec.confidence ?? 'low',
      rec.supportingEvidenceRef ?? null,
      JSON.stringify(rec.supportingEvidenceQuery ?? null),
      rec.engineVersion,
      rec.status ?? 'proposed',
    ],
  );
  return mapAiRecommendationRow(rows[0]);
};

export const listAiRecommendations = async (options: { status?: AiRecommendation['status']; limit?: number } = {}): Promise<AiRecommendation[]> => {
  const p = getPool();
  const params: unknown[] = [];
  const where: string[] = [];
  if (options.status) {
    params.push(options.status);
    where.push(`status = $${params.length}`);
  }
  const limit = Math.max(1, Math.min(Number(options.limit ?? 100), 500));
  params.push(limit);
  const { rows } = await p.query(
    `SELECT * FROM ai_recommendations
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY created_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapAiRecommendationRow);
};

export const updateAiRecommendationStatus = async (params: {
  recommendationId: string;
  status: AiRecommendation['status'];
  respondedBy: string | null;
}): Promise<AiRecommendation> => {
  const p = getPool();
  const { rows } = await p.query(
    `UPDATE ai_recommendations
     SET status = $2, responded_by = $3, responded_at = NOW()
     WHERE recommendation_id = $1
     RETURNING *`,
    [params.recommendationId, params.status, params.respondedBy],
  );
  if (!rows[0]) throw new Error(`AI recommendation not found: ${params.recommendationId}`);
  return mapAiRecommendationRow(rows[0]);
};

export const updateAiRecommendationOutcome = async (params: {
  recommendationId: string;
  outcomeQualityDelta: number | null;
  outcomeCostDeltaUsdMonthly: number | null;
  measuredAt?: string;
}): Promise<AiRecommendation> => {
  const p = getPool();
  const { rows } = await p.query(
    `UPDATE ai_recommendations
     SET outcome_measured_at = COALESCE($2::timestamp, NOW()),
         outcome_quality_delta = $3,
         outcome_cost_delta_usd_monthly = $4
     WHERE recommendation_id = $1
     RETURNING *`,
    [
      params.recommendationId,
      params.measuredAt ?? null,
      params.outcomeQualityDelta,
      params.outcomeCostDeltaUsdMonthly,
    ],
  );
  if (!rows[0]) throw new Error(`AI recommendation not found: ${params.recommendationId}`);
  return mapAiRecommendationRow(rows[0]);
};

export const getUsageCounter = async (userId: string, metricKey: string, windowKey: string): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ count: string }>(
    `SELECT count FROM usage_counters WHERE user_id = $1 AND metric_key = $2 AND window_key = $3`,
    [userId, metricKey, windowKey]
  );
  return rows.length ? parseInt(rows[0].count, 10) : 0;
};

export const incrementUsageCounter = async (
  userId: string,
  metricKey: string,
  windowKey: string,
  amount = 1
): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ count: string }>(
    `INSERT INTO usage_counters (id, user_id, metric_key, window_key, count, updated_at)
     VALUES (uuid_generate_v4(), $1, $2, $3, $4, NOW())
     ON CONFLICT (user_id, metric_key, window_key)
     DO UPDATE SET count = usage_counters.count + $4, updated_at = NOW()
     RETURNING count`,
    [userId, metricKey, windowKey, amount]
  );
  return parseInt(rows[0].count, 10);
};

export const setUsageCounter = async (
  userId: string,
  metricKey: string,
  windowKey: string,
  count: number
): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO usage_counters (id, user_id, metric_key, window_key, count, updated_at)
     VALUES (uuid_generate_v4(), $1, $2, $3, $4, NOW())
     ON CONFLICT (user_id, metric_key, window_key)
     DO UPDATE SET count = $4, updated_at = NOW()`,
    [userId, metricKey, windowKey, count]
  );
};

export const appendUsageEvent = async (
  userId: string,
  metricKey: string,
  amount = 1,
  metadata?: Record<string, unknown> | null
): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO usage_events (id, user_id, metric_key, amount, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [randomUUID(), userId, metricKey, amount, metadata ? JSON.stringify(metadata) : null]
  );
};

export const getApiCostCounter = async (provider: string, windowKey: string): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ amount_micros: string }>(
    `SELECT amount_micros
     FROM api_cost_counters
     WHERE provider = $1 AND window_key = $2`,
    [provider, windowKey]
  );
  return rows.length ? parseInt(rows[0].amount_micros, 10) : 0;
};

export const incrementApiCostCounter = async (
  provider: string,
  windowKey: string,
  amountMicros: number
): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ amount_micros: string }>(
    `INSERT INTO api_cost_counters (id, provider, window_key, amount_micros, updated_at)
     VALUES (uuid_generate_v4(), $1, $2, $3, NOW())
     ON CONFLICT (provider, window_key)
     DO UPDATE SET amount_micros = api_cost_counters.amount_micros + $3, updated_at = NOW()
     RETURNING amount_micros`,
    [provider, windowKey, amountMicros]
  );
  return parseInt(rows[0].amount_micros, 10);
};

export const getApiUsageCount = async (
  provider: string,
  caller: string,
  scope: 'overall' | 'caller',
  windowKey: string
): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ count: string }>(
    `SELECT count
     FROM api_usage_counters
     WHERE provider = $1 AND caller = $2 AND scope = $3 AND window_key = $4`,
    [provider, caller, scope, windowKey]
  );
  return rows.length ? parseInt(rows[0].count, 10) : 0;
};

export const atomicIncrementApiUsageIfUnderLimit = async (params: {
  provider: string;
  caller: string;
  scope: 'overall' | 'caller';
  windowKey: string;
  limit: number;
  units?: number;
}): Promise<{ allowed: boolean; newCount: number }> => {
  const p = getPool();
  const units = Math.max(1, Math.floor(params.units ?? 1));
  await p.query(
    `INSERT INTO api_usage_counters (id, provider, caller, scope, window_key, count, updated_at)
     VALUES (uuid_generate_v4(), $1, $2, $3, $4, 0, NOW())
     ON CONFLICT (scope, provider, caller, window_key) DO NOTHING`,
    [params.provider, params.caller, params.scope, params.windowKey]
  );
  const { rows } = await p.query<{ count: string }>(
    `UPDATE api_usage_counters
     SET count = count + $6, updated_at = NOW()
     WHERE provider = $1 AND caller = $2 AND scope = $3 AND window_key = $4 AND count + $6 <= $5
     RETURNING count`,
    [params.provider, params.caller, params.scope, params.windowKey, params.limit, units]
  );
  if (rows.length) {
    return { allowed: true, newCount: parseInt(rows[0].count, 10) };
  }
  const current = await getApiUsageCount(params.provider, params.caller, params.scope, params.windowKey);
  return { allowed: false, newCount: current };
};

export const listApiUsageCounters = async (): Promise<
  Array<{
    provider: string;
    caller: string;
    scope: 'overall' | 'caller';
    windowKey: string;
    count: number;
  }>
> => {
  const p = getPool();
  const { rows } = await p.query<{
    provider: string;
    caller: string;
    scope: 'overall' | 'caller';
    window_key: string;
    count: string;
  }>(
    `SELECT provider, caller, scope, window_key, count
     FROM api_usage_counters`
  );
  return rows.map((row) => ({
    provider: row.provider,
    caller: row.caller,
    scope: row.scope,
    windowKey: row.window_key,
    count: parseInt(row.count, 10),
  }));
};

export const reserveCapacity = async (params: {
  id: string;
  provider: string;
  caller: string;
  units: number;
  limit: number;
  expiresAt: string;
}): Promise<{ allowed: boolean; current: number }> => {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query<{ committed: boolean; expires_at: Date }>(
      'SELECT committed, expires_at FROM capacity_reservations WHERE id = $1',
      [params.id]
    );

    // 1. Sum up current committed capacity + active (non-expired) reservations
    const { rows } = await client.query<{ current: string }>(
      `SELECT (
         COALESCE((SELECT SUM(units) FROM capacity_reservations WHERE provider = $1 AND committed = TRUE), 0) +
         COALESCE((SELECT SUM(units) FROM capacity_reservations WHERE provider = $1 AND committed = FALSE AND expires_at > NOW()::timestamp), 0)
       ) AS "current"`,
      [params.provider]
    );
    const current = parseInt(rows[0].current, 10);

    if (existing.rows[0] && (existing.rows[0].committed || new Date(existing.rows[0].expires_at).getTime() > Date.now())) {
      await client.query('COMMIT');
      return { allowed: true, current };
    }
    if (existing.rows[0]) await client.query('DELETE FROM capacity_reservations WHERE id = $1', [params.id]);

    if (current + params.units > params.limit) {
      await client.query('ROLLBACK');
      return { allowed: false, current };
    }

    // 2. Insert new reservation
    const inserted = await client.query(
      `INSERT INTO capacity_reservations (id, provider, caller, units, expires_at, committed)
       VALUES ($1, $2, $3, $4, $5, FALSE)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [params.id, params.provider, params.caller, params.units, params.expiresAt]
    );

    await client.query('COMMIT');
    return { allowed: true, current: current + (inserted.rowCount ? params.units : 0) };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

export const commitCapacity = async (reservationId: string, actualUnits?: number): Promise<void> => {
  const p = getPool();
  if (actualUnits !== undefined) {
    await p.query(
      `UPDATE capacity_reservations SET committed = TRUE, units = $2 WHERE id = $1`,
      [reservationId, actualUnits]
    );
  } else {
    await p.query(
      `UPDATE capacity_reservations SET committed = TRUE WHERE id = $1`,
      [reservationId]
    );
  }
};

export const releaseCapacity = async (reservationId: string): Promise<void> => {
  const p = getPool();
  await p.query(`DELETE FROM capacity_reservations WHERE id = $1`, [reservationId]);
};

export const resetApiUsageCounters = async (): Promise<void> => {
  const p = getPool();
  await p.query(`DELETE FROM api_usage_counters`);
};

export const listApiCostCounters = async (): Promise<
  Array<{
    provider: string;
    windowKey: string;
    amountMicros: number;
  }>
> => {
  const p = getPool();
  const { rows } = await p.query<{
    provider: string;
    window_key: string;
    amount_micros: string;
  }>(
    `SELECT provider, window_key, amount_micros
     FROM api_cost_counters`
  );
  return rows.map((row) => ({
    provider: row.provider,
    windowKey: row.window_key,
    amountMicros: parseInt(row.amount_micros, 10),
  }));
};

export const resetApiCostCounters = async (): Promise<void> => serializeMemorySpend(async () => {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    if (!isMemorySpend()) await client.query('LOCK TABLE api_spend_reservations IN SHARE ROW EXCLUSIVE MODE');
    const pending = await client.query('SELECT id FROM api_spend_reservations WHERE settled_micros IS NULL LIMIT 1');
    if (pending.rows.length) throw new Error('Cannot reset budgets with unsettled provider work');
    await client.query('DELETE FROM api_cost_counters'); await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
});

export const recordItineraryGenerationMetrics = async (metrics: ItineraryGenerationMetrics): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO itinerary_generation_metrics
      (generation_id, trip_id, user_id, provider, model, outcome, metrics, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,NOW())
     ON CONFLICT (generation_id) DO UPDATE SET
       trip_id = EXCLUDED.trip_id,
       user_id = EXCLUDED.user_id,
       provider = EXCLUDED.provider,
       model = EXCLUDED.model,
       outcome = EXCLUDED.outcome,
       metrics = EXCLUDED.metrics`,
    [
      metrics.generationId,
      metrics.tripId ?? null,
      metrics.userId ?? null,
      metrics.provider,
      metrics.model,
      metrics.outcome,
      JSON.stringify(metrics),
    ]
  );
};

export const getItineraryGenerationMetrics = async (generationId: string): Promise<ItineraryGenerationMetrics | null> => {
  const p = getPool();
  const { rows } = await p.query<{ metrics: Record<string, unknown> }>(
    `SELECT metrics FROM itinerary_generation_metrics WHERE generation_id = $1`,
    [generationId]
  );
  return (rows[0]?.metrics as unknown as ItineraryGenerationMetrics) ?? null;
};

export const recordItineraryComparison = async (comparison: ItineraryComparison): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO itinerary_comparisons (
      request_path, gold_capture_id, production_capture_id,
      gold_item_count, production_item_count, item_count_delta,
      gold_days, production_days, attraction_coverage_percent,
      gold_structural_issues, production_structural_issues
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      comparison.requestPath,
      comparison.goldCaptureId,
      comparison.productionCaptureId,
      comparison.goldItemCount,
      comparison.productionItemCount,
      comparison.itemCountDelta,
      comparison.goldDays,
      comparison.productionDays,
      comparison.attractionCoveragePercent,
      JSON.stringify(comparison.goldStructuralIssues),
      JSON.stringify(comparison.productionStructuralIssues),
    ]
  );
};

export const atomicIncrementIfUnderLimit = async (
  userId: string,
  metricKey: string,
  windowKey: string,
  limit: number
): Promise<{ allowed: boolean; newCount: number }> => {
  const p = getPool();
  // Ensure the row exists first (upsert with 0 if missing)
  await p.query(
    `INSERT INTO usage_counters (id, user_id, metric_key, window_key, count, updated_at)
     VALUES (uuid_generate_v4(), $1, $2, $3, 0, NOW())
     ON CONFLICT (user_id, metric_key, window_key) DO NOTHING`,
    [userId, metricKey, windowKey]
  );
  const { rows } = await p.query<{ count: string }>(
    `UPDATE usage_counters
     SET count = count + 1, updated_at = NOW()
     WHERE user_id = $1 AND metric_key = $2 AND window_key = $3 AND count < $4
     RETURNING count`,
    [userId, metricKey, windowKey, limit]
  );
  if (rows.length) {
    return { allowed: true, newCount: parseInt(rows[0].count, 10) };
  }
  const current = await getUsageCounter(userId, metricKey, windowKey);
  return { allowed: false, newCount: current };
};

export const getGenerationIdempotency = async (key: string) => {
  const p = getPool();
  const { rows } = await p.query<{
    key: string;
    user_id: string;
    trip_id: string;
    usage_key: string | null;
    window_key: string | null;
    status: 'pending' | 'completed' | 'failed';
    result_ref: string | null;
    response_body: Record<string, unknown> | null;
    error_message: string | null;
    created_at: string;
    expires_at: string;
  }>(
    `SELECT key, user_id, trip_id, usage_key, window_key, status, result_ref, response_body, error_message, created_at, expires_at
     FROM generation_idempotency
     WHERE key = $1`,
    [key]
  );
  if (!rows.length) return null;
  const row = rows[0];
  return {
    key: row.key,
    userId: row.user_id,
    tripId: row.trip_id,
    usageKey: row.usage_key,
    windowKey: row.window_key,
    status: row.status,
    resultRef: row.result_ref,
    responseBody: row.response_body,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
};

export const reserveGenerationIdempotency = async (params: {
  key: string;
  userId: string;
  tripId: string;
  usageKey: string;
  windowKey: string;
  ttlSeconds?: number;
}): Promise<{ created: boolean; record: Awaited<ReturnType<typeof getGenerationIdempotency>> }> => {
  const p = getPool();
  const ttlSeconds = Math.max(60, params.ttlSeconds ?? 3600);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  await p.query(
    `INSERT INTO generation_idempotency
       (key, user_id, trip_id, usage_key, window_key, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6)
     ON CONFLICT (key) DO NOTHING`,
    [params.key, params.userId, params.tripId, params.usageKey, params.windowKey, expiresAt]
  );
  const record = await getGenerationIdempotency(params.key);
  return { created: Boolean(record && record.userId === params.userId && record.status === 'pending' && record.tripId === params.tripId), record };
};

export const completeGenerationIdempotency = async (key: string, responseBody: Record<string, unknown>, resultRef?: string | null): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE generation_idempotency
     SET status = 'completed',
         result_ref = $2,
         response_body = $3::jsonb,
         error_message = NULL
     WHERE key = $1`,
    [key, resultRef ?? null, JSON.stringify(responseBody)]
  );
};

export const failGenerationIdempotency = async (key: string, errorMessage: string): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE generation_idempotency
     SET status = 'failed',
         error_message = $2
     WHERE key = $1`,
    [key, errorMessage]
  );
};

export const countReservedOrCompletedUsage = async (userId: string, usageKey: string, windowKey: string): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ count: string }>(
    `SELECT COUNT(*) AS count
     FROM generation_idempotency
     WHERE user_id = $1
       AND usage_key = $2
       AND window_key = $3
       AND status IN ('pending', 'completed')
       AND expires_at > LOCALTIMESTAMP`,
    [userId, usageKey, windowKey]
  );
  return parseInt(rows[0]?.count ?? '0', 10);
};

export const writeAuditLog = async (entry: {
  actorUserId?: string | null;
  targetUserId?: string | null;
  action: AuditAction;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  reason?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<AuditLogEntry> => {
  const p = getPool();
  const id = randomUUID();
  await p.query(
    `INSERT INTO audit_log
       (id, actor_user_id, target_user_id, action, before_state, after_state, reason, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      entry.actorUserId ?? null,
      entry.targetUserId ?? null,
      entry.action,
      entry.beforeState ? JSON.stringify(entry.beforeState) : null,
      entry.afterState ? JSON.stringify(entry.afterState) : null,
      entry.reason ?? null,
      entry.ipAddress ?? null,
      entry.userAgent ?? null,
    ]
  );
  return {
    id,
    actorUserId: entry.actorUserId ?? null,
    targetUserId: entry.targetUserId ?? null,
    action: entry.action,
    beforeState: entry.beforeState ?? null,
    afterState: entry.afterState ?? null,
    reason: entry.reason ?? null,
    ipAddress: entry.ipAddress ?? null,
    userAgent: entry.userAgent ?? null,
    createdAt: new Date().toISOString(),
  };
};

export const listAuditLog = async (opts: {
  actorUserId?: string;
  targetUserId?: string;
  action?: string;
  page?: number;
  limit?: number;
}): Promise<{ entries: AuditLogEntry[]; total: number }> => {
  const p = getPool();
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
  const offset = (page - 1) * limit;
  const conditions: string[] = [];
  const params: unknown[] = [];
  let idx = 1;
  if (opts.actorUserId) { conditions.push(`actor_user_id = $${idx++}`); params.push(opts.actorUserId); }
  if (opts.targetUserId) { conditions.push(`target_user_id = $${idx++}`); params.push(opts.targetUserId); }
  if (opts.action) { conditions.push(`action = $${idx++}`); params.push(opts.action); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const countResult = await p.query<{ count: string }>(`SELECT COUNT(*) as count FROM audit_log ${where}`, params);
  const total = parseInt(countResult.rows[0].count, 10);
  params.push(limit, offset);
  const { rows } = await p.query<{
    id: string; actor_user_id: string | null; target_user_id: string | null; action: string;
    before_state: Record<string, unknown> | null; after_state: Record<string, unknown> | null;
    reason: string | null; ip_address: string | null; user_agent: string | null; created_at: string;
  }>(`SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT $${idx++} OFFSET $${idx}`, params);
  return {
    total,
    entries: rows.map(r => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      targetUserId: r.target_user_id,
      action: r.action as AuditAction,
      beforeState: r.before_state,
      afterState: r.after_state,
      reason: r.reason,
      ipAddress: r.ip_address,
      userAgent: r.user_agent,
      createdAt: r.created_at,
    })),
  };
};

export const deleteAuditLog = async (opts: {
  targetUserId?: string;
  action?: string;
}): Promise<void> => {
  const p = getPool();
  const conditions: string[] = [];
  const params: unknown[] = [];
  let idx = 1;
  if (opts.targetUserId) { conditions.push(`target_user_id = $${idx++}`); params.push(opts.targetUserId); }
  if (opts.action) { conditions.push(`action = $${idx++}`); params.push(opts.action); }
  if (!conditions.length) return;
  await p.query(`DELETE FROM audit_log WHERE ${conditions.join(' AND ')}`, params);
};

export const setPasswordSetupRequired = async (userId: string, required: boolean): Promise<void> => {
  const p = getPool();
  await p.query(`UPDATE web_users SET password_setup_required = $1 WHERE id = $2`, [required, userId]);
};

export const countActiveTripsForUser = async (userId: string): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ count: string }>(
    `SELECT COUNT(DISTINCT t.id) AS count
     FROM trips t
     JOIN groups g ON g.id = t.group_id
     LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $1 AND gm.removed_at IS NULL
     WHERE (g.owner_id = $1 OR gm.user_id IS NOT NULL)
       AND (t.end_date IS NULL OR t.end_date >= CURRENT_DATE)`,
    [userId]
  );
  return parseInt(rows[0].count, 10);
};

export const countGroupMembers = async (groupId: string): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM group_members WHERE group_id = $1 AND removed_at IS NULL`,
    [groupId]
  );
  return parseInt(rows[0].count, 10);
};

export type AdminUserRow = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: string;
  tierKey: string | null;
  tierDisplayName: string | null;
  tierSince: string | null;
  createdAt: string;
};

export const adminSearchUsers = async (opts: {
  search?: string;
  page?: number;
  limit?: number;
}): Promise<{ users: AdminUserRow[]; total: number }> => {
  const p = getPool();
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const offset = (page - 1) * limit;
  const search = opts.search?.trim() || null;

  const conditions: string[] = [];
  const params: unknown[] = [];
  let idx = 1;
  if (search) {
    conditions.push(
      `(
        u.email ILIKE $${idx}
        OR COALESCE(wu.first_name, u.first_name, '') ILIKE $${idx}
        OR COALESCE(wu.last_name, u.last_name, '') ILIKE $${idx}
        OR (COALESCE(wu.first_name, u.first_name, '') || ' ' || COALESCE(wu.last_name, u.last_name, '')) ILIKE $${idx}
        OR COALESCE(ue.email, '') ILIKE $${idx}
        OR u.id::text ILIKE $${idx}
      )`
    );
    params.push(`%${search}%`);
    idx++;
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await p.query<{ count: string }>(
    `SELECT COUNT(DISTINCT u.id) as count
     FROM users u
     LEFT JOIN web_users wu ON wu.id = u.id
     LEFT JOIN user_emails ue ON ue.user_id = u.id
     ${where}`,
    params
  );
  const total = parseInt(countResult.rows[0].count, 10);

  const dataParams = [...params, limit, offset];
  const { rows } = await p.query<{
    id: string; email: string; first_name: string | null; last_name: string | null;
    role: string | null; tier_key: string | null; tier_display_name: string | null;
    tier_since: string | null; created_at: string;
  }>(
    `SELECT DISTINCT ON (u.id) u.id, u.email,
            COALESCE(wu.first_name, u.first_name) as first_name,
            COALESCE(wu.last_name, u.last_name) as last_name,
            COALESCE(u.role, 'user') as role,
            t.key as tier_key, t.display_name as tier_display_name,
            ut.effective_from as tier_since, u.created_at
     FROM users u
     LEFT JOIN web_users wu ON wu.id = u.id
     LEFT JOIN user_emails ue ON ue.user_id = u.id
     LEFT JOIN user_tiers ut ON ut.user_id = u.id AND ut.effective_to IS NULL
     LEFT JOIN tiers t ON t.id = ut.tier_id
     ${where}
     ORDER BY u.id, u.created_at DESC
     LIMIT $${idx} OFFSET $${idx + 1}`,
    dataParams
  );

  const users = await Promise.all(rows.map(async (r) => {
    let tierKey = r.tier_key;
    let tierDisplayName = r.tier_display_name;
    const role = r.role ?? 'user';

    if (role === 'admin' && tierKey !== 'pro') {
      await setUserTier(r.id, 'pro', 'system', null, 'Admin users are automatically assigned Pro tier');
      tierKey = 'pro';
      tierDisplayName = 'Pro';
    }

    return {
      id: r.id,
      email: r.email,
      firstName: r.first_name,
      lastName: r.last_name,
      role,
      tierKey,
      tierDisplayName,
      tierSince: r.tier_since,
      createdAt: r.created_at,
    };
  }));

  return {
    total,
    users,
  };
};

export const adminGetUser = async (userId: string): Promise<{
  id: string; email: string; firstName: string | null; lastName: string | null;
  role: string; tierKey: string | null; tierDisplayName: string | null;
  tierSince: string | null; tierSource: string | null; createdAt: string;
  usage: { metricKey: string; windowKey: string; count: number }[];
} | null> => {
  const p = getPool();
  const { rows } = await p.query<{
    id: string; email: string; first_name: string | null; last_name: string | null;
    role: string | null; tier_key: string | null; tier_display_name: string | null;
    tier_since: string | null; tier_source: string | null; created_at: string;
  }>(
    `SELECT u.id, u.email,
            COALESCE(wu.first_name, u.first_name) as first_name,
            COALESCE(wu.last_name, u.last_name) as last_name,
            COALESCE(u.role, 'user') as role,
            t.key as tier_key, t.display_name as tier_display_name,
            ut.effective_from as tier_since, ut.source as tier_source, u.created_at
     FROM users u
     LEFT JOIN web_users wu ON wu.id = u.id
     LEFT JOIN user_tiers ut ON ut.user_id = u.id AND ut.effective_to IS NULL
     LEFT JOIN tiers t ON t.id = ut.tier_id
     WHERE u.id = $1`,
    [userId]
  );
  if (!rows.length) return null;
  const r = rows[0];
  let tierKey = r.tier_key;
  let tierDisplayName = r.tier_display_name;
  const role = r.role ?? 'user';

  if (role === 'admin' && tierKey !== 'pro') {
    await setUserTier(userId, 'pro', 'system', null, 'Admin users are automatically assigned Pro tier');
    tierKey = 'pro';
    tierDisplayName = 'Pro';
  }

  const { rows: usageRows } = await p.query<{
    metric_key: string; window_key: string; count: string;
  }>(
    `SELECT metric_key, window_key, count
     FROM usage_counters
     WHERE user_id = $1
     ORDER BY window_key DESC, metric_key ASC`,
    [userId]
  );

  return {
    id: r.id,
    email: r.email,
    firstName: r.first_name,
    lastName: r.last_name,
    role,
    tierKey,
    tierDisplayName,
    tierSince: r.tier_since,
    tierSource: r.tier_source,
    createdAt: r.created_at,
    usage: usageRows.map(u => ({
      metricKey: u.metric_key,
      windowKey: u.window_key,
      count: parseInt(u.count, 10),
    })),
  };
};

export const adminGetUserData = async (opts: {
  window?: '7d' | '30d' | 'all-time';
  page?: number;
  limit?: number;
}): Promise<{
  summary: { totalUsers: number; byTier: Record<string, number> };
  users: Array<{
    id: string; email: string; role: string; tierKey: string | null;
    tripCount: number; tripCreations: number; aiGenerations: number; tokens: number; apiCalls: Record<string, number>; createdAt: string;
  }>;
  total: number;
}> => {
  const p = getPool();
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const offset = (page - 1) * limit;
  const providerKeys = Object.keys(getApiLimitsConfig().providers ?? {});
  const windowDays = opts.window === '7d' ? 7 : opts.window === '30d' ? 30 : null;
  const windowStart = windowDays
    ? new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString()
    : null;

  // Summary
  const { rows: summaryRows } = await p.query<{ tier_key: string | null; count: string }>(
    `SELECT t.key as tier_key, COUNT(u.id) as count
     FROM users u
     LEFT JOIN user_tiers ut ON ut.user_id = u.id AND ut.effective_to IS NULL
     LEFT JOIN tiers t ON t.id = ut.tier_id
     GROUP BY t.key`
  );
  const totalUsers = summaryRows.reduce((acc, r) => acc + parseInt(r.count, 10), 0);
  const byTier: Record<string, number> = {};
  for (const r of summaryRows) {
    byTier[r.tier_key ?? 'none'] = parseInt(r.count, 10);
  }

  // Total count
  const countResult = await p.query<{ count: string }>(`SELECT COUNT(*) as count FROM users`);
  const total = parseInt(countResult.rows[0].count, 10);

  const { rows } = await p.query<{
    id: string; email: string; role: string | null; tier_key: string | null; created_at: string;
  }>(
    `SELECT u.id, u.email, COALESCE(u.role, 'user') as role, t.key as tier_key,
            u.created_at
     FROM users u
     LEFT JOIN user_tiers ut ON ut.user_id = u.id AND ut.effective_to IS NULL
     LEFT JOIN tiers t ON t.id = ut.tier_id
     ORDER BY u.created_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );

  const userIds = rows.map((row) => row.id);
  const metricsByUser = new Map<string, Record<string, number>>();
  const tripCountsByUser = new Map<string, number>();
  const apiCallsByUser = new Map<string, Record<string, number>>();
  if (userIds.length) {
    const { rows: metricRows } = await p.query<{ user_id: string; metric_key: string; total: string }>(
      `SELECT ue.user_id, ue.metric_key, SUM(ue.amount) AS total
       FROM usage_events ue
       WHERE ue.user_id = ANY($1::uuid[])
         AND ($2::timestamp IS NULL OR ue.created_at >= $2::timestamp)
       GROUP BY ue.user_id, ue.metric_key`,
      [userIds, windowStart]
    );
    for (const row of metricRows) {
      const bucket = metricsByUser.get(row.user_id) ?? {};
      bucket[row.metric_key] = parseInt(row.total, 10);
      metricsByUser.set(row.user_id, bucket);
    }
    const { rows: tripRows } = await p.query<{ user_id: string; total: string }>(
      `SELECT u.id AS user_id, COUNT(DISTINCT t.id) AS total
       FROM users u
       LEFT JOIN groups g ON g.owner_id = u.id
       LEFT JOIN group_members gm ON gm.user_id = u.id AND gm.removed_at IS NULL
       LEFT JOIN trips t ON t.group_id = g.id OR t.group_id = gm.group_id
       WHERE u.id = ANY($1::uuid[])
       GROUP BY u.id`,
      [userIds]
    );
    for (const row of tripRows) {
      tripCountsByUser.set(row.user_id, parseInt(row.total, 10));
    }
    const { rows: apiRows } = await p.query<{ user_id: string; metric_key: string; total: string }>(
      `SELECT ue.user_id, ue.metric_key, SUM(ue.amount) AS total
       FROM usage_events ue
       WHERE ue.user_id = ANY($1::uuid[])
         AND ue.metric_key LIKE 'api_calls_%'
         AND ($2::timestamp IS NULL OR ue.created_at >= $2::timestamp)
       GROUP BY ue.user_id, ue.metric_key`,
      [userIds, windowStart]
    );
    for (const row of apiRows) {
      const bucket = apiCallsByUser.get(row.user_id) ?? {};
      bucket[row.metric_key] = parseInt(row.total, 10);
      apiCallsByUser.set(row.user_id, bucket);
    }
  }

  return {
    summary: { totalUsers, byTier },
    total,
    users: rows.map(r => ({
      id: r.id,
      email: r.email,
      role: r.role ?? 'user',
      tierKey: r.tier_key,
      tripCount: tripCountsByUser.get(r.id) ?? 0,
      tripCreations: metricsByUser.get(r.id)?.trip_creations ?? 0,
      aiGenerations: metricsByUser.get(r.id)?.ai_itinerary_generations ?? 0,
      tokens: metricsByUser.get(r.id)?.openai_tokens ?? 0,
      apiCalls: providerKeys.reduce<Record<string, number>>((acc, providerKey) => {
        const metricKey = `api_calls_${providerKey.toLowerCase()}`;
        acc[providerKey] =
          apiCallsByUser.get(r.id)?.[metricKey] ??
          (providerKey === 'OPENAI' ? metricsByUser.get(r.id)?.ai_itinerary_generations ?? 0 : 0);
        return acc;
      }, {}),
      createdAt: r.created_at,
    })),
  };
};


// ---------------------------------------------------------------------------
// Chat / Messaging
// ---------------------------------------------------------------------------

type TripMessageRow = {
  id: string;
  appId: string;
  tripId: string;
  senderId: string;
  senderName: string;
  senderInitials: string;
  body: string;
  createdAt: string;
};

const attachReadByForTrip = async (
  tripId: string,
  messageIds: string[],
): Promise<Map<string, string[]>> => {
  const readMap = new Map<string, string[]>();
  if (messageIds.length === 0) return readMap;
  const p = getPool();
  // Scope by trip via subquery; intersect with the page ids in-memory.
  const { rows: reads } = await p.query<{ messageId: string; userId: string }>(
    `SELECT message_id AS "messageId", user_id AS "userId"
     FROM message_reads
     WHERE message_id IN (
       SELECT id FROM trip_messages WHERE trip_id = $1
     )`,
    [tripId],
  );
  const pageIds = new Set(messageIds);
  for (const read of reads) {
    if (!pageIds.has(read.messageId)) continue;
    if (!readMap.has(read.messageId)) readMap.set(read.messageId, []);
    readMap.get(read.messageId)!.push(read.userId);
  }
  return readMap;
};

/**
 * Fetch a page of messages for a trip, newest-first via cursor.
 *
 * - `beforeId` (optional): returns messages strictly older than the referenced
 *   message. When omitted, returns the most recent `limit` messages.
 * - Returned `messages` are in ascending chronological order for rendering.
 * - `hasMore` indicates whether more messages exist before the oldest returned.
 */
export const listTripMessagesPage = async (
  tripId: string,
  options: { limit?: number; beforeId?: string } = {},
): Promise<{ messages: TripChatMessage[]; hasMore: boolean }> => {
  const p = getPool();
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));

  let cursorCreatedAt: string | null = null;
  let cursorId: string | null = null;
  if (options.beforeId) {
    const { rows: cursorRows } = await p.query<{ createdAt: string; id: string }>(
      `SELECT created_at AS "createdAt", id FROM trip_messages WHERE id = $1 LIMIT 1`,
      [options.beforeId],
    );
    if (cursorRows.length) {
      cursorCreatedAt = cursorRows[0].createdAt;
      cursorId = cursorRows[0].id;
    } else {
      return { messages: [], hasMore: false };
    }
  }

  const params: unknown[] = [tripId];
  let cursorClause = '';
  if (cursorCreatedAt && cursorId) {
    params.push(cursorCreatedAt, cursorId);
    cursorClause = ` AND (created_at < $${params.length - 1} OR (created_at = $${params.length - 1} AND id < $${params.length}))`;
  }
  params.push(limit + 1);
  const limitIdx = params.length;

  const { rows } = await p.query<TripMessageRow>(
    `SELECT id,
            app_id          AS "appId",
            trip_id         AS "tripId",
            sender_id       AS "senderId",
            sender_name     AS "senderName",
            sender_initials AS "senderInitials",
            body,
            created_at      AS "createdAt"
     FROM trip_messages
     WHERE trip_id = $1${cursorClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${limitIdx}`,
    params,
  );

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const ascending = page.slice().reverse();

  const readMap = await attachReadByForTrip(tripId, ascending.map((r) => r.id));
  const messages = ascending.map((r) => ({ ...r, readBy: readMap.get(r.id) ?? [] }));
  return { messages, hasMore };
};

/** Fetch messages for a trip, oldest-first, with their read-by lists. */
export const listTripMessages = async (
  tripId: string,
  limit = 200,
): Promise<TripChatMessage[]> => {
  const p = getPool();
  const { rows } = await p.query<TripMessageRow>(
    `SELECT id,
            app_id          AS "appId",
            trip_id         AS "tripId",
            sender_id       AS "senderId",
            sender_name     AS "senderName",
            sender_initials AS "senderInitials",
            body,
            created_at      AS "createdAt"
     FROM trip_messages
     WHERE trip_id = $1
     ORDER BY created_at ASC, id ASC
     LIMIT $2`,
    [tripId, limit],
  );

  if (rows.length === 0) return [];
  const readMap = await attachReadByForTrip(tripId, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, readBy: readMap.get(r.id) ?? [] }));
};

/** Persist a new chat message and return it. */
export const addTripMessage = async (msg: {
  appId: string;
  tripId: string;
  senderId: string;
  senderName: string;
  senderInitials: string;
  body: string;
}): Promise<TripChatMessage> => {
  const p = getPool();
  const text = String(msg.body ?? '').trim();
  if (!text) throw new Error('Message body is required');
  const id = randomUUID();
  const { rows } = await p.query<{ createdAt: string }>(
    `INSERT INTO trip_messages (id, app_id, trip_id, sender_id, sender_name, sender_initials, body)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING created_at AS "createdAt"`,
    [id, msg.appId, msg.tripId, msg.senderId, msg.senderName, msg.senderInitials, text],
  );
  const createdAt = rows[0]?.createdAt ?? new Date().toISOString();
  return {
    id,
    appId: msg.appId,
    tripId: msg.tripId,
    senderId: msg.senderId,
    senderName: msg.senderName,
    senderInitials: msg.senderInitials,
    body: text,
    createdAt,
    readBy: [],
  };
};

/** Mark messages in a trip as read by a user up to and including upToMessageId. */
export const markMessagesRead = async (
  tripId: string,
  userId: string,
  upToMessageId: string,
): Promise<void> => {
  const p = getPool();
  // Fetch the cutoff timestamp first
  const { rows: cutoffRows } = await p.query<{ createdAt: string }>(
    `SELECT created_at AS "createdAt" FROM trip_messages WHERE id = $1 LIMIT 1`,
    [upToMessageId],
  );
  if (!cutoffRows.length) return;
  const cutoff = cutoffRows[0].createdAt;

  // Legacy per-message reads are behind a soak-window env flag. Default ON
  // so current deployments keep writing both. Flip to "false" to drop the
  // legacy path and run watermark-only; once confident, the fallback read in
  // `countUnreadMessages` and the `message_reads` table itself can be
  // retired together in a follow-up slice.
  const legacyReadsEnabled = getEnvFlag('CHAT_LEGACY_READS_ENABLED', { defaultValue: true });
  if (legacyReadsEnabled) {
    // Fetch messages to mark (read separately to avoid INSERT ... SELECT +
    // ON CONFLICT in pg-mem)
    const { rows: toMark } = await p.query<{ id: string }>(
      `SELECT id FROM trip_messages WHERE trip_id = $1 AND created_at <= $2`,
      [tripId, cutoff],
    );

    for (const row of toMark) {
      try {
        await p.query(
          `INSERT INTO message_reads (message_id, user_id) VALUES ($1, $2)`,
          [row.id, userId],
        );
      } catch {
        // Already exists (duplicate primary key) — skip
      }
    }
  }

  // Dual-write: upsert the per-user watermark. Only advance forward — if the
  // stored cutoff is already newer, leave it alone (prevents a stale
  // MARK_READ from a re-opened panel from walking the read-state backwards).
  await p.query(
    `INSERT INTO chat_read_watermarks (user_id, trip_id, last_read_message_id, last_read_created_at, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id, trip_id) DO UPDATE
     SET last_read_message_id = CASE
           WHEN EXCLUDED.last_read_created_at > chat_read_watermarks.last_read_created_at
             THEN EXCLUDED.last_read_message_id
           ELSE chat_read_watermarks.last_read_message_id
         END,
         last_read_created_at = CASE
           WHEN EXCLUDED.last_read_created_at > chat_read_watermarks.last_read_created_at
             THEN EXCLUDED.last_read_created_at
           ELSE chat_read_watermarks.last_read_created_at
         END,
         updated_at = NOW()`,
    [userId, tripId, upToMessageId, cutoff],
  );
};

/**
 * Count unread messages for a user in a trip. Prefers the per-user watermark
 * when one exists (single indexed lookup); falls back to the legacy
 * `message_reads` LEFT JOIN for users who have never emitted a MARK_READ
 * since the watermark table was introduced.
 */
export const countUnreadMessages = async (
  tripId: string,
  userId: string,
): Promise<number> => {
  const p = getPool();

  const { rows: watermarkRows } = await p.query<{ cutoff: string }>(
    `SELECT last_read_created_at AS "cutoff"
     FROM chat_read_watermarks
     WHERE user_id = $1 AND trip_id = $2`,
    [userId, tripId],
  );
  if (watermarkRows.length) {
    const cutoff = watermarkRows[0].cutoff;
    const { rows } = await p.query<{ count: string }>(
      `SELECT COUNT(id)::text AS count
       FROM trip_messages
       WHERE trip_id = $1 AND created_at > $2`,
      [tripId, cutoff],
    );
    return parseInt(rows[0]?.count ?? '0', 10);
  }

  // Fall back to per-message reads (legacy path).
  const { rows } = await p.query<{ count: string }>(
    `SELECT COUNT(m.id)::text AS count
     FROM trip_messages m
     LEFT JOIN message_reads mr ON mr.message_id = m.id AND mr.user_id = $2
     WHERE m.trip_id = $1 AND mr.message_id IS NULL`,
    [tripId, userId],
  );
  return parseInt(rows[0]?.count ?? '0', 10);
};

// ---------------------------------------------------------------------------
// User-authored item aggregation (for account data export)
// ---------------------------------------------------------------------------

/**
 * Return every row whose `user_id` column equals the exporting user. This is
 * the read-side companion to the user-deletion cascade: if deletion removes
 * a row based on user_id, export surfaces it. Trip membership-scoped reads
 * (visible-to-user) live in their own list functions elsewhere — this one
 * answers "what did *this user* author".
 */
export const listUserAuthoredItems = async (
  userId: string,
): Promise<{
  flights: any[];
  lodgings: any[];
  tours: any[];
  carRentals: any[];
  expenses: any[];
  tripMessages: any[];
}> => {
  const p = getPool();
  const [flights, lodgings, tours, carRentals, expenses, tripMessages] = await Promise.all([
    p.query(
      `SELECT id, user_id as "userId", trip_id as "tripId", status, transfer_type as "transferType",
              passenger_name as "passengerName", departure_date as "departureDate",
              arrival_date as "arrivalDate", departure_time as "departureTime",
              arrival_time as "arrivalTime", carrier, flight_number as "flightNumber",
              booking_reference as "bookingReference", cost
       FROM flights
       WHERE user_id = $1
       ORDER BY departure_date ASC NULLS LAST`,
      [userId],
    ),
    p.query(
      `SELECT id, user_id as "userId", trip_id as "tripId", status, name,
              check_in_date as "checkInDate", check_in_time as "checkInTime", check_out_time as "checkOutTime", check_out_date as "checkOutDate",
              rooms, total_cost as "totalCost", address, created_at as "createdAt"
       FROM lodgings
       WHERE user_id = $1
       ORDER BY check_in_date ASC NULLS LAST`,
      [userId],
    ),
    p.query(
      `SELECT id, user_id as "userId", trip_id as "tripId", status, name, cost,
              date as "date", start_time as "startTime", duration,
              created_at as "createdAt"
       FROM tours
       WHERE user_id = $1
       ORDER BY date ASC NULLS LAST`,
      [userId],
    ),
    p.query(
      `SELECT id, user_id as "userId", trip_id as "tripId", status, vendor, model, cost,
              pickup_date as "pickupDate", dropoff_date as "dropoffDate",
              pickup_location as "pickupLocation", dropoff_location as "dropoffLocation",
              created_at as "createdAt"
       FROM car_rentals
       WHERE user_id = $1
       ORDER BY pickup_date ASC NULLS LAST`,
      [userId],
    ),
    p.query(
      `SELECT id, user_id as "userId", trip_id as "tripId", group_id as "groupId",
              category, amount, currency, vendor, notes,
              expense_date as "expenseDate", created_at as "createdAt"
       FROM expenses
       WHERE user_id = $1
       ORDER BY expense_date ASC NULLS LAST`,
      [userId],
    ),
    p.query(
      `SELECT id, trip_id as "tripId", body, created_at as "createdAt"
       FROM trip_messages
       WHERE sender_id = $1
       ORDER BY created_at ASC`,
      [userId],
    ),
  ]);
  return {
    flights: flights.rows,
    lodgings: lodgings.rows,
    tours: tours.rows,
    carRentals: carRentals.rows,
    expenses: expenses.rows,
    tripMessages: tripMessages.rows,
  };
};

// ---------------------------------------------------------------------------
// Stripe Billing
// ---------------------------------------------------------------------------

const rowToBillingCustomer = (row: any): BillingCustomer => ({
  id: row.id,
  userId: row.user_id,
  stripeCustomerId: row.stripe_customer_id,
  emailSnapshot: row.email_snapshot ?? null,
  livemode: row.livemode,
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
});

const rowToBillingTrialUsage = (row: any): BillingTrialUsage => ({
  id: row.id,
  emailNormalized: row.email_normalized,
  userId: row.user_id ?? null,
  stripeCustomerId: row.stripe_customer_id ?? null,
  stripeSubscriptionId: row.stripe_subscription_id ?? null,
  trialUsedAt: row.trial_used_at instanceof Date ? row.trial_used_at.toISOString() : String(row.trial_used_at),
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
});

const rowToBillingNotification = (row: any): BillingNotification => ({
  id: row.id,
  userId: row.user_id,
  type: row.type,
  notificationKey: row.notification_key,
  title: row.title,
  message: row.message,
  stripeSubscriptionId: row.stripe_subscription_id ?? null,
  stripeEventId: row.stripe_event_id ?? null,
  emailSentAt: row.email_sent_at ? new Date(row.email_sent_at).toISOString() : null,
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
});

const rowToBillingSubscription = (row: any): BillingSubscription => ({
  id: row.id,
  stripeSubscriptionId: row.stripe_subscription_id,
  userId: row.user_id,
  subscriptionScope: row.subscription_scope as BillingSubscriptionScope,
  scopeOwnerId: row.scope_owner_id,
  stripeCustomerId: row.stripe_customer_id,
  stripePriceId: row.stripe_price_id,
  planKey: row.plan_key as BillingPlanKey,
  status: row.status as BillingSubscriptionStatus,
  livemode: row.livemode,
  cancelAtPeriodEnd: row.cancel_at_period_end,
  cancelAt: row.cancel_at ? new Date(row.cancel_at).toISOString() : null,
  currentPeriodStart: row.current_period_start ? new Date(row.current_period_start).toISOString() : null,
  currentPeriodEnd: row.current_period_end ? new Date(row.current_period_end).toISOString() : null,
  trialEnd: row.trial_end ? new Date(row.trial_end).toISOString() : null,
  endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
  latestInvoiceId: row.latest_invoice_id ?? null,
  pastDueSince: row.past_due_since ? new Date(row.past_due_since).toISOString() : null,
  accessRevokedAt: row.access_revoked_at ? new Date(row.access_revoked_at).toISOString() : null,
  accessRevocationReason: row.access_revocation_reason ?? null,
  disputeId: row.dispute_id ?? null,
  refundedAt: row.refunded_at ? new Date(row.refunded_at).toISOString() : null,
  lastStripeEventCreated: row.last_stripe_event_created != null ? Number(row.last_stripe_event_created) : null,
  lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at).toISOString() : null,
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
});

const rowToWebhookEvent = (row: any): StripeWebhookEvent => ({
  id: row.id,
  stripeEventId: row.stripe_event_id,
  eventType: row.event_type,
  stripeObjectId: row.stripe_object_id ?? null,
  livemode: row.livemode,
  eventCreated: row.event_created != null ? Number(row.event_created) : null,
  processingStatus: row.processing_status as WebhookProcessingStatus,
  attemptCount: row.attempt_count,
  lastError: row.last_error ?? null,
  receivedAt: row.received_at instanceof Date ? row.received_at.toISOString() : String(row.received_at),
  processedAt: row.processed_at ? new Date(row.processed_at).toISOString() : null,
});

export const getBillingCustomerByUserId = async (userId: string): Promise<BillingCustomer | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, user_id, stripe_customer_id, email_snapshot, livemode, created_at, updated_at
     FROM billing_customers WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  return rows[0] ? rowToBillingCustomer(rows[0]) : null;
};

export const getBillingCustomerByStripeId = async (stripeCustomerId: string): Promise<BillingCustomer | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, user_id, stripe_customer_id, email_snapshot, livemode, created_at, updated_at
     FROM billing_customers WHERE stripe_customer_id = $1 LIMIT 1`,
    [stripeCustomerId],
  );
  return rows[0] ? rowToBillingCustomer(rows[0]) : null;
};

export const upsertBillingCustomer = async (data: {
  userId: string;
  stripeCustomerId: string;
  emailSnapshot?: string | null;
  livemode: boolean;
}): Promise<BillingCustomer> => {
  const p = getPool();
  const id = randomUUID();
  const { rows } = await p.query(
    `INSERT INTO billing_customers (id, user_id, stripe_customer_id, email_snapshot, livemode)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE SET
       email_snapshot = COALESCE(EXCLUDED.email_snapshot, billing_customers.email_snapshot),
       updated_at = NOW()
     RETURNING id, user_id, stripe_customer_id, email_snapshot, livemode, created_at, updated_at`,
    [id, data.userId, data.stripeCustomerId, data.emailSnapshot ?? null, data.livemode],
  );
  return rowToBillingCustomer(rows[0]);
};

export const getBillingTrialUsageByEmail = async (
  emailNormalized: string,
): Promise<BillingTrialUsage | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT * FROM billing_trial_usage WHERE email_normalized = $1 LIMIT 1`,
    [emailNormalized],
  );
  return rows[0] ? rowToBillingTrialUsage(rows[0]) : null;
};

export const markBillingTrialUsed = async (data: {
  emailNormalized: string;
  userId?: string | null;
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  trialUsedAt?: Date | null;
}): Promise<BillingTrialUsage> => {
  const p = getPool();
  const { rows } = await p.query(
    `INSERT INTO billing_trial_usage
       (id, email_normalized, user_id, stripe_customer_id, stripe_subscription_id, trial_used_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6, NOW()), NOW(), NOW())
     ON CONFLICT (email_normalized) DO UPDATE SET
       user_id = COALESCE(billing_trial_usage.user_id, EXCLUDED.user_id),
       stripe_customer_id = COALESCE(billing_trial_usage.stripe_customer_id, EXCLUDED.stripe_customer_id),
       stripe_subscription_id = COALESCE(billing_trial_usage.stripe_subscription_id, EXCLUDED.stripe_subscription_id),
       trial_used_at = LEAST(billing_trial_usage.trial_used_at, EXCLUDED.trial_used_at),
       updated_at = NOW()
     RETURNING *`,
    [
      randomUUID(),
      data.emailNormalized,
      data.userId ?? null,
      data.stripeCustomerId ?? null,
      data.stripeSubscriptionId ?? null,
      data.trialUsedAt ?? null,
    ],
  );
  return rowToBillingTrialUsage(rows[0]);
};

export const claimBillingNotification = async (data: {
  userId: string;
  type: BillingNotification['type'];
  notificationKey: string;
  title: string;
  message: string;
  stripeSubscriptionId?: string | null;
  stripeEventId?: string | null;
}): Promise<{ notification: BillingNotification; created: boolean }> => {
  const p = getPool();
  const inserted = await p.query(
    `INSERT INTO billing_notifications
       (id, user_id, type, notification_key, title, message, stripe_subscription_id, stripe_event_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW())
     ON CONFLICT (notification_key) DO NOTHING
     RETURNING *`,
    [
      randomUUID(),
      data.userId,
      data.type,
      data.notificationKey,
      data.title,
      data.message,
      data.stripeSubscriptionId ?? null,
      data.stripeEventId ?? null,
    ],
  );
  if (inserted.rows[0]) {
    return { notification: rowToBillingNotification(inserted.rows[0]), created: true };
  }
  const { rows } = await p.query(
    `SELECT * FROM billing_notifications WHERE notification_key = $1 LIMIT 1`,
    [data.notificationKey],
  );
  return { notification: rowToBillingNotification(rows[0]), created: false };
};

export const markBillingNotificationEmailSent = async (
  notificationId: string,
  sentAt: Date = new Date(),
): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE billing_notifications SET email_sent_at = $2, updated_at = NOW() WHERE id = $1`,
    [notificationId, sentAt],
  );
};

export const listBillingNotificationsForUser = async (
  userId: string,
  limit = 10,
): Promise<BillingNotification[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT * FROM billing_notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return rows.map(rowToBillingNotification);
};

export const getBillingSubscriptionByStripeId = async (
  stripeSubscriptionId: string,
): Promise<BillingSubscription | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT * FROM billing_subscriptions WHERE stripe_subscription_id = $1 LIMIT 1`,
    [stripeSubscriptionId],
  );
  return rows[0] ? rowToBillingSubscription(rows[0]) : null;
};

export const listActiveBillingSubscriptionsForUser = async (
  userId: string,
): Promise<BillingSubscription[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT * FROM billing_subscriptions
     WHERE user_id = $1
       AND (status NOT IN ('canceled', 'incomplete_expired') OR past_due_since IS NOT NULL)
     ORDER BY created_at DESC`,
    [userId],
  );
  return rows.map(rowToBillingSubscription);
};

export const claimBillingCheckout = async (data: {
  userId: string;
  claimToken: string;
  planKey: BillingPlanKey;
  expiresAt: Date;
}): Promise<{ claimed: boolean; checkoutUrl: string | null }> => {
  const p = getPool();
  const { rows } = await p.query(
    `INSERT INTO billing_checkout_claims
       (user_id, claim_token, plan_key, expires_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, NOW(), NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       claim_token = EXCLUDED.claim_token,
       plan_key = EXCLUDED.plan_key,
       stripe_checkout_session_id = NULL,
       checkout_url = NULL,
       expires_at = EXCLUDED.expires_at,
       updated_at = NOW()
     WHERE billing_checkout_claims.expires_at <= NOW()
     RETURNING claim_token, checkout_url`,
    [data.userId, data.claimToken, data.planKey, data.expiresAt],
  );
  if (rows[0]?.claim_token === data.claimToken) {
    return { claimed: true, checkoutUrl: rows[0].checkout_url ?? null };
  }
  const existing = await p.query(
    `SELECT checkout_url FROM billing_checkout_claims WHERE user_id = $1 LIMIT 1`,
    [data.userId],
  );
  return { claimed: false, checkoutUrl: existing.rows[0]?.checkout_url ?? null };
};

export const completeBillingCheckoutClaim = async (data: {
  userId: string;
  claimToken: string;
  stripeCheckoutSessionId: string;
  checkoutUrl: string;
  expiresAt: Date;
}): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE billing_checkout_claims
     SET stripe_checkout_session_id = $3, checkout_url = $4, expires_at = $5, updated_at = NOW()
     WHERE user_id = $1 AND claim_token = $2`,
    [data.userId, data.claimToken, data.stripeCheckoutSessionId, data.checkoutUrl, data.expiresAt],
  );
};

export const releaseBillingCheckoutClaim = async (userId: string, claimToken: string): Promise<void> => {
  const p = getPool();
  await p.query(
    `DELETE FROM billing_checkout_claims WHERE user_id = $1 AND claim_token = $2`,
    [userId, claimToken],
  );
};

export const clearBillingCheckoutClaim = async (userId: string): Promise<void> => {
  const p = getPool();
  await p.query(`DELETE FROM billing_checkout_claims WHERE user_id = $1`, [userId]);
};

export const upsertBillingSubscription = async (data: {
  stripeSubscriptionId: string;
  userId: string;
  subscriptionScope?: BillingSubscriptionScope;
  scopeOwnerId: string;
  stripeCustomerId: string;
  stripePriceId: string;
  planKey: BillingPlanKey;
  status: BillingSubscriptionStatus;
  livemode: boolean;
  cancelAtPeriodEnd: boolean;
  cancelAt?: Date | null;
  currentPeriodStart?: Date | null;
  currentPeriodEnd?: Date | null;
  trialEnd?: Date | null;
  endedAt?: Date | null;
  latestInvoiceId?: string | null;
  pastDueSince?: Date | null;
  accessRevokedAt?: Date | null;
  accessRevocationReason?: string | null;
  disputeId?: string | null;
  refundedAt?: Date | null;
  lastStripeEventCreated?: number | null;
}): Promise<BillingSubscription> => {
  const p = getPool();
  const id = randomUUID();
  const scope = data.subscriptionScope ?? 'individual';
  const { rows } = await p.query(
    `INSERT INTO billing_subscriptions (
       id, stripe_subscription_id, user_id, subscription_scope, scope_owner_id,
       stripe_customer_id, stripe_price_id, plan_key, status, livemode,
       cancel_at_period_end, cancel_at, current_period_start, current_period_end,
       trial_end, ended_at, latest_invoice_id, past_due_since,
       access_revoked_at, access_revocation_reason, dispute_id, refunded_at,
       last_stripe_event_created, last_synced_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
       $11, $12, $13, $14, $15, $16, $17, $18,
       $19, $20, $21, $22, $23, NOW()
     )
     ON CONFLICT (stripe_subscription_id) DO UPDATE SET
       user_id                  = EXCLUDED.user_id,
       subscription_scope       = EXCLUDED.subscription_scope,
       scope_owner_id           = EXCLUDED.scope_owner_id,
       stripe_customer_id       = EXCLUDED.stripe_customer_id,
       stripe_price_id          = EXCLUDED.stripe_price_id,
       plan_key                 = EXCLUDED.plan_key,
       status                   = EXCLUDED.status,
       cancel_at_period_end     = EXCLUDED.cancel_at_period_end,
       cancel_at                = EXCLUDED.cancel_at,
       current_period_start     = EXCLUDED.current_period_start,
       current_period_end       = EXCLUDED.current_period_end,
       trial_end                = EXCLUDED.trial_end,
       ended_at                 = EXCLUDED.ended_at,
       latest_invoice_id        = EXCLUDED.latest_invoice_id,
       past_due_since           = COALESCE(EXCLUDED.past_due_since, billing_subscriptions.past_due_since),
       access_revoked_at        = COALESCE(EXCLUDED.access_revoked_at, billing_subscriptions.access_revoked_at),
       access_revocation_reason = COALESCE(EXCLUDED.access_revocation_reason, billing_subscriptions.access_revocation_reason),
       dispute_id               = COALESCE(EXCLUDED.dispute_id, billing_subscriptions.dispute_id),
       refunded_at              = COALESCE(EXCLUDED.refunded_at, billing_subscriptions.refunded_at),
       last_stripe_event_created = EXCLUDED.last_stripe_event_created,
       last_synced_at           = NOW(),
       updated_at               = NOW()
     RETURNING *`,
    [
      id, data.stripeSubscriptionId, data.userId, scope, data.scopeOwnerId,
      data.stripeCustomerId, data.stripePriceId, data.planKey, data.status, data.livemode,
      data.cancelAtPeriodEnd, data.cancelAt ?? null, data.currentPeriodStart ?? null,
      data.currentPeriodEnd ?? null, data.trialEnd ?? null, data.endedAt ?? null,
      data.latestInvoiceId ?? null, data.pastDueSince ?? null,
      data.accessRevokedAt ?? null, data.accessRevocationReason ?? null,
      data.disputeId ?? null, data.refundedAt ?? null,
      data.lastStripeEventCreated ?? null,
    ],
  );
  return rowToBillingSubscription(rows[0]);
};

export const revokeBillingSubscriptionAccess = async (
  stripeSubscriptionId: string,
  reason: string,
  details?: { disputeId?: string | null; refundedAt?: Date | null },
): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE billing_subscriptions
     SET access_revoked_at = COALESCE(access_revoked_at, NOW()),
         access_revocation_reason = $2,
         dispute_id = COALESCE($3, dispute_id),
         refunded_at = COALESCE($4, refunded_at),
         updated_at = NOW()
     WHERE stripe_subscription_id = $1`,
    [stripeSubscriptionId, reason, details?.disputeId ?? null, details?.refundedAt ?? null],
  );
};

export const restoreBillingSubscriptionAccess = async (
  stripeSubscriptionId: string,
): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE billing_subscriptions
     SET access_revoked_at = NULL, access_revocation_reason = NULL, dispute_id = NULL,
         refunded_at = NULL, updated_at = NOW()
     WHERE stripe_subscription_id = $1`,
    [stripeSubscriptionId],
  );
};

export const setPastDueSince = async (
  stripeSubscriptionId: string,
  since: Date,
): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE billing_subscriptions
     SET past_due_since = $2, updated_at = NOW()
     WHERE stripe_subscription_id = $1 AND past_due_since IS NULL`,
    [stripeSubscriptionId, since],
  );
};

export const clearPastDueSince = async (stripeSubscriptionId: string): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE billing_subscriptions
     SET past_due_since = NULL, updated_at = NOW()
     WHERE stripe_subscription_id = $1`,
    [stripeSubscriptionId],
  );
};

export const listStaleSubscriptionsForReconciliation = async (
  olderThanMinutes: number,
  limit: number,
): Promise<BillingSubscription[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT * FROM billing_subscriptions
     WHERE status NOT IN ('canceled', 'incomplete_expired')
       AND (last_synced_at IS NULL OR last_synced_at < NOW() - ($1 * INTERVAL '1 minute'))
     ORDER BY last_synced_at ASC NULLS FIRST
     LIMIT $2`,
    [olderThanMinutes, limit],
  );
  return rows.map(rowToBillingSubscription);
};

export const listPastDueBillingSubscriptions = async (): Promise<BillingSubscription[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT * FROM billing_subscriptions
     WHERE past_due_since IS NOT NULL
     ORDER BY past_due_since ASC`,
  );
  return rows.map(rowToBillingSubscription);
};

// Returns true if the event was newly claimed (i.e. not previously seen).
// Returns false if a row with this stripe_event_id already exists.
export const claimStripeWebhookEvent = async (data: {
  stripeEventId: string;
  eventType: string;
  stripeObjectId?: string | null;
  livemode: boolean;
  eventCreated?: number | null;
}): Promise<boolean> => {
  const p = getPool();
  const id = randomUUID();
  const stalePendingCutoff = new Date(Date.now() - 5 * 60 * 1000);
  const existing = await p.query(
    `SELECT processing_status, received_at
     FROM stripe_webhook_events
     WHERE stripe_event_id = $1
     LIMIT 1`,
    [data.stripeEventId],
  );
  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    const status = String(row.processing_status ?? '');
    const receivedAt = row.received_at ? new Date(row.received_at) : null;
    const shouldReclaim =
      status === 'failed' ||
      (status === 'pending' && receivedAt !== null && receivedAt.getTime() < stalePendingCutoff.getTime());
    if (!shouldReclaim) return false;
    const reclaimed = await p.query(
      `UPDATE stripe_webhook_events
       SET
         processing_status = 'pending',
         last_error = NULL
       WHERE stripe_event_id = $1
       RETURNING stripe_event_id`,
      [data.stripeEventId],
    );
    return reclaimed.rows.length > 0;
  }

  const inserted = await p.query(
    `INSERT INTO stripe_webhook_events
       (id, stripe_event_id, event_type, stripe_object_id, livemode, event_created, processing_status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending')
     ON CONFLICT (stripe_event_id) DO NOTHING
     RETURNING stripe_event_id`,
    [id, data.stripeEventId, data.eventType, data.stripeObjectId ?? null, data.livemode, data.eventCreated ?? null],
  );
  if (inserted.rows.length > 0) return true;
  return false;
};

export const markStripeWebhookEventProcessed = async (stripeEventId: string): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE stripe_webhook_events
     SET processing_status = 'processed', processed_at = NOW()
     WHERE stripe_event_id = $1`,
    [stripeEventId],
  );
};

export const markStripeWebhookEventFailed = async (
  stripeEventId: string,
  error: string,
): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE stripe_webhook_events
     SET processing_status = 'failed',
         last_error = $2,
         attempt_count = attempt_count + 1
     WHERE stripe_event_id = $1`,
    [stripeEventId, error],
  );
};

export const getStripeWebhookEvent = async (stripeEventId: string): Promise<StripeWebhookEvent | null> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT * FROM stripe_webhook_events WHERE stripe_event_id = $1 LIMIT 1`,
    [stripeEventId],
  );
  return rows[0] ? rowToWebhookEvent(rows[0]) : null;
};

// ---------------------------------------------------------------------------
// Billing plan config
// ---------------------------------------------------------------------------

const rowToBillingPlanConfig = (row: any): BillingPlanConfig => ({
  id: row.id,
  planKey: row.plan_key as BillingPlanKey,
  stripeProductId: row.stripe_product_id ?? null,
  activeStripePriceId: row.active_stripe_price_id ?? null,
  unitAmountCents: row.unit_amount_cents,
  currency: row.currency,
  interval: row.interval as 'month' | 'year',
  trialDays: row.trial_days,
  pastDueGraceDays: row.past_due_grace_days,
  automaticTaxEnabled: row.automatic_tax_enabled,
  promotionCodesEnabled: row.promotion_codes_enabled,
  isCheckoutEnabled: row.is_checkout_enabled,
  livemode: row.livemode ?? null,
  version: row.version,
  updatedBy: row.updated_by ?? null,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at,
});

export const listBillingPlanConfigs = async (): Promise<BillingPlanConfig[]> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT * FROM billing_plan_config ORDER BY plan_key`);
  return rows.map(rowToBillingPlanConfig);
};

export const getBillingPlanConfig = async (planKey: BillingPlanKey): Promise<BillingPlanConfig | null> => {
  const p = getPool();
  const { rows } = await p.query(`SELECT * FROM billing_plan_config WHERE plan_key = $1 LIMIT 1`, [planKey]);
  return rows[0] ? rowToBillingPlanConfig(rows[0]) : null;
};

export const upsertBillingPlanConfig = async (
  data: Partial<Omit<BillingPlanConfig, 'id' | 'planKey'>> & { planKey: BillingPlanKey; updatedBy?: string | null },
): Promise<BillingPlanConfig> => {
  const p = getPool();
  const existing = await getBillingPlanConfig(data.planKey);
  const has = (key: keyof typeof data): boolean => Object.prototype.hasOwnProperty.call(data, key);

  if (!existing) {
    const id = randomUUID();
    const { rows } = await p.query(
      `INSERT INTO billing_plan_config
         (id, plan_key, stripe_product_id, active_stripe_price_id, unit_amount_cents, currency,
          interval, trial_days, past_due_grace_days, automatic_tax_enabled, promotion_codes_enabled,
          is_checkout_enabled, livemode, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
       RETURNING *`,
      [
        id, data.planKey,
        has('stripeProductId') ? data.stripeProductId ?? null : null,
        has('activeStripePriceId') ? data.activeStripePriceId ?? null : null,
        data.unitAmountCents ?? 0, data.currency ?? 'usd',
        data.interval ?? 'month', data.trialDays ?? 14, data.pastDueGraceDays ?? 14,
        data.automaticTaxEnabled ?? true, data.promotionCodesEnabled ?? false,
        data.isCheckoutEnabled ?? true, has('livemode') ? data.livemode ?? null : null,
        data.updatedBy ?? null,
      ],
    );
    return rowToBillingPlanConfig(rows[0]);
  }

  const { rows } = await p.query(
    `UPDATE billing_plan_config SET
       stripe_product_id = CASE WHEN $2 THEN $3 ELSE stripe_product_id END,
       active_stripe_price_id = CASE WHEN $4 THEN $5 ELSE active_stripe_price_id END,
       unit_amount_cents = COALESCE($6, unit_amount_cents),
       currency = COALESCE($7, currency),
       interval = COALESCE($8, interval),
       trial_days = COALESCE($9, trial_days),
       past_due_grace_days = COALESCE($10, past_due_grace_days),
       automatic_tax_enabled = COALESCE($11, automatic_tax_enabled),
       promotion_codes_enabled = COALESCE($12, promotion_codes_enabled),
       is_checkout_enabled = COALESCE($13, is_checkout_enabled),
       livemode = CASE WHEN $14 THEN $15 ELSE livemode END,
       updated_by = $16,
       version = version + 1,
       updated_at = NOW()
     WHERE plan_key = $1
     RETURNING *`,
    [
      data.planKey,
      has('stripeProductId'), data.stripeProductId ?? null,
      has('activeStripePriceId'), data.activeStripePriceId ?? null,
      data.unitAmountCents, data.currency, data.interval,
      data.trialDays, data.pastDueGraceDays,
      data.automaticTaxEnabled, data.promotionCodesEnabled,
      data.isCheckoutEnabled,
      has('livemode'), data.livemode ?? null,
      data.updatedBy ?? null,
    ],
  );
  return rowToBillingPlanConfig(rows[0]);
};

// ---------------------------------------------------------------------------
// Billing price history
// ---------------------------------------------------------------------------

const rowToBillingPriceHistory = (row: any): BillingPriceHistory => ({
  id: row.id,
  stripePriceId: row.stripe_price_id,
  planKey: row.plan_key as BillingPlanKey,
  stripeProductId: row.stripe_product_id ?? null,
  unitAmountCents: row.unit_amount_cents,
  currency: row.currency,
  interval: row.interval as 'month' | 'year',
  livemode: row.livemode,
  activeForNewCheckout: row.active_for_new_checkout,
  createdBy: row.created_by ?? null,
  createdAt: row.created_at?.toISOString?.() ?? row.created_at,
  retiredAt: row.retired_at?.toISOString?.() ?? row.retired_at ?? null,
});

export const listBillingPriceHistory = async (planKey?: BillingPlanKey): Promise<BillingPriceHistory[]> => {
  const p = getPool();
  if (planKey) {
    const { rows } = await p.query(
      `SELECT * FROM billing_price_history WHERE plan_key = $1 ORDER BY created_at DESC`,
      [planKey],
    );
    return rows.map(rowToBillingPriceHistory);
  }
  const { rows } = await p.query(`SELECT * FROM billing_price_history ORDER BY created_at DESC`);
  return rows.map(rowToBillingPriceHistory);
};

export const insertBillingPriceHistory = async (data: {
  stripePriceId: string;
  planKey: BillingPlanKey;
  stripeProductId: string | null;
  unitAmountCents: number;
  currency: string;
  interval: 'month' | 'year';
  livemode: boolean;
  activeForNewCheckout: boolean;
  createdBy: string | null;
}): Promise<BillingPriceHistory> => {
  const p = getPool();
  const id = randomUUID();
  const { rows } = await p.query(
    `INSERT INTO billing_price_history
       (id, stripe_price_id, plan_key, stripe_product_id, unit_amount_cents, currency,
        interval, livemode, active_for_new_checkout, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      id, data.stripePriceId, data.planKey, data.stripeProductId,
      data.unitAmountCents, data.currency, data.interval, data.livemode,
      data.activeForNewCheckout, data.createdBy,
    ],
  );
  return rowToBillingPriceHistory(rows[0]);
};

export const deactivateOldPricesForPlan = async (
  planKey: BillingPlanKey,
  keepActivePriceId: string,
): Promise<void> => {
  const p = getPool();
  await p.query(
    `UPDATE billing_price_history
     SET active_for_new_checkout = FALSE, retired_at = NOW()
     WHERE plan_key = $1 AND stripe_price_id != $2 AND active_for_new_checkout = TRUE`,
    [planKey, keepActivePriceId],
  );
};

export const getLodgingLocation = async (placeId: string): Promise<any | null> => {
  const p = getPool();
  const { rows } = await p.query('SELECT * FROM lodging_locations WHERE place_id = $1 LIMIT 1', [placeId]);
  return rows[0] || null;
};

export const upsertLodgingLocation = async (location: any): Promise<void> => {
  const p = getPool();
  await p.query(
    `INSERT INTO lodging_locations (place_id, name, address, phone_number, iana_timezone, latitude, longitude, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (place_id) DO UPDATE SET
       name = EXCLUDED.name,
       address = EXCLUDED.address,
       phone_number = EXCLUDED.phone_number,
       iana_timezone = EXCLUDED.iana_timezone,
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       updated_at = NOW()`,
    [location.placeId, location.name, location.address, location.phoneNumber, location.ianaTimezone, location.latitude, location.longitude]
  );
};

// ── Provider cost ledger, invoice reconciliation and job leases (analytics Phase 3) ──

const toIso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();

const rowToProviderCostLedgerEntry = (row: Record<string, any>): ProviderCostLedgerEntry => ({
  attemptId: row.attempt_id,
  occurredAt: toIso(row.occurred_at),
  windowKey: row.window_key,
  provider: row.provider,
  model: row.model ?? null,
  caller: row.caller ?? null,
  featureKey: row.feature_key ?? null,
  userId: row.user_id ?? null,
  tripId: row.trip_id ?? null,
  attribution: row.attribution,
  unitType: row.unit_type,
  promptTokens: Number(row.prompt_tokens ?? 0),
  completionTokens: Number(row.completion_tokens ?? 0),
  requestUnits: Number(row.request_units ?? 0),
  cacheStatus: row.cache_status,
  outcome: row.outcome,
  costStatus: row.cost_status,
  estimatedCostMicros: row.estimated_cost_micros == null ? null : Number(row.estimated_cost_micros),
  priceVersion: row.price_version ?? null,
});

/** Inserts one attempt; returns false (and changes nothing) when the attempt ID was already settled. */
export const insertProviderCostLedgerEntry = async (entry: ProviderCostLedgerEntry): Promise<boolean> => {
  // Plain INSERT + primary-key violation rather than ON CONFLICT DO NOTHING RETURNING:
  // pg-mem returns the row even on conflict, which would hide replays in tests.
  try {
    await getPool().query(
    `INSERT INTO provider_cost_ledger (
       attempt_id, occurred_at, window_key, provider, model, caller, feature_key, user_id, trip_id,
       attribution, unit_type, prompt_tokens, completion_tokens, request_units, cache_status, outcome,
       cost_status, estimated_cost_micros, price_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [
      entry.attemptId, entry.occurredAt, entry.windowKey, entry.provider, entry.model, entry.caller,
      entry.featureKey, entry.userId, entry.tripId, entry.attribution, entry.unitType, entry.promptTokens,
      entry.completionTokens, entry.requestUnits, entry.cacheStatus, entry.outcome, entry.costStatus,
      entry.estimatedCostMicros, entry.priceVersion,
    ],
    );
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === '23505' || /duplicate key|unique constraint/i.test(String((err as Error).message))) return false;
    throw err;
  }
};

export const listProviderCostLedgerEntries = async (windowKey: string, limit = 50_000): Promise<ProviderCostLedgerEntry[]> => {
  const { rows } = await getPool().query(
    `SELECT * FROM provider_cost_ledger WHERE window_key = $1 ORDER BY occurred_at ASC LIMIT $2`,
    [windowKey, limit],
  );
  return rows.map(rowToProviderCostLedgerEntry);
};

/** Account deletion: keep the spend (needed for budgets/invoices) but drop the link to the person. */
export const delinkProviderCostLedgerUser = async (userId: string): Promise<number> => {
  const result = await getPool().query(
    `UPDATE provider_cost_ledger SET user_id = NULL, trip_id = NULL WHERE user_id = $1`,
    [userId],
  );
  return result.rowCount ?? 0;
};

/** Retention: remove user/trip linkage from windows older than `beforeWindowKey` (YYYY-MM, exclusive). */
export const delinkProviderCostLedgerBefore = async (beforeWindowKey: string): Promise<number> => {
  const result = await getPool().query(
    `UPDATE provider_cost_ledger SET user_id = NULL, trip_id = NULL
      WHERE window_key < $1 AND (user_id IS NOT NULL OR trip_id IS NOT NULL)`,
    [beforeWindowKey],
  );
  return result.rowCount ?? 0;
};

const rowToProviderInvoiceRecord = (row: Record<string, any>): ProviderInvoiceRecord => ({
  provider: row.provider,
  windowKey: row.window_key,
  invoicedMicros: Number(row.invoiced_micros),
  creditsMicros: Number(row.credits_micros),
  currency: row.currency,
  fxRateToUsd: Number(row.fx_rate_to_usd),
  notes: row.notes ?? null,
  recordedBy: row.recorded_by ?? null,
  recordedAt: toIso(row.recorded_at),
});

export const upsertProviderInvoiceRecord = async (record: ProviderInvoiceRecord): Promise<ProviderInvoiceRecord> => {
  const { rows } = await getPool().query(
    `INSERT INTO provider_invoice_records
       (provider, window_key, invoiced_micros, credits_micros, currency, fx_rate_to_usd, notes, recorded_by, recorded_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (provider, window_key) DO UPDATE SET
       invoiced_micros = $3, credits_micros = $4, currency = $5, fx_rate_to_usd = $6,
       notes = $7, recorded_by = $8, recorded_at = $9
     RETURNING *`,
    [
      record.provider, record.windowKey, record.invoicedMicros, record.creditsMicros, record.currency,
      record.fxRateToUsd, record.notes, record.recordedBy, record.recordedAt,
    ],
  );
  return rowToProviderInvoiceRecord(rows[0]);
};

export const listProviderInvoiceRecords = async (windowKey: string): Promise<ProviderInvoiceRecord[]> => {
  const { rows } = await getPool().query(
    `SELECT * FROM provider_invoice_records WHERE window_key = $1 ORDER BY provider ASC`,
    [windowKey],
  );
  return rows.map(rowToProviderInvoiceRecord);
};

const rowToJobLease = (row: Record<string, any>): JobLease => ({
  name: row.name,
  holder: row.holder,
  expiresAt: toIso(row.expires_at),
  cursor: row.cursor ?? null,
});

/**
 * Takes the named lease when it is free or expired (or already held by `holder`).
 * Race-safe: the conditional UPDATE serializes on the row, and a concurrent
 * first INSERT loses on the primary key.
 */
export const tryAcquireJobLease = async (name: string, holder: string, ttlMs: number): Promise<JobLease | null> => {
  const p = getPool();
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const updated = await p.query(
    `UPDATE job_leases SET holder = $2, expires_at = $3
      WHERE name = $1 AND (expires_at < NOW() OR holder = $2)
      RETURNING *`,
    [name, holder, expiresAt],
  );
  if (updated.rows.length) return rowToJobLease(updated.rows[0]);
  try {
    const inserted = await p.query(
      `INSERT INTO job_leases (name, holder, expires_at, cursor) VALUES ($1, $2, $3, NULL) RETURNING *`,
      [name, holder, expiresAt],
    );
    return rowToJobLease(inserted.rows[0]);
  } catch {
    return null; // another holder owns a live lease
  }
};

export const releaseJobLease = async (name: string, holder: string): Promise<void> => {
  await getPool().query(
    `UPDATE job_leases SET expires_at = NOW() WHERE name = $1 AND holder = $2`,
    [name, holder],
  );
};

/** Advances the durable cursor; only the current holder may write it. */
export const setJobLeaseCursor = async (name: string, holder: string, cursor: string): Promise<boolean> => {
  const result = await getPool().query(
    `UPDATE job_leases SET cursor = $3 WHERE name = $1 AND holder = $2 RETURNING name`,
    [name, holder, cursor],
  );
  return result.rows.length > 0;
};

export const getJobLease = async (name: string): Promise<JobLease | null> => {
  const { rows } = await getPool().query(`SELECT * FROM job_leases WHERE name = $1`, [name]);
  return rows[0] ? rowToJobLease(rows[0]) : null;
};

// ── Privacy rights and retention (analytics Phase 4) ─────────────────────────

const isUniqueViolation = (err: unknown): boolean =>
  (err as { code?: string }).code === '23505' || /duplicate key|unique constraint/i.test(String((err as Error)?.message));

const parseJsonColumn = (value: unknown): any => {
  if (value == null) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value;
};

export const listPrivacyChoiceEvents = async (userId: string): Promise<PrivacyChoiceEventRecord[]> => {
  const { rows } = await getPool().query(
    `SELECT purpose, granted, epoch, revision, notice_version, platform, occurred_at
       FROM privacy_choice_events WHERE user_id = $1 ORDER BY occurred_at ASC`,
    [userId],
  );
  return rows.map((row: any) => ({
    purpose: row.purpose,
    granted: Boolean(row.granted),
    epoch: Number(row.epoch),
    revision: Number(row.revision),
    noticeVersion: row.notice_version,
    platform: row.platform,
    occurredAt: toIso(row.occurred_at),
  }));
};

/** Copies the account's consent evidence into the pseudonymous archive (retry-safe). */
export const archivePrivacyChoiceEvidence = async (userId: string, subjectHash: string): Promise<number> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, purpose, granted, epoch, notice_version, platform, occurred_at FROM privacy_choice_events WHERE user_id = $1`,
    [userId],
  );
  const archivedAt = new Date().toISOString();
  let archived = 0;
  for (const row of rows as any[]) {
    try {
      await p.query(
        `INSERT INTO privacy_consent_evidence_archive
           (id, subject_hash, purpose, granted, epoch, notice_version, platform, occurred_at, archived_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [String(row.id), subjectHash, row.purpose, row.granted, row.epoch, row.notice_version, row.platform, row.occurred_at, archivedAt],
      );
      archived += 1;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  return archived;
};

export const purgeConsentEvidenceArchivedBefore = async (beforeIso: string): Promise<number> => {
  const result = await getPool().query(`DELETE FROM privacy_consent_evidence_archive WHERE archived_at < $1`, [beforeIso]);
  return result.rowCount ?? 0;
};

/** New random diagnostics pseudonym, so later Sentry data cannot be joined to earlier data. */
export const rotateDiagnosticPseudonym = async (userId: string): Promise<number> => {
  const result = await getPool().query(
    `UPDATE privacy_preferences SET diagnostic_pseudonym = $2 WHERE user_id = $1 AND diagnostic_pseudonym IS NOT NULL`,
    [userId, randomUUID()],
  );
  return result.rowCount ?? 0;
};

const delinkMetricRows = async (rows: Array<{ id: string; metrics: unknown }>): Promise<number> => {
  const p = getPool();
  for (const row of rows) {
    const scrubbed = scrubIdentity(parseJsonColumn(row.metrics) ?? {});
    await p.query(
      `UPDATE itinerary_generation_metrics SET user_id = NULL, trip_id = NULL, metrics = $2 WHERE id = $1`,
      [row.id, JSON.stringify(scrubbed)],
    );
  }
  return rows.length;
};

export const delinkItineraryGenerationMetricsForUser = async (userId: string): Promise<number> => {
  const { rows } = await getPool().query(`SELECT id, metrics FROM itinerary_generation_metrics WHERE user_id = $1`, [userId]);
  return delinkMetricRows(rows as any[]);
};

export const delinkItineraryGenerationMetricsBefore = async (beforeIso: string): Promise<number> => {
  const { rows } = await getPool().query(
    `SELECT id, metrics, user_id, trip_id FROM itinerary_generation_metrics WHERE created_at < $1`,
    [beforeIso],
  );
  return delinkMetricRows((rows as any[]).filter((row) => row.user_id != null || row.trip_id != null));
};

export const listItineraryGenerationMetricsForUser = async (userId: string, limit = 500): Promise<UserItineraryMetricSummary[]> => {
  const { rows } = await getPool().query(
    `SELECT generation_id, trip_id, provider, model, outcome, created_at
       FROM itinerary_generation_metrics WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return (rows as any[]).map((row) => ({
    generationId: row.generation_id,
    tripId: row.trip_id ?? null,
    provider: row.provider,
    model: row.model,
    outcome: row.outcome,
    createdAt: toIso(row.created_at),
  }));
};

export const listProviderCostLedgerEntriesForUser = async (userId: string, limit = 5_000): Promise<ProviderCostLedgerEntry[]> => {
  const { rows } = await getPool().query(
    `SELECT * FROM provider_cost_ledger WHERE user_id = $1 ORDER BY occurred_at ASC LIMIT $2`,
    [userId, limit],
  );
  return rows.map(rowToProviderCostLedgerEntry);
};

export const getUserAgeVerificationRecord = async (userId: string): Promise<UserAgeVerificationRecord> => {
  const { rows } = await getPool().query(
    `SELECT date_of_birth, age_verification_source, age_verified_at FROM users WHERE id = $1`,
    [userId],
  );
  const row = rows[0] as any;
  const dob = row?.date_of_birth;
  return {
    dateOfBirth: dob == null ? null : dob instanceof Date ? dob.toISOString().slice(0, 10) : String(dob).slice(0, 10),
    source: row?.age_verification_source ?? null,
    verifiedAt: row?.age_verified_at ? toIso(row.age_verified_at) : null,
  };
};

export const upsertErasureTombstone = async (tombstone: ErasureTombstone): Promise<void> => {
  const p = getPool();
  const updated = await p.query(
    `UPDATE erasure_tombstones SET erased_at = $3 WHERE subject_hash = $1 AND scope = $2 RETURNING subject_hash`,
    [tombstone.subjectHash, tombstone.scope, tombstone.erasedAt],
  );
  if (updated.rows.length) return;
  try {
    await p.query(
      `INSERT INTO erasure_tombstones (subject_hash, scope, erased_at) VALUES ($1, $2, $3)`,
      [tombstone.subjectHash, tombstone.scope, tombstone.erasedAt],
    );
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
};

export const getErasureTombstone = async (subjectHash: string, scope: ErasureScope): Promise<ErasureTombstone | null> => {
  const { rows } = await getPool().query(
    `SELECT subject_hash, scope, erased_at FROM erasure_tombstones WHERE subject_hash = $1 AND scope = $2`,
    [subjectHash, scope],
  );
  const row = rows[0] as any;
  return row ? { subjectHash: row.subject_hash, scope: row.scope, erasedAt: toIso(row.erased_at) } : null;
};

const rowToErasureJob = (row: any): PrivacyErasureJob => ({
  id: row.id,
  subjectHash: row.subject_hash,
  userId: row.user_id ?? null,
  scope: row.scope,
  status: row.status,
  steps: parseJsonColumn(row.steps) ?? {},
  attempts: Number(row.attempts ?? 0),
  lastError: row.last_error ?? null,
  requestedBy: row.requested_by,
  requestedAt: toIso(row.requested_at),
  dueAt: toIso(row.due_at),
  completedAt: row.completed_at ? toIso(row.completed_at) : null,
});

export const saveErasureJob = async (job: PrivacyErasureJob): Promise<PrivacyErasureJob> => {
  const p = getPool();
  const values = [
    job.id, job.subjectHash, job.userId, job.scope, job.status, JSON.stringify(job.steps), job.attempts,
    job.lastError, job.requestedBy, job.requestedAt, job.dueAt, job.completedAt,
  ];
  const updated = await p.query(
    `UPDATE privacy_erasure_jobs SET subject_hash = $2, user_id = $3, scope = $4, status = $5, steps = $6, attempts = $7,
        last_error = $8, requested_by = $9, requested_at = $10, due_at = $11, completed_at = $12
      WHERE id = $1 RETURNING id`,
    values,
  );
  if (!updated.rows.length) {
    await p.query(
      `INSERT INTO privacy_erasure_jobs (id, subject_hash, user_id, scope, status, steps, attempts, last_error,
         requested_by, requested_at, due_at, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      values,
    );
  }
  return job;
};

export const getErasureJob = async (id: string): Promise<PrivacyErasureJob | null> => {
  const { rows } = await getPool().query(`SELECT * FROM privacy_erasure_jobs WHERE id = $1`, [id]);
  return rows[0] ? rowToErasureJob(rows[0]) : null;
};

export const listErasureJobs = async (opts: { status?: string; subjectHash?: string; limit?: number; maxAttemptsExclusive?: number; minAttempts?: number; oldestFirst?: boolean } = {}): Promise<PrivacyErasureJob[]> => {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.status) {
    params.push(opts.status);
    where.push('status = $' + params.length);
  }
  if (opts.subjectHash) {
    params.push(opts.subjectHash);
    where.push('subject_hash = $' + params.length);
  }
  if (opts.maxAttemptsExclusive !== undefined) {
    params.push(opts.maxAttemptsExclusive);
    where.push('attempts < $' + params.length);
  }
  if (opts.minAttempts !== undefined) {
    params.push(opts.minAttempts);
    where.push('attempts >= $' + params.length);
  }
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const { rows } = await getPool().query(
    'SELECT * FROM privacy_erasure_jobs ' + whereSql + ' ORDER BY requested_at ' + (opts.oldestFirst ? 'ASC' : 'DESC') + ', id ASC LIMIT $' + params.length,
    params,
  );
  return rows.map(rowToErasureJob);
};

const rowToRightsRequest = (row: any): PrivacyRightsRequest => ({
  id: row.id,
  requestType: row.request_type,
  jurisdiction: row.jurisdiction,
  channel: row.channel,
  status: row.status,
  receivedAt: toIso(row.received_at),
  dueAt: toIso(row.due_at),
  extended: Boolean(row.extended),
  subjectHash: row.subject_hash ?? null,
  notes: row.notes ?? null,
  createdBy: row.created_by ?? null,
  updatedAt: toIso(row.updated_at),
  closedAt: row.closed_at ? toIso(row.closed_at) : null,
});

export const savePrivacyRightsRequest = async (request: PrivacyRightsRequest): Promise<PrivacyRightsRequest> => {
  const p = getPool();
  const values = [
    request.id, request.requestType, request.jurisdiction, request.channel, request.status, request.receivedAt,
    request.dueAt, request.extended, request.subjectHash, request.notes, request.createdBy, request.updatedAt, request.closedAt,
  ];
  const updated = await p.query(
    `UPDATE privacy_rights_requests SET request_type = $2, jurisdiction = $3, channel = $4, status = $5, received_at = $6,
        due_at = $7, extended = $8, subject_hash = $9, notes = $10, created_by = $11, updated_at = $12, closed_at = $13
      WHERE id = $1 RETURNING id`,
    values,
  );
  if (!updated.rows.length) {
    await p.query(
      `INSERT INTO privacy_rights_requests (id, request_type, jurisdiction, channel, status, received_at, due_at, extended,
         subject_hash, notes, created_by, updated_at, closed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      values,
    );
  }
  return request;
};

export const getPrivacyRightsRequest = async (id: string): Promise<PrivacyRightsRequest | null> => {
  const { rows } = await getPool().query(`SELECT * FROM privacy_rights_requests WHERE id = $1`, [id]);
  return rows[0] ? rowToRightsRequest(rows[0]) : null;
};

export const listPrivacyRightsRequests = async (opts: { status?: string; limit?: number } = {}): Promise<PrivacyRightsRequest[]> => {
  const params: unknown[] = [];
  let whereSql = '';
  if (opts.status) {
    params.push(opts.status);
    whereSql = 'WHERE status = $1';
  }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 1000));
  const { rows } = await getPool().query(
    'SELECT * FROM privacy_rights_requests ' + whereSql + ' ORDER BY due_at ASC LIMIT $' + params.length,
    params,
  );
  return rows.map(rowToRightsRequest);
};

// ── Product analytics store (analytics Phase 2) ─────────────────────────────

/** Pseudonym for (account, consent epoch); created on first use. Race-safe via the unique key. */
export const getOrCreateAnalyticsSubject = async (userId: string, productEpoch: number): Promise<string> => {
  const p = getPool();
  const find = async () => {
    const { rows } = await p.query(
      `SELECT subject_id FROM analytics_subjects WHERE user_id = $1 AND product_epoch = $2`,
      [userId, productEpoch],
    );
    return (rows[0] as any)?.subject_id as string | undefined;
  };
  const existing = await find();
  if (existing) return existing;
  const subjectId = randomUUID();
  try {
    await p.query(
      `INSERT INTO analytics_subjects (subject_id, user_id, product_epoch, created_at) VALUES ($1, $2, $3, $4)`,
      [subjectId, userId, productEpoch, new Date().toISOString()],
    );
    return subjectId;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const raced = await find();
    if (!raced) throw err;
    return raced;
  }
};

export const listAnalyticsSubjectsForUser = async (userId: string): Promise<string[]> => {
  const { rows } = await getPool().query(`SELECT subject_id FROM analytics_subjects WHERE user_id = $1`, [userId]);
  return (rows as any[]).map((row) => row.subject_id);
};

export const deleteAnalyticsSubjectsForUser = async (userId: string): Promise<number> => {
  const result = await getPool().query(`DELETE FROM analytics_subjects WHERE user_id = $1`, [userId]);
  return result.rowCount ?? 0;
};

/** Inserts events; returns the IDs actually inserted (already-stored IDs are skipped). */
export const insertAnalyticsEvents = async (events: AnalyticsEventRecord[]): Promise<string[]> => {
  const p = getPool();
  const inserted: string[] = [];
  for (const e of events) {
    try {
      await p.query(
        `INSERT INTO analytics_events (id, event_id, subject_id, purpose_epoch, event_name, family, source, feature, platform,
           app_version, session_id, trip_ref, trip_phase, timezone_source, date_version, properties, schema_version,
           excluded_reason, occurred_at, received_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
        [
          e.id, e.eventId, e.subjectId, e.purposeEpoch, e.eventName, e.family, e.source, e.feature, e.platform,
          e.appVersion, e.sessionId, e.tripRef, e.tripPhase, e.timezoneSource, e.dateVersion, JSON.stringify(e.properties),
          e.schemaVersion, e.excludedReason, e.occurredAt, e.receivedAt, e.expiresAt,
        ],
      );
      inserted.push(e.id);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  return inserted;
};

const rowToAnalyticsEvent = (row: any): AnalyticsEventRecord => ({
  id: row.id,
  eventId: row.event_id,
  subjectId: row.subject_id,
  purposeEpoch: Number(row.purpose_epoch),
  eventName: row.event_name,
  family: row.family,
  source: row.source,
  feature: row.feature ?? null,
  platform: row.platform,
  appVersion: row.app_version,
  sessionId: row.session_id ?? null,
  tripRef: row.trip_ref ?? null,
  tripPhase: row.trip_phase,
  timezoneSource: row.timezone_source,
  dateVersion: row.date_version ?? null,
  properties: parseJsonColumn(row.properties) ?? {},
  schemaVersion: Number(row.schema_version),
  excludedReason: row.excluded_reason ?? null,
  occurredAt: toIso(row.occurred_at),
  receivedAt: toIso(row.received_at),
  expiresAt: toIso(row.expires_at),
});

export const listAnalyticsEventsForSubjects = async (subjectIds: string[], limit = 5_000): Promise<AnalyticsEventRecord[]> => {
  if (!subjectIds.length) return [];
  const placeholders = subjectIds.map((_, i) => '$' + (i + 1)).join(', ');
  const { rows } = await getPool().query(
    'SELECT * FROM analytics_events WHERE subject_id IN (' + placeholders + ') ORDER BY occurred_at ASC LIMIT $' + (subjectIds.length + 1),
    [...subjectIds, limit],
  );
  return rows.map(rowToAnalyticsEvent);
};

export const deleteAnalyticsEventsForSubjects = async (subjectIds: string[]): Promise<number> => {
  if (!subjectIds.length) return 0;
  const placeholders = subjectIds.map((_, i) => '$' + (i + 1)).join(', ');
  const result = await getPool().query('DELETE FROM analytics_events WHERE subject_id IN (' + placeholders + ')', subjectIds);
  return result.rowCount ?? 0;
};

/**
 * Marks Booked items Completed once the last day they cover is before `beforeDate` (YYYY-MM-DD): a flight or
 * transfer ends on its arrival date, a lodging on check-out, a car rental on drop-off, an activity on its date.
 * Only Booked moves on; Proposed, Needs Booking and Cancelled are left alone. Returns how many were completed.
 */
export const completeEndedItineraryItems = async (beforeDate: string): Promise<number> => {
  const pool = getPool();
  const targets = [
    ['flights', 'COALESCE(arrival_date, departure_date)'],
    ['lodgings', 'check_out_date'],
    ['tours', 'date'],
    ['car_rentals', 'COALESCE(dropoff_date, pickup_date)'],
  ] as const;
  let completed = 0;
  for (const [table, endDate] of targets) {
    const result = await pool.query(`UPDATE ${table} SET status = 'Completed' WHERE status = 'Booked' AND ${endDate} < $1::date`, [beforeDate]);
    completed += result.rowCount ?? 0;
  }
  return completed;
};

/** Retention: delete events whose expiry has passed. */
export const deleteExpiredAnalyticsEvents = async (nowIso: string): Promise<number> => {
  const result = await getPool().query(`DELETE FROM analytics_events WHERE expires_at < $1`, [nowIso]);
  return result.rowCount ?? 0;
};

export const listAnalyticsEventsBetween = async (fromIso: string, toIso_: string, limit = 50_000): Promise<AnalyticsEventRecord[]> => {
  const { rows } = await getPool().query(
    `SELECT * FROM analytics_events WHERE occurred_at >= $1 AND occurred_at < $2 ORDER BY occurred_at ASC LIMIT $3`,
    [fromIso, toIso_, limit],
  );
  return rows.map(rowToAnalyticsEvent);
};

export const getAnalyticsSubjectTimezone = async (subjectId: string): Promise<string | null> => {
  const { rows } = await getPool().query(`SELECT last_device_timezone FROM analytics_subjects WHERE subject_id = $1`, [subjectId]);
  return (rows[0] as any)?.last_device_timezone ?? null;
};

export const setAnalyticsSubjectTimezone = async (subjectId: string, timezone: string): Promise<void> => {
  await getPool().query(`UPDATE analytics_subjects SET last_device_timezone = $2 WHERE subject_id = $1`, [subjectId, timezone]);
};

export { loadBlogVisibilityContext, writeBlogPrivacyChoice, persistBlogVisibility, writeBlogEarlyRelease, listTripsForBlogVisibility, clearBlogPublicNotice } from './blog/visibilityPostgres';

export const getTripTimezone = async (tripId: string): Promise<string | null> => {
  const { rows } = await getPool().query(`SELECT timezone FROM trips WHERE id = $1`, [tripId]);
  return (rows[0] as any)?.timezone ?? null;
};

export const setTripTimezone = async (tripId: string, timezone: string): Promise<void> => {
  await getPool().query(`UPDATE trips SET timezone = $2 WHERE id = $1`, [tripId, timezone]);
};

export { createCatalogActivityPostgres as createCatalogActivity, undoCatalogActivityPostgres as undoCatalogActivity } from './services/planningOperations';
export { getActivitySharingPostgres as getActivitySharing, setActivitySharingPostgres as setActivitySharing,
  listSimilarTripsPostgres as listSimilarTrips, copyPublicActivityPostgres as copyPublicActivity } from './services/tripInspiration';

/** Revision scopes are updated by DB triggers, including non-facade writers. */
export const getPlanningRevision = async (tripId: string, groupId: string): Promise<string> => {
  if (getEnvFlag('USE_IN_MEMORY_DB') || getEnvValue('DB_PROVIDER') === 'memory' || getEnvValue('DATABASE_URL')?.startsWith('pg-mem://')) return memoryPlanningRevision();
  const result = await getPool().query('SELECT scope,revision FROM planning_revisions WHERE scope = ANY($1::text[]) ORDER BY scope', [[`trip:${tripId}`, `group:${groupId}`, 'global:profiles']]);
  return JSON.stringify(result.rows);
};

export { mutateGeocodingPostgres as mutateGeocodingState } from './services/geocodingRepository';


/** Lock budget rows in a consistent order; admission and holds commit together across instances. */
const reserveApiSpendBatchStored = async (requests: import('./types').ApiSpendReservation[]): Promise<boolean> => {
  validateSpendBatch(requests);
  const client = await getPool().connect();
  const pending: typeof requests = [];
  try {
    await client.query('BEGIN');
    for (const request of [...requests].sort((a,b) => a.id.localeCompare(b.id))) {
      const existing = await client.query('SELECT * FROM api_spend_reservations WHERE id=$1 FOR UPDATE',[request.id]);
      if (existing.rows.length) {
        const row = existing.rows[0];
        if (row.provider !== request.provider || row.window_key !== request.windowKey || Number(row.amount_micros) !== request.amountMicros || (row.settled_micros !== null || row.dispatched_at !== null)) throw new Error('Spend reservation cannot be reused for another attempt');
        continue;
      }
      const inserted = await client.query(`INSERT INTO api_spend_reservations (id,provider,window_key,amount_micros) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING RETURNING id`, [request.id,request.provider,request.windowKey,request.amountMicros]);
      if (inserted.rows.length) pending.push(request);
      else {
        const {rows} = await client.query('SELECT * FROM api_spend_reservations WHERE id=$1 FOR UPDATE', [request.id]);
        const row = rows[0];
        if (!row || row.provider !== request.provider || row.window_key !== request.windowKey || Number(row.amount_micros) !== request.amountMicros || (row.settled_micros !== null || row.dispatched_at !== null)) throw new Error('Spend reservation cannot be reused for another attempt');
      }
    }
    const buckets = new Map<string, {provider:string; windowKey:string; amount:number; limit:number|null}>();
    for (const request of pending) {
      const key = `${request.provider}:${request.windowKey}`, bucket = buckets.get(key) ?? {provider:request.provider,windowKey:request.windowKey,amount:0,limit:null};
      bucket.amount += request.amountMicros;
      if (!Number.isSafeInteger(bucket.amount)) throw new Error('Spend amount exceeds integer precision');
      if (request.limitMicros !== null) bucket.limit = bucket.limit === null ? request.limitMicros : Math.min(bucket.limit, request.limitMicros);
      buckets.set(key,bucket);
    }
    for (const bucket of [...buckets.values()].sort((a,b) => `${a.provider}:${a.windowKey}`.localeCompare(`${b.provider}:${b.windowKey}`))) {
      await client.query(`INSERT INTO api_cost_counters (provider,window_key,amount_micros) VALUES ($1,$2,0) ON CONFLICT (provider,window_key) DO NOTHING`, [bucket.provider,bucket.windowKey]);
      const {rows} = await client.query('SELECT amount_micros FROM api_cost_counters WHERE provider=$1 AND window_key=$2 FOR UPDATE', [bucket.provider,bucket.windowKey]);
      if (!Number.isSafeInteger(Number(rows[0].amount_micros)+bucket.amount)) throw new Error('Spend amount exceeds integer precision');
      if (bucket.limit !== null && Number(rows[0].amount_micros) + bucket.amount > bucket.limit) {
        if (isMemorySpend()) for (const request of pending) await client.query('DELETE FROM api_spend_reservations WHERE id=$1', [request.id]);
        await client.query('ROLLBACK'); return false;
      }
    }
    for (const bucket of buckets.values()) await client.query('UPDATE api_cost_counters SET amount_micros=amount_micros+$3,updated_at=NOW() WHERE provider=$1 AND window_key=$2', [bucket.provider,bucket.windowKey,bucket.amount]);
    await client.query('COMMIT'); return true;
  } catch (error) {
    if (isMemorySpend()) for (const request of pending) await client.query('DELETE FROM api_spend_reservations WHERE id=$1',[request.id]);
    await client.query('ROLLBACK'); throw error;
  } finally { client.release(); }
};

/** Null means dispatch/usage is uncertain: retain the whole hold, including after a crash. */
const settleApiSpendReservationStored = async (id: string, actualMicros: number | null, undispatchedOnly = false): Promise<number> => {
  validateActualSpend(actualMicros);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const {rows} = await client.query('SELECT * FROM api_spend_reservations WHERE id=$1 FOR UPDATE', [id]);
    const row = rows[0]; if (!row) throw new Error('Spend reservation not found');
    if (row.settled_micros === null && (!undispatchedOnly || row.dispatched_at === null)) {
      const amount = actualMicros ?? Number(row.amount_micros);
      const current = await client.query('SELECT amount_micros FROM api_cost_counters WHERE provider=$1 AND window_key=$2 FOR UPDATE',[row.provider,row.window_key]);
      const nextAmount = Number(current.rows[0]?.amount_micros ?? 0) + amount - Number(row.amount_micros);
      if (!Number.isSafeInteger(nextAmount) || nextAmount < 0) throw new Error('Invalid budget reconciliation');
      await client.query('UPDATE api_cost_counters SET amount_micros=amount_micros+$3,updated_at=NOW() WHERE provider=$1 AND window_key=$2', [row.provider,row.window_key,amount-Number(row.amount_micros)]);
      await client.query('UPDATE api_spend_reservations SET settled_micros=$2,settled_at=NOW() WHERE id=$1', [id,amount]);
    }
    const total = await client.query('SELECT amount_micros FROM api_cost_counters WHERE provider=$1 AND window_key=$2', [row.provider,row.window_key]);
    await client.query('COMMIT'); return Number(total.rows[0]?.amount_micros ?? 0);
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
};

// pg-mem has no row locks; serialize its transactions to preserve admission semantics in tests.
const isMemorySpend = () => getEnvFlag('USE_IN_MEMORY_DB') || getEnvValue('DB_PROVIDER') === 'memory' || Boolean(getEnvValue('DATABASE_URL')?.startsWith('pg-mem://'));
let memorySpendTail: Promise<unknown> = Promise.resolve();
const serializeMemorySpend = <T>(work: () => Promise<T>): Promise<T> => {
  if (!isMemorySpend()) return work();
  const next = memorySpendTail.then(work,work); memorySpendTail = next.catch(() => undefined); return next;
};
export const reserveApiSpendBatch = (requests: import('./types').ApiSpendReservation[]) => serializeMemorySpend(() => reserveApiSpendBatchStored(requests));
export const settleApiSpendReservation = (id:string,actualMicros:number|null,undispatchedOnly = false) => serializeMemorySpend(() => settleApiSpendReservationStored(id,actualMicros,undispatchedOnly));

export const claimApiSpendReservation = (id:string): Promise<boolean> => serializeMemorySpend(async () => {
  const result = await getPool().query('UPDATE api_spend_reservations SET dispatched_at=NOW() WHERE id=$1 AND dispatched_at IS NULL AND settled_micros IS NULL RETURNING id',[id]);
  return result.rows.length === 1;
});

export const listLegacyBlogMapArtifacts = async (afterPath='',limit=100): Promise<import('./types').LegacyBlogMapArtifact[]> => {
  const result = await getPool().query('SELECT trip_id,day_date,points_hash,gcs_path FROM blog_day_map_artifacts WHERE gcs_path > $1 ORDER BY gcs_path LIMIT $2',[afterPath,Math.min(100,Math.max(1,limit))]);
  return result.rows.map(row => ({tripId:row.trip_id,dayDate:row.day_date instanceof Date ? row.day_date.toISOString().slice(0,10) : String(row.day_date).slice(0,10),pointsHash:row.points_hash,path:row.gcs_path}));
};
export const deleteLegacyBlogMapArtifact = async (row:import('./types').LegacyBlogMapArtifact): Promise<boolean> => {
  const result = await getPool().query('DELETE FROM blog_day_map_artifacts WHERE trip_id=$1 AND day_date=$2 AND points_hash=$3 AND gcs_path=$4 RETURNING trip_id',[row.tripId,row.dayDate,row.pointsHash,row.path]);
  return result.rows.length === 1;
};

// --- Activity photo overrides ----------------------------------------------------------------
// A traveler's own photo for an activity, or the choice to show none, in place of the picture
// found by name. Callers check trip membership first; these read and write the rows only.
export type ActivityPhotoOverride = { activityId: string; tripId: string; objectKey: string | null; contentType: string | null; hidden: boolean };

export const getActivityPhotoOverrides = async (activityIds: string[]): Promise<Record<string, ActivityPhotoOverride>> => {
  const ids = Array.from(new Set(activityIds.map(String).filter(Boolean)));
  if (!ids.length) return {};
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
  const { rows } = await getPool().query(
    `SELECT activity_id::text AS "activityId", trip_id::text AS "tripId", object_key AS "objectKey", content_type AS "contentType", hidden
     FROM activity_photo_overrides WHERE activity_id::text IN (${placeholders})`,
    ids
  );
  return Object.fromEntries(rows.map((row: any) => [String(row.activityId), {
    activityId: String(row.activityId), tripId: String(row.tripId), objectKey: row.objectKey ?? null, contentType: row.contentType ?? null, hidden: Boolean(row.hidden),
  }]));
};

export const setActivityPhotoOverride = async (override: ActivityPhotoOverride & { updatedBy: string }): Promise<void> => {
  const p = getPool();
  const updated = await p.query(
    `UPDATE activity_photo_overrides SET object_key = $2, content_type = $3, hidden = $4, updated_by = $5, updated_at = NOW() WHERE activity_id = $1`,
    [override.activityId, override.objectKey, override.contentType, override.hidden, override.updatedBy]
  );
  if (updated.rowCount) return;
  await p.query(
    `INSERT INTO activity_photo_overrides (activity_id, trip_id, object_key, content_type, hidden, updated_by) VALUES ($1, $2, $3, $4, $5, $6)`,
    [override.activityId, override.tripId, override.objectKey, override.contentType, override.hidden, override.updatedBy]
  );
};

export const clearActivityPhotoOverride = async (activityId: string): Promise<void> => {
  await getPool().query(`DELETE FROM activity_photo_overrides WHERE activity_id = $1`, [activityId]);
};

// --- Marketing email signups ---------------------------------------------------------------------
// Homepage signups for trip-planning tips and launch news. Emails are stored lowercased.
export type MarketingSignup = { email: string; source: string; consentText: string; unsubscribeToken: string; createdAt: string; unsubscribedAt: string | null };

const signupIso = (value: unknown): string | null => (value ? new Date(value as any).toISOString() : null);

/** Adds an email, or re-subscribes one that had unsubscribed. Returns whether the address is new. */
export const addMarketingSignup = async (input: { email: string; source: string; consentText: string }): Promise<{ created: boolean }> => {
  const p = getPool();
  const email = input.email.trim().toLowerCase();
  const updated = await p.query(
    `UPDATE marketing_signups SET unsubscribed_at = NULL, consent_text = $2, updated_at = NOW() WHERE email = $1`,
    [email, input.consentText]
  );
  if (updated.rowCount) return { created: false };
  await p.query(
    `INSERT INTO marketing_signups (email, source, consent_text, unsubscribe_token) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING`,
    [email, input.source, input.consentText, randomBytes(24).toString('base64url')]
  );
  return { created: true };
};

export const listMarketingSignups = async (): Promise<MarketingSignup[]> => {
  const { rows } = await getPool().query(
    `SELECT email, source, consent_text, unsubscribe_token, created_at, unsubscribed_at FROM marketing_signups ORDER BY created_at DESC`
  );
  return rows.map((row: any) => ({
    email: String(row.email), source: String(row.source), consentText: String(row.consent_text), unsubscribeToken: String(row.unsubscribe_token),
    createdAt: signupIso(row.created_at) ?? '', unsubscribedAt: signupIso(row.unsubscribed_at),
  }));
};

/** Removes a signup entirely, for a deletion request. Returns false when the email is not on the list. */
export const deleteMarketingSignup = async (email: string): Promise<boolean> => {
  const result = await getPool().query(`DELETE FROM marketing_signups WHERE email = $1`, [email.trim().toLowerCase()]);
  return Boolean(result.rowCount);
};

/** Marks the signup with this token unsubscribed. Returns false when no signup has the token. */
export const unsubscribeMarketingSignup = async (token: string): Promise<boolean> => {
  const result = await getPool().query(
    `UPDATE marketing_signups SET unsubscribed_at = COALESCE(unsubscribed_at, NOW()), updated_at = NOW() WHERE unsubscribe_token = $1`,
    [token]
  );
  return Boolean(result.rowCount);
};

// --- Expense receipt images ------------------------------------------------------------------
// The image bytes are in object storage; expense_receipts records where. Every read is scoped to
// the caller's trip membership, the same rule listExpenses uses.
export type ExpenseReceiptRecord = { expenseId: string; tripId: string; objectKey: string; contentType: string };

/** The trip an expense belongs to, or null when it does not exist or the user is not in that trip's group. */
export const getExpenseTripForUser = async (expenseId: string, userId: string): Promise<{ tripId: string } | null> => {
  const { rows } = await getPool().query<{ tripId: string }>(
    `SELECT e.trip_id::text AS "tripId" FROM expenses e JOIN trips t ON t.id = e.trip_id
     WHERE e.id = $1 AND t.group_id IN (SELECT group_id FROM group_members WHERE user_id = $2)`,
    [expenseId, userId]
  );
  return rows[0] ? { tripId: String(rows[0].tripId) } : null;
};

export const getExpenseReceipt = async (expenseId: string, userId: string): Promise<ExpenseReceiptRecord | null> => {
  if (!(await getExpenseTripForUser(expenseId, userId))) return null;
  const { rows } = await getPool().query(
    `SELECT expense_id::text AS "expenseId", trip_id::text AS "tripId", object_key AS "objectKey", content_type AS "contentType"
     FROM expense_receipts WHERE expense_id = $1`,
    [expenseId]
  );
  return rows[0] ?? null;
};

export const setExpenseReceipt = async (receipt: ExpenseReceiptRecord & { uploadedBy: string }): Promise<void> => {
  const p = getPool();
  const updated = await p.query(
    `UPDATE expense_receipts SET object_key = $2, content_type = $3, uploaded_by = $4, created_at = NOW() WHERE expense_id = $1`,
    [receipt.expenseId, receipt.objectKey, receipt.contentType, receipt.uploadedBy]
  );
  if (updated.rowCount) return;
  await p.query(
    `INSERT INTO expense_receipts (expense_id, trip_id, object_key, content_type, uploaded_by) VALUES ($1, $2, $3, $4, $5)`,
    [receipt.expenseId, receipt.tripId, receipt.objectKey, receipt.contentType, receipt.uploadedBy]
  );
};

export const deleteExpenseReceipt = async (expenseId: string): Promise<void> => {
  await getPool().query(`DELETE FROM expense_receipts WHERE expense_id = $1`, [expenseId]);
};

/** Ids of the trip's expenses that have a receipt image, for the list indicator. */
export const listExpenseIdsWithReceipt = async (userId: string, tripId: string): Promise<string[]> => {
  const { rows } = await getPool().query<{ expenseId: string }>(
    `SELECT r.expense_id::text AS "expenseId" FROM expense_receipts r JOIN trips t ON t.id = r.trip_id
     WHERE r.trip_id = $1 AND t.group_id IN (SELECT group_id FROM group_members WHERE user_id = $2)`,
    [tripId, userId]
  );
  return rows.map((row) => String(row.expenseId));
};

// --- Itinerary templates ---------------------------------------------------------------------
// The catalogue row for a seeded template: which destinations it is offered for. The itinerary
// itself stays in the seed file (see services/tripTemplateService.ts). `enabled` is the switch an
// admin can flip; seeding never re-enables a template that was switched off.
export type TripTemplateRecord = {
  id: string;
  title: string;
  summary: string;
  days: number;
  route: string;
  imageQuery: string;
  countries: string[];
  cities: string[];
  highlights: string[];
  contentHash: string;
  enabled: boolean;
  sortOrder: number;
};

const TRIP_TEMPLATE_SELECT = `SELECT id, title, summary, days, route, image_query AS "imageQuery",
  COALESCE(countries, '[]'::jsonb) AS countries, COALESCE(cities, '[]'::jsonb) AS cities,
  COALESCE(highlights, '[]'::jsonb) AS highlights, content_hash AS "contentHash", enabled, sort_order AS "sortOrder"
  FROM trip_templates`;

export type GetYourGuideTourRecord = {
  id: string;
  url: string;
  title: string;
  rating: number;
  reviewCount: number;
  city: string;
  country: string;
  activities: string[];
  checkedAt: string;
};

export const upsertGetYourGuideTour = async (tour: GetYourGuideTourRecord): Promise<void> => {
  const p = getPool();
  const values = [tour.id, tour.url, tour.title, tour.rating, tour.reviewCount, tour.city, tour.country, JSON.stringify(tour.activities), tour.checkedAt];
  const updated = await p.query(
    `UPDATE getyourguide_tours SET url = $2, title = $3, rating = $4, review_count = $5, city = $6, country = $7, activities = $8::jsonb, checked_at = $9, updated_at = NOW()
     WHERE id = $1`,
    values
  );
  if (updated.rowCount) return;
  await p.query(
    `INSERT INTO getyourguide_tours (id, url, title, rating, review_count, city, country, activities, checked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    values
  );
};

export const listGetYourGuideTours = async (): Promise<GetYourGuideTourRecord[]> => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, url, title, rating, review_count as "reviewCount", city, country, activities, checked_at as "checkedAt" FROM getyourguide_tours`
  );
  return rows.map((row: any) => ({ ...row, rating: Number(row.rating), reviewCount: Number(row.reviewCount) }));
};

export const deleteGetYourGuideTour = async (id: string): Promise<void> => {
  const p = getPool();
  await p.query('DELETE FROM getyourguide_tours WHERE id = $1', [id]);
};

export const upsertTripTemplate = async (template: TripTemplateRecord): Promise<void> => {
  const p = getPool();
  // `enabled` is deliberately not updated: it belongs to the admin once the row exists.
  const updated = await p.query(
    `UPDATE trip_templates SET title = $2, summary = $3, days = $4, route = $5, image_query = $6,
       countries = $7::jsonb, cities = $8::jsonb, highlights = $9::jsonb, content_hash = $10, sort_order = $11, updated_at = NOW()
     WHERE id = $1`,
    [template.id, template.title, template.summary, template.days, template.route, template.imageQuery,
      JSON.stringify(template.countries), JSON.stringify(template.cities), JSON.stringify(template.highlights), template.contentHash, template.sortOrder]
  );
  if (updated.rowCount) return;
  await p.query(
    `INSERT INTO trip_templates (id, title, summary, days, route, image_query, countries, cities, highlights, content_hash, enabled, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11, $12)`,
    [template.id, template.title, template.summary, template.days, template.route, template.imageQuery,
      JSON.stringify(template.countries), JSON.stringify(template.cities), JSON.stringify(template.highlights), template.contentHash, template.enabled, template.sortOrder]
  );
};

export type EstimatedItemType = 'activity' | 'lodging' | 'transfer';
export type EstimatedItem = { type: EstimatedItemType; id: string };

export const addTripEstimatedItems = async (tripId: string, items: EstimatedItem[]): Promise<void> => {
  const p = getPool();
  for (const item of items) {
    // pg-mem cannot ON CONFLICT with INSERT...SELECT, and a repeat is harmless, so a duplicate key is ignored.
    try {
      await p.query('INSERT INTO trip_estimated_items (trip_id, item_type, item_id) VALUES ($1, $2, $3)', [tripId, item.type, item.id]);
    } catch {
      /* already marked */
    }
  }
};

export const listTripEstimatedItems = async (tripId: string): Promise<EstimatedItem[]> => {
  const { rows } = await getPool().query('SELECT item_type, item_id FROM trip_estimated_items WHERE trip_id = $1', [tripId]);
  return rows.map((row: any) => ({ type: row.item_type as EstimatedItemType, id: String(row.item_id) }));
};

export const removeTripEstimatedItem = async (type: EstimatedItemType, itemId: string): Promise<void> => {
  await getPool().query('DELETE FROM trip_estimated_items WHERE item_type = $1 AND item_id = $2', [type, itemId]);
};

export const clearTripEstimatedItems = async (tripId: string): Promise<void> => {
  await getPool().query('DELETE FROM trip_estimated_items WHERE trip_id = $1', [tripId]);
};

// --- Imported itinerary templates ------------------------------------------------------------
// What an admin imported from a bundle: whole templates plus the shared place/destination entries
// (descriptions and pictures). The payload is validated again when it is read back.
export type TripTemplateImportKind = 'template' | 'place' | 'destination';
export type TripTemplateImportRecord = {
  kind: TripTemplateImportKind;
  key: string;
  payload: unknown;
  contentHash: string;
  importedBy: string | null;
  updatedAt: string;
};

export const listTripTemplateImports = async (): Promise<TripTemplateImportRecord[]> => {
  const { rows } = await getPool().query('SELECT kind, item_key, payload, content_hash, imported_by, updated_at FROM trip_template_imports ORDER BY kind, item_key');
  return rows.map((row: any) => ({
    kind: row.kind as TripTemplateImportKind,
    key: String(row.item_key),
    payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
    contentHash: String(row.content_hash ?? ''),
    importedBy: row.imported_by ? String(row.imported_by) : null,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at ?? ''),
  }));
};

export const upsertTripTemplateImport = async (record: Omit<TripTemplateImportRecord, 'updatedAt'>): Promise<void> => {
  const p = getPool();
  const updated = await p.query(
    'UPDATE trip_template_imports SET payload = $3::jsonb, content_hash = $4, imported_by = $5, updated_at = NOW() WHERE kind = $1 AND item_key = $2',
    [record.kind, record.key, JSON.stringify(record.payload), record.contentHash, record.importedBy]
  );
  if (updated.rowCount) return;
  await p.query(
    'INSERT INTO trip_template_imports (kind, item_key, payload, content_hash, imported_by) VALUES ($1, $2, $3::jsonb, $4, $5)',
    [record.kind, record.key, JSON.stringify(record.payload), record.contentHash, record.importedBy]
  );
};

export const deleteTripTemplateImport = async (kind: TripTemplateImportKind, key: string): Promise<boolean> => {
  const result = await getPool().query('DELETE FROM trip_template_imports WHERE kind = $1 AND item_key = $2', [kind, key]);
  return Boolean(result.rowCount);
};

export const dismissActivitySuggestion = async (tripId: string, userId: string, key: string): Promise<void> => {
  // pg-mem cannot ON CONFLICT with INSERT...SELECT, and a repeat is harmless, so a duplicate key is ignored.
  try {
    await getPool().query('INSERT INTO trip_dismissed_suggestions (trip_id, user_id, suggestion_key) VALUES ($1, $2, $3)', [tripId, userId, key]);
  } catch {
    /* already dismissed */
  }
};

export const listDismissedActivitySuggestions = async (tripId: string, userId: string): Promise<string[]> => {
  const { rows } = await getPool().query('SELECT suggestion_key FROM trip_dismissed_suggestions WHERE trip_id = $1 AND user_id = $2', [tripId, userId]);
  return rows.map((row: any) => String(row.suggestion_key));
};

export const restoreDismissedActivitySuggestions = async (tripId: string, userId: string): Promise<void> => {
  await getPool().query('DELETE FROM trip_dismissed_suggestions WHERE trip_id = $1 AND user_id = $2', [tripId, userId]);
};

export const listTripTemplates = async (options: { enabledOnly?: boolean } = {}): Promise<TripTemplateRecord[]> => {
  const { rows } = await getPool().query(`${TRIP_TEMPLATE_SELECT}${options.enabledOnly ? ' WHERE enabled = TRUE' : ''} ORDER BY sort_order, id`);
  return rows.map((row: any) => ({ ...row, days: Number(row.days), sortOrder: Number(row.sortOrder) }));
};

export { getTripMoneyMetadata, saveTripMoneyMetadata, getLastExpenseCurrency, setLastExpenseCurrency } from './services/moneyMetadataPostgres';

// Itinerary drafts (agents/store): one store object per adapter, shared business logic in agents/core.
export { postgresDraftStore as itineraryDraftStore } from './agents/store/postgresDraftStore';
export { postgresAgentAuthStore as agentAuthStore } from './agents/store/postgresAgentAuthStore';

// Daily reviews use fenced leases so overlapping Cloud Scheduler requests cannot both run.
export const getTripReviewSchedule = async (id: string): Promise<import('./types').TripReviewSchedule | null> =>
  (await queryBlog('SELECT data FROM trip_review_schedules WHERE id=$1', [id])).rows[0]?.data ?? null;
export const saveTripReviewSchedule = async (schedule: import('./types').TripReviewSchedule): Promise<void> => {
  await queryBlog('INSERT INTO trip_review_schedules(id,trip_id,user_id,enabled,due_at,data) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET enabled=$4,due_at=$5,data=$6,lease_token=NULL,lease_until=0', [schedule.id,schedule.tripId,schedule.userId,schedule.enabled,schedule.nextRunAt,JSON.stringify(schedule)]);
};
export const dueTripReviewSchedules = async (now: number): Promise<import('./types').TripReviewSchedule[]> =>
  (await queryBlog('SELECT data FROM trip_review_schedules WHERE enabled=true AND due_at <= $1 AND lease_until <= $1 ORDER BY due_at LIMIT 10', [now])).rows.map(row => row.data);
export const claimTripReviewSchedule = async (id: string, now: number, token: string): Promise<boolean> =>
  (await queryBlog('UPDATE trip_review_schedules SET lease_token=$3,lease_until=$2+600000 WHERE id=$1 AND enabled=true AND due_at <= $2 AND lease_until <= $2 RETURNING id', [id,now,token])).rows.length > 0;
export const finishTripReviewSchedule = async (schedule: import('./types').TripReviewSchedule, token: string): Promise<boolean> =>
  (await queryBlog('UPDATE trip_review_schedules SET enabled=$3,due_at=$4,data=$5,lease_token=NULL,lease_until=0 WHERE id=$1 AND lease_token=$2 RETURNING id', [schedule.id,token,schedule.enabled,schedule.nextRunAt,JSON.stringify(schedule)])).rows.length > 0;

export const listTripReviewSchedulesForUser = async (userId: string): Promise<import('./types').TripReviewSchedule[]> =>
  (await queryBlog('SELECT data FROM trip_review_schedules WHERE user_id=$1', [userId])).rows.map(row => row.data);

export { migrateBlogSummaries } from './blog/legacySummaryPostgres';
