import {
  INGESTION_RETENTION_DEAD_LETTER_DAYS,
  RETENTION_TICK_INTERVAL_MS_DEFAULT,
} from '../ingestion/config';
import {
  deletePayloadsForDeadLetteredJobsOlderThan,
  tombstoneNormalizedTextForTerminalJobsOlderThan,
} from '../ingestion/shared/repository';
import { writeAuditLog } from '../db';
import { logError, logInfo } from '../logger';
import { getEnvFlag, getEnvValue } from '../env';
import { runPrivacyRetention, type PrivacyRetentionResult } from './privacyRetentionService';

export interface RetentionTickResult {
  /** Raw ISO cutoff used for this tick — any terminal row stamped before this is eligible for cleanup. */
  cutoffIso: string;
  /** Number of `import_job_payloads` rows removed for DEAD_LETTERED jobs past the retention window. */
  deadLetterPayloadsDeleted: number;
  /** Number of `ingested_documents` rows whose normalized_text/html was tombstoned. */
  normalizedTextTombstoned: number;
  /** Analytics/privacy retention schedule (privacyRetentionService); absent when it could not run. */
  privacy?: PrivacyRetentionResult;
  /** Steps that threw. The others still ran. */
  failedSteps: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Run one retention tick. Deletes raw `import_job_payloads` rows for
 * `import_jobs` that reached terminal `DEAD_LETTERED` state more than
 * `INGESTION_RETENTION_DEAD_LETTER_DAYS` ago. Structured as a list of
 * independent steps so future retention rules (e.g. export-log TTL,
 * orphaned ingested_documents) can be appended without reshaping this
 * function's contract.
 *
 * Errors in one step do not abort the tick — they are logged and the
 * result still reports what succeeded.
 */
export const runRetentionTick = async (opts: { now?: Date; retentionDays?: number } = {}): Promise<RetentionTickResult> => {
  const now = opts.now ?? new Date();
  const days = Math.max(1, Math.floor(opts.retentionDays ?? INGESTION_RETENTION_DEAD_LETTER_DAYS));
  const cutoffIso = new Date(now.getTime() - days * DAY_MS).toISOString();

  const failedSteps: string[] = [];
  let deadLetterPayloadsDeleted = 0;
  try {
    deadLetterPayloadsDeleted = await deletePayloadsForDeadLetteredJobsOlderThan(cutoffIso);
    if (deadLetterPayloadsDeleted > 0) {
      logInfo(`[retention] removed ${deadLetterPayloadsDeleted} dead-lettered import_job_payloads older than ${cutoffIso}`);
    }
  } catch (err) {
    failedSteps.push('dead_letter_payloads');
    logError('[retention] dead-letter payload sweep failed', err);
  }

  let normalizedTextTombstoned = 0;
  try {
    normalizedTextTombstoned = await tombstoneNormalizedTextForTerminalJobsOlderThan(cutoffIso);
    if (normalizedTextTombstoned > 0) {
      logInfo(`[retention] tombstoned ${normalizedTextTombstoned} ingested_documents.normalized_text older than ${cutoffIso}`);
    }
  } catch (err) {
    failedSteps.push('normalized_text');
    logError('[retention] normalized-text tombstone sweep failed', err);
  }

  let privacy: PrivacyRetentionResult | undefined;
  try {
    privacy = await runPrivacyRetention(now);
    if ('errors' in privacy) failedSteps.push(...privacy.errors);
  } catch (err) {
    failedSteps.push('privacy');
    logError('[retention] privacy retention failed', err);
  }

  // OAuth records of outside assistants (codes, tokens, sessions, interactions) are useless once
  // expired; oidc-provider already ignores them, this keeps the table small.
  let oauthRecordsPruned = 0;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { agentAuthStore } = require('../db') as typeof import('../db');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { EXPIRING_OAUTH_MODELS } = require('../agents/store/agentAuthStoreTypes') as typeof import('../agents/store/agentAuthStoreTypes');
    oauthRecordsPruned = await agentAuthStore().pruneExpiredOAuthRecords(EXPIRING_OAUTH_MODELS, now.toISOString(), 5000);
    // Share requests hold third parties' email addresses: keep them 30 days, whatever their outcome.
    await agentAuthStore().pruneShareRequests(new Date(now.getTime() - 30 * 86_400_000).toISOString(), 1000);
    // A2A tasks carry trip context and feedback an outside agent asked for: each expires 30 days after it last changed.
    await agentAuthStore().pruneA2aTasks(now.toISOString(), 1000);
    const { prunePhotoSuggestions } = await import('./agentPhotoService');
    // Bounded per run; later runs continue any backlog.
    for (let batch = 0; batch < 10 && (await prunePhotoSuggestions(now, 500)) === 500; batch += 1);
  } catch (err) {
    failedSteps.push('assistant_records');
    logError('[retention] oauth record sweep failed', err);
  }

