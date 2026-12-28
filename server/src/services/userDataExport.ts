/**
 * Compose a user data export for the "download my data" capability.
 *
 * The shape mirrors the user-deletion cascade on the write side: anything
 * that `DELETE /api/account` removes because it belongs to this user should
 * appear here so the user can see and extract it before deletion.
 *
 * Not included: shared/cooperative data authored by others (e.g. a lodging
 * created by a co-traveler in a shared trip). The export is scoped to
 * rows whose ownership/author column equals the exporting user.
 */
import { blogMediaRepository } from '../blog/repository';
import type { OwnPhotoMetadata } from '../blog/mediaTypes';
import { getConsents, listDraftsWithPhotosOf, listPhotoLocationsOf } from '../blog/aiDraftStore';
import {
  ensureUserInTrip,
  getWebUserProfile,
  listUserEmails,
  listTraits,
  listFamilyRelationships,
  listFellowTravelers,
  listGroupsForUser,
  listTrips,
  listUserAuthoredItems,
  getBillingCustomerByUserId,
  listActiveBillingSubscriptionsForUser,
  getPrivacyPreferences,
  listPrivacyChoiceEvents,
  getUserAgeVerificationRecord,
  listProviderCostLedgerEntriesForUser,
  listItineraryGenerationMetricsForUser,
  listAnalyticsSubjectsForUser,
  listAnalyticsEventsForSubjects,
  listTripReviewSchedulesForUser,
} from '../db';
import { listErasureJobsForUser } from './privacyRightsService';
import { getBlockedUserIds } from './userBlockService';

/**
 * v2 (analytics Phase 4) adds `privacy`, `ageVerification`, `costLedger`,
 * `diagnostics` and `analytics`. Later stores (Phase 2 product analytics) add
 * themselves to `analytics` through registerExportSection.
 */
export const EXPORT_SCHEMA_VERSION = 2;

type ExportSection = (userId: string) => Promise<unknown>;
const extraAnalyticsSections = new Map<string, ExportSection>();

/** Adds a named section under `analytics` in every export. */
export const registerExportSection = (name: string, build: ExportSection): void => {
  extraAnalyticsSections.set(name, build);
};

export interface UserDataExport {
  tripReviews: Awaited<ReturnType<typeof listTripReviewSchedulesForUser>>;
  schemaVersion: number;
  exportedAt: string;
  user: {
    id: string;
    profile: Awaited<ReturnType<typeof getWebUserProfile>>;
    emails: Awaited<ReturnType<typeof listUserEmails>>;
  };
  traits: Awaited<ReturnType<typeof listTraits>>;
  familyRelationships: Awaited<ReturnType<typeof listFamilyRelationships>>;
  fellowTravelers: Awaited<ReturnType<typeof listFellowTravelers>>;
  groups: Awaited<ReturnType<typeof listGroupsForUser>>;
  trips: Awaited<ReturnType<typeof listTrips>>;
  authoredItems: Awaited<ReturnType<typeof listUserAuthoredItems>>;
  billing: {
    stripeCustomerId: string | null;
    subscriptions: Array<{
      subscriptionId: string;
      planKey: string;
      status: string;
      currentPeriodEnd: string | null;
      cancelAtPeriodEnd: boolean;
    }>;
  };
  privacy: {
    preferences: {
      productAnalytics: boolean | null;
      optionalDiagnostics: boolean | null;
      productNoticeVersion: string | null;
      diagnosticsNoticeVersion: string | null;
      updatedAt: string | null;
    } | null;
    choiceHistory: Awaited<ReturnType<typeof listPrivacyChoiceEvents>>;
    erasureRequests: Array<{ id: string; scope: string; status: string; requestedAt: string; completedAt: string | null }>;
  };
  ageVerification: Awaited<ReturnType<typeof getUserAgeVerificationRecord>> | null;
  /** Provider usage attributed to this account (operational cost metering). */
  costLedger: Array<{
    occurredAt: string;
    provider: string;
    model: string | null;
    featureKey: string | null;
    tripId: string | null;
    unitType: string;
    promptTokens: number;
    completionTokens: number;
    requestUnits: number;
    outcome: string;
    estimatedCostUsd: number | null;
  }>;
  diagnostics: {
    itineraryGenerations: Awaited<ReturnType<typeof listItineraryGenerationMetricsForUser>>;
  };
  /** Drafts the user created (latest revision's content) and the user's own draft feedback. */
  /** Permission for AI Draft, photo locations kept for it, and unposted drafts written with this person's photos. */
  /** When, where and with what each of their trip blog photos was taken. */
  blogPhotoDetails: OwnPhotoMetadata[];
  blogAiDraft: { permission: unknown; photoLocations: Array<{ tripId: string; assetId: string; lat: number; lng: number }>; drafts: Array<{ tripId: string; localDate: string; headline: string | null; body: string | null }> };
  itineraryDrafts: {
    drafts: Array<{ id: string; tripId: string; title: string; visibility: string; status: string; createdAt: string; latestRevision: number; content: unknown }>;
    feedback: Array<{ draftId: string; revision: number; kind: string; itemRef: string | null; questionId: string | null; value: string; createdAt: string }>;
  };
  /** Outside assistants the user connected: what they were allowed, never a credential. */
  connectedAssistants: Array<{
    id: string;
    clientName: string | null;
    clientVerified: boolean;
    redirectHost: string | null;
    clientId: string;
    scopes: string[];
    allTrips: boolean;
    tripIds: string[];
    createdAt: string;
    lastUsedAt: string | null;
    revokedAt: string | null;
    revokedReason: string | null;
  }>;
  /** Share requests staged by outside assistants on the user's behalf (retained up to 30 days). */
  agentShareRequests: Array<{
    id: string;
    tripId: string;
    clientId: string;
    clientName: string | null;
    clientVerified: boolean;
    mode: string;
    recipients: Array<{ email: string; role: string }>;
    status: string;
    createdAt: string;
    expiresAt: string;
    decidedAt: string | null;
  }>;
  /** Recent A2A tasks initiated under the user's grants (retained up to 30 days). */
  agentA2aTasks: Array<{
    id: string;
    tripId: string;
    grantId: string;
    contextId: string;
    state: string;
    skill: string | null;
    createdAt: string;
    updatedAt: string;
    expiresAt: string;
  }>;
  analytics: Record<string, unknown>;
}

