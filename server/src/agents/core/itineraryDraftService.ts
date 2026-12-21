import { emitToAuthorizedTripRoom } from '../../socket/tripRoomAccess';
import { randomUUID } from 'crypto';
import { emailLineage, requireBookedEvidence, sourcedItems, validateSourceEvidence } from './sourceEvidence';
import * as db from '../../db';
import type { EstimatedItemType } from '../../db';
import { logInfo } from '../../logger';
import { getIo } from '../../socket';
import { SERVER_EVENTS } from '../../socket/messaging';
import { canonicalOperationHash, PlanningError } from '../../services/planningOperations';
import { isPastUtcDate } from '../../services/tripCreationChecks';
import { tripPlacesByIds } from '../../services/tripPlaceCatalog';
import { formatDurationMinutes } from '../../utils/duration';
import { isActivityType } from '../../utils/activityTypes';
import { normalizeItineraryStatus } from '../../utils/itineraryStatus';
import type {
  Activity,
  DomainEvent,
  DomainEventKind,
  DraftApplicationStep,
  DraftDiff,
  DraftItemFields,
  DraftOperation,
  DraftSource,
  DraftSuggestion,
  Itinerary,
  ItineraryChecklistItem,
  ItineraryDetail,
  ItineraryDraft,
  ItineraryDraftApplication,
  ItineraryDraftRevision,
  LiveProjection,
  WbBookingKind,
  WbItinerary,
  WbTarget,
} from '../../types';
import {
  applicationIdForHash,
  DraftStoreConflict,
  type BookingPatch,
  type BookingRecord,
  type DraftStore,
  type DraftTx,
  type LiveTripRaw,
  type TripPatch,
} from '../store/draftStoreTypes';
import { diffAgainstLive, fieldsForAdd } from './itineraryDiff';
import { addDaysIso, daysBetweenIso, storedDateForDay, toIsoDay, tripCalendar, validateItineraryPayload, type TripCalendar, type ValidationIssue } from './itinerarySchema';
import { mirrorTargets, SOURCE_TYPES, syncExpenseMirrors } from './bookingExpenses';
import { isBookingKind, joinLodgingNotes, LOCKED_STATUSES, projectLive, splitLodgingNotes, targetKey } from './liveProjection';

// The draft service (spec §5, plan tasks 1.13, 1.15–1.17). All business rules live here and run
// against the adapter-owned DraftTx, so Postgres and Firestore behave the same.

export const DRAFT_LIMITS = {
  openPerAuthorPerTrip: 5,
  openPerTrip: 20,
  /** Apply budget (Phase 0 record §0.5). */
  maxOperationsPerApply: 120,
  maxWritesPerApply: 400,
  maxApplyBytes: 4 * 1024 * 1024,
  undoWindowDays: 30,
  keepRevisions: 50,
} as const;

export interface DraftActor {
  userId: string;
  kind: 'human' | 'agent';
  grantId?: string | null;
  clientId?: string | null;
}

export class DraftValidationError extends PlanningError {
  constructor(public readonly issues: ValidationIssue[]) {
    super('INVALID_ITINERARY', 422, 'The itinerary does not match wb-itinerary/v1.');
  }
}

const store = (): DraftStore => db.itineraryDraftStore();
const nowIso = (): string => new Date().toISOString();
const notFound = (): PlanningError => new PlanningError('DRAFT_NOT_FOUND', 404, 'Draft not found.');

/** Pushes a live refresh signal to the author's own open sessions without leaking private drafts to the trip room. */
const notifyPrivateDraftChanged = (tripId: string, userId: string): void => {
  getIo()?.to(`user:${userId}`).emit(SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED, { tripId });
};

/** A private draft exists only for its author: everyone else gets "not found". */
export const canViewDraft = (draft: ItineraryDraft, userId: string): boolean =>
  draft.visibility === 'group' || draft.createdBy === userId;

const isClosed = (draft: ItineraryDraft): boolean => draft.status === 'discarded' || draft.status === 'superseded';

const runTx = async <T>(work: (tx: DraftTx) => Promise<T>): Promise<T> => {
  try {
    return await store().runItineraryDraftTransaction(work);
  } catch (error) {
    if (error instanceof DraftStoreConflict) {
      if (error.what === 'lineage') throw new PlanningError('ALREADY_APPLIED_ELSEWHERE', 409, 'Another draft added the same item just now. Refresh and review again.');
      throw new PlanningError('CONCURRENT_UPDATE', 409, 'Someone changed this draft at the same time. Refresh and try again.');
    }
    throw error;
  }
};

const requireMember = async (tx: DraftTx, tripId: string, userId: string): Promise<{ groupId: string }> => {
  const access = await tx.memberAccess(tripId, userId);
  if (!access) throw new PlanningError('TRIP_FORBIDDEN', 404, 'Trip not found.');
  return access;
};

const loadVisibleDraft = async (tx: DraftTx, draftId: string, tripId: string, userId: string): Promise<ItineraryDraft> => {
  const draft = await tx.getDraft(draftId);
  if (!draft || draft.tripId !== tripId || !canViewDraft(draft, userId)) throw notFound();
  return draft;
};

const validate = async (tripId: string, payload: unknown): Promise<WbItinerary> => {
  const trip = await db.getTripById(tripId);
  if (!trip) throw new PlanningError('TRIP_FORBIDDEN', 404, 'Trip not found.');
  const result = validateItineraryPayload(payload, trip);
  if (!result.ok) throw new DraftValidationError(result.issues);
  validateSourceEvidence(result.value);
  const destinations = result.value.tripChanges?.destinations;
  if (!destinations?.length) return result.value;
  // The name a person reads must be the place the id stands for, whoever wrote the payload.
  const names = new Map((await tripPlacesByIds('', destinations.map((d) => d.locationId))).map((place) => [place.id, place.label]));
  const unknown = destinations.findIndex((d) => !names.has(d.locationId));
  if (unknown >= 0) throw new DraftValidationError([{ path: `tripChanges.destinations[${unknown}].locationId`, message: 'is not a known place; use propose_trip_changes with place names' }]);
  return { ...result.value, tripChanges: { ...result.value.tripChanges, destinations: destinations.map((d) => ({ locationId: d.locationId, name: names.get(d.locationId)! })) } };
};

const itemRefs = (payload: WbItinerary): string[] => [
  ...payload.days.flatMap((day) => day.items.map((item) => item.ref)),
  ...(payload.unscheduled ?? []).map((item) => item.ref),
  ...(payload.bookings ?? []).map((booking) => booking.ref),
];

/** Keeps each ref's server lineage key across revisions; new refs get a new key. */
export const assignLineage = (payload: WbItinerary, previous: Record<string, string> | null, userId = ''): Record<string, string> =>
  Object.fromEntries(sourcedItems(payload).map(item => [item.ref, previous?.[item.ref] ?? emailLineage(item, payload.tripId, userId) ?? `lin_${randomUUID()}`]));

const event = (kind: DomainEventKind, tripId: string, actorUserId: string, dedupeKey: string, payload: Record<string, unknown>): DomainEvent => {
  const createdAt = nowIso();
  return { id: randomUUID(), kind, tripId, actorUserId, payload, dedupeKey, createdAt, attempts: 0, nextAttemptAt: createdAt, dispatchedAt: null, lastError: null };
};

const author = (actor: DraftActor) => ({ kind: actor.kind, userId: actor.userId, grantId: actor.grantId ?? null, clientId: actor.clientId ?? null });

// ---------------------------------------------------------------------------
// Create, revise, restore, share, discard
// ---------------------------------------------------------------------------

