// Must be first: initializes Sentry before http/express are instrumented.
import './instrument';
import { Server } from 'http';
import { app, envLoadedFrom } from './app';
import { importLegacyCommentReports, initDb, refreshAirportsDaily } from './db';
import { getEnvFlag, getEnvValue } from './env';
import { logError, logInfo } from './logger';
import { doesApiLimitsConfigExist, getResolvedApiLimitsConfigPath } from './config/apiLimits';
import { doesAuthFlagsConfigExist, getResolvedAuthFlagsConfigPath } from './config/authFlags';
import { doesFeatureFlagsConfigExist, getResolvedFeatureFlagsConfigPath } from './config/featureFlags';
import { applyStartupFeatureFlagOverrides, seedEntitlementDefaults } from './services/entitlementService';
import { seedDefaultTestAccountsIfEnabled } from './services/testAccountSeedService';
import { syncAttractionsCatalogFromCsvToDbOnStartup } from './services/attractionsCatalogService';
import { startAutocompleteCacheRefreshScheduler } from './services/destinationAttractionAutocompleteService';
import { logMissingApiPricingConfigurationWarnings } from './apis/providerBudgeting';
import { createSocketServer } from './socket';
import { startGmailPollingScheduler } from './services/gmailPollingService';
import { startRetentionScheduler } from './services/retentionService';
import { startItineraryCompletionScheduler } from './services/itineraryCompletionService';
import { startTemplateImageMirror } from './services/templateImageMirrorService';
import { startThumbRatingConversion } from './services/thumbRatingConversionService';
import { startIngestionMetricsScheduler } from './services/ingestionMetricsService';
import { startFailedRetryScheduler } from './services/failedRetryScheduler';
import { startBillingReconciliationScheduler } from './billing/subscriptionReconciliationService';
import { startBlogStorageReconciliationScheduler } from './services/blogStorageReconciliationService';
import { startBlogCounterReconciliationScheduler } from './services/blogCounterReconciliationService';
import { startBlogVisibilityClock } from './services/blogBackgroundWorker';
import { startNotificationOutboxWorker } from './services/notificationOutboxWorker';
import { startAiDraftSweep } from './services/blogAiDraftWorker';
import { startDraftOutboxSweep } from './agents/core/draftOutboxDispatcher';
import { startDraftRetentionJob } from './agents/core/draftRetention';
import { installShutdownHandlers } from './shutdown';
import { assertStripeBillingConfig, warnIfStripePricesUnconfigured } from './config/stripeBilling';
import { getBillingPlanConfig } from './db';
import { startScheduledAggregation } from './ai/analytics/scheduledAggregation';
import { syncPackingPresetCatalogFromDisk } from './services/packingListCatalogService';
import { syncTripTemplatesFromSeed } from './services/tripTemplateService';
import { syncGetYourGuideToursFromSeed } from './services/getYourGuideTourService';
import { mailAdmissionProblems } from './ingestion/worker/mailReceiptWorker';
import { isFeatureEnabled } from './services/entitlementService';
import { refreshMeanVector } from './services/meanVectorService';

const defaultPort = Number(process.env.PORT) || 4000;
const isCloudRunRuntime = Boolean(process.env.K_SERVICE);

