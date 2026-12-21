import { readGmailConfirmation, resolveMailAlias } from '../ingestion/shared/mailAdmission';
import { ownerVerifiedAddress, receiverAuthenticationEnabled, receiverPolicyCurrent } from '../ingestion/shared/receiverAuthentication';
import { getFeatureFlag } from '../db';
import { AUTO_ASSIGN_FLAG, automaticAddingEnabledFor } from '../ingestion/assignment/autoAssign';
import { buildMatchingContext, forwardingTrust } from '../ingestion/assignment/matchingContext';
import { listReviewSuggestions, confirmReviewSuggestions } from '../ingestion/assignment/reviewSuggestions';
import { z } from 'zod';
import { reserveHttpRateLimitOrThrow, HttpRateLimitExceededError } from '../services/httpRateLimitService';
import { Router, type Request, type Response, type RequestHandler } from 'express';
import bodyParser from 'body-parser';
import multer from 'multer';
import { authenticate, type TokenPayload } from '../auth';
import { listTrips, writeAuditLog } from '../db';
import { resolveAndValidateRedirectUri } from '../redirects';
import { isFeatureEnabled } from '../services/entitlementService';
import { INGESTION_DEFAULT_FORWARDING_PROVIDER, INGESTION_FEATURE_FLAGS, INGESTION_FORWARDING_SETTINGS_COPY, INGESTION_TIER_RULES, INGESTION_USAGE_KEYS } from '../ingestion/config';
import { assignReviewItemToTrip, bulkAssignReviewItemsToTrip, bulkDeleteReviewItems, deleteReviewItem, getReviewItem, updateReviewItemEdits } from '../ingestion/assignment';
import { manualUploadMiddleware, buildManualUploadPayloads, buildGmailConsentUrl, buildGmailDryRunEntries, buildGmailIngestionPayloads, exchangeGmailCodeForTokens, fetchGmailProfile, GMAIL_READONLY_SCOPE_URL, refreshGmailAccessToken } from '../ingestion/intake';
import { enqueueIngestionPipelineJob } from '../ingestion/orchestrator';
import {
  listReviewQueueItems,
  listImportJobsForUser,
  getReviewQueueSignedUrl,
  getProviderConnection,
  disconnectProviderConnections,
  deleteUserIngestionDataForProvider,
  upsertProviderConnection,
  updateProviderConnectionStatus,
  getIngestedDocumentById,
  getAssignmentSummaries,
  getAutoAssignPreference,
  listRecentAutoAssignments,
  setAutoAssignPreference,
  undoParsedItemAssignment,
  createDataDeletionJob,
  markDataDeletionJobRunning,
  markDataDeletionJobSucceeded,
  markDataDeletionJobFailed,
  listDataDeletionJobsForUser,
} from '../ingestion/shared/repository';
import { assertAndConsumeMonthlyQuota, getTierIngestionRules, rulesForAccess } from '../ingestion/shared/quota';
import { canUseAnyImportSource, canUseParsingOption, getParsingAccess, isPremiumEnabled, type PremiumParsingOption } from '../services/premiumOptionsService';
import { IngestionError } from '../ingestion/shared/userFailures';
import { decodeGmailOAuthState } from '../ingestion/gmail/oauth';
import { getBackendUrl, getEnvValue } from '../env';
import { getMailAlias, listMailReceipts, updateMailReceipt, releaseHeldMail } from '../ingestion/shared/mailAdmission';
import { SenderVerificationError, listSenders, startSenderVerification, confirmSenderVerification, removeSender } from '../ingestion/shared/verifiedSenders';
import { sendShareEmailBestEffort } from '../mailer';
import { logError, logInfo } from '../logger';
import { readDto } from '../utils/dtoParse';
import {
  assignReviewItemDto,
  bulkAssignReviewItemsDto,
  bulkDeleteReviewItemsDto,
  updateReviewItemDto,
} from './ingestionDtos';

const router = Router();
router.use(bodyParser.json({ limit: '2mb' }));
router.use(authenticate);

const mailSettingsHandler = (handler: (req: Request, res: Response) => Promise<void>): RequestHandler => (req, res) => {
  void handler(req, res).catch(() => {
    logError('[ingestion][mailgun] settings unavailable');
    if (!res.headersSent) res.status(503).json({ error: 'Import settings are temporarily unavailable. Please try again.' });
  });
};

type TierRules = (typeof INGESTION_TIER_RULES)[keyof typeof INGESTION_TIER_RULES];

