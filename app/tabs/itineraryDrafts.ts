// Itinerary drafts: API helpers and types for the review screen, banner and paste import.
import type { WbSourceEvidence } from '../../server/src/types';
import type { TripReviewSchedule } from '../../server/src/types';
// Server: server/src/routes/itineraryDraftRoutes.ts (/api/trips/:id/itinerary-drafts).

export type DraftVisibility = 'private' | 'group';
export type DraftStatus = 'open' | 'partially_applied' | 'applied' | 'discarded' | 'superseded';

export type DraftSummary = {
  id: string;
  tripId: string;
  title: string;
  visibility: DraftVisibility;
  status: DraftStatus;
  source: { kind: string; agentName: string | null };
  forkedFrom: { draftId: string; revision: number } | null;
  latestRevision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  sharedAt: string | null;
};

export type WbItem = {
  source?: WbSourceEvidence | null;
  ref: string;
  kind: 'activity' | 'place' | 'note' | 'checklist';
  title: string;
  time?: string | null;
  notes?: string | null;
  estimatedCost?: number | null;
  estimatedCostCurrency?: string | null;
  durationMinutes?: number | null;
  needsBooking?: boolean | null;
  entries?: string[] | null;
  wbTarget?: { type: string; id: string } | null;
  [key: string]: unknown;
};

/** Lodging, a transfer or a car rental in a draft (the payload's `bookings`). */
export const BOOKING_KINDS = ['lodging', 'transfer', 'car_rental'] as const;
export type WbBookingKind = (typeof BOOKING_KINDS)[number];
export const isBookingKind = (kind: unknown): kind is WbBookingKind => (BOOKING_KINDS as readonly unknown[]).includes(kind);

export type WbBooking = {
  source?: WbSourceEvidence | null;
  ref: string;
  kind: WbBookingKind;
  title: string;
  status?: 'Proposed' | 'Needs Booking' | 'Booked' | null;
  cost?: number | null;
  costCurrency?: string | null;
  reference?: string | null;
  notes?: string | null;
  wbTarget?: { type: string; id: string } | null;
  [key: string]: unknown;
};

export type WbDay = { dayNumber: number | null; date: string | null; theme?: string | null; items: WbItem[] };

export type WbPayload = {
  schema: 'wb-itinerary/v1';
  tripId: string;
  basedOnRevision: number | null;
  summary?: string | null;
  tripGuideMarkdown?: string | null;
  days: WbDay[];
  unscheduled?: WbItem[];
  bookings?: WbBooking[];
  removals?: Array<{ wbTarget: { type: string; id: string }; reason?: string | null }>;
  tripChanges?: { startDate?: string | null; endDate?: string | null; destinations?: Array<{ locationId: string; name: string }> | null; reason?: string | null } | null;
  assumptions?: string[];
  openQuestions?: Array<{ id: string; text: string }>;
};

export type DraftRevision = {
  revision: number;
  payload: WbPayload;
  suggestions: Array<{ kind: 'transfer' | 'lodging' | 'car_rental'; title: string; details: Record<string, string | number | boolean | null> }>;
  summary: string | null;
  author: { kind: 'agent' | 'human'; userId: string | null };
  createdAt: string;
};

export type DraftChange = { field: string; from: unknown; to: unknown; base?: unknown };

export type DraftOperation = {
  id: string;
  kind: 'add' | 'update' | 'remove' | 'set_theme' | 'set_guide' | 'update_trip' | 'conflict';
  ref: string | null;
  target: { type: string; id: string } | null;
  itemKind: WbItem['kind'] | WbBookingKind | null;
  title: string;
  day: number | null;
  moved: boolean;
  requiresHuman: boolean;
  /** Why a person must apply it: it removes an item, or records a booking (Booked, a real cost, a confirmation number). */
  humanReason?: 'removal' | 'booking' | 'trip' | null;
  /** Set when the change is to the trip's own dates or destinations. */
  tripField?: 'dates' | 'destinations' | null;
  note?: string | null;
  selectable: boolean;
  conflict: { reason: 'PROTECTED' | 'CONCURRENT_EDIT' | 'DELETED_IN_LIVE' | 'UNKNOWN_TARGET' | 'KIND_MISMATCH'; fields?: string[] } | null;
  possibleDuplicateOf: { type: string; id: string } | null;
  changes: DraftChange[];
};