export interface CreateDraftInput {
  payload: unknown;
  title?: string | null;
  source: DraftSource;
  suggestions?: DraftSuggestion[];
  forkedFrom?: ItineraryDraft['forkedFrom'];
  /** Lineage to start from (forks only). */
  lineage?: Record<string, string> | null;
  /** Deterministic id for an idempotent create: a retry returns the draft already made. */
  draftId?: string;
  /** With draftId: the request hash, so the same key used for a different request is a conflict. */
  operationHash?: string;
  /** Open drafts of the same author this one takes the place of: closed in the same transaction. */
  replaces?: (draft: ItineraryDraft) => boolean;
}

/** The author's open drafts a new one would close, after checking the caps as they will stand without them. */
const replacedDrafts = (active: ItineraryDraft[], userId: string, replaces?: CreateDraftInput['replaces']): ItineraryDraft[] => {
  const replaced = replaces ? active.filter((draft) => draft.createdBy === userId && replaces(draft)) : [];
  const remaining = active.filter((draft) => !replaced.includes(draft));
  if (remaining.length >= DRAFT_LIMITS.openPerTrip || remaining.filter((d) => d.createdBy === userId).length >= DRAFT_LIMITS.openPerAuthorPerTrip) {
    throw new PlanningError('DRAFT_LIMIT_REACHED', 409, 'This trip has too many open drafts. Apply or discard one first.');
  }
  return replaced;
};

/** Fails with DRAFT_LIMIT_REACHED when createDraft would, so a caller can check before paid work. */
export const assertDraftCapacity = async (actor: DraftActor, tripId: string, replaces?: CreateDraftInput['replaces']): Promise<void> => runTx(async (tx) => {
  await requireMember(tx, tripId, actor.userId);
  replacedDrafts(await tx.listActiveDrafts(tripId), actor.userId, replaces);
});

export const createDraft = async (actor: DraftActor, tripId: string, input: CreateDraftInput): Promise<{ draft: ItineraryDraft; revision: ItineraryDraftRevision; replayed?: boolean }> => {
  const payload = await validate(tripId, input.payload);
  if (payload.basedOnRevision !== null) throw new PlanningError('REVISION_CONFLICT', 409, 'A new draft must have basedOnRevision: null.');
  const created = await runTx(async (tx) => {
    const access = await requireMember(tx, tripId, actor.userId);
    if (input.draftId) {
      const existing = await tx.getDraft(input.draftId);
      if (existing) {
        const first = existing.tripId === tripId && existing.createdBy === actor.userId ? await tx.getRevision(existing.id, 1) : null;
        if (!first || (input.operationHash && first.operationHash && first.operationHash !== input.operationHash)) {
          throw new PlanningError('IDEMPOTENCY_CONFLICT', 409, 'This operation key was already used for a different request.');
        }
        return { draft: existing, revision: first, replayed: true };
      }
    }
    const replaced = replacedDrafts(await tx.listActiveDrafts(tripId), actor.userId, input.replaces);
    const live = projectLive(await tx.loadLive(tripId));
    // A fork copies what the group already reviewed; its own later changes are checked by addRevision.
    if (actor.kind === 'agent' && !input.forkedFrom) requireBookedEvidence(payload, null, live);
    const createdAt = nowIso();
    const draft: ItineraryDraft = {
      id: input.draftId ?? randomUUID(),
      tripId,
      groupId: access.groupId,
      title: (input.title ?? payload.summary ?? 'Itinerary draft').trim().slice(0, 200) || 'Itinerary draft',
      visibility: 'private',
      status: 'open',
      source: input.source,
      forkedFrom: input.forkedFrom ?? null,
      latestRevision: 1,
      createdBy: actor.userId,
      createdAt,
      updatedAt: createdAt,
      sharedAt: null,
      sharedBy: null,
      feedbackSequence: 0,
    };
    const revision: ItineraryDraftRevision = {
      draftId: draft.id,
      revision: 1,
      payload: { ...payload, basedOnRevision: null },
      lineage: assignLineage(payload, input.lineage ?? null, actor.userId),
      baseSnapshot: live,
      basePlanningRevision: live.planningRevision,
      suggestions: (input.suggestions ?? []).slice(0, 50),
      summary: payload.summary ?? null,
      author: author(actor),
      operationHash: input.operationHash ?? null,
      createdAt,
    };
    for (const old of replaced) await tx.putDraft({ ...old, status: 'superseded', updatedAt: createdAt });
    await tx.putDraft(draft);
    await tx.createRevision(revision);
    return { draft, revision };
  });
  if (!created.replayed) notifyPrivateDraftChanged(tripId, actor.userId);
  return created;
};

export const addRevision = async (
  actor: DraftActor,
  tripId: string,
  draftId: string,
  rawPayload: unknown,
  options: { operationHash?: string } = {},
): Promise<{ draft: ItineraryDraft; revision: ItineraryDraftRevision; replayed?: boolean }> => {
  const payload = await validate(tripId, rawPayload);
  const result = await runTx(async (tx) => {
    await requireMember(tx, tripId, actor.userId);
    const draft = await loadVisibleDraft(tx, draftId, tripId, actor.userId);
    if (isClosed(draft)) throw new PlanningError('DRAFT_CLOSED', 409, 'This draft was discarded.');
    if (options.operationHash && payload.basedOnRevision !== null && payload.basedOnRevision !== draft.latestRevision) {
      // A retry of a write that already landed (the response was lost): return that revision.
      const written = await tx.getRevision(draftId, payload.basedOnRevision + 1);
      if (written?.operationHash === options.operationHash && written.author.userId === actor.userId) return { draft, revision: written, replayed: true };
    }
    // A traveler approves what the group sees. Writing to a draft the group already sees would skip that.
    if (actor.kind === 'agent' && draft.visibility === 'group') {
      throw new PlanningError('DRAFT_SHARED', 409, 'The group can already see this draft, so an assistant cannot change it. Make a private copy with fork_itinerary_draft or start a new draft, and let the traveler share that one.');
    }
    if (payload.basedOnRevision !== draft.latestRevision) {
      throw new PlanningError('REVISION_CONFLICT', 409, `This draft is at revision ${draft.latestRevision}. Base your change on it.`);
    }
    const previous = await tx.getRevision(draftId, draft.latestRevision);
    const live = projectLive(await tx.loadLive(tripId));
    if (actor.kind === 'agent') requireBookedEvidence(payload, previous?.payload ?? null, live);
    const createdAt = nowIso();
    const revision: ItineraryDraftRevision = {
      draftId,
      revision: draft.latestRevision + 1,
      payload,
      lineage: assignLineage(payload, previous?.lineage ?? null, draft.createdBy),
      baseSnapshot: live,
      basePlanningRevision: live.planningRevision,
      suggestions: previous?.suggestions ?? [],
      summary: payload.summary ?? null,
      author: author(actor),
      operationHash: options.operationHash ?? null,
      createdAt,
    };
    const updated: ItineraryDraft = { ...draft, latestRevision: revision.revision, updatedAt: createdAt, status: draft.status === 'applied' ? 'open' : draft.status };
    await tx.createRevision(revision);
    await tx.putDraft(updated);
    if (draft.visibility === 'group') {
      await tx.enqueueEvent(event('itinerary_draft_revised', tripId, actor.userId, `revised:${draftId}:${revision.revision}`, { draftId, revision: revision.revision }));
    }
    return { draft: updated, revision };
  });
  if (!result.replayed && result.draft.visibility === 'private') {
    notifyPrivateDraftChanged(tripId, actor.userId);
  }
  return result;
};

/** Restoring writes a new revision with an old revision's content; history is never rewritten. */
export const restoreRevision = async (actor: DraftActor, tripId: string, draftId: string, revision: number) => {
  const old = await store().getItineraryDraftRevision(draftId, revision);
  const draft = await store().getItineraryDraft(draftId);
  if (!old || !draft || draft.tripId !== tripId || !canViewDraft(draft, actor.userId)) throw notFound();
  return addRevision(actor, tripId, draftId, { ...old.payload, basedOnRevision: draft.latestRevision });
};