// Premium parsing is switched on and off, and kept behind Premium or opened to everyone, per option in Admin > Billing
// (premiumOptionsService). Routes shared by every import source (the review queue) pass no option: any open source will do.
const requireTierAccess = async (userId: string, res: any, option?: PremiumParsingOption): Promise<{ tierKey: string; rules: TierRules } | null> => {
  const { tierKey, rules } = await getTierIngestionRules(userId);
  const allowed = option ? await canUseParsingOption(userId, option) : await canUseAnyImportSource(userId);
  if (!allowed) {
    const premiumOn = await isPremiumEnabled();
    res.status(403).json({ error: premiumOn ? 'This feature is available for Premium and Pro users only.' : 'This feature is currently unavailable.' });
    return null;
  }
  return { tierKey: String(tierKey), rules: rulesForAccess(String(tierKey), rules) };
};

const ensureGmailFeatureAndTier = async (userId: string, res: any): Promise<{ tierKey: string; rules: TierRules } | null> => {
  const tierAccess = await requireTierAccess(userId, res, 'gmailImport');
  if (!tierAccess) return null;
  if (!(await isFeatureEnabled(INGESTION_FEATURE_FLAGS.gmailImport))) {
    res.status(403).json({ error: 'Gmail import is currently disabled.' });
    return null;
  }
  return tierAccess;
};

const getActiveGmailConnection = async (userId: string) => {
  const connection = await getProviderConnection(userId, 'gmail');
  if (!connection) {
    throw new IngestionError('gmail_permission_missing', 400);
  }
  if (connection.status === 'AUTH_EXPIRED') {
    throw new IngestionError('provider_auth_expired', 400);
  }

  const expiresAt = connection.tokenExpiry ? new Date(connection.tokenExpiry).getTime() : null;
  const expired = expiresAt !== null && expiresAt <= Date.now() + 60_000;
  if (!expired && connection.accessToken) {
    return connection;
  }
  if (!connection.refreshToken) {
    throw new IngestionError('provider_auth_expired', 400);
  }

  try {
    const refreshed = await refreshGmailAccessToken({ refreshToken: connection.refreshToken });
    const profile = await fetchGmailProfile(refreshed.accessToken);
    await upsertProviderConnection({
      userId,
      provider: 'gmail',
      accessToken: refreshed.accessToken,
      refreshToken: connection.refreshToken,
      tokenExpiry: refreshed.tokenExpiry,
      scopes: refreshed.scope.length ? refreshed.scope : connection.scopes,
      metadata: {
        ...connection.metadata,
        emailAddress: profile.emailAddress,
        messagesTotal: profile.messagesTotal ?? null,
        threadsTotal: profile.threadsTotal ?? null,
        refreshedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    await updateProviderConnectionStatus({
      userId,
      provider: 'gmail',
      status: 'AUTH_EXPIRED',
      metadata: {
        ...connection.metadata,
        authExpiredAt: new Date().toISOString(),
        lastAuthError: 'refresh_failed',
      },
    });
    logError('[ingestion] gmail provider connection expired', { userId });
    throw new IngestionError('provider_auth_expired', 400);
  }
  const updated = await getProviderConnection(userId, 'gmail');
  if (!updated?.accessToken) {
    throw new IngestionError('provider_auth_expired', 400);
  }
  return updated;
};

router.get('/config', mailSettingsHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const userId = (req as any).user.userId as string;
  const { tierKey, rules } = await getTierIngestionRules(userId);
  const gmailConnection = await getProviderConnection(userId, 'gmail');
  const [manualFlag, mailboxFlag, gmailFlag, autoAssignFlag, access] = await Promise.all([
    getFeatureFlag(INGESTION_FEATURE_FLAGS.manualUpload).then(flag => flag?.enabled ?? true),
    getFeatureFlag(INGESTION_FEATURE_FLAGS.forwardedMailbox).then(flag => flag?.enabled ?? true),
    getFeatureFlag(INGESTION_FEATURE_FLAGS.gmailImport).then(flag => flag?.enabled ?? true),
    isFeatureEnabled(AUTO_ASSIGN_FLAG, userId),
    getParsingAccess(userId, (req as any).user.role),
  ]);
  res.json({
    tierKey,
    features: {
      autoAssign: autoAssignFlag && access.autoAssign,
      manualUpload: manualFlag && access.fileUpload,
      forwardedMailbox: mailboxFlag && access.emailForwarding,
      gmailImport: gmailFlag && access.gmailImport,
    },
    quotas: rulesForAccess(String(tierKey), rules),
    forwarding: {
      provider: INGESTION_DEFAULT_FORWARDING_PROVIDER,
      currentAddress: mailboxFlag && access.emailForwarding ? await getMailAlias(userId) : '',
      instructions: INGESTION_FORWARDING_SETTINGS_COPY,
      adminManagedNote: 'Keep your address private. Creating a new address stops mail to the old one immediately.',
      receipts: (await listMailReceipts(userId)).filter(r => r.expiresAt > Date.now() && r.state !== 'CONFIRMATION').map(r => ({ id: r.id, state: r.state, expiresAt: r.expiresAt, holdReason: r.holdReason })),
    },
    gmail: {
      scope: GMAIL_READONLY_SCOPE_URL,
      inboxOnly: true,
      dryRunSupported: true,
      connection: gmailConnection
        ? {
            connected: true,
            status: gmailConnection.status,
            emailAddress: String(gmailConnection.metadata.emailAddress ?? ''),
            tokenExpiry: gmailConnection.tokenExpiry ?? null,
            scopes: gmailConnection.scopes,
          }
        : {
            connected: false,
            status: 'DISCONNECTED',
            emailAddress: null,
            tokenExpiry: null,
            scopes: [],
          },
    },
  });
}));

router.get('/review-items', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res))) return;
  const items = await listReviewQueueItems(userId);
  const source = String(req.query.source ?? 'ALL');
  const type = String(req.query.type ?? 'ALL');
  const status = String(req.query.status ?? 'ALL');
  const search = String(req.query.search ?? '').trim().toLowerCase();
  const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom : null;
  const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo : null;
  const minConfidence = typeof req.query.minConfidence === 'string' ? Number(req.query.minConfidence) : null;
  const maxConfidence = typeof req.query.maxConfidence === 'string' ? Number(req.query.maxConfidence) : null;
  const filtered = items.filter((item) => {
    if (source !== 'ALL' && item.sourceType !== source) return false;
    if (type !== 'ALL' && item.itemType !== type) return false;
    if (status !== 'ALL' && item.status !== status) return false;
    if (dateFrom && item.startDateTimeUtc && item.startDateTimeUtc < dateFrom) return false;
    if (dateTo && item.startDateTimeUtc && item.startDateTimeUtc > dateTo) return false;
    if (minConfidence !== null && Number.isFinite(minConfidence) && item.confidenceScore < minConfidence) return false;
    if (maxConfidence !== null && Number.isFinite(maxConfidence) && item.confidenceScore > maxConfidence) return false;
    if (!search) return true;
    const haystack = JSON.stringify({
      provider: item.providerVendor,
      confirmation: item.confirmationNumber,
      fields: item.extractedFields,
    }).toLowerCase();
    return haystack.includes(search);
  });
  res.json({ items: filtered });
});