export type DraftDiff = {
  revision: number;
  planningRevision: string;
  summary: { added: number; updated: number; moved: number; removed: number; conflicts: number; other: number };
  operations: DraftOperation[];
};

export type DraftView = { draft: DraftSummary; revision: DraftRevision; diff: DraftDiff; dismissedOperationIds?: string[] };

export type DraftApplication = {
  id: string;
  revision: number;
  actorUserId: string | null;
  operationIds: string[];
  changes: Array<{ operationId: string; kind: string; target: { type: string; id: string } }>;
  createdAt: string;
  undoneAt: string | null;
};

export type DraftFeedback = {
  id: string;
  revision: number;
  sequence: number;
  itemRef: string | null;
  questionId: string | null;
  kind: 'reaction' | 'comment' | 'answer';
  authorUserId: string | null;
  value: string;
  createdAt: string;
  outdated: boolean;
};

export class DraftApiError extends Error {
  constructor(public status: number, public code: string | null, message: string, public details?: unknown) {
    super(message);
  }
}

type Fetcher = typeof fetch;
export type DraftApi = { backendUrl: string; headers: Record<string, string>; fetcher?: Fetcher };

const base = (api: DraftApi, tripId: string) => `${api.backendUrl}/api/trips/${encodeURIComponent(tripId)}/itinerary-drafts`;

const call = async <T>(api: DraftApi, url: string, init?: { method?: string; body?: unknown }): Promise<T> => {
  const fetcher = api.fetcher ?? fetch;
  const response = await fetcher(url, {
    method: init?.method ?? 'GET',
    headers: { ...api.headers, ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new DraftApiError(response.status, data?.code ?? null, data?.error ?? 'Something went wrong.', data?.issues ?? data?.blockers);
  }
  return data as T;
};

/** Drafts of a trip this person may see. Resolves to [] when the feature is off (404). */
export const fetchDrafts = async (api: DraftApi, tripId: string, includeClosed = false): Promise<DraftSummary[]> => {
  try {
    const drafts: DraftSummary[] = [];
    let cursor: string | null = null;
    do {
      const page: { drafts: DraftSummary[]; nextCursor?: string | null } = await call(api, `${base(api, tripId)}${includeClosed || cursor ? `?limit=100${includeClosed ? '&includeClosed=true' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}` : ''}`);
      drafts.push(...page.drafts);
      if (page.nextCursor === cursor) break;
      cursor = page.nextCursor ?? null;
    } while (cursor);
    return drafts;
  } catch (error) {
    if (error instanceof DraftApiError && error.status === 404) return [];
    throw error;
  }
};

export const fetchDraftView = (api: DraftApi, tripId: string, draftId: string, revision?: number | null) =>
  call<DraftView>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}${revision ? `?rev=${revision}` : ''}`);

export const decideDraftProposal = (api: DraftApi, tripId: string, draftId: string, revision: number, operationId: string, decision: 'dismissed' | 'restored') =>
  call(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/decisions`, { method: 'POST', body: { revision, operationId, decision } });

export const fetchDailyReview = (api: DraftApi, tripId: string) =>
  call<{ schedule: TripReviewSchedule | null }>(api, `${base(api, tripId)}/daily-review`);
export const saveDailyReview = (api: DraftApi, tripId: string, body: Pick<TripReviewSchedule, 'enabled' | 'time' | 'timezone'>) =>
  call<{ schedule: TripReviewSchedule }>(api, `${base(api, tripId)}/daily-review`, { method: 'PUT', body });

export const importDraftJson = (api: DraftApi, tripId: string, payload: unknown, title?: string) =>
  call<{ draft: DraftSummary; revision: DraftRevision }>(api, base(api, tripId), { method: 'POST', body: { payload, ...(title ? { title } : {}) } });

export const saveDraftRevision = (api: DraftApi, tripId: string, draftId: string, payload: WbPayload) =>
  call<{ draft: DraftSummary; revision: DraftRevision }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/revisions`, { method: 'POST', body: { payload } });

export const fetchDraftRevisions = (api: DraftApi, tripId: string, draftId: string) =>
  call<{ revisions: Array<{ revision: number; summary: string | null; author: { kind: string; userId: string | null }; createdAt: string }> }>(
    api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/revisions`);

