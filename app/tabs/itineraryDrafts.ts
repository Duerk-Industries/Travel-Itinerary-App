// Itinerary drafts: API helpers and types for the review screen, banner and paste import.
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

export type WbDay = { dayNumber: number | null; date: string | null; theme?: string | null; items: WbItem[] };

export type WbPayload = {
  schema: 'wb-itinerary/v1';
  tripId: string;
  basedOnRevision: number | null;
  summary?: string | null;
  tripGuideMarkdown?: string | null;
  days: WbDay[];
  unscheduled?: WbItem[];
  removals?: Array<{ wbTarget: { type: string; id: string }; reason?: string | null }>;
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
  kind: 'add' | 'update' | 'remove' | 'set_theme' | 'set_guide' | 'conflict';
  ref: string | null;
  target: { type: string; id: string } | null;
  itemKind: WbItem['kind'] | null;
  title: string;
  day: number | null;
  moved: boolean;
  requiresHuman: boolean;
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

export type DraftView = { draft: DraftSummary; revision: DraftRevision; diff: DraftDiff };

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
export const fetchDrafts = async (api: DraftApi, tripId: string): Promise<DraftSummary[]> => {
  try {
    return (await call<{ drafts: DraftSummary[] }>(api, base(api, tripId))).drafts;
  } catch (error) {
    if (error instanceof DraftApiError && error.status === 404) return [];
    throw error;
  }
};

export const fetchDraftView = (api: DraftApi, tripId: string, draftId: string, revision?: number | null) =>
  call<DraftView>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}${revision ? `?rev=${revision}` : ''}`);

export const importDraftJson = (api: DraftApi, tripId: string, payload: unknown, title?: string) =>
  call<{ draft: DraftSummary; revision: DraftRevision }>(api, base(api, tripId), { method: 'POST', body: { payload, ...(title ? { title } : {}) } });

export const saveDraftRevision = (api: DraftApi, tripId: string, draftId: string, payload: WbPayload) =>
  call<{ draft: DraftSummary; revision: DraftRevision }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/revisions`, { method: 'POST', body: { payload } });

export const fetchDraftRevisions = (api: DraftApi, tripId: string, draftId: string) =>
  call<{ revisions: Array<{ revision: number; summary: string | null; author: { kind: string; userId: string | null }; createdAt: string }> }>(
    api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/revisions`);

export const restoreDraftRevision = (api: DraftApi, tripId: string, draftId: string, revision: number) =>
  call<{ draft: DraftSummary; revision: DraftRevision }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/restore`, { method: 'POST', body: { revision } });

export const shareDraft = (api: DraftApi, tripId: string, draftId: string) =>
  call<{ draft: DraftSummary }>(api, `${base(api, tripId)}/${encodeURIComponent(draftId)}/share`, { method: 'POST', body: {} });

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

/** "est. €22" — an estimate, never shown as a cost. */
export const formatEstimate = (amount: unknown, currency?: string | null): string | null => {
  const value = typeof amount === 'number' ? amount : Number.NaN;
  if (!Number.isFinite(value)) return null;
  const code = (currency || '').toUpperCase();
  let text: string;
  try {
    text = code ? new Intl.NumberFormat(undefined, { style: 'currency', currency: code, maximumFractionDigits: value % 1 ? 2 : 0 }).format(value) : String(value);
  } catch {
    text = `${value} ${code}`.trim();
  }
  return `est. ${text}`;
};

export const OPERATION_LABELS: Record<DraftOperation['kind'], string> = {
  add: 'New',
  update: 'Change',
  remove: 'Remove',
  set_theme: 'Day theme',
  set_guide: 'Trip guide',
  conflict: 'Conflict',
};

export const CONFLICT_LABELS: Record<NonNullable<DraftOperation['conflict']>['reason'], string> = {
  PROTECTED: 'Booked — cannot change',
  CONCURRENT_EDIT: 'Changed in the trip since',
  DELETED_IN_LIVE: 'Deleted from the trip',
  UNKNOWN_TARGET: 'Not found in this trip',
  KIND_MISMATCH: 'Cannot change this kind of item',
};

/** Operations grouped by day (null = unscheduled or trip-wide), in day order. */
export const groupOperationsByDay = (operations: DraftOperation[]): Array<{ day: number | null; operations: DraftOperation[] }> => {
  const groups = new Map<number | null, DraftOperation[]>();
  for (const op of operations) groups.set(op.day, [...(groups.get(op.day) ?? []), op]);
  return [...groups.entries()]
    .sort(([a], [b]) => (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER))
    .map(([day, ops]) => ({ day, operations: ops }));
};

/** Selectable operation ids; a concurrent-edit conflict is opt-in ("use draft value"), never preselected. */
export const defaultSelection = (operations: DraftOperation[]): string[] =>
  operations.filter((op) => op.selectable && op.kind !== 'conflict' && !op.requiresHuman).map((op) => op.id);

// A Map rather than an object literal: the theme check reads `position: '…'` as a style.
const FIELD_LABELS = new Map<string, string>([
  ['title', 'Name'], ['day', 'Day'], ['time', 'Time'], ['durationMinutes', 'Minutes'], ['activityType', 'Type'], ['locationText', 'Place'],
  ['notes', 'Notes'], ['estimatedCost', 'Estimate'], ['estimatedCostCurrency', 'Estimate currency'], ['needsBooking', 'Needs booking'],
  ['entries', 'List'], ['theme', 'Theme'], ['guide', 'Guide'], ['lat', 'Latitude'], ['lng', 'Longitude'], ['position', 'Order'],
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

/** Filled-in location and notes for a new (`add`) draft operation; omits blank/unfilled fields. */
export const addedItemDetails = (op: DraftOperation): { location: string | null; notes: string | null } => {
  if (op.kind !== 'add') return { location: null, notes: null };
  const valueOf = (field: string): string | null => {
    const raw = op.changes.find((c) => c.field === field)?.to;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  };
  return { location: valueOf('locationText'), notes: valueOf('notes') };
};

/** Applies a title/notes edit to one item of a payload, as the next revision's content. */
export const editItemInPayload = (payload: WbPayload, ref: string, patch: { title?: string; notes?: string | null }, latestRevision: number): WbPayload => {
  const edit = (item: WbItem): WbItem => (item.ref === ref ? { ...item, ...patch } : item);
  return {
    ...payload,
    basedOnRevision: latestRevision,
    days: payload.days.map((day) => ({ ...day, items: day.items.map(edit) })),
    unscheduled: (payload.unscheduled ?? []).map(edit),
  };
};