// What the person has chosen about automatic adding, and what is actually in effect for them.
router.get('/settings', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'autoAssign'))) return;
  const [available, choice] = await Promise.all([isFeatureEnabled(AUTO_ASSIGN_FLAG, userId), getAutoAssignPreference(userId)]);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ autoAssign: { available, choice, enabled: available && (choice ?? true) } });
});

router.put('/settings', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'autoAssign'))) return;
  const value = req.body?.autoAssign;
  if (value !== true && value !== false && value !== null) {
    res.status(400).json({ error: 'Choose on, off, or the default.', code: 'INVALID_SETTING' });
    return;
  }
  await setAutoAssignPreference(userId, value);
  res.json({ autoAssign: { available: await isFeatureEnabled(AUTO_ASSIGN_FLAG, userId), choice: value, enabled: await automaticAddingEnabledFor(userId) } });
});

// Bookings that were added to a trip automatically and can still be taken back.
router.get('/auto-added', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'autoAssign'))) return;
  const recent = await listRecentAutoAssignments(userId);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ items: recent });
});

router.post('/review-items/:id/undo', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'autoAssign'))) return;
  try {
    await reserveHttpRateLimitOrThrow({ name: 'ingestion_undo', identity: userId, limit: 30, windowMs: 60_000 });
  } catch (error) {
    if (error instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
      res.status(429).json({ error: error.message });
      return;
    }
    throw error;
  }
  const outcome = await undoParsedItemAssignment(userId, req.params.id);
  if (outcome.ok) {
    res.json({ undone: true, itemId: outcome.parsedItemId, tripId: outcome.tripId });
    return;
  }
  // 409 = refused to protect someone's work; 404/403 = nothing to undo or not theirs.
  const status = outcome.reason === 'not_found' ? 404 : outcome.reason === 'forbidden' ? 403 : 409;
  res.status(status).json({ error: outcome.message, code: `UNDO_${outcome.reason.toUpperCase()}` });
});

router.get('/jobs', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res))) return;
  const jobs = await listImportJobsForUser(userId);
  res.json({ jobs });
});

const translateUploadError = (error: unknown): IngestionError | null => {
  if (error instanceof IngestionError) return error;
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return new IngestionError('file_too_large', 400);
    }
    return new IngestionError('unsupported_file_type', 400, undefined, 'Unable to read uploaded files.');
  }
  return null;
};