export const restoreDraftRevision = (api: DraftApi, tripId: string, draftId: string, revision: number) =>
  call<{ draft: DraftSummary; revision: DraftRevision }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/restore`, { method: 'POST', body: { revision } });

/** `revision` is the latest revision the person was shown: the server refuses to share a newer one they have not seen. */
export const shareDraft = (api: DraftApi, tripId: string, draftId: string, revision: number) =>
  call<{ draft: DraftSummary }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/share`, { method: 'POST', body: { revision } });

export const discardDraft = (api: DraftApi, tripId: string, draftId: string) =>
  call<{ draft: DraftSummary }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/discard`, { method: 'POST', body: {} });

export const forkDraft = (api: DraftApi, tripId: string, draftId: string, revision: number, operationKey: string) =>
  call<{ draft: DraftSummary; revision: DraftRevision }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/fork`, { method: 'POST', body: { revision, operationKey } });

export const applyDraftOperations = (api: DraftApi, tripId: string, draftId: string, revision: number, operationIds: string[], operationKey: string) =>
  call<{ application: DraftApplication; replayed: boolean; draft: DraftSummary; diff: DraftDiff }>(
    api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/apply`, { method: 'POST', body: { revision, operationIds, operationKey } });

export const fetchDraftApplications = (api: DraftApi, tripId: string, draftId: string) =>
  call<{ applications: DraftApplication[] }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/applications`);

export const undoDraftApplication = (api: DraftApi, tripId: string, draftId: string, applicationId: string) =>
  call<{ application: DraftApplication }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/applications/${encodeURIComponent(applicationId)}/undo`, { method: 'POST', body: {} });

export const fetchDraftFeedback = (api: DraftApi, tripId: string, draftId: string) =>
  call<{ feedback: DraftFeedback[] }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/feedback`);

export const postDraftFeedback = (
  api: DraftApi, tripId: string, draftId: string,
  body: { revision: number; kind: DraftFeedback['kind']; itemRef?: string | null; questionId?: string | null; value: string | 1 | -1 },
) => call<{ feedback: DraftFeedback }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/feedback`, { method: 'POST', body });

/** A one-use key so a retried apply (lost response) never applies twice. */
export const newOperationKey = (): string =>
  `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;

// ---------------------------------------------------------------------------
// Pure helpers used by the review screen (unit-tested).
// ---------------------------------------------------------------------------

const formatMoney = (value: number, currency?: string | null): string => {
  const code = (currency || '').toUpperCase();
  try {
    return code ? new Intl.NumberFormat(undefined, { style: 'currency', currency: code, maximumFractionDigits: value % 1 ? 2 : 0 }).format(value) : String(value);
  } catch {
    return `${value} ${code}`.trim();
  }
};

/** "est. €22" — an estimate, never shown as a cost. */
export const formatEstimate = (amount: unknown, currency?: string | null): string | null => {
  const value = typeof amount === 'number' ? amount : Number.NaN;
  if (!Number.isFinite(value)) return null;
  return `est. ${formatMoney(value, currency)}`;
};

/** "€900" — what a confirmation says something cost. */
export const formatCost = (amount: unknown, currency?: string | null): string | null => {
  const value = typeof amount === 'number' ? amount : Number.NaN;
  return Number.isFinite(value) && value > 0 ? formatMoney(value, currency) : null;
};

export const OPERATION_LABELS: Record<DraftOperation['kind'], string> = {
  add: 'New',
  update: 'Change',
  remove: 'Remove',
  set_theme: 'Day theme',
  set_guide: 'Trip guide',
  update_trip: 'Trip change',
  conflict: 'Conflict',
};

export const CONFLICT_LABELS: Record<NonNullable<DraftOperation['conflict']>['reason'], string> = {
  PROTECTED: 'Booked, completed or cancelled — cannot change this way',
  CONCURRENT_EDIT: 'Changed in the trip since',
  DELETED_IN_LIVE: 'Deleted from the trip',
  UNKNOWN_TARGET: 'Not found in this trip',
  KIND_MISMATCH: 'Cannot change this kind of item',
};