/**
 * Forks a shared draft (spec §5.2): a new private draft whose first revision is the source
 * revision's content. Only server lineage keys carry over, so the fork and its source recognize
 * the same logical items (and cannot both add one); approvals, history and comments do not.
 * The fork keeps its own copy of the content, so pruning the source never affects it.
 */
export const forkDraft = async (actor: DraftActor, tripId: string, sourceDraftId: string, revisionNumber: number, operationKey: string, forkSource: DraftSource = { kind: 'human' }) => {
  const source = await store().getItineraryDraft(sourceDraftId);
  if (!source || source.tripId !== tripId || !canViewDraft(source, actor.userId)) throw notFound();
  if (source.visibility !== 'group') throw new PlanningError('DRAFT_FORBIDDEN', 403, 'Only a shared draft can be forked.');
  const revision = await store().getItineraryDraftRevision(sourceDraftId, revisionNumber);
  if (!revision) throw new PlanningError('REVISION_NOT_FOUND', 404, 'Revision not found.');
  const draftId = applicationIdForHash(canonicalOperationHash({ fork: sourceDraftId, actor: actor.userId, operationKey }));
  return createDraft(actor, tripId, {
    payload: { ...revision.payload, basedOnRevision: null },
    title: `${source.title} (fork)`.slice(0, 200),
    source: forkSource,
    suggestions: revision.suggestions,
    forkedFrom: { draftId: sourceDraftId, revision: revisionNumber },
    lineage: revision.lineage,
    draftId,
  });
};

/** Only a person shares a draft. `reviewedRevision` is the latest revision they were shown: sharing stops if there is a newer one. */
export const shareDraft = async (actor: DraftActor, tripId: string, draftId: string, reviewedRevision?: number): Promise<ItineraryDraft> => runTx(async (tx) => {
  if (actor.kind !== 'human') throw new PlanningError('HUMAN_REVIEW_REQUIRED', 403, 'Only a traveler can share a draft, in WanderBunnies.');
  await requireMember(tx, tripId, actor.userId);
  const draft = await loadVisibleDraft(tx, draftId, tripId, actor.userId);
  if (draft.createdBy !== actor.userId) throw new PlanningError('DRAFT_FORBIDDEN', 403, 'Only the author can share this draft.');
  if (isClosed(draft)) throw new PlanningError('DRAFT_CLOSED', 409, 'This draft was discarded.');
  if (draft.visibility === 'group') return draft; // one-way and idempotent
  if (reviewedRevision !== undefined && reviewedRevision !== draft.latestRevision) {
    throw new PlanningError('REVISION_CONFLICT', 409, 'This draft changed while you were reviewing it. Check the latest version, then share it.');
  }
  const at = nowIso();
  const shared: ItineraryDraft = { ...draft, visibility: 'group', sharedAt: at, sharedBy: actor.userId, updatedAt: at };
  await tx.putDraft(shared);
  await tx.feed({
    tripId, actorUserId: actor.userId, type: 'ITINERARY_DRAFT_SHARED', title: 'Itinerary draft shared',
    summary: `"${draft.title}" was shared for review`,
    // The connection is a label the client registered, not a verified claim about the model.
    metadata: { draftId, ...((draft.source.kind === 'mcp' || draft.source.kind === 'a2a') && draft.source.agentName ? { connection: draft.source.agentName } : {}) },
  });
  await tx.enqueueEvent(event('itinerary_draft_shared', tripId, actor.userId, `shared:${draftId}`, { draftId, revision: draft.latestRevision }));
  await tx.audit({ actorUserId: actor.userId, action: 'ITINERARY_DRAFT_SHARED', afterState: { tripId, draftId } });
  return shared;
});

export const discardDraft = async (actor: DraftActor, tripId: string, draftId: string): Promise<ItineraryDraft> => {
  const { draft, changed } = await runTx(async (tx) => {
    const access = await requireMember(tx, tripId, actor.userId);
    const current = await loadVisibleDraft(tx, draftId, tripId, actor.userId);
    const owner = current.visibility === 'group' ? await tx.groupOwnerId(access.groupId) : null;
    if (current.createdBy !== actor.userId && owner !== actor.userId) throw new PlanningError('DRAFT_FORBIDDEN', 403, 'Only the author or the group owner can discard this draft.');
    if (current.status === 'discarded') return { draft: current, changed: false };
    const discarded: ItineraryDraft = { ...current, status: 'discarded', updatedAt: nowIso() };
    await tx.putDraft(discarded);
    await tx.audit({ actorUserId: actor.userId, action: 'ITINERARY_DRAFT_DISCARDED', afterState: { tripId, draftId } });
    return { draft: discarded, changed: true };
  });
  if (changed) {
    if (draft.visibility === 'group') {
      const io = getIo();
      if (io) void emitToAuthorizedTripRoom(io, tripId, SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED, { tripId });
    } else {
      notifyPrivateDraftChanged(tripId, draft.createdBy);
    }
  }
  return draft;
};

// ---------------------------------------------------------------------------
// Reading and previewing
// ---------------------------------------------------------------------------

interface DiffContext {
  raw: LiveTripRaw;
  live: LiveProjection;
  calendar: TripCalendar;
  diff: DraftDiff;
}

const computeDiff = async (tx: DraftTx, draft: ItineraryDraft, revision: ItineraryDraftRevision): Promise<DiffContext> => {
  const raw = await tx.loadLive(draft.tripId);
  const live = projectLive(raw);
  const calendar = tripCalendar(raw.trip);
  const keys = [...new Set(Object.values(revision.lineage ?? {}))];
  const records = await Promise.all(keys.map((key) => tx.getLineage(draft.tripId, key)));
  const lineageTargets = new Map<string, WbTarget>();
  records.forEach((record) => { if (record) lineageTargets.set(record.lineageKey, record.target); });
  const destinationNames = revision.payload.tripChanges?.destinations?.length && live.trip?.locationIds.length
    ? (await tripPlacesByIds('', live.trip.locationIds)).map((place) => place.label) : [];
  const diff = diffAgainstLive({ draftId: draft.id, revision, live, calendar, lineageTargets, destinationNames });
  return { raw, live, calendar, diff };
};

export interface DraftView {
  draft: ItineraryDraft;
  revision: ItineraryDraftRevision;
  diff: DraftDiff;
}

/** The draft, one revision (default: latest) and its diff against the live trip now. */
export const previewDraft = async (actor: DraftActor, tripId: string, draftId: string, revisionNumber?: number | null): Promise<DraftView> =>
  runTx(async (tx) => {
    await requireMember(tx, tripId, actor.userId);
    const draft = await loadVisibleDraft(tx, draftId, tripId, actor.userId);
    const revision = await tx.getRevision(draftId, revisionNumber ?? draft.latestRevision);
    if (!revision) throw new PlanningError('REVISION_NOT_FOUND', 404, 'Revision not found.');
    const { diff } = await computeDiff(tx, draft, revision);
    return { draft, revision, diff };
  });

export const listDrafts = async (actor: DraftActor, tripId: string, cursor?: { updatedAt: string; id: string } | null, limit?: number, includeClosed = false) => {
  if (!(await db.ensureUserInTrip(tripId, actor.userId))) throw new PlanningError('TRIP_FORBIDDEN', 404, 'Trip not found.');
  return store().listItineraryDraftsForTrip(tripId, actor.userId, { cursor, limit, includeClosed });
};

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export interface ApplyRequest {
  revision: number;
  operationIds: string[];
  operationKey: string;
}

export interface ApplyResult {
  application: ItineraryDraftApplication;
  draft: ItineraryDraft;
  replayed: boolean;
  /** Selectable operations left after this apply. */
  remaining: number;
}