const describeUploadRequest = (req: any): Record<string, unknown> => {
  const files = Array.isArray(req.files) ? req.files as Express.Multer.File[] : [];
  return {
    userId: req.user?.userId ?? null,
    fileCount: files.length,
    files: files.map((file) => ({
      filename: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
    })),
    contentType: req.get?.('content-type') ?? null,
  };
};

router.get('/review-suggestions', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!await requireTierAccess(userId, res)) return;
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await reserveHttpRateLimitOrThrow({ name: 'import_suggestion_preview', identity: userId, limit: 20, windowMs: 60_000 });
    res.json(await listReviewSuggestions(userId, typeof req.query.after === 'string' ? req.query.after : undefined));
  } catch (error) { res.status(error instanceof HttpRateLimitExceededError ? 429 : 503).json({ error: 'Matching bookings could not load. Try again.' }); }
});
router.post('/review-suggestions/confirm', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!await requireTierAccess(userId, res)) return;
  const body = z.object({ suggestions: z.array(z.object({ itemId: z.string().uuid(), tripId: z.string().uuid(), reviewVersion: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1).max(20) }).strict().safeParse(req.body);
  if (!body.success || new Set(body.data.suggestions.map(row => row.itemId)).size !== body.data.suggestions.length) { res.status(400).json({ error: 'Review up to 20 different bookings before confirming.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await reserveHttpRateLimitOrThrow({ name: 'import_suggestion_confirm', identity: userId, limit: 10, windowMs: 60_000 });
    const result = await confirmReviewSuggestions(userId, body.data.suggestions);
    res.status(result.failed.length ? 207 : 200).json(result);
  } catch (error) { res.status(error instanceof HttpRateLimitExceededError ? 429 : 503).json({ error: 'The result could not be confirmed. Refresh Imports before retrying.' }); }
});
router.get('/review-items/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res))) return;
  const item = await getReviewItem(userId, req.params.id);
  if (!item) {
    res.status(404).json({ error: 'Review item not found.' });
    return;
  }
  const signed = await getReviewQueueSignedUrl(item.rawDocId);
  const rawDocument = await getIngestedDocumentById(item.rawDocId);
  const [automaticAddingOn, assignments] = await Promise.all([automaticAddingEnabledFor(userId), getAssignmentSummaries(userId, [item.id])]);
  const context = await buildMatchingContext(userId, [item]);
  const placement = item.status === 'ASSIGNED' ? null : await context.evaluate(item, automaticAddingOn);
  res.json({
    // Where this booking probably belongs and why, in plain language. `heldBack` says why it was not added automatically.
    placement: placement && { decision: placement.decision, tripId: placement.tripId, tripName: placement.tripName, reasons: placement.reasons, heldBack: placement.heldBack ?? null },
    assignment: assignments.get(item.id) ?? null,
    suggestions: placement?.candidates.slice(0, 5).map(candidate => ({ ...candidate, tripName: context.trips.find(trip => trip.id === candidate.tripId)?.name ?? 'Trip' })) ?? [],
    forwarderTrust: placement?.forwarderTrust ?? await forwardingTrust(item, userId),
    tripDraft: await context.draft(item),
    item,
    signedDocument: signed,
    documentSummary: rawDocument
      ? {
          normalizationQuality: rawDocument.normalizationQuality,
          virusScanStatus: rawDocument.virusScanStatus,
          mimeType: rawDocument.mimeType,
          originalFilename: rawDocument.originalFilename,
        }
      : null,
  });
});

router.post('/upload', (req, res, next) => {
  manualUploadMiddleware.array('files', 10)(req, res, (error: unknown) => {
    const translated = translateUploadError(error);
    if (translated) {
      logError(`[ingestion][upload] rejected code=${translated.code}`, describeUploadRequest(req));
      res.status(translated.httpStatus).json({ error: translated.message, code: translated.code });
      return;
    }
    next(error);
  });
}, async (req, res) => {
  const user = (req as any).user as TokenPayload;
  if (!(await isFeatureEnabled(INGESTION_FEATURE_FLAGS.manualUpload))) {
    res.status(403).json({ error: 'Ingestion is currently disabled.' });
    return;
  }
  const tierAccess = await requireTierAccess(user.userId, res, 'fileUpload');
  if (!tierAccess) return;
  try {
    await assertAndConsumeMonthlyQuota({
      userId: user.userId,
      usageKey: INGESTION_USAGE_KEYS.manualUploads,
      limit: tierAccess.rules.monthlyUploads,
    });
    const payloads = await buildManualUploadPayloads(req, user.userId);
    logInfo(
      `[ingestion][upload] received manual upload user=${user.userId} tier=${tierAccess.tierKey} files=${payloads.length} filenames=${payloads
        .map((payload) => `"${payload.originalFilename}"`)
        .join(',')}`
    );
    const jobs = [];
    for (const payload of payloads) {
      jobs.push(await enqueueIngestionPipelineJob(payload, tierAccess.rules.llmEscalations === 'LARGE_ALLOWED', tierAccess.rules.llmEscalations !== 'NONE'));
    }
    logInfo(`[ingestion][upload] queued manual upload user=${user.userId} jobs=${jobs.map((job) => job.id).join(',')}`);
    res.status(202).json({ jobs });
  } catch (error) {
    if (error instanceof IngestionError) {
      logError(`[ingestion][upload] rejected code=${error.code}`, describeUploadRequest(req));
      if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      res.status(error.httpStatus).json({ error: error.message, code: error.code });
      return;
    }
    logError('Ingestion upload failed', error);
    res.status(400).json({ error: 'Unable to process upload.' });
  }
});

router.patch('/review-items/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res))) return;
  const dto = readDto(updateReviewItemDto, req.body, res);
  if (!dto) return;
  const updated = await updateReviewItemEdits(userId, req.params.id, dto.editedFields);
  res.json(updated);
});