export const isBookingOperation = (op: DraftOperation): boolean => isBookingKind(op.itemKind) || isBookingKind(op.target?.type);

/**
 * Operations grouped by day (null = unscheduled or trip-wide), in day order. Lodging, transfers and
 * car rentals come first, in their own group, since they span days.
 */
export const groupOperationsByDay = (operations: DraftOperation[]): Array<{ day: number | null; bookings?: boolean; operations: DraftOperation[] }> => {
  const bookings = operations.filter(isBookingOperation);
  const groups = new Map<number | null, DraftOperation[]>();
  for (const op of operations) if (!isBookingOperation(op)) groups.set(op.day, [...(groups.get(op.day) ?? []), op]);
  const days = [...groups.entries()]
    .sort(([a], [b]) => (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER))
    .map(([day, ops]) => ({ day, operations: ops }));
  return bookings.length ? [{ day: null, bookings: true, operations: bookings }, ...days] : days;
};

/** A change only a person may apply because it removes something; these are opt-in. */
export const isRemoval = (op: DraftOperation): boolean =>
  op.requiresHuman && (op.humanReason === 'removal' || (op.humanReason == null && op.kind === 'remove'));

/** New trip dates renumber the days every other change was placed on, so they are applied on their own. */
export const isTripDates = (op: DraftOperation): boolean => op.tripField === 'dates';

/** Adds or removes one change from a selection, keeping new trip dates apart from item changes. */
export const toggleSelection = (operations: DraftOperation[], selected: ReadonlySet<string>, op: DraftOperation): Set<string> => {
  const next = new Set(selected);
  if (next.delete(op.id)) return next;
  const byId = new Map(operations.map((candidate) => [candidate.id, candidate]));
  for (const id of selected) {
    const other = byId.get(id);
    if (other && ((isTripDates(op) && !other.tripField) || (!op.tripField && isTripDates(other)))) next.delete(id);
  }
  return next.add(op.id);
};

/**
 * Selectable operation ids. New trip dates are opt-in. A concurrent-edit conflict is opt-in ("use draft value") and so is a
 * removal; a booking (Booked, a cost, a confirmation number) is preselected, since the person
 * reviewing it is the one accepting it.
 */
export const defaultSelection = (operations: DraftOperation[]): string[] =>
  operations.filter((op) => op.selectable && op.kind !== 'conflict' && !isRemoval(op) && !isTripDates(op)).map((op) => op.id);

// A Map rather than an object literal: the theme check reads `position: '…'` as a style.
const FIELD_LABELS = new Map<string, string>([
  ['title', 'Name'], ['day', 'Day'], ['time', 'Time'], ['durationMinutes', 'Minutes'], ['activityType', 'Type'], ['locationText', 'Place'],
  ['notes', 'Notes'], ['estimatedCost', 'Estimate'], ['estimatedCostCurrency', 'Estimate currency'], ['needsBooking', 'Needs booking'],
  ['entries', 'List'], ['theme', 'Theme'], ['guide', 'Guide'], ['lat', 'Latitude'], ['lng', 'Longitude'], ['position', 'Order'],
  ['startDate', 'From'], ['endDate', 'To'], ['endTime', 'Arrives'], ['endLocationText', 'To place'], ['provider', 'Company'],
  ['serviceNumber', 'Number'], ['transferType', 'Type'], ['rooms', 'Rooms'], ['vehicle', 'Vehicle'], ['status', 'Status'],
  ['cost', 'Cost'], ['costCurrency', 'Currency'], ['reference', 'Confirmation'], ['freeCancelBy', 'Free cancel by'], ['bookedOn', 'Booked on'],
  ['destinations', 'Destinations'],
]);

export const describeChange = (change: DraftChange): string => {
  const show = (value: unknown): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (Array.isArray(value)) return value.join(', ');
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    return String(value);
  };
  return `${FIELD_LABELS.get(change.field) ?? change.field}: ${show(change.from)} → ${show(change.to)}`;
};