const exportConnectedAssistants = async (userId: string): Promise<UserDataExport['connectedAssistants']> => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { listAgentGrantSummaries } = require('../agents/auth/agentGrantService') as typeof import('../agents/auth/agentGrantService');
  return listAgentGrantSummaries(userId);
};

const exportAgentShareRequests = async (userId: string): Promise<UserDataExport['agentShareRequests']> => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { agentAuthStore } = require('../db') as typeof import('../db');
  const rows = await agentAuthStore().listShareRequestsForUser(userId, 200);
  return rows.map((r) => ({
    id: r.id,
    tripId: r.tripId,
    clientId: r.clientId,
    clientName: r.clientName,
    clientVerified: Boolean(r.clientVerified),
    mode: r.mode,
    recipients: r.recipients,
    status: r.status,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    decidedAt: r.decidedAt,
  }));
};

const exportAgentA2aTasks = async (userId: string): Promise<UserDataExport['agentA2aTasks']> => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { agentAuthStore } = require('../db') as typeof import('../db');
  const rows = await agentAuthStore().listA2aTasksForUser(userId, 200);
  return rows.map((t) => ({
    id: t.id,
    tripId: t.tripId,
    grantId: t.grantId,
    contextId: t.contextId,
    state: t.state,
    skill: t.skill,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    expiresAt: t.expiresAt,
  }));
};

const exportAiDraftData = async (userId: string): Promise<UserDataExport['blogAiDraft']> => {
  const [consents, locations, drafts, blockedIds] = await Promise.all([
    getConsents([userId]), listPhotoLocationsOf(userId), listDraftsWithPhotosOf(userId), getBlockedUserIds(userId, true),
  ]);
  const tripIds = [...new Set(drafts.map((draft) => draft.tripId))];
  const memberTrips = new Set((await Promise.all(tripIds.map(async (tripId) => ((await ensureUserInTrip(tripId, userId)) ? tripId : null)))).filter((id): id is string => id !== null));
  const visibleDrafts = drafts.filter((draft) =>
    memberTrips.has(draft.tripId)
    && ![...draft.uploaderIds, ...draft.locationUploaderIds].some((id) => blockedIds.has(id))
    && !(draft.editedBy && blockedIds.has(draft.editedBy)));
  return { permission: consents.get(userId) ?? null, photoLocations: locations.map(({ tripId, assetId, lat, lng }) => ({ tripId, assetId, lat, lng })),
    drafts: visibleDrafts.map(({ tripId, localDate, headline, body }) => ({ tripId, localDate, headline, body })) };
};

const exportItineraryDrafts = async (userId: string): Promise<UserDataExport['itineraryDrafts']> => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { itineraryDraftStore } = require('../db') as typeof import('../db');
  const store = itineraryDraftStore();
  const [drafts, feedback] = await Promise.all([store.listDraftsByAuthor(userId), store.listFeedbackByAuthor(userId)]);
  const latest = await Promise.all(drafts.map((d) => store.getItineraryDraftRevision(d.id, d.latestRevision).catch(() => null)));
  return {
    drafts: drafts.map((d, i) => ({
      id: d.id, tripId: d.tripId, title: d.title, visibility: d.visibility, status: d.status, createdAt: d.createdAt,
      latestRevision: d.latestRevision, content: latest[i]?.payload ?? null,
    })),
    feedback: feedback.map((f) => ({
      draftId: f.draftId, revision: f.revision, kind: f.kind, itemRef: f.itemRef ?? null, questionId: f.questionId ?? null, value: f.value, createdAt: f.createdAt,
    })),
  };
};