router.post('/review-items/:id/assign', async (req, res) => {
  const user = (req as any).user as TokenPayload;
  if (!(await requireTierAccess(user.userId, res))) return;
  const dto = readDto(assignReviewItemDto, req.body, res);
  if (!dto) return;
  try {
    const result = await assignReviewItemToTrip({
      userId: user.userId,
      parsedItemId: req.params.id,
      tripId: dto.tripId,
      assignedByUserId: user.userId,
      editedFields: dto.editedFields,
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({ error: String((error as Error).message ?? 'Assignment failed.') });
  }
});

router.delete('/review-items/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res))) return;
  const updated = await deleteReviewItem(userId, req.params.id);
  res.json(updated);
});

router.post('/review-items/bulk-delete', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res))) return;
  const dto = readDto(bulkDeleteReviewItemsDto, req.body, res);
  if (!dto) return;
  const outcome = await bulkDeleteReviewItems(userId, dto.ids);
  res.status(outcome.failed.length > 0 ? 207 : 200).json({
    deletedIds: outcome.succeeded.map((entry) => entry.id),
    failed: outcome.failed,
  });
});

router.post('/review-items/bulk-assign', async (req, res) => {
  const user = (req as any).user as TokenPayload;
  if (!(await requireTierAccess(user.userId, res))) return;
  const dto = readDto(bulkAssignReviewItemsDto, req.body, res);
  if (!dto) return;
  const outcome = await bulkAssignReviewItemsToTrip({
    userId: user.userId,
    ids: dto.ids,
    tripId: dto.tripId,
    assignedByUserId: user.userId,
  });
  res.status(outcome.failed.length > 0 ? 207 : 200).json({
    assigned: outcome.succeeded.map((entry) => entry.result),
    failed: outcome.failed,
  });
});

router.get('/assignment/trips', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res))) return;
  const trips = await listTrips(userId);
  res.json({ trips });
});

router.get('/forwarding', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  const enabled = await isFeatureEnabled(INGESTION_FEATURE_FLAGS.forwardedMailbox);
  res.status(enabled ? 200 : 403).json({
    enabled,
    provider: INGESTION_DEFAULT_FORWARDING_PROVIDER,
    currentAddress: (await isFeatureEnabled(INGESTION_FEATURE_FLAGS.forwardedMailbox)) ? await getMailAlias(userId) : '',
    instructions: INGESTION_FORWARDING_SETTINGS_COPY,
  });
}));

router.post('/forwarding/test', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  if (!(await isFeatureEnabled(INGESTION_FEATURE_FLAGS.forwardedMailbox))) { res.status(403).json({ error: 'Forwarding is paused' }); return; }
  try { await reserveHttpRateLimitOrThrow({ name: 'import_setup_test', identity: userId, limit: 3, windowMs: 60_000 }); }
  catch (error) { if (error instanceof HttpRateLimitExceededError) { res.status(429).json({ error: error.message }); return; } throw error; }
  // This is an authenticated synthetic inbox receipt, not an email send. No
  // parser, scanner, reply, quota reservation or booking write can occur.
  const alias = await getMailAlias(userId);
  const { recordSyntheticReceipt } = await import('../ingestion/shared/mailAdmission');
  await recordSyntheticReceipt(userId, alias);
  res.json({ received: true, synthetic: true });
}));