  try {
    const { pruneAiDrafts } = await import('./blogAiDraftService');
    await pruneAiDrafts(now.getTime());
  } catch (err) {
    failedSteps.push('blog_ai_drafts');
    logError('[retention] AI Draft clean-up failed', err);
  }

  let revokedAgentGrantsPruned = 0;
  let unusedOAuthClientsPruned = 0;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { agentAuthStore } = require('../db') as typeof import('../db');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { REVOKED_AGENT_GRANT_RETENTION_DAYS, UNUSED_OAUTH_CLIENT_RETENTION_DAYS } = require('../agents/store/agentAuthStoreTypes') as typeof import('../agents/store/agentAuthStoreTypes');
    const before = new Date(now.getTime() - REVOKED_AGENT_GRANT_RETENTION_DAYS * DAY_MS).toISOString();
    // Bound work per tick; subsequent ticks continue any backlog.
    for (let batch = 0; batch < 25; batch += 1) {
      const removed = await agentAuthStore().pruneRevokedAgentGrants(before, 200);
      revokedAgentGrantsPruned += removed;
      if (removed < 200) break;
    }
    const clientBefore = new Date(now.getTime() - UNUSED_OAUTH_CLIENT_RETENTION_DAYS * DAY_MS).toISOString();
    for (let batch = 0; batch < 10; batch += 1) {
      const removed = await agentAuthStore().pruneUnusedOAuthClients(clientBefore, 200);
      unusedOAuthClientsPruned += removed;
      if (removed < 200) break;
    }
  } catch (err) {
    failedSteps.push('assistant_grants');
    logError('[retention] revoked assistant grant / unused client sweep failed', err);
  }

  // Persist an audit entry for every tick so admins can see the scheduler
  // running (including no-op ticks — they confirm the sweep is alive and
  // cut off at the expected window).
  try {
    await writeAuditLog({
      actorUserId: null,
      targetUserId: null,
      action: 'RETENTION_TICK_RUN',
      beforeState: null,
      afterState: {
        cutoffIso,
        retentionDays: days,
        deadLetterPayloadsDeleted,
        normalizedTextTombstoned,
        oauthRecordsPruned,
        revokedAgentGrantsPruned,
        unusedOAuthClientsPruned,
        privacy: privacy ?? null,
        failedSteps,
      },
      reason: null,
    });
  } catch (err) {
    logError('[retention] audit log write failed', err);
  }

  return { cutoffIso, deadLetterPayloadsDeleted, normalizedTextTombstoned, privacy, failedSteps };
};

let schedulerHandle: ReturnType<typeof setInterval> | null = null;

/**
 * Start the in-process retention scheduler unless disabled via env. It only helps a server that stays up for a whole
 * interval. Cloud Run instances come and go, so there Cloud Scheduler calls POST /api/internal/ingestion/retention/run. Fires on
 * a fixed interval (default 24h) and calls `runRetentionTick`. Idempotent;
 * returns `true` if the scheduler started during this call, `false` if it
 * was already running or was skipped by env configuration.
 */
export const startRetentionScheduler = (): boolean => {
  if (schedulerHandle) return false;
  if (!getEnvFlag('INGESTION_RETENTION_ENABLED', { defaultValue: true })) {
    logInfo('[retention] scheduler disabled by INGESTION_RETENTION_ENABLED=false');
    return false;
  }
  if (process.env.NODE_ENV === 'test') {
    return false;
  }
  const intervalMsRaw = getEnvValue('INGESTION_RETENTION_TICK_MS');
  const intervalMs = intervalMsRaw && Number.isFinite(Number(intervalMsRaw))
    ? Math.max(60_000, Number(intervalMsRaw))
    : RETENTION_TICK_INTERVAL_MS_DEFAULT;
  logInfo(`[retention] starting scheduler (tick=${intervalMs}ms, days=${INGESTION_RETENTION_DEAD_LETTER_DAYS})`);
  schedulerHandle = setInterval(() => {
    runRetentionTick().catch((err) => logError('[retention] tick error', err));
  }, intervalMs);
  schedulerHandle.unref();
  return true;
};

export const stopRetentionScheduler = (): void => {
  if (schedulerHandle) {
    clearInterval(schedulerHandle);
    schedulerHandle = null;
  }
};