const writesFor = (op: DraftOperation, raw: LiveTripRaw): number => {
  const entries = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  switch (op.kind) {
    case 'add': return 2 + entries(op.changes.find((c) => c.field === 'entries')?.to);
    case 'remove': {
      const detail = raw.details.find((d) => d.id === op.target?.id);
      return 2 + (detail?.checklistItems?.length ?? 0);
    }
    case 'set_theme':
    case 'set_guide':
    case 'update_trip': return 1;
    default: {
      const entryChange = op.changes.find((c) => c.field === 'entries');
      return 1 + (entryChange ? entries(entryChange.from) + entries(entryChange.to) : 0);
    }
  }
};
const FIXED_WRITES_PER_APPLY = 12;

/** Normalized content of a live record, hashed for undo checks. */
const activityState = (a: Partial<Activity>) => ({
  name: a.name ?? '', date: String(a.date ?? '').slice(0, 10), startTime: a.startTime || null, duration: a.duration || null,
  activityType: a.activityType ?? null, startLocation: a.startLocation || null, lat: a.lat ?? null, lng: a.lng ?? null,
  notes: a.notes || null, estimatedCost: a.estimatedCost == null ? null : Number(a.estimatedCost), estimatedCostCurrency: a.estimatedCostCurrency ?? null,
  status: normalizeItineraryStatus(a.status), cost: Number(a.cost ?? 0), reference: a.reference || null,
  freeCancelBy: a.freeCancelBy || null, bookedOn: a.bookedOn || null,
});
const detailState = (d: Partial<ItineraryDetail>) => ({
  day: Number(d.day), time: d.time || null, activity: d.activity ?? '', kind: d.kind ?? 'activity', noteBody: d.noteBody || null,
  estimatedCost: d.estimatedCost == null ? null : Number(d.estimatedCost), estimatedCostCurrency: d.estimatedCostCurrency ?? null,
  entries: (d.checklistItems ?? []).slice().sort((a, b) => a.position - b.position).map((c) => [c.label, c.checkedBy ?? null]),
});
const bookingState = (b: Partial<BookingRecord>) => ({
  status: normalizeItineraryStatus(b.status), name: b.name ?? '', startDate: b.startDate || null, endDate: b.endDate || null,
  startTime: b.startTime || null, endTime: b.endTime || null, location: b.location || null, endLocation: b.endLocation || null,
  lat: b.lat ?? null, lng: b.lng ?? null, refundBy: b.refundBy || null,
  provider: b.provider || null, serviceNumber: b.serviceNumber || null, transferType: b.transferType || null, rooms: b.rooms ?? null,
  vehicle: b.vehicle || null, cost: Number(b.cost ?? 0), reference: b.reference || null, notes: b.notes || null,
});
const stateHash = (state: unknown): string => canonicalOperationHash(state);

/** The trip's own fields a draft can change, as undo writes them back. */
const tripDates = (trip: LiveTripRaw['trip']) => ({
  startDate: toIsoDay(trip.startDate), endDate: toIsoDay(trip.endDate), startMonth: trip.startMonth ?? null, startYear: trip.startYear ?? null, durationDays: trip.durationDays ?? null,
});
const tripPlaces = (trip: LiveTripRaw['trip']) => ({ locationIds: Array.isArray(trip.locationIds) ? trip.locationIds.map(String) : [] });

/** An item placed against a month-only trip's placeholder start, moved with it when real dates arrive. */
interface MovedItem { type: EstimatedItemType; id: string; from: { startDate: string; endDate: string }; to: { startDate: string; endDate: string } }
const movedDates = (item: { startDate: string; endDate: string }, days: number) => ({
  startDate: item.startDate ? addDaysIso(item.startDate, days) : '', endDate: item.endDate ? addDaysIso(item.endDate, days) : '',
});
const datesOf = (raw: LiveTripRaw, type: EstimatedItemType, id: string): { startDate: string; endDate: string } | null => {
  if (type === 'activity') {
    const activity = raw.activities.find((a) => a.id === id);
    return activity ? { startDate: String(activity.date ?? '').slice(0, 10), endDate: '' } : null;
  }
  const booking = (raw.bookings ?? []).find((b) => b.kind === type && b.id === id);
  return booking ? { startDate: booking.startDate, endDate: booking.endDate } : null;
};
const writeDates = (tx: DraftTx, type: EstimatedItemType, id: string, dates: { startDate: string; endDate: string }) =>
  type === 'activity' ? tx.updateActivity(id, { date: dates.startDate }) : tx.updateBooking(type, id, dates);

/** The booking fields undo writes back: everything a draft can change. */
const BOOKING_RESTORE_FIELDS = [
  'status', 'name', 'startDate', 'endDate', 'startTime', 'endTime', 'location', 'endLocation', 'lat', 'lng', 'coordinateSource',
  'refundBy', 'provider', 'serviceNumber', 'transferType', 'rooms', 'vehicle', 'cost', 'costPerNight', 'reference', 'notes',
] as const satisfies ReadonlyArray<keyof BookingPatch>;

const nightsBetween = (from: string, to: string): number => {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : 0;
};

/** The stored booking fields a draft change sets, from DraftItemFields values. */
const bookingPatch = (kind: WbBookingKind, fields: Partial<DraftItemFields>, current: BookingRecord | null): BookingPatch => {
  const patch: BookingPatch = {};
  const textOf = (value: unknown) => (value == null ? '' : String(value));
  if (kind === 'lodging' && fields.title !== undefined) patch.name = textOf(fields.title);
  if (fields.startDate !== undefined) patch.startDate = textOf(fields.startDate);
  if (fields.endDate !== undefined) patch.endDate = textOf(fields.endDate);
  if (fields.time !== undefined) patch.startTime = textOf(fields.time);
  if (fields.endTime !== undefined) patch.endTime = textOf(fields.endTime);
  if (fields.locationText !== undefined) patch.location = textOf(fields.locationText);
  if (fields.endLocationText !== undefined) patch.endLocation = textOf(fields.endLocationText);
  if (fields.provider !== undefined) patch.provider = textOf(fields.provider);
  if (fields.serviceNumber !== undefined) patch.serviceNumber = textOf(fields.serviceNumber);
  if (fields.transferType !== undefined) patch.transferType = textOf(fields.transferType) || 'Flight';
  if (fields.rooms !== undefined) patch.rooms = fields.rooms ?? 1;
  if (fields.vehicle !== undefined) patch.vehicle = textOf(fields.vehicle);
  if (fields.notes !== undefined) patch.notes = textOf(fields.notes);
  if (fields.status !== undefined) patch.status = normalizeItineraryStatus(fields.status ?? 'Proposed');
  if (fields.cost !== undefined) patch.cost = fields.cost ?? 0;
  if (fields.reference !== undefined) patch.reference = textOf(fields.reference);
  if (kind === 'lodging' && fields.freeCancelBy !== undefined) patch.refundBy = textOf(fields.freeCancelBy);
  if (kind === 'lodging' && (fields.lat !== undefined || fields.lng !== undefined)) {
    const lat = fields.lat !== undefined ? fields.lat : current?.lat ?? null;
    const lng = fields.lng !== undefined ? fields.lng : current?.lng ?? null;
    patch.lat = lat;
    patch.lng = lng;
    patch.coordinateSource = lat != null && lng != null ? 'agent' : null;
  }
  if (kind === 'lodging' && (fields.notes !== undefined || fields.reference !== undefined)) {
    // The confirmation number lives in a notes line (lodging has no column for it).
    const now = splitLodgingNotes(current?.notes);
    patch.notes = joinLodgingNotes(fields.notes !== undefined ? fields.notes ?? null : now.notes, fields.reference !== undefined ? fields.reference ?? null : now.reference);
    delete patch.reference;
  }
  if (kind === 'lodging' && (patch.cost !== undefined || patch.startDate !== undefined || patch.endDate !== undefined)) {
    const total = patch.cost ?? current?.cost ?? 0;
    const nights = nightsBetween(patch.startDate ?? current?.startDate ?? '', patch.endDate ?? current?.endDate ?? '');
    patch.costPerNight = nights > 0 ? Math.round((total / nights) * 100) / 100 : total;
  }
  return patch;
};