router.post('/forwarding/rotate', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  res.json({ currentAddress: await getMailAlias(userId, true) });
}));
// Additional forwarding addresses: the user proves they can read mail at the address.
// Codes are emailed only to that address and never returned, logged or pushed.
const senderErrorResponse = (error: unknown, res: Response): boolean => {
  if (error instanceof SenderVerificationError) { res.status(error.httpStatus).json({ error: error.message, code: error.code }); return true; }
  if (error instanceof HttpRateLimitExceededError) { res.status(429).json({ error: error.message }); return true; }
  return false;
};
router.get('/forwarding/addresses', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  res.json({ addresses: await listSenders(userId) });
}));
router.post('/forwarding/addresses', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  if (!(await isFeatureEnabled(INGESTION_FEATURE_FLAGS.forwardedMailbox))) { res.status(403).json({ error: 'Forwarding is paused' }); return; }
  try {
    await reserveHttpRateLimitOrThrow({ name: 'import_sender_verify_start', identity: userId, limit: 10, windowMs: 60 * 60_000 });
    const started = await startSenderVerification(userId, req.body?.email);
    if (started.alreadyVerified) { res.json({ status: 'VERIFIED' }); return; }
    const { sent } = await sendShareEmailBestEffort(started.email, 'Your WanderBunnies forwarding code',
      [`Use this code to confirm this address for forwarding bookings to WanderBunnies:`, '', started.code, '',
        'It expires in 30 minutes. If you did not request it, ignore this email.'].join('\n'));
    if (!sent) { res.status(503).json({ error: 'We could not send the code. Please try again later.' }); return; }
    res.status(202).json({ status: 'PENDING' });
  } catch (error) { if (!senderErrorResponse(error, res)) throw error; }
}));
router.post('/forwarding/addresses/confirm', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  try {
    await reserveHttpRateLimitOrThrow({ name: 'import_sender_verify_confirm', identity: userId, limit: 20, windowMs: 60 * 60_000 });
    const address = await confirmSenderVerification(userId, req.body?.email, req.body?.code);
    res.json({ address });
  } catch (error) { if (!senderErrorResponse(error, res)) throw error; }
}));
router.delete('/forwarding/addresses/:id', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  const removed = await removeSender(userId, String(req.params.id));
  res.status(removed ? 200 : 404).json({ removed });
}));
router.get('/forwarding/confirmations', mailSettingsHandler(async (req, res) => {
  const userId = (req as unknown as { user: { userId: string } }).user.userId;
  res.setHeader('Cache-Control', 'private, no-store');
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  if (!(await isFeatureEnabled(INGESTION_FEATURE_FLAGS.forwardedMailbox)) || !await receiverAuthenticationEnabled()) { res.json({ confirmations: [] }); return; }
  const current = await resolveMailAlias(await getMailAlias(userId));
  const confirmations = [];
  for (const receipt of await listMailReceipts(userId)) {
    if (!current || receipt.aliasHash !== current.aliasHash || !receiverPolicyCurrent(receipt.authentication)) continue;
    const confirmation = readGmailConfirmation(receipt);
    if (confirmation && await ownerVerifiedAddress(userId, confirmation.requestedBy)) confirmations.push({ id: receipt.id, ...confirmation });
  }
  res.json({ confirmations: confirmations.sort((a, b) => b.expiresAt - a.expiresAt).slice(0, 5) });
}));

router.get('/forwarding/receipts', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await requireTierAccess(userId, res, 'emailForwarding'))) return;
  const receipts = await listMailReceipts(userId);
  res.json({ receipts: receipts.filter(r => r.expiresAt > Date.now() && r.state !== 'CONFIRMATION').map(r => ({
    id: r.id, state: r.state, expiresAt: r.expiresAt, holdReason: r.holdReason,
  })) });
}));
router.post('/forwarding/receipts/:id/release', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  const access = await requireTierAccess(userId, res, 'emailForwarding');
  if (!access) return;
  if (!(await isFeatureEnabled(INGESTION_FEATURE_FLAGS.forwardedMailbox))) {
    res.status(403).json({ error: 'Forwarded mail is currently disabled.' }); return;
  }
  try {
    const released = await releaseHeldMail(String(req.params.id), userId, access.rules.monthlyUploads);
    res.status(released ? 200 : 404).json({ released });
  } catch (error) {
    if (error instanceof IngestionError) { res.status(error.httpStatus).json({ error: error.message, code: error.code }); return; }
    res.status(503).json({ error: 'Please try again later.' });
  }
}));
router.delete('/forwarding/receipts/:id', mailSettingsHandler(async (req, res) => {
  const userId = (req as any).user.userId as string;
  const receipt = await updateMailReceipt(String(req.params.id), current =>
    current.userId === userId && current.leaseUntil <= Date.now()
      ? { ...current, state: 'COMPLETE', encrypted: null } : null);
  res.status(receipt ? 200 : 404).json({ deleted: Boolean(receipt) });
}));