/** The lines that say what a change does. New trip dates show only the date that moves, as the trip's start or end. */
export const describeChanges = (op: DraftOperation): string[] =>
  op.tripField === 'dates'
    ? op.changes.filter((c) => c.from !== c.to).map((c) => describeChange(c).replace(/^[^:]+/, c.field === 'startDate' ? 'Trip starts' : 'Trip ends'))
    : op.changes.map(describeChange);

/**
 * Filled-in details for a new (`add`) draft operation; omits blank/unfilled fields. For a booking,
 * `when` is its dates and times and `location` its place, or route ("DEN → JAC").
 */
export const addedItemDetails = (op: DraftOperation): { location: string | null; notes: string | null; when: string | null } => {
  if (op.kind !== 'add') return { location: null, notes: null, when: null };
  const valueOf = (field: string): string | null => {
    const raw = op.changes.find((c) => c.field === field)?.to;
    if (typeof raw === 'number') return String(raw);
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  };
  if (!isBookingOperation(op)) return { location: valueOf('locationText'), notes: valueOf('notes'), when: valueOf('time') };
  const at = (date: string | null, time: string | null) => [date, time].filter(Boolean).join(' ') || null;
  const start = at(valueOf('startDate'), valueOf('time'));
  const end = at(valueOf('endDate'), valueOf('endTime'));
  const from = valueOf('locationText');
  const to = valueOf('endLocationText');
  return {
    location: from && to && from !== to ? `${from} → ${to}` : from ?? to,
    notes: valueOf('notes'),
    when: start && end && start !== end ? `${start} → ${end}` : start ?? end,
  };
};

/**
 * What a booking change records, for the person accepting it: "Booked · €900 · Confirmation SML-4471".
 * The cost is absent when the viewer cannot see costs (the server leaves it out).
 */