const newBooking = (kind: WbBookingKind, tripId: string, userId: string, travelerIds: string[], fields: DraftItemFields): BookingRecord => ({
  kind, id: randomUUID(), tripId, userId, status: 'Proposed', name: '', startDate: '', endDate: '', startTime: '', endTime: '',
  location: '', endLocation: '', provider: '', serviceNumber: '', transferType: kind === 'transfer' ? 'Flight' : '',
  rooms: kind === 'lodging' ? 1 : 0, vehicle: '', cost: 0, costPerNight: 0, refundBy: '', lat: null, lng: null, coordinateSource: null,
  reference: '', notes: '', travelerIds,
  ...bookingPatch(kind, fields, null),
});

/** The Activity fields a draft change sets, from DraftItemFields values. */
const activityPatch = (fields: Partial<DraftItemFields>, current: Activity | null, calendar: TripCalendar): Partial<Activity> => {
  const patch: Partial<Activity> = {};
  if (fields.title !== undefined) patch.name = String(fields.title ?? '');
  if (fields.day !== undefined) patch.date = storedDateForDay(fields.day, calendar);
  if (fields.time !== undefined) patch.startTime = fields.time ?? '';
  if (fields.durationMinutes !== undefined) patch.duration = formatDurationMinutes(fields.durationMinutes);
  if (fields.activityType !== undefined) patch.activityType = isActivityType(fields.activityType) ? fields.activityType : 'Tour';
  if (fields.locationText !== undefined) patch.startLocation = fields.locationText ?? '';
  if (fields.lat !== undefined || fields.lng !== undefined) {
    const lat = fields.lat !== undefined ? fields.lat : current?.lat ?? null;
    const lng = fields.lng !== undefined ? fields.lng : current?.lng ?? null;
    patch.lat = lat; patch.lng = lng;
    patch.coordinateSource = lat != null && lng != null ? 'agent' : null;
  }
  if (fields.notes !== undefined) patch.notes = fields.notes ?? '';
  if (fields.estimatedCost !== undefined) patch.estimatedCost = fields.estimatedCost;
  if (fields.estimatedCostCurrency !== undefined) patch.estimatedCostCurrency = fields.estimatedCostCurrency;
  if (fields.needsBooking !== undefined && fields.needsBooking !== null) {
    const status = current ? normalizeItineraryStatus(current.status) : 'Proposed';
    // Only Proposed ⇄ Needs Booking here; Booked comes only from an explicit status a person applies.
    if (status === 'Proposed' || status === 'Needs Booking') patch.status = fields.needsBooking ? 'Needs Booking' : 'Proposed';
  }
  if (fields.status === 'Booked') patch.status = 'Booked';
  if (fields.cost !== undefined) patch.cost = fields.cost ?? 0;
  if (fields.reference !== undefined) patch.reference = fields.reference ?? '';
  if (fields.freeCancelBy !== undefined) patch.freeCancelBy = fields.freeCancelBy ?? null;
  if (fields.bookedOn !== undefined) patch.bookedOn = fields.bookedOn ?? '';
  return patch;
};

const detailPatch = (fields: Partial<DraftItemFields>): Partial<ItineraryDetail> => {
  const patch: Partial<ItineraryDetail> = {};
  if (fields.title !== undefined) patch.activity = String(fields.title ?? '');
  if (fields.day !== undefined && fields.day !== null) patch.day = fields.day;
  if (fields.time !== undefined) patch.time = fields.time;
  if (fields.notes !== undefined) patch.noteBody = fields.notes;
  if (fields.estimatedCost !== undefined) patch.estimatedCost = fields.estimatedCost;
  if (fields.estimatedCostCurrency !== undefined) patch.estimatedCostCurrency = fields.estimatedCostCurrency;
  return patch;
};

/** New checklist entries; an entry whose label survives keeps its checked state. */
const mergeChecklist = (detailId: string, labels: string[], current: ItineraryChecklistItem[]): ItineraryChecklistItem[] => {
  const pool = current.slice();
  return labels.map((label, position) => {
    const index = pool.findIndex((item) => item.label === label);
    const kept = index >= 0 ? pool.splice(index, 1)[0] : null;
    return kept
      ? { ...kept, position }
      : { id: randomUUID(), detailId, position, label, checkedBy: null, checkedAt: null, createdAt: nowIso() };
  });
};

const changeMap = (op: DraftOperation): Partial<DraftItemFields> =>
  Object.fromEntries(op.changes.filter((c) => c.field !== 'theme' && c.field !== 'guide').map((c) => [c.field, c.to])) as Partial<DraftItemFields>;

const isDateStep = (step: DraftApplicationStep): boolean => step.kind === 'update_trip' && Boolean(step.before && 'startDate' in step.before);