router.get('/gmail/status', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const tierAccess = await ensureGmailFeatureAndTier(userId, res);
  if (!tierAccess) return;
  const connection = await getProviderConnection(userId, 'gmail');
  res.json({
    connected: Boolean(connection),
    status: connection?.status ?? 'DISCONNECTED',
    scope: GMAIL_READONLY_SCOPE_URL,
    emailAddress: connection ? String(connection.metadata.emailAddress ?? '') : null,
    tokenExpiry: connection?.tokenExpiry ?? null,
    scopes: connection?.scopes ?? [],
    lookbackDays: tierAccess.rules.gmailLookbackDays,
  });
});

router.post('/gmail/connect', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await ensureGmailFeatureAndTier(userId, res))) return;
  const webUrl = getBackendUrl(`${req.protocol}://${req.get('host')}`)!;
  const rawRedirectUri = typeof req.body?.redirectUri === 'string' ? req.body.redirectUri : undefined;
  const { redirectUri, error } = resolveAndValidateRedirectUri(rawRedirectUri, webUrl);
  if (error) {
    res.status(400).json({ error });
    return;
  }
  const { authUrl, scope } = buildGmailConsentUrl({ userId, redirectUri, request: req });
  res.json({
    authUrl,
    scope,
    consentReview: [
      'Read-only access to Gmail inbox messages and attachments.',
      'No permission to send, modify, or delete Gmail content.',
      'Only travel-relevant content needed for extraction should be retained.',
    ],
  });
});

// Finishes a Gmail approval for the signed-in person, and only when they are the one who started it.
router.post('/gmail/complete', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  const state = typeof req.body?.state === 'string' ? decodeGmailOAuthState(req.body.state) : null;
  if (!code || state?.purpose !== 'ingestion_gmail') {
    res.status(400).json({ error: 'This Gmail approval has expired. Please connect Gmail again.', code: 'GMAIL_STATE_INVALID' });
    return;
  }
  if (state.userId !== userId) {
    res.status(403).json({
      error: 'This Gmail approval was started from a different WanderBunnies account, so nothing was connected. Connect Gmail again from your own account.',
      code: 'GMAIL_STATE_OTHER_ACCOUNT',
    });
    return;
  }
  if (!(await ensureGmailFeatureAndTier(userId, res))) return;
  try {
    const exchanged = await exchangeGmailCodeForTokens({ code, request: req });
    const profile = await fetchGmailProfile(exchanged.accessToken);
    await upsertProviderConnection({
      userId,
      provider: 'gmail',
      accessToken: exchanged.accessToken,
      refreshToken: exchanged.refreshToken ?? null,
      tokenExpiry: exchanged.tokenExpiry,
      scopes: exchanged.scope,
      metadata: {
        emailAddress: profile.emailAddress,
        messagesTotal: profile.messagesTotal ?? null,
        threadsTotal: profile.threadsTotal ?? null,
        scopeReviewAcceptedAt: new Date().toISOString(),
      },
    });
    res.json({ connected: true, emailAddress: profile.emailAddress });
  } catch (error) {
    logError('[ingestion] finishing a Gmail connection failed', error);
    res.status(502).json({ error: 'Gmail could not be connected. Please try again.' });
  }
});

router.post('/gmail/dry-run', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const tierAccess = await ensureGmailFeatureAndTier(userId, res);
  if (!tierAccess) return;
  try {
    await assertAndConsumeMonthlyQuota({
      userId,
      usageKey: INGESTION_USAGE_KEYS.gmailSyncs,
      limit: Math.max(1, tierAccess.rules.gmailLookbackDays),
    });
    const connection = await getActiveGmailConnection(userId);
    const messages = await buildGmailDryRunEntries(connection.accessToken!, tierAccess.rules.gmailLookbackDays);
    res.json({
      dryRun: true,
      imported: 0,
      lookbackDays: tierAccess.rules.gmailLookbackDays,
      scope: GMAIL_READONLY_SCOPE_URL,
      messages,
    });
  } catch (error) {
    if (error instanceof IngestionError) {
      if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      res.status(error.httpStatus).json({ error: error.message, code: error.code });
      return;
    }
    res.status(400).json({ error: 'Unable to run Gmail dry run.' });
  }
});

