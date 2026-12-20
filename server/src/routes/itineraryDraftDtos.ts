import type {
  DraftDiff,
  DraftOperation,
  ItineraryDraft,
  ItineraryDraftApplication,
  ItineraryDraftRevision,
  WbBooking,
  WbItem,
  WbItinerary,
} from '../types';

// Response shapes for /api/trips/:id/itinerary-drafts. Each DTO is built from an explicit list of
// allowed fields: base snapshots, before-images, idempotency hashes and outbox bodies never leave
// the server. When the viewer may not see costs, estimates are removed (not zeroed): "not
// disclosed" stays distinct from "free".

export interface DtoOptions {
  showCosts: boolean;
}

export const draftDto = (draft: ItineraryDraft) => ({
  id: draft.id,
  tripId: draft.tripId,
  title: draft.title,
  visibility: draft.visibility,
  status: draft.status,
  source: { kind: draft.source.kind, agentName: draft.source.agentName ?? null },
  forkedFrom: draft.forkedFrom ?? null,
  latestRevision: draft.latestRevision,
  createdBy: draft.createdBy,
  createdAt: draft.createdAt,
  updatedAt: draft.updatedAt,
  sharedAt: draft.sharedAt ?? null,
});

const COST_KEYS = new Set(['estimatedCost', 'estimatedCostCurrency', 'cost', 'costCurrency']);
const REFERENCE_KEYS = new Set(['reference']);
const redactItem = <T extends WbItem | WbBooking>(item: T, options: DtoOptions): T => {
  if (options.showCosts) return item;
  return Object.fromEntries(Object.entries(item).filter(([key]) => !COST_KEYS.has(key))) as T;
};

/**
 * Whoever was sent a payload with some fields removed saves it back without them. Each item that has
 * none of `keys` takes them back from the previous revision's item with the same ref. Anything that is
 * not a plain payload is returned unchanged for validation.
 */
const restoreFields = (incoming: unknown, previous: WbItinerary, keys: ReadonlySet<string>): unknown => {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return incoming;
  const hidden = new Map<string, Record<string, unknown>>();
  const remember = (item: WbItem | WbBooking) => {
    const kept = Object.fromEntries(Object.entries(item).filter(([key]) => keys.has(key)));
    if (Object.keys(kept).length) hidden.set(item.ref, kept);
  };
  previous.days.forEach((day) => day.items.forEach(remember));
  (previous.unscheduled ?? []).forEach(remember);
  (previous.bookings ?? []).forEach(remember);
  if (!hidden.size) return incoming;
  const fill = (item: unknown): unknown => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    const kept = typeof record.ref === 'string' ? hidden.get(record.ref) : undefined;
    if (!kept || [...keys].some((key) => key in record)) return item;
    return { ...record, ...kept };
  };
  const payload = incoming as Record<string, unknown>;
  return {
    ...payload,
    ...(Array.isArray(payload.days) ? {
      days: payload.days.map((day) => (day && typeof day === 'object' && Array.isArray((day as { items?: unknown }).items)
        ? { ...(day as object), items: ((day as { items: unknown[] }).items).map(fill) }
        : day)),
    } : {}),
    ...(Array.isArray(payload.unscheduled) ? { unscheduled: payload.unscheduled.map(fill) } : {}),
    ...(Array.isArray(payload.bookings) ? { bookings: payload.bookings.map(fill) } : {}),
  };
};

/** For a person or assistant that cannot see costs: their edit keeps the estimates it was not shown. */
export const restoreRedactedEstimates = (incoming: unknown, previous: WbItinerary): unknown => restoreFields(incoming, previous, COST_KEYS);

/** Assistants are never shown confirmation codes: a replacement that leaves one out keeps it, an explicit null removes it. */
export const restoreRedactedReferences = (incoming: unknown, previous: WbItinerary): unknown => restoreFields(incoming, previous, REFERENCE_KEYS);

