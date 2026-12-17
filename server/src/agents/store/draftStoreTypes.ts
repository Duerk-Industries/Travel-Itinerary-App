import { createHash } from 'crypto';
import type {
  Activity,
  AuditAction,
  DomainEvent,
  Itinerary,
  ItineraryChecklistItem,
  ItineraryDetail,
  ItineraryDraft,
  ItineraryDraftApplication,
  ItineraryDraftFeedback,
  ItineraryDraftRevision,
  Trip,
  TripActivityType,
  WbTarget,
} from '../../types';

/** The live trip rows the draft engine reads, all from inside one transaction. */
export interface LiveTripRaw {
  trip: Trip;
  /** The canonical itinerary: latest by (createdAt desc, id desc). */
  itinerary: Itinerary | null;
  activities: Activity[];
  /** Details of the canonical itinerary only, each with its checklist entries. */
  details: ItineraryDetail[];
}

export interface DraftLineageRecord {
  tripId: string;
  lineageKey: string;
  target: WbTarget;
  draftId: string;
  applicationId: string;
  createdAt: string;
}

export interface DraftAuditEntry {
  actorUserId: string | null;
  action: AuditAction;
  afterState: Record<string, unknown>;
}

export interface DraftFeedEntry {
  tripId: string;
  actorUserId: string;
  type: TripActivityType;
  title: string;
  summary: string;
  metadata: Record<string, unknown>;
}

/**
 * One adapter-owned transaction over the draft records and the live trip rows a draft touches.
 *
 * Contract (both adapters):
 * - Every read happens inside the transaction. On Firestore, reads of a record this transaction
 *   already wrote return the written value; queries (`listActiveDrafts`, `loadLive`) must run
 *   before the first write.
 * - Writes take effect atomically at commit. `createRevision`, `createApplication`,
 *   `createLineage` and `createFeedback` fail the whole transaction if the key already exists
 *   (`DraftStoreConflict`), which is how concurrent duplicates are stopped.
 * - Firestore may run the work function more than once; it must have no side effects outside
 *   the transaction.
 */
export interface DraftTx {
  readonly provider: 'postgres' | 'firebase';
  /** Active trip member with write access (not a follower). */
  memberAccess(tripId: string, userId: string): Promise<{ groupId: string } | null>;
  groupOwnerId(groupId: string): Promise<string | null>;

  getDraft(draftId: string): Promise<ItineraryDraft | null>;
  /** Drafts of the trip with status open or partially_applied (for the caps). */
  listActiveDrafts(tripId: string): Promise<ItineraryDraft[]>;
  putDraft(draft: ItineraryDraft): Promise<void>;

  getRevision(draftId: string, revision: number): Promise<ItineraryDraftRevision | null>;
  createRevision(revision: ItineraryDraftRevision): Promise<void>;

  getApplicationByHash(idempotencyHash: string): Promise<ItineraryDraftApplication | null>;
  getApplication(applicationId: string): Promise<ItineraryDraftApplication | null>;
  createApplication(application: ItineraryDraftApplication, idempotencyHash: string): Promise<void>;
  updateApplication(application: ItineraryDraftApplication): Promise<void>;

  getLineage(tripId: string, lineageKey: string): Promise<DraftLineageRecord | null>;
  createLineage(record: DraftLineageRecord): Promise<void>;
  deleteLineage(tripId: string, lineageKey: string): Promise<void>;

  createFeedback(feedback: ItineraryDraftFeedback): Promise<void>;
  enqueueEvent(event: DomainEvent): Promise<void>;
  audit(entry: DraftAuditEntry): Promise<void>;
  feed(entry: DraftFeedEntry): Promise<void>;

  loadLive(tripId: string): Promise<LiveTripRaw>;
  createItinerary(itinerary: Itinerary): Promise<void>;
  updateItinerary(itineraryId: string, patch: { dayThemes?: Record<string, string> | null; planMarkdown?: string | null }): Promise<void>;
  insertActivity(activity: Activity): Promise<void>;
  updateActivity(activityId: string, patch: Partial<Activity>): Promise<void>;
  deleteActivity(activityId: string): Promise<void>;
  insertDetail(detail: ItineraryDetail): Promise<void>;
  updateDetail(detailId: string, patch: Partial<ItineraryDetail>): Promise<void>;
  replaceChecklist(detailId: string, items: ItineraryChecklistItem[]): Promise<void>;
  deleteDetail(detailId: string): Promise<void>;
  /** An expense, vote or rating points at this activity: undo and removal must not delete it. */
  activityHasSharedState(activityId: string): Promise<boolean>;
}