router.post('/gmail/import', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const tierAccess = await ensureGmailFeatureAndTier(userId, res);
  if (!tierAccess) return;
  try {
    await assertAndConsumeMonthlyQuota({
      userId,
      usageKey: INGESTION_USAGE_KEYS.gmailSyncs,
      limit: Math.max(1, tierAccess.rules.gmailLookbackDays),
    });
    const connection = await getActiveGmailConnection(userId);
    const payloads = await buildGmailIngestionPayloads({
      accessToken: connection.accessToken!,
      userId,
      lookbackDays: tierAccess.rules.gmailLookbackDays,
    });
    const jobs = [];
    for (const payload of payloads) {
      jobs.push(
        await enqueueIngestionPipelineJob(payload, tierAccess.rules.llmEscalations === 'LARGE_ALLOWED', tierAccess.rules.llmEscalations !== 'NONE', {
          enforceFutureDated: true,
        })
      );
    }
    res.status(202).json({
      imported: payloads.length,
      lookbackDays: tierAccess.rules.gmailLookbackDays,
      jobs,
    });
  } catch (error) {
    if (error instanceof IngestionError) {
      if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      res.status(error.httpStatus).json({ error: error.message, code: error.code });
      return;
    }
    res.status(400).json({ error: 'Unable to run Gmail import.' });
  }
});

/**
 * Audit helper for Gmail disconnect outcomes. Async-cascade failures happen
 * in the background so the audit entry is the only durable record that an
 * operator/admin can correlate to the deletion-job id.
 */
const auditGmailDisconnect = async (
  userId: string,
  jobId: string,
  mode: 'sync' | 'async',
  outcome: 'succeeded' | 'failed',
  detail: Record<string, unknown>,
): Promise<void> => {
  try {
    await writeAuditLog({
      actorUserId: userId,
      targetUserId: userId,
      action: (outcome === 'succeeded' ? 'GMAIL_DATA_DISCONNECTED' : 'GMAIL_DATA_DISCONNECT_FAILED') as any,
      beforeState: { jobId, mode },
      afterState: { jobId, mode, ...detail },
      reason: `Gmail disconnect ${outcome} (${mode})`,
    });
  } catch (err) {
    logError('[ingestion] gmail disconnect audit write failed', err);
  }
};

const runGmailDeletionCascade = async (userId: string, jobId: string, mode: 'sync' | 'async'): Promise<void> => {
  try {
    await markDataDeletionJobRunning(jobId);
    const deletion = await deleteUserIngestionDataForProvider(userId, 'gmail');
    await disconnectProviderConnections(userId, 'gmail');
    await markDataDeletionJobSucceeded(jobId, deletion);
    await auditGmailDisconnect(userId, jobId, mode, 'succeeded', { deletion });
  } catch (err: any) {
    const reason = String(err?.message ?? 'Gmail data deletion failed');
    logError('[ingestion] gmail deletion cascade failed', { userId, jobId, reason });
    await markDataDeletionJobFailed(jobId, reason).catch(() => undefined);
    await auditGmailDisconnect(userId, jobId, mode, 'failed', { failureReason: reason.slice(0, 500) });
    throw err;
  }
};

const isAsyncDisconnectRequested = (req: any): boolean => {
  if (req?.query && (req.query.async === '1' || req.query.async === 'true')) return true;
  if (req?.body && (req.body.async === true || req.body.async === 1)) return true;
  return false;
};

router.post('/gmail/disconnect', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!(await ensureGmailFeatureAndTier(userId, res))) return;
  const job = await createDataDeletionJob(userId, 'gmail');

  if (isAsyncDisconnectRequested(req)) {
    // Queued mode: return 202 immediately, run cascade in background. Provider
    // connection is NOT removed if the cascade fails — the job row records the
    // failure reason for admin/user retry.
    setImmediate(() => {
      runGmailDeletionCascade(userId, job.id, 'async').catch(() => undefined);
    });
    res.status(202).json({ queued: true, jobId: job.id, state: 'pending' });
    return;
  }

  // Synchronous mode (default): cascade before removing the token row so a
  // failure leaves the connection intact and retryable. We inline the
  // cascade steps (instead of calling runGmailDeletionCascade) so the sync
  // response can return the exact deletion counts as before.
  try {
    await markDataDeletionJobRunning(job.id);
    const deletion = await deleteUserIngestionDataForProvider(userId, 'gmail');
    await disconnectProviderConnections(userId, 'gmail');
    await markDataDeletionJobSucceeded(job.id, deletion);
    await auditGmailDisconnect(userId, job.id, 'sync', 'succeeded', { deletion });
    res.json({ disconnected: true, deletion, jobId: job.id });
  } catch (err: any) {
    const reason = String(err?.message ?? 'Gmail data deletion failed');
    logError('[ingestion] gmail deletion cascade failed', { userId, jobId: job.id, reason });
    await markDataDeletionJobFailed(job.id, reason).catch(() => undefined);
    await auditGmailDisconnect(userId, job.id, 'sync', 'failed', { failureReason: reason.slice(0, 500) });
    res.status(500).json({ error: 'Gmail data deletion failed', jobId: job.id });
  }
});

router.get('/data-deletion-jobs', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const jobs = await listDataDeletionJobsForUser(userId);
  res.json({ jobs });
});

export default router;