export const buildUserDataExport = async (userId: string): Promise<UserDataExport> => {
  const [
    profile,
    emails,
    traits,
    familyRelationships,
    fellowTravelers,
    groups,
    trips,
    authoredItems,
    billingCustomer,
    billingSubscriptions,
  ] = await Promise.all([
    getWebUserProfile(userId),
    listUserEmails(userId).catch(() => []),
    listTraits(userId).catch(() => []),
    listFamilyRelationships(userId).catch(() => []),
    listFellowTravelers(userId).catch(() => []),
    listGroupsForUser(userId).catch(() => []),
    listTrips(userId).catch(() => []),
    listUserAuthoredItems(userId).catch(() => ({
      flights: [],
      lodgings: [],
      tours: [],
      carRentals: [],
      expenses: [],
      tripMessages: [],
    })),
    getBillingCustomerByUserId(userId).catch(() => null),
    listActiveBillingSubscriptionsForUser(userId).catch(() => []),
  ]);

  const [preferences, choiceHistory, erasureJobs, ageVerification, ledger, itineraryGenerations] = await Promise.all([
    getPrivacyPreferences(userId).catch(() => null),
    listPrivacyChoiceEvents(userId).catch(() => []),
    listErasureJobsForUser(userId).catch(() => []),
    getUserAgeVerificationRecord(userId).catch(() => null),
    listProviderCostLedgerEntriesForUser(userId).catch(() => []),
    listItineraryGenerationMetricsForUser(userId).catch(() => []),
  ]);

  const [itineraryDrafts, connectedAssistants, agentShareRequests, agentA2aTasks] = await Promise.all([
    exportItineraryDrafts(userId).catch(() => ({ drafts: [], feedback: [] })),
    exportConnectedAssistants(userId).catch(() => []),
    exportAgentShareRequests(userId).catch(() => []),
    exportAgentA2aTasks(userId).catch(() => []),
  ]);
  const subjects = await listAnalyticsSubjectsForUser(userId).catch(() => [] as string[]);
  const productEvents = await listAnalyticsEventsForSubjects(subjects).catch(() => []);
  const analytics: Record<string, unknown> = {
    // Internal pseudonyms and keyed trip references are join keys, not the user's data; omitted.
    productAnalytics: {
      status: productEvents.length ? 'collected' : 'none',
      events: productEvents.map((e) => ({
        eventName: e.eventName,
        occurredAt: e.occurredAt,
        feature: e.feature,
        platform: e.platform,
        appVersion: e.appVersion,
        tripPhase: e.tripPhase,
        properties: e.properties,
      })),
    },
  };
  for (const [name, build] of extraAnalyticsSections) {
    analytics[name] = await build(userId).catch(() => ({ status: 'unavailable' }));
  }

  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    tripReviews: await listTripReviewSchedulesForUser(userId).catch(() => []),
    exportedAt: new Date().toISOString(),
    user: { id: userId, profile, emails },
    traits,
    familyRelationships,
    fellowTravelers,
    groups,
    trips,
    authoredItems,
    billing: {
      stripeCustomerId: billingCustomer?.stripeCustomerId ?? null,
      subscriptions: billingSubscriptions.map((s) => ({
        subscriptionId: s.stripeSubscriptionId,
        planKey: s.planKey,
        status: s.status,
        currentPeriodEnd: s.currentPeriodEnd,
        cancelAtPeriodEnd: s.cancelAtPeriodEnd,
      })),
    },
    privacy: {
      // The diagnostics pseudonym is an internal join key, not the user's data to act on; omitted.
      preferences: preferences
        ? {
            productAnalytics: preferences.productAnalytics,
            optionalDiagnostics: preferences.optionalDiagnostics,
            productNoticeVersion: preferences.productNoticeVersion,
            diagnosticsNoticeVersion: preferences.diagnosticsNoticeVersion,
            updatedAt: preferences.updatedAt,
          }
        : null,
      choiceHistory,
      erasureRequests: erasureJobs.map((job) => ({
        id: job.id,
        scope: job.scope,
        status: job.status,
        requestedAt: job.requestedAt,
        completedAt: job.completedAt,
      })),
    },
    ageVerification,
    costLedger: ledger.map((entry) => ({
      occurredAt: entry.occurredAt,
      provider: entry.provider,
      model: entry.model,
      featureKey: entry.featureKey,
      tripId: entry.tripId,
      unitType: entry.unitType,
      promptTokens: entry.promptTokens,
      completionTokens: entry.completionTokens,
      requestUnits: entry.requestUnits,
      outcome: entry.outcome,
      estimatedCostUsd: entry.estimatedCostMicros == null ? null : entry.estimatedCostMicros / 1_000_000,
    })),
    diagnostics: { itineraryGenerations },
    blogPhotoDetails: await blogMediaRepository().listOwnPhotoMetadata(userId).catch(() => []),
    blogAiDraft: await exportAiDraftData(userId).catch(() => ({ permission: null, photoLocations: [], drafts: [] })),
    itineraryDrafts,
    connectedAssistants,
    agentShareRequests,
    agentA2aTasks,
    analytics,
  };
};