export const applyDraft = async (actor: DraftActor, tripId: string, draftId: string, request: ApplyRequest): Promise<ApplyResult> => {
  const operationIds = [...new Set(request.operationIds)].sort();
  if (!operationIds.length) throw new PlanningError('NOTHING_SELECTED', 422, 'Choose at least one change to apply.');
  if (operationIds.length > DRAFT_LIMITS.maxOperationsPerApply) {
    throw new PlanningError('APPLY_SELECTION_TOO_LARGE', 413, `Apply at most ${DRAFT_LIMITS.maxOperationsPerApply} changes at a time, for example a few days at once.`);
  }
  const requestHash = canonicalOperationHash({ draftId, revision: request.revision, operationIds });
  const idempotencyHash = canonicalOperationHash({ actor: actor.userId, tripId, operationKey: request.operationKey });
  const applicationId = applicationIdForHash(idempotencyHash);
  const trip = await db.getTripById(tripId);
  const members = trip ? await db.listGroupMembers(trip.groupId, actor.userId).catch(() => []) : [];
  const travelerIds = (Array.isArray(members) ? members : [])
    .filter((m: any) => m?.id && String(m?.status || 'active') !== 'removed' && !m?.removedAt)
    .map((m: any) => String(m.id));

  // Only a month-only trip has these; read here because they live outside the draft transaction.
  const estimated = await db.listTripEstimatedItems(tripId);
  const isAdmin = (await db.getUserById(actor.userId))?.role === 'admin';

  const result = await runTx(async (tx): Promise<ApplyResult & { currenciesByTarget?: Map<string, string | null> }> => {
    await requireMember(tx, tripId, actor.userId);
    const draft = await loadVisibleDraft(tx, draftId, tripId, actor.userId);
    const existing = await tx.getApplication(applicationId);
    if (existing) {
      if (existing.requestHash !== requestHash || existing.draftId !== draftId) {
        throw new PlanningError('IDEMPOTENCY_CONFLICT', 409, 'This operation key was already used for a different apply.');
      }
      return { application: existing, draft, replayed: true, remaining: -1 };
    }
    if (isClosed(draft)) throw new PlanningError('DRAFT_CLOSED', 409, 'This draft was discarded.');
    const revision = await tx.getRevision(draftId, request.revision);
    if (!revision) throw new PlanningError('REVISION_NOT_FOUND', 404, 'Revision not found.');
    const { raw, calendar, diff } = await computeDiff(tx, draft, revision);

    const byId = new Map(diff.operations.map((op) => [op.id, op]));
    const missing = operationIds.filter((id) => !byId.has(id));
    if (missing.length) throw new PlanningError('OPERATIONS_STALE', 409, 'The trip or the draft changed. Review the refreshed changes and apply again.');
    const selected = operationIds.map((id) => byId.get(id)!);
    if (selected.some((op) => !op.selectable)) throw new PlanningError('OPERATION_NOT_APPLICABLE', 409, 'A selected change cannot be applied (it conflicts with a booked or deleted item).');
    if (actor.kind !== 'human' && selected.some((op) => op.requiresHuman)) {
      throw new PlanningError('HUMAN_REVIEW_REQUIRED', 403, 'Removals, bookings, real costs and changes to booked items need a person to review and apply them in the app.');
    }
    const newDates = selected.some((op) => op.tripField === 'dates') ? revision.payload.tripChanges : null;
    if (newDates) {
      // Every other change in the draft was placed against the old dates.
      if (selected.some((op) => !op.tripField)) throw new PlanningError('TRIP_DATES_FIRST', 409, 'Apply the new trip dates on their own, then review the other changes again.');
      if (!isAdmin && isPastUtcDate(newDates.endDate)) throw new PlanningError('PAST_TRIP_DATE', 403, 'A trip cannot be moved to end in the past.');
    }
    const writes = FIXED_WRITES_PER_APPLY + (newDates ? estimated.length : 0) + selected.reduce((sum, op) => sum + writesFor(op, raw), 0);
    const bytes = Buffer.byteLength(JSON.stringify(selected), 'utf8') * 2;
    if (writes > DRAFT_LIMITS.maxWritesPerApply || bytes > DRAFT_LIMITS.maxApplyBytes) {
      throw new PlanningError('APPLY_SELECTION_TOO_LARGE', 413, 'This selection is too large to apply at once. Apply a few days at a time.');
    }

    const activities = new Map(raw.activities.map((a) => [a.id, a]));
    const details = new Map(raw.details.map((d) => [d.id, d]));
    const bookings = new Map((raw.bookings ?? []).map((b) => [b.id, b]));
    // Every read happens before the first write (Firestore transactions require it).
    for (const op of selected) {
      if (op.kind === 'remove' && op.target?.type === 'activity' && await tx.activityHasSharedState(op.target.id)) {
        throw new PlanningError('ITEM_HAS_SHARED_STATE', 409, `"${op.title}" has expenses or ratings. Remove it from the trip page instead.`);
      }
    }

    const createdAt = nowIso();
    let itinerary: Itinerary | null = raw.itinerary;
    const needsItinerary = selected.some((op) => op.kind === 'set_theme' || op.kind === 'set_guide'
      || (op.kind === 'add' && op.itemKind !== 'activity' && !isBookingKind(op.itemKind)));
    if (!itinerary && needsItinerary) {
      itinerary = {
        id: randomUUID(), userId: actor.userId, tripId, destination: raw.trip.destination || raw.trip.name || 'Trip',
        days: calendar.durationDays, budget: null, createdAt, planMarkdown: null, dayThemes: null,
      };
      await tx.createItinerary(itinerary);
    }
    let themes: Record<string, string> = { ...(raw.itinerary?.dayThemes ?? {}) };
    let themesTouched = false;
    const steps: DraftApplicationStep[] = [];
    const currenciesByTarget = new Map<string, string | null>();
    const recordCurrency = (target: WbTarget, costCurrency: string | null | undefined) => {
      if (typeof costCurrency === 'string' && costCurrency.trim()) {
        currenciesByTarget.set(`${target.type}:${target.id}`, costCurrency.trim().toUpperCase());
      }
    };

    for (const op of selected) {
      if (op.tripField) {
        const proposed = revision.payload.tripChanges!;
        const target = { type: 'trip' as const, id: tripId };
        if (op.tripField === 'destinations') {
          const patch = { locationIds: proposed.destinations!.map((d) => d.locationId) };
          await tx.updateTrip(tripId, patch);
          steps.push({ operationId: op.id, kind: 'update_trip', target, ref: null, lineageKey: null, before: tripPlaces(raw.trip), afterHash: stateHash(patch) });
          continue;
        }
        const after = { startDate: proposed.startDate!, endDate: proposed.endDate!, startMonth: null, startYear: null, durationDays: null };
        await tx.updateTrip(tripId, after);
        const days = calendar.mode === 'month' && calendar.startDate ? daysBetweenIso(calendar.startDate, after.startDate) : 0;
        const moved: MovedItem[] = [];
        for (const { type, id } of days ? estimated : []) {
          const from = datesOf(raw, type, id);
          if (!from?.startDate) continue;
          const to = movedDates(from, days);
          await writeDates(tx, type, id, to);
          moved.push({ type, id, from, to });
        }
        steps.push({ operationId: op.id, kind: 'update_trip', target, ref: null, lineageKey: null, before: { ...tripDates(raw.trip), moved, estimated }, afterHash: stateHash(after) });
        continue;
      }
      if (op.kind === 'add') {
        const fields = fieldsForAdd(op);
        const lineageKey = op.ref ? revision.lineage[op.ref] ?? null : null;
        let target: WbTarget;
        let afterHash: string;
        if (isBookingKind(op.itemKind)) {
          const booking = newBooking(op.itemKind, tripId, actor.userId, travelerIds, fields);
          await tx.insertBooking(booking);
          bookings.set(booking.id, booking);
          target = { type: op.itemKind, id: booking.id };
          recordCurrency(target, fields.costCurrency);
          afterHash = stateHash(bookingState(booking));
        } else if (op.itemKind === 'activity') {
          const activity: Activity = {
            id: randomUUID(), userId: actor.userId, tripId, status: 'Proposed', activityType: 'Tour', date: '', name: '',
            startLocation: '', startTime: '', duration: '', cost: 0, freeCancelBy: null, bookedOn: '', reference: '', notes: '',
            paidBy: [], travelerIds, createdAt, dayPosition: fields.position ?? null,
            estimatedCost: null, estimatedCostCurrency: null, lat: null, lng: null, coordinateSource: null,
            ...activityPatch(fields, null, calendar),
          };
          if (fields.needsBooking) activity.status = 'Needs Booking';
          await tx.insertActivity(activity);
          target = { type: 'activity', id: activity.id };
          recordCurrency(target, fields.costCurrency);
          afterHash = stateHash(activityState(activity));
        } else {
          const id = randomUUID();
          const detail: ItineraryDetail = {
            id, itineraryId: itinerary!.id, day: fields.day ?? 1, time: fields.time, activity: fields.title, cost: null,
            kind: op.itemKind ?? 'note', placeId: null, noteBody: fields.notes, position: fields.position ?? 0,
            estimatedCost: op.itemKind === 'place' ? fields.estimatedCost : null,
            estimatedCostCurrency: op.itemKind === 'place' ? fields.estimatedCostCurrency : null,
            checklistItems: op.itemKind === 'checklist' ? mergeChecklist(id, fields.entries ?? [], []) : [],
          };
          await tx.insertDetail(detail);
          target = { type: 'itinerary_detail', id };
          afterHash = stateHash(detailState(detail));
        }
        if (lineageKey) {
          await tx.createLineage({ tripId, lineageKey, target, draftId, applicationId, createdAt });
        }
        steps.push({ operationId: op.id, kind: 'add', target, ref: op.ref, lineageKey, before: null, afterHash });
      } else if ((op.kind === 'update' || op.kind === 'conflict') && op.target) {
        const fields = changeMap(op);
        if (isBookingKind(op.target.type)) {
          const current = bookings.get(op.target.id)!;
          const patch = bookingPatch(op.target.type, fields, current);
          await tx.updateBooking(op.target.type, current.id, patch);
          const after = { ...current, ...patch };
          bookings.set(current.id, after);
          recordCurrency(op.target, fields.costCurrency);
          steps.push({ operationId: op.id, kind: 'update', target: op.target, ref: op.ref, lineageKey: null, before: { ...current }, afterHash: stateHash(bookingState(after)) });
        } else if (op.target.type === 'activity') {
          const current = activities.get(op.target.id)!;
          const patch = activityPatch(fields, current, calendar);
          await tx.updateActivity(current.id, patch);
          const after = { ...current, ...patch };
          activities.set(current.id, after);
          recordCurrency(op.target, fields.costCurrency);
          steps.push({ operationId: op.id, kind: 'update', target: op.target, ref: op.ref, lineageKey: null, before: { ...current }, afterHash: stateHash(activityState(after)) });
        } else {
          const current = details.get(op.target.id)!;
          const patch = detailPatch(fields);
          await tx.updateDetail(current.id, patch);
          let checklistItems = current.checklistItems ?? [];
          if (fields.entries !== undefined) {
            checklistItems = mergeChecklist(current.id, fields.entries ?? [], checklistItems);
            await tx.replaceChecklist(current.id, checklistItems);
          }
          const after = { ...current, ...patch, checklistItems };
          details.set(current.id, after);
          steps.push({ operationId: op.id, kind: 'update', target: op.target, ref: op.ref, lineageKey: null, before: { ...current }, afterHash: stateHash(detailState(after)) });
        }
      } else if (op.kind === 'remove' && op.target) {
        if (isBookingKind(op.target.type)) {
          throw new PlanningError('OPERATION_NOT_APPLICABLE', 409, 'Remove lodging, transfers and car rentals from the trip page.');
        } else if (op.target.type === 'activity') {
          const current = activities.get(op.target.id)!;
          await tx.deleteActivity(current.id);
          steps.push({ operationId: op.id, kind: 'remove', target: op.target, ref: null, lineageKey: null, before: { ...current }, afterHash: stateHash(null) });
        } else {
          const current = details.get(op.target.id)!;
          await tx.deleteDetail(current.id);
          steps.push({ operationId: op.id, kind: 'remove', target: op.target, ref: null, lineageKey: null, before: { ...current }, afterHash: stateHash(null) });
        }
      } else if (op.kind === 'set_theme' || (op.kind === 'conflict' && op.changes[0]?.field === 'theme')) {
        const to = op.changes[0]?.to as string | null;
        const key = String(op.day);
        const before = themes[key] ?? null;
        themes = { ...themes };
        if (to) themes[key] = to; else delete themes[key];
        themesTouched = true;
        steps.push({ operationId: op.id, kind: 'set_theme', target: { type: 'itinerary', id: itinerary!.id }, ref: null, lineageKey: null, before: { day: op.day, theme: before }, afterHash: stateHash(to ?? null) });
      } else if (op.kind === 'set_guide' || (op.kind === 'conflict' && op.changes[0]?.field === 'guide')) {
        const to = op.changes[0]?.to as string | null;
        await tx.updateItinerary(itinerary!.id, { planMarkdown: to });
        steps.push({ operationId: op.id, kind: 'set_guide', target: { type: 'itinerary', id: itinerary!.id }, ref: null, lineageKey: null, before: { planMarkdown: raw.itinerary?.planMarkdown ?? null }, afterHash: stateHash(to ?? null) });
      }
    }
    if (themesTouched && itinerary) {
      await tx.updateItinerary(itinerary.id, { dayThemes: Object.keys(themes).length ? themes : null });
    }

    const application: ItineraryDraftApplication = {
      id: applicationId, draftId, tripId, revision: request.revision, actorUserId: actor.userId, grantId: actor.grantId ?? null,
      operationKey: request.operationKey, requestHash, operationIds, steps, createdAt, undoneAt: null, undoneBy: null,
    };
    await tx.createApplication(application, idempotencyHash);
    const remaining = diff.operations.filter((op) => op.selectable && !operationIds.includes(op.id)).length;
    const updated: ItineraryDraft = { ...draft, status: remaining ? 'partially_applied' : 'applied', updatedAt: createdAt };
    await tx.putDraft(updated);
    await tx.audit({ actorUserId: actor.userId, action: 'ITINERARY_DRAFT_APPLIED', afterState: { tripId, draftId, applicationId, revision: request.revision, operations: operationIds.length } });
    await tx.feed({
      tripId, actorUserId: actor.userId, type: 'ITINERARY_ITEM_UPDATED', title: 'Itinerary updated',
      // No draft content here: a private draft's title or items must not reach the group feed.
      summary: `${steps.length} itinerary change${steps.length === 1 ? '' : 's'} applied`,
      metadata: { applicationId, ...(draft.visibility === 'group' && (draft.source.kind === 'mcp' || draft.source.kind === 'a2a') && draft.source.agentName ? { connection: draft.source.agentName } : {}) },
    });
    await tx.enqueueEvent(event('itinerary_draft_applied', tripId, actor.userId, `applied:${applicationId}`, {
      draftId, applicationId, changes: steps.length, visibility: draft.visibility,
      // An assistant applied this on the person's behalf: the notification names both. The name is the client's own label.
      ...(actor.kind === 'agent' ? { viaConnection: draft.source.agentName ?? 'an assistant' } : {}),
    }));
    return { application, draft: updated, replayed: false, remaining, currenciesByTarget };
  });
  if (!result.replayed) {
    logInfo(`[itinerary-drafts] applied ${operationIds.length} change(s) to trip ${tripId} from draft ${draftId}`);
    if (trip) await syncExpenseMirrors({ tripId, groupId: trip.groupId, userId: actor.userId }, mirrorTargets(result.application.steps), runTx, result.currenciesByTarget);
    // The dates are real now, so nothing is waiting to move with them.
    if (estimated.length && result.application.steps.some(isDateStep)) await db.clearTripEstimatedItems(tripId);
  }
  const { currenciesByTarget: _ignored, ...publicResult } = result;
  return publicResult;
};

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