export class DraftStoreConflict extends Error {
  constructor(public readonly what: 'revision' | 'application' | 'lineage' | 'feedback' | 'event') {
    super(`${what} already exists`);
  }
}

/** Stands in for a deleted author on a shared draft (`created_by` is required). */
export const FORMER_MEMBER_ID = '00000000-0000-0000-0000-000000000000';

export interface DraftListCursor {
  updatedAt: string;
  id: string;
}

export interface DomainEventClaim {
  event: DomainEvent;
  leaseOwner: string;
}

/** Non-transactional reads and the outbox, implemented by both adapters. */
export interface DraftStore {
  runItineraryDraftTransaction<T>(work: (tx: DraftTx) => Promise<T>): Promise<T>;
  /** The live trip, canonical itinerary, activities and details, read consistently without locking. */
  loadLiveTrip(tripId: string): Promise<LiveTripRaw>;
  getItineraryDraft(draftId: string): Promise<ItineraryDraft | null>;
  /**
   * Drafts of a trip the viewer may see, newest first. Visibility is part of the query: a private
   * draft of another author is never read, so it cannot leak through counts or cursors.
   */
  listItineraryDraftsForTrip(tripId: string, viewerUserId: string, options?: { limit?: number; cursor?: DraftListCursor | null }): Promise<{ drafts: ItineraryDraft[]; nextCursor: DraftListCursor | null }>;
  getItineraryDraftRevision(draftId: string, revision: number): Promise<ItineraryDraftRevision | null>;
  /** Newest first, without payloads' base snapshots. */
  listItineraryDraftRevisions(draftId: string, limit?: number): Promise<Array<Omit<ItineraryDraftRevision, 'baseSnapshot'>>>;
  listItineraryDraftApplications(draftId: string, limit?: number): Promise<ItineraryDraftApplication[]>;
  listItineraryDraftFeedback(draftId: string, afterSequence: number, limit?: number): Promise<ItineraryDraftFeedback[]>;
  /** Claims up to `limit` due events for `leaseSeconds`. A claimed event is invisible to others until the lease ends. */
  claimDomainEvents(leaseOwner: string, limit: number, leaseSeconds: number): Promise<DomainEvent[]>;
  completeDomainEvent(eventId: string, leaseOwner: string): Promise<void>;
  failDomainEvent(eventId: string, leaseOwner: string, error: string, retryAt: Date): Promise<void>;
  /** Data export: drafts the user created (any status) and the user's own feedback. */
  listDraftsByAuthor(userId: string): Promise<ItineraryDraft[]>;
  listFeedbackByAuthor(userId: string): Promise<ItineraryDraftFeedback[]>;
  /**
   * Account erasure: deletes the user's private drafts; on shared drafts, revisions, feedback and
   * apply receipts replaces the user's id with null ("Former member"). Returns records touched.
   */
  eraseDraftAuthor(userId: string): Promise<number>;
  /** Retention: removes dispatched outbox events older than `before`. */
  pruneDomainEvents(before: Date, limit: number): Promise<number>;
  /** Retention: removes discarded or superseded drafts last updated before `before`, with their children. */
  pruneItineraryDrafts(before: Date, limit: number): Promise<number>;
  /** Retention: deletes revisions other than the newest `keep` and those pinned by applications or forks. */
  pruneItineraryDraftRevisions(draftId: string, keep: number, pinned: number[]): Promise<number>;
}

/**
 * Application ids are derived from the idempotency hash, so a retried apply finds its receipt
 * by primary key on both adapters and a concurrent duplicate fails on create.
 */
export const applicationIdForHash = (idempotencyHash: string): string => {
  const hex = createHash('sha256').update(`application|${idempotencyHash}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