/** External reads omit lodging/transfer/rental notes and Booked activity notes. A full replacement preserves an omitted note by ref. */
export const restoreRedactedBookingNotes = (incoming: WbItinerary, previous: WbItinerary): WbItinerary => {
  const bookingNotes = new Map((previous.bookings ?? []).map(booking => [booking.ref, (booking as { notes?: string | null }).notes]));
  const bookedActivityNotes = new Map<string, string | null | undefined>();
  const recordActivity = (item: WbItem) => {
    if (item.kind === 'activity' && item.status === 'Booked' && 'notes' in item) {
      bookedActivityNotes.set(item.ref, item.notes);
    }
  };
  previous.days.forEach((day) => day.items.forEach(recordActivity));
  (previous.unscheduled ?? []).forEach(recordActivity);
  const restoreActivity = <T extends WbItem>(item: T): T => (
    item.kind === 'activity' && !('notes' in item) && bookedActivityNotes.has(item.ref)
      ? { ...item, notes: bookedActivityNotes.get(item.ref) }
      : item
  );
  return {
    ...incoming,
    days: incoming.days.map((day) => ({ ...day, items: day.items.map(restoreActivity) })),
    ...(incoming.unscheduled ? { unscheduled: incoming.unscheduled.map(restoreActivity) } : {}),
    bookings: incoming.bookings?.map(booking => (
      !('notes' in booking) && bookingNotes.has(booking.ref) ? { ...booking, notes: bookingNotes.get(booking.ref) } : booking
    )),
  };
};

export const payloadDto = (payload: WbItinerary, options: DtoOptions): WbItinerary => ({
  schema: payload.schema,
  tripId: payload.tripId,
  basedOnRevision: payload.basedOnRevision,
  summary: payload.summary ?? null,
  tripGuideMarkdown: payload.tripGuideMarkdown,
  days: payload.days.map((day) => ({ dayNumber: day.dayNumber ?? null, date: day.date ?? null, theme: day.theme, items: day.items.map((item) => redactItem(item, options)) })),
  unscheduled: (payload.unscheduled ?? []).map((item) => redactItem(item, options)),
  bookings: (payload.bookings ?? []).map((booking) => redactItem(booking, options)),
  removals: payload.removals ?? [],
  ...(payload.tripChanges ? { tripChanges: payload.tripChanges } : {}),
  assumptions: payload.assumptions ?? [],
  openQuestions: payload.openQuestions ?? [],
});

export const revisionDto = (revision: Omit<ItineraryDraftRevision, 'baseSnapshot'>, options: DtoOptions) => ({
  revision: revision.revision,
  payload: payloadDto(revision.payload, options),
  suggestions: (revision.suggestions ?? []).map((s) => ({ kind: s.kind, title: s.title, details: options.showCosts ? s.details : Object.fromEntries(Object.entries(s.details).filter(([k]) => !/cost|price/i.test(k))) })),
  summary: revision.summary ?? null,
  author: { kind: revision.author.kind, userId: revision.author.userId ?? null },
  createdAt: revision.createdAt,
});

export const revisionSummaryDto = (revision: Omit<ItineraryDraftRevision, 'baseSnapshot'>) => ({
  revision: revision.revision,
  summary: revision.summary ?? null,
  author: { kind: revision.author.kind, userId: revision.author.userId ?? null },
  createdAt: revision.createdAt,
});

const operationDto = (op: DraftOperation, options: DtoOptions) => ({
  id: op.id,
  kind: op.kind,
  ref: op.ref,
  target: op.target,
  itemKind: op.itemKind,
  title: op.title,
  day: op.day,
  moved: op.moved,
  requiresHuman: op.requiresHuman,
  humanReason: op.humanReason ?? (op.requiresHuman ? 'removal' : null),
  tripField: op.tripField ?? null,
  note: op.note ?? null,
  selectable: op.selectable,
  conflict: op.conflict ?? null,
  possibleDuplicateOf: op.possibleDuplicateOf ?? null,
  changes: op.changes
    .filter((c) => options.showCosts || !COST_KEYS.has(c.field))
    .map((c) => ({ field: c.field, from: c.from, to: c.to, ...(c.base !== undefined ? { base: c.base } : {}) })),
});

export const diffDto = (diff: DraftDiff, options: DtoOptions) => ({
  revision: diff.revision,
  planningRevision: diff.planningRevision,
  summary: diff.summary,
  operations: diff.operations.map((op) => operationDto(op, options)),
});

export const applicationDto = (application: ItineraryDraftApplication) => ({
  id: application.id,
  revision: application.revision,
  actorUserId: application.actorUserId,
  operationIds: application.operationIds,
  changes: application.steps.map((step) => ({ operationId: step.operationId, kind: step.kind, target: step.target })),
  createdAt: application.createdAt,
  undoneAt: application.undoneAt ?? null,
});