export interface UndoBlocker {
  operationId: string;
  target: DraftApplicationStep['target'];
  reason: 'CHANGED_SINCE' | 'PROTECTED' | 'HAS_SHARED_STATE' | 'RECREATED';
}

export class UndoConflictError extends PlanningError {
  constructor(public readonly blockers: UndoBlocker[]) {
    super('UNDO_CONFLICT', 409, 'Some applied changes were edited since. Nothing was undone.');
  }
}

export const undoApplication = async (actor: DraftActor, tripId: string, draftId: string, applicationId: string): Promise<ItineraryDraftApplication> => {
  const undone = await undoInTransaction(actor, tripId, draftId, applicationId);
  const estimated = undone.steps.find(isDateStep)?.before?.estimated as Array<{ type: EstimatedItemType; id: string }> | undefined;
  if (estimated?.length) await db.addTripEstimatedItems(tripId, estimated);
  const trip = await db.getTripById(tripId);
  if (trip) await syncExpenseMirrors({ tripId, groupId: trip.groupId, userId: actor.userId }, mirrorTargets(undone.steps), runTx);
  return undone;
};

const undoInTransaction = async (actor: DraftActor, tripId: string, draftId: string, applicationId: string): Promise<ItineraryDraftApplication> =>
  runTx(async (tx) => {
    await requireMember(tx, tripId, actor.userId);
    const draft = await loadVisibleDraft(tx, draftId, tripId, actor.userId);
    const application = await tx.getApplication(applicationId);
    if (!application || application.draftId !== draftId) throw new PlanningError('APPLICATION_NOT_FOUND', 404, 'Applied change not found.');
    if (application.undoneAt) return application;
    if (Date.now() - Date.parse(application.createdAt) > DRAFT_LIMITS.undoWindowDays * 86400_000) {
      throw new PlanningError('UNDO_EXPIRED', 409, `Undo is available for ${DRAFT_LIMITS.undoWindowDays} days after applying.`);
    }
    const raw = await tx.loadLive(tripId);
    const activities = new Map(raw.activities.map((a) => [a.id, a]));
    const details = new Map(raw.details.map((d) => [d.id, d]));
    const bookings = new Map((raw.bookings ?? []).map((b) => [b.id, b]));
    const blockers: UndoBlocker[] = [];
    const currentHash = (step: DraftApplicationStep): string => {
      if (step.kind === 'update_trip') return stateHash(isDateStep(step) ? tripDates(raw.trip) : tripPlaces(raw.trip));
      if (step.kind === 'set_theme') return stateHash(raw.itinerary?.dayThemes?.[String((step.before as { day: number }).day)] ?? null);
      if (step.kind === 'set_guide') return stateHash(raw.itinerary?.planMarkdown ?? null);
      if (step.target.type === 'activity') { const a = activities.get(step.target.id); return stateHash(a ? activityState(a) : null); }
      if (isBookingKind(step.target.type)) { const b = bookings.get(step.target.id); return stateHash(b ? bookingState(b) : null); }
      const d = details.get(step.target.id); return stateHash(d ? detailState(d) : null);
    };
    for (const step of application.steps) {
      if (step.kind === 'remove') {
        if (step.target.type === 'activity' ? activities.has(step.target.id) : details.has(step.target.id)) {
          blockers.push({ operationId: step.operationId, target: step.target, reason: 'RECREATED' });
        }
        continue;
      }
      if (currentHash(step) !== step.afterHash) { blockers.push({ operationId: step.operationId, target: step.target, reason: 'CHANGED_SINCE' }); continue; }
      if (step.target.type === 'activity' || isBookingKind(step.target.type)) {
        // Unchanged since the apply (checked above), so a Booked status here is the one the apply set.
        const current = step.target.type === 'activity' ? activities.get(step.target.id) : bookings.get(step.target.id);
        if (current && LOCKED_STATUSES.has(normalizeItineraryStatus(current.status))) {
          blockers.push({ operationId: step.operationId, target: step.target, reason: 'PROTECTED' });
        } else if (step.kind === 'add' && await tx.activityHasSharedState(step.target.id, SOURCE_TYPES[step.target.type])) {
          blockers.push({ operationId: step.operationId, target: step.target, reason: 'HAS_SHARED_STATE' });
        }
      }
    }
    if (blockers.length) throw new UndoConflictError(blockers);

    let themes: Record<string, string> = { ...(raw.itinerary?.dayThemes ?? {}) };
    let themesTouched = false;
    for (const step of application.steps.slice().reverse()) {
      if (step.kind === 'add') {
        if (step.target.type === 'activity') await tx.deleteActivity(step.target.id);
        else if (isBookingKind(step.target.type)) {
          if (step.target.type === 'lodging') {
            // Activities planned near this lodging lose the link (Postgres does this by foreign key).
            for (const activity of raw.activities) {
              if (activity.nearLodgingId === step.target.id) await tx.updateActivity(activity.id, { nearLodgingId: null });
            }
          }
          await tx.deleteBooking(step.target.type, step.target.id);
        } else await tx.deleteDetail(step.target.id);
        if (step.lineageKey) await tx.deleteLineage(tripId, step.lineageKey);
      } else if (step.kind === 'update' && step.before) {
        if (step.target.type === 'activity') {
          const before = step.before as unknown as Activity;
          await tx.updateActivity(step.target.id, {
            name: before.name, date: before.date, startTime: before.startTime, duration: before.duration, activityType: before.activityType,
            startLocation: before.startLocation, lat: before.lat ?? null, lng: before.lng ?? null, coordinateSource: before.coordinateSource ?? null,
            notes: before.notes ?? '', estimatedCost: before.estimatedCost ?? null, estimatedCostCurrency: before.estimatedCostCurrency ?? null, status: before.status,
            cost: Number(before.cost ?? 0), reference: before.reference ?? '',
          });
        } else if (isBookingKind(step.target.type)) {
          const before = step.before as unknown as BookingRecord;
          await tx.updateBooking(step.target.type, step.target.id, Object.fromEntries(BOOKING_RESTORE_FIELDS.map((field) => [field, before[field]])) as BookingPatch);
        } else {
          const before = step.before as unknown as ItineraryDetail;
          await tx.updateDetail(step.target.id, {
            day: before.day, time: before.time ?? null, activity: before.activity, noteBody: before.noteBody ?? null,
            estimatedCost: before.estimatedCost ?? null, estimatedCostCurrency: before.estimatedCostCurrency ?? null,
          });
          if (before.kind === 'checklist') await tx.replaceChecklist(step.target.id, before.checklistItems ?? []);
        }
      } else if (step.kind === 'remove' && step.before) {
        if (step.target.type === 'activity') await tx.insertActivity(step.before as unknown as Activity);
        else await tx.insertDetail(step.before as unknown as ItineraryDetail);
      } else if (step.kind === 'set_theme' && step.before) {
        const { day, theme } = step.before as { day: number; theme: string | null };
        themes = { ...themes };
        if (theme) themes[String(day)] = theme; else delete themes[String(day)];
        themesTouched = true;
      } else if (step.kind === 'update_trip' && step.before) {
        const { moved, estimated: _marked, ...before } = step.before as TripPatch & { moved?: MovedItem[]; estimated?: unknown };
        await tx.updateTrip(tripId, before);
        for (const item of moved ?? []) {
          const now = datesOf(raw, item.type, item.id);
          // Someone who has since moved the item chose that date; leave it.
          if (now && now.startDate === item.to.startDate && now.endDate === item.to.endDate) await writeDates(tx, item.type, item.id, item.from);
        }
      } else if (step.kind === 'set_guide' && step.before) {
        await tx.updateItinerary(step.target.id, { planMarkdown: (step.before as { planMarkdown: string | null }).planMarkdown });
      }
    }
    if (themesTouched && raw.itinerary) await tx.updateItinerary(raw.itinerary.id, { dayThemes: Object.keys(themes).length ? themes : null });

    const at = nowIso();
    const undone: ItineraryDraftApplication = { ...application, undoneAt: at, undoneBy: actor.userId };
    await tx.updateApplication(undone);
    await tx.putDraft({ ...draft, status: isClosed(draft) ? draft.status : 'open', updatedAt: at });
    await tx.audit({ actorUserId: actor.userId, action: 'ITINERARY_DRAFT_APPLICATION_UNDONE', afterState: { tripId, draftId, applicationId } });
    await tx.enqueueEvent(event('itinerary_draft_application_undone', tripId, actor.userId, `undone:${applicationId}`, { draftId, applicationId }));
    return undone;
  });