export const bookingFactsSummary = (op: DraftOperation, currency?: string | null): string | null => {
  const to = (field: string) => op.changes.find((c) => c.field === field)?.to;
  const opCurrency = typeof to('costCurrency') === 'string' && String(to('costCurrency')).trim() ? String(to('costCurrency')).trim().toUpperCase() : currency;
  const cancelBy = typeof to('freeCancelBy') === 'string' && String(to('freeCancelBy')).trim() ? `Free cancel by ${String(to('freeCancelBy')).trim()}` : null;
  const parts = [
    to('status') === 'Booked' ? 'Booked' : null,
    formatCost(to('cost'), opCurrency),
    typeof to('reference') === 'string' && String(to('reference')).trim() ? `Confirmation ${String(to('reference')).trim()}` : null,
    cancelBy,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
};

/** The item or booking a draft operation is about, by its ref. */
export const payloadItemsByRef = (payload: WbPayload | null | undefined): Map<string, WbItem | WbBooking> => {
  const map = new Map<string, WbItem | WbBooking>();
  if (!payload) return map;
  for (const day of payload.days) for (const item of day.items) map.set(item.ref, item);
  for (const item of payload.unscheduled ?? []) map.set(item.ref, item);
  for (const booking of payload.bookings ?? []) map.set(booking.ref, booking);
  return map;
};

/** Applies a title/notes edit to one item of a payload, as the next revision's content. */
export const editItemInPayload = (payload: WbPayload, ref: string, patch: { title?: string; notes?: string | null }, latestRevision: number): WbPayload => {
  const edit = (item: WbItem): WbItem => (item.ref === ref ? { ...item, ...patch } : item);
  // A transfer has no notes field.
  const editBooking = (booking: WbBooking): WbBooking => {
    if (booking.ref !== ref) return booking;
    const { notes, ...rest } = patch;
    return { ...booking, ...(booking.kind === 'transfer' ? rest : patch) };
  };
  return {
    ...payload,
    basedOnRevision: latestRevision,
    days: payload.days.map((day) => ({ ...day, items: day.items.map(edit) })),
    unscheduled: (payload.unscheduled ?? []).map(edit),
    ...(payload.bookings ? { bookings: payload.bookings.map(editBooking) } : {}),
  };
};

/**
 * Removes one draft item or booking by `ref` to dismiss a single proposal from a private draft.
 * Returns `null` when removing it would leave the draft with no items, bookings, themes, guide, or removals.
 */
export const removeItemFromPayload = (payload: WbPayload, ref: string, latestRevision: number): WbPayload | null => {
  const days = payload.days
    .map((day) => ({ ...day, items: day.items.filter((item) => item.ref !== ref) }))
    .filter((day) => day.items.length > 0 || Boolean(day.theme));
  const unscheduled = (payload.unscheduled ?? []).filter((item) => item.ref !== ref);
  const bookings = (payload.bookings ?? []).filter((booking) => booking.ref !== ref);
  const hasAnything = days.length > 0 || unscheduled.length > 0 || bookings.length > 0
    || Boolean(payload.tripGuideMarkdown) || Boolean(payload.tripChanges) || (payload.removals?.length ?? 0) > 0;
  if (!hasAnything) return null;
  return {
    ...payload,
    basedOnRevision: latestRevision,
    days,
    ...(unscheduled.length ? { unscheduled } : { unscheduled: undefined }),
    ...(bookings.length ? { bookings } : { bookings: undefined }),
  };
};

export type InlineProposalFilter =
  | { kind: 'day'; dayNumber: number | null; includeUnscheduled?: boolean }
  | { kind: 'booking'; bookingKind: WbBookingKind }
  | { kind: 'trip' };

export type InlineProposalItem = {
  draft: DraftSummary;
  revision: number;
  payload: WbPayload;
  op: DraftOperation;
  sourceLabel: string;
};

export const inlineProposalEvidence = (item: InlineProposalItem) => {
  const payloadItems = [...item.payload.days.flatMap(day => day.items), ...(item.payload.unscheduled ?? []), ...(item.payload.bookings ?? [])];
  return payloadItems.find(candidate => candidate.ref === item.op.ref)?.source ?? null;
};

export const inlineProposalStatus = (item: InlineProposalItem): string => {
  const status = item.op.changes.find(change => change.field === 'status')?.to;
  if (item.op.tripField) return 'Trip change awaiting acceptance';
  if (status === 'Booked') return 'Booked after acceptance';
  if (status === 'Needs Booking') return 'Needs booking';
  return item.op.kind === 'update' ? 'Update awaiting acceptance' : 'Proposed';
};

const proposalSourceLabel = (draft: DraftSummary, op: DraftOperation): string => {
  const agent = draft.source.agentName?.trim();
  const isBooking = isBookingOperation(op) || op.humanReason === 'booking';
  if (agent) return isBooking ? `Booking from ${agent}` : `Suggested by ${agent}`;
  return isBooking ? 'Booking draft' : 'Draft suggestion';
};

/**
 * Picks selectable add/update operations from active drafts that belong in the current trip view
 * (a single day/today view, or a specific booking tab such as Lodging, Transfers, or Car Rentals).
 */
export const filterInlineOperations = (views: DraftView[], filter: InlineProposalFilter): InlineProposalItem[] => {
  const out: InlineProposalItem[] = [];
  for (const view of views) {
    if (view.draft.status !== 'open' && view.draft.status !== 'partially_applied') continue;
    for (const op of view.diff.operations) {
      if (view.dismissedOperationIds?.includes(op.id)) continue;
      if (!op.selectable || (op.kind !== 'add' && op.kind !== 'update' && op.kind !== 'update_trip')) continue;
      if ((filter.kind === 'trip') !== Boolean(op.tripField)) continue;
      if (filter.kind === 'booking') {
        if (!isBookingOperation(op)) continue;
        const opKind = isBookingKind(op.itemKind) ? op.itemKind : isBookingKind(op.target?.type) ? op.target!.type : null;
        if (opKind !== filter.bookingKind) continue;
      } else if (filter.kind === 'day') {
        if (isBookingOperation(op)) continue;
        const matchesDay = filter.dayNumber != null && op.day === filter.dayNumber;
        const matchesUnscheduled = Boolean(filter.includeUnscheduled) && op.day == null;
        if (!matchesDay && !matchesUnscheduled) continue;
      }
      out.push({
        draft: view.draft,
        revision: view.revision.revision,
        payload: view.revision.payload,
        op,
        sourceLabel: proposalSourceLabel(view.draft, op),
      });
    }
  }
  return out;
};