const normalizeBucketName = (value?: string): string | undefined => {
  if (!value) return undefined;
  let normalized = value.trim();
  if (!normalized) return undefined;
  normalized = normalized.replace(/^gs:\/\//i, '');
  normalized = normalized.replace(/^https?:\/\/storage.googleapis.com\//i, '');
  normalized = normalized.split('?')[0].split('#')[0];
  normalized = normalized.replace(/\/+$/, '');
  if (normalized.includes('/')) {
    normalized = normalized.split('/')[0];
  }
  return normalized || undefined;
};

process.on('unhandledRejection', (reason) => {
  logError('Unhandled promise rejection', reason);
});

process.on('uncaughtException', (err) => {
  logError('Uncaught exception', err);
  process.exit(1);
});

export const startServer = async (portOverride?: number): Promise<Server> => {
  const explicitBucket = normalizeBucketName(getEnvValue('LOCATION_BUCKET') || getEnvValue('FIREBASE_STORAGE_BUCKET'));
  const projectId = getEnvValue('GCLOUD_PROJECT_ID') || getEnvValue('GOOGLE_CLOUD_PROJECT');
  const resolvedStorageBucket = explicitBucket || (projectId ? `${projectId}.appspot.com` : undefined);
  const bucketSource = explicitBucket ? 'LOCATION_BUCKET/FIREBASE_STORAGE_BUCKET' : 'GCLOUD_PROJECT_ID/GOOGLE_CLOUD_PROJECT fallback';
  const apiLimitsConfigPath = getResolvedApiLimitsConfigPath();
  const apiLimitsConfigExists = doesApiLimitsConfigExist();
  const authFlagsConfigPath = getResolvedAuthFlagsConfigPath();
  const authFlagsConfigExists = doesAuthFlagsConfigExist();
  const featureFlagsConfigPath = getResolvedFeatureFlagsConfigPath();
  const featureFlagsConfigExists = doesFeatureFlagsConfigExist();
  logInfo(`[startup] resolved storage bucket: ${resolvedStorageBucket || '(not set)'} (source: ${bucketSource})`);
  logInfo(`[startup] API limits config path: ${apiLimitsConfigPath} (exists: ${apiLimitsConfigExists})`);
  logMissingApiPricingConfigurationWarnings();
  logInfo(`[startup] auth flags config path: ${authFlagsConfigPath} (exists: ${authFlagsConfigExists})`);
  logInfo(`[startup] feature flags config path: ${featureFlagsConfigPath} (exists: ${featureFlagsConfigExists})`);
  if (envLoadedFrom) {
    logInfo(`[startup] env loaded from: ${envLoadedFrom}`);
  }
  assertStripeBillingConfig();
  const portToUse = portOverride ?? defaultPort;
  const server = await new Promise<Server>((resolve, reject) => {
    const listeningServer = app.listen(portToUse, '0.0.0.0', () => {
      logInfo(`[startup] API server listening on port ${portToUse}`);
      resolve(listeningServer);
    });
    listeningServer.on('error', reject);
  });

  // Attach Socket.IO to the same HTTP server
  createSocketServer(server);

  try {
    await initDb();
    await seedEntitlementDefaults();
    await applyStartupFeatureFlagOverrides();
    if (await isFeatureEnabled('feature_ingest_forwarded_mailbox')) {
      // An unfinished mailbox setup must not take the whole API (and the admin panel needed to fix it)
      // offline. Intake and the scheduler still refuse mail until this is resolved, so nothing is admitted unscanned.
      const problems = mailAdmissionProblems();
      if (problems.length) logError(`[startup] Forwarded mailbox is enabled but not ready, so it will not accept mail: ${problems.join('; ')}. The rest of the API is running.`);
    }
    await syncPackingPresetCatalogFromDisk();
    await syncTripTemplatesFromSeed();
    await syncGetYourGuideToursFromSeed();
    await warnIfStripePricesUnconfigured(getBillingPlanConfig);
    await seedDefaultTestAccountsIfEnabled();
    await refreshMeanVector().catch(err => logError('[mean-vector] Startup refresh failed', err));
    app.locals.e2eReady = true;
  } catch (err) {
    logError('[startup] initialization failed after binding port', err);
    server.close(() => process.exit(1));
    setTimeout(() => process.exit(1), 1000).unref();
    throw err;
  }

  // Older comment reports were kept in their own table; copy any still open into the one queue
  // admins review (docs/social-feed-and-stories-plan.md, step 1). Safe to repeat on every start.
  importLegacyCommentReports()
    .then((count) => { if (count) logInfo(`[safety] copied ${count} open comment reports into the review queue`); })
    .catch((err: any) => logError('[safety] copying older comment reports failed (background)', err));

  const runAttractionsStartupSync = getEnvFlag('ATTRACTIONS_STARTUP_SYNC', { defaultValue: !isCloudRunRuntime });
  if (runAttractionsStartupSync) {
    syncAttractionsCatalogFromCsvToDbOnStartup().catch((err: any) =>
      logError('[attractions] startup CSV import failed (background)', err)
    );
  } else {
    logInfo('[attractions] startup CSV import disabled');
  }

  // Keep Cloud Run instances lazy by default. The autocomplete index contains
  // roughly 154k rows and rebuilding it can temporarily retain both the old
  // and new indexes; doing that on every scaled instance caused the process to
  // abort under the service memory limit (and left unrelated requests as 503s).
  // Operators can explicitly opt in with AUTOCOMPLETE_PREWARM=true when the
  // deployed instance has sufficient memory.
  const runAutocompleteRefresh = getEnvFlag('AUTOCOMPLETE_PREWARM', { defaultValue: !isCloudRunRuntime });
  if (runAutocompleteRefresh) {
    startAutocompleteCacheRefreshScheduler();
  } else {
    logInfo('[autocomplete] cache pre-warm/refresh disabled');
  }

  if (process.env.NODE_ENV !== 'test') {
    refreshAirportsDaily().catch((err: any) => logError('Airport refresh failed', err));
  }

  startGmailPollingScheduler();
  startRetentionScheduler();
  startItineraryCompletionScheduler();
  startThumbRatingConversion();
  startTemplateImageMirror();
  startIngestionMetricsScheduler();
  startFailedRetryScheduler();
  startBillingReconciliationScheduler();
  startBlogStorageReconciliationScheduler();
  startBlogCounterReconciliationScheduler();
  startNotificationOutboxWorker();
  startAiDraftSweep();
  // Itinerary drafts: crash-recovery sweep of the domain-event outbox, and daily retention.
  startDraftOutboxSweep();
  startDraftRetentionJob();
  if (process.env.NODE_ENV !== 'test') {
    startBlogVisibilityClock();
    startScheduledAggregation();
  }

  if (process.env.NODE_ENV !== 'test') {
    installShutdownHandlers(server);
  }

  return server;
};

if (process.env.NODE_ENV !== 'test') {
  startServer().catch((err: any) => {
    logError('Failed to initialize database', err);
    process.exit(1);
  });
}