export const listApplications = async (actor: DraftActor, tripId: string, draftId: string): Promise<ItineraryDraftApplication[]> => {
  const draft = await store().getItineraryDraft(draftId);
  if (!draft || draft.tripId !== tripId || !canViewDraft(draft, actor.userId) || !(await db.ensureUserInTrip(tripId, actor.userId))) throw notFound();
  return store().listItineraryDraftApplications(draftId);
};

export const listRevisions = async (actor: DraftActor, tripId: string, draftId: string) => {
  const draft = await store().getItineraryDraft(draftId);
  if (!draft || draft.tripId !== tripId || !canViewDraft(draft, actor.userId) || !(await db.ensureUserInTrip(tripId, actor.userId))) throw notFound();
  return store().listItineraryDraftRevisions(draftId);
};

export { targetKey };

/**
 * A traveler left or was removed from a group (implementation plan 2.12): their private drafts on
 * that group's trips are discarded, since only they could see them and they can no longer reach
 * the trip. Shared drafts stay with the group.
 */
export const discardPrivateDraftsForRemovedTraveler = async (userId: string, groupId: string): Promise<number> => {
  const drafts = await store().listDraftsByAuthor(userId);
  let discarded = 0;
  for (const draft of drafts) {
    if (draft.groupId !== groupId || draft.visibility !== 'private' || draft.status === 'discarded') continue;
    await runTx(async (tx) => {
      const current = await tx.getDraft(draft.id);
      if (!current || current.visibility !== 'private' || current.status === 'discarded') return;
      await tx.putDraft({ ...current, status: 'discarded', updatedAt: nowIso() });
      await tx.audit({ actorUserId: userId, action: 'ITINERARY_DRAFT_DISCARDED', afterState: { tripId: current.tripId, draftId: current.id, reason: 'traveler_removed' } });
    });
    discarded += 1;
  }
  return discarded;
};
