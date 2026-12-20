import { createHash, randomUUID } from 'crypto';
import type { DocumentReference, Firestore, Query, Transaction } from 'firebase-admin/firestore';
import { getDb } from '../../db.firebase';
import { normalizeItineraryStatus } from '../../utils/itineraryStatus';
import type {
  Activity,
  DomainEvent,
  Itinerary,
  ItineraryChecklistItem,
  ItineraryDetail,
  ItineraryDetailKind,
  ItineraryDraft,
  ItineraryDraftApplication,
  ItineraryDraftFeedback,
  ItineraryDraftRevision,
  Trip,
  WbBookingKind,
} from '../../types';
import {
  applicationIdForHash,
  DraftStoreConflict,
  type BookingPatch,
  type BookingRecord,
  FORMER_MEMBER_ID,
  type DraftLineageRecord,
  type DraftListCursor,
  type DraftStore,
  type DraftTx,
  type LiveTripRaw,
} from './draftStoreTypes';

export const DRAFT_COLLECTIONS = {
  drafts: 'itinerary_drafts',
  revisions: 'itinerary_draft_revisions',
  bases: 'itinerary_draft_bases',
  applications: 'itinerary_draft_applications',
  lineage: 'itinerary_draft_lineage',
  feedback: 'itinerary_draft_feedback',
  outbox: 'domain_event_outbox',
} as const;

const pad = (n: number): string => String(n).padStart(8, '0');
const revisionDocId = (draftId: string, revision: number): string => `${draftId}_${pad(revision)}`;
const feedbackDocId = (draftId: string, sequence: number): string => `${draftId}_${pad(sequence)}`;
/** Deterministic id: a second `create` for the same (trip, lineage key) fails at commit. */
export const lineageDocId = (tripId: string, lineageKey: string): string =>
  createHash('sha256').update(`${tripId}|${lineageKey}`).digest('hex');

const ALREADY_EXISTS = 6;
const isAlreadyExists = (error: unknown): boolean => {
  const e = error as { code?: number | string; message?: string } | null;
  return e?.code === ALREADY_EXISTS || e?.code === 'already-exists' || /ALREADY_EXISTS|already exists/i.test(String(e?.message ?? ''));
};

/** Firestore rejects `undefined`; drop it recursively so records match what Postgres stores as JSON. */
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const normalizeActivity = (id: string, data: any): Activity => ({
  ...data,
  id,
  date: data.date ?? '',
  status: normalizeItineraryStatus(data.status),
  activityType: data.activityType ?? 'Tour',
  startLocation: data.startLocation ?? data.start_location ?? '',
  startTime: data.startTime ?? data.start_time ?? '',
  cost: Number(data.cost ?? 0),
  estimatedCost: data.estimatedCost ?? null,
  estimatedCostCurrency: data.estimatedCostCurrency ?? null,
  notes: data.notes ?? '',
  paidBy: Array.isArray(data.paidBy) ? data.paidBy : [],
  travelerIds: Array.isArray(data.travelerIds) ? data.travelerIds : [],
});

// Bookings: one normalized record (BookingRecord), three collections with the field names the app's
// own writes use (lodgings snake_case, flights and car rentals camelCase).
const BOOKING_COLLECTIONS: Record<WbBookingKind, { collection: string; tripField: string }> = {
  lodging: { collection: 'lodgings', tripField: 'trip_id' },
  transfer: { collection: 'flights', tripField: 'tripId' },
  car_rental: { collection: 'car_rentals', tripField: 'tripId' },
};
const BOOKING_FIELDS: Record<WbBookingKind, Partial<Record<keyof BookingRecord, string>>> = {
  lodging: {
    status: 'status', name: 'name', startDate: 'check_in_date', endDate: 'check_out_date', startTime: 'check_in_time', endTime: 'check_out_time', location: 'address', rooms: 'rooms',
    cost: 'total_cost', costPerNight: 'cost_per_night', refundBy: 'refund_by', lat: 'lat', lng: 'lng', coordinateSource: 'coordinateSource', notes: 'notes',
  },
  transfer: {
    status: 'status', startDate: 'departureDate', endDate: 'arrivalDate', startTime: 'departureTime', endTime: 'arrivalTime',
    location: 'departureLocation', endLocation: 'arrivalLocation', provider: 'carrier', serviceNumber: 'flightNumber',
    transferType: 'transferType', cost: 'cost', reference: 'bookingReference',
  },
  car_rental: {
    status: 'status', startDate: 'pickupDate', endDate: 'dropoffDate', startTime: 'pickupTime', endTime: 'dropoffTime', location: 'pickupLocation', endLocation: 'dropoffLocation',
    provider: 'vendor', vehicle: 'model', cost: 'cost', reference: 'reference', notes: 'notes',
  },
};
const airportCode = (place: unknown): string | null => (typeof place === 'string' && /^[A-Za-z]{3}$/.test(place.trim()) ? place.trim().toUpperCase() : null);

const bookingFields = (kind: WbBookingKind, values: BookingPatch): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [field, name] of Object.entries(BOOKING_FIELDS[kind]) as Array<[keyof BookingRecord, string]>) {
    const value = (values as Record<string, unknown>)[field];
    if (value === undefined) continue;
    // A three-letter place is an airport code, upper-cased like the app's own flight writes.
    out[name] = kind === 'transfer' && (field === 'location' || field === 'endLocation') ? airportCode(value) ?? value : value;
    if (kind === 'transfer' && field === 'location') out.departureAirportCode = airportCode(value);
    if (kind === 'transfer' && field === 'endLocation') out.arrivalAirportCode = airportCode(value);
  }
  return out;
};

const firstText = (...values: unknown[]): string => {
  for (const value of values) if (value !== undefined && value !== null) return String(value);
  return '';
};
const list = (...values: unknown[]): string[] => {
  for (const value of values) if (Array.isArray(value)) return value.map(String);
  return [];
};

/** Reads both spellings the app accepts (camelCase first, as normalizeLodgingRecord does). */
const normalizeBooking = (kind: WbBookingKind, id: string, d: any): BookingRecord => ({
  kind, id, tripId: firstText(d.tripId, d.trip_id), userId: firstText(d.userId, d.user_id), status: normalizeItineraryStatus(d.status),
  name: kind === 'lodging' ? firstText(d.name) : '',
  startDate: firstText(kind === 'lodging' ? d.checkInDate ?? d.check_in_date : kind === 'transfer' ? d.departureDate : d.pickupDate).slice(0, 10),
  endDate: firstText(kind === 'lodging' ? d.checkOutDate ?? d.check_out_date : kind === 'transfer' ? d.arrivalDate : d.dropoffDate).slice(0, 10),
  startTime: firstText(kind === 'transfer' ? d.departureTime : kind === 'lodging' ? d.checkInTime ?? d.check_in_time : d.pickupTime),
  endTime: firstText(kind === 'transfer' ? d.arrivalTime : kind === 'lodging' ? d.checkOutTime ?? d.check_out_time : d.dropoffTime),
  location: kind === 'lodging' ? firstText(d.address) : kind === 'transfer' ? firstText(d.departureLocation, d.departureAirportCode) : firstText(d.pickupLocation),
  endLocation: kind === 'transfer' ? firstText(d.arrivalLocation, d.arrivalAirportCode) : kind === 'car_rental' ? firstText(d.dropoffLocation) : '',
  provider: kind === 'transfer' ? firstText(d.carrier) : kind === 'car_rental' ? firstText(d.vendor) : '',
  serviceNumber: kind === 'transfer' ? firstText(d.flightNumber) : '',
  transferType: kind === 'transfer' ? firstText(d.transferType) || 'Flight' : '',
  rooms: kind === 'lodging' ? Number(d.rooms ?? 1) : 0,
  vehicle: kind === 'car_rental' ? firstText(d.model) : '',
  cost: Number((kind === 'lodging' ? d.totalCost ?? d.total_cost : d.cost) ?? 0) || 0,
  costPerNight: kind === 'lodging' ? Number(d.costPerNight ?? d.cost_per_night ?? 0) || 0 : 0,
  refundBy: kind === 'lodging' ? firstText(d.refundBy, d.refund_by).slice(0, 10) : '',
  lat: kind === 'lodging' && typeof d.lat === 'number' && Number.isFinite(d.lat) ? d.lat : null,
  lng: kind === 'lodging' && typeof d.lng === 'number' && Number.isFinite(d.lng) ? d.lng : null,
  coordinateSource: kind === 'lodging' ? (d.coordinateSource ?? d.coordinate_source ?? null) : null,
  reference: kind === 'transfer' ? firstText(d.bookingReference) : kind === 'car_rental' ? firstText(d.reference) : '',
  notes: kind === 'transfer' ? '' : firstText(d.notes),
  travelerIds: kind === 'transfer' ? list(d.passengerIds) : list(d.travelerIds, d.traveler_ids),
  paidBy: list(d.paidBy, d.paid_by),
});

/** A new booking document as the app's own insert writes it. */
const newBookingDoc = (b: BookingRecord): Record<string, unknown> => {
  const createdAt = new Date().toISOString();
  const common = b.kind === 'lodging'
    ? { id: b.id, user_id: b.userId, trip_id: b.tripId, refund_by: '', features: [], place_id: '', paid_by: [], traveler_ids: b.travelerIds, imageUrl: '' }
    : b.kind === 'transfer'
      ? { id: b.id, userId: b.userId, tripId: b.tripId, passengerName: '', passengerIds: b.travelerIds, paidBy: [], createdAt }
      : { id: b.id, userId: b.userId, tripId: b.tripId, prepaid: '', paidBy: [], travelerIds: b.travelerIds, createdAt };
  return { ...common, ...bookingFields(b.kind, b) };
};

const stripListed = (data: Record<string, unknown>): ItineraryDraft => {
  const { listed: _listed, ...draft } = data;
  return draft as unknown as ItineraryDraft;
};

type CreateKind = DraftStoreConflict['what'];
type Write =
  | { method: 'set'; ref: DocumentReference; data: Record<string, unknown>; merge?: boolean }
  | { method: 'create'; ref: DocumentReference; data: Record<string, unknown>; what: CreateKind }
  | { method: 'delete'; ref: DocumentReference };

/**
 * Firestore transaction adapter. Writes are buffered and applied after the work function
 * returns, so the service can interleave reads and writes; reads of a buffered document return
 * the buffered value. Queries after the first write are a programming error (Firestore would
 * reject them), so they throw.
 */
const fbTx = (db: Firestore, tx: Transaction) => {
  const writes: Write[] = [];
  const overlay = new Map<string, Record<string, unknown> | null>();
  const assertNoWrites = (what: string) => {
    if (writes.length) throw new Error(`draft store: ${what} must run before the transaction's first write`);
  };
  const read = async (ref: DocumentReference): Promise<Record<string, unknown> | null> => {
    if (overlay.has(ref.path)) return overlay.get(ref.path) ?? null;
    const snap = await tx.get(ref);
    return snap.exists ? (snap.data() as Record<string, unknown>) : null;
  };
  const query = async (q: Query, what: string) => {
    assertNoWrites(what);
    return tx.get(q);
  };
  const set = (ref: DocumentReference, data: Record<string, unknown>, merge = false) => {
    const value = clean(data);
    overlay.set(ref.path, merge ? { ...(overlay.get(ref.path) ?? {}), ...value } : value);
    writes.push({ method: 'set', ref, data: value, merge });
  };
  const create = (ref: DocumentReference, data: Record<string, unknown>, what: CreateKind) => {
    const value = clean(data);
    overlay.set(ref.path, value);
    writes.push({ method: 'create', ref, data: value, what });
  };
  const remove = (ref: DocumentReference) => {
    overlay.set(ref.path, null);
    writes.push({ method: 'delete', ref });
  };
  const col = (name: string) => db.collection(name);
  let liveDetailIds: string[] = [];
  const checklistRefs = new Map<string, DocumentReference[]>();

  const api: DraftTx = {
    provider: 'firebase',
    async memberAccess(tripId, userId) {
      const access = await read(col('trip_access').doc(`${tripId}_${userId}`));
      return access?.status === 'active' && access?.canWrite === true ? { groupId: String(access.groupId ?? '') } : null;
    },
    async groupOwnerId(groupId) {
      const group = await read(col('groups').doc(groupId));
      return group ? String(group.ownerId ?? '') || null : null;
    },
    async getDraft(draftId) {
      const data = await read(col(DRAFT_COLLECTIONS.drafts).doc(draftId));
      return data ? stripListed(data) : null;
    },
    async listActiveDrafts(tripId) {
      const snap = await query(col(DRAFT_COLLECTIONS.drafts).where('tripId', '==', tripId).where('status', 'in', ['open', 'partially_applied']), 'listActiveDrafts');
      return snap.docs.map((doc) => stripListed(doc.data()));
    },
    async putDraft(draft) {
      set(col(DRAFT_COLLECTIONS.drafts).doc(draft.id), { ...draft, listed: draft.status !== 'discarded' && draft.status !== 'superseded' });
    },
    async getRevision(draftId, revision) {
      const data = await read(col(DRAFT_COLLECTIONS.revisions).doc(revisionDocId(draftId, revision)));
      if (!data) return null;
      const base = await read(col(DRAFT_COLLECTIONS.bases).doc(revisionDocId(draftId, revision)));
      return { ...(data as unknown as ItineraryDraftRevision), baseSnapshot: (base?.base ?? null) as ItineraryDraftRevision['baseSnapshot'] };
    },
    async createRevision(revision) {
      const { baseSnapshot, ...rest } = revision;
      const id = revisionDocId(revision.draftId, revision.revision);
      create(col(DRAFT_COLLECTIONS.revisions).doc(id), { ...rest, tripId: revision.payload.tripId }, 'revision');
      // Kept apart so a large base never pushes the revision document past 1 MiB.
      set(col(DRAFT_COLLECTIONS.bases).doc(id), { draftId: revision.draftId, tripId: revision.payload.tripId, revision: revision.revision, base: baseSnapshot });
    },
    async getApplicationByHash(hash) {
      return api.getApplication(applicationIdForHash(hash));
    },
    async getApplication(id) {
      const data = await read(col(DRAFT_COLLECTIONS.applications).doc(id));
      if (!data) return null;
      const { idempotencyHash: _hash, ...rest } = data;
      return rest as unknown as ItineraryDraftApplication;
    },
    async createApplication(application, hash) {
      create(col(DRAFT_COLLECTIONS.applications).doc(application.id), { ...application, idempotencyHash: hash }, 'application');
    },
    async updateApplication(application) {
      set(col(DRAFT_COLLECTIONS.applications).doc(application.id), application as unknown as Record<string, unknown>, true);
    },
    async getLineage(tripId, lineageKey) {
      return (await read(col(DRAFT_COLLECTIONS.lineage).doc(lineageDocId(tripId, lineageKey)))) as unknown as DraftLineageRecord | null;
    },
    async createLineage(record) {
      create(col(DRAFT_COLLECTIONS.lineage).doc(lineageDocId(record.tripId, record.lineageKey)), record as unknown as Record<string, unknown>, 'lineage');
    },
    async deleteLineage(tripId, lineageKey) {
      remove(col(DRAFT_COLLECTIONS.lineage).doc(lineageDocId(tripId, lineageKey)));
    },
    async createFeedback(feedback) {
      create(col(DRAFT_COLLECTIONS.feedback).doc(feedbackDocId(feedback.draftId, feedback.sequence)), feedback as unknown as Record<string, unknown>, 'feedback');
    },
    async enqueueEvent(event) {
      create(col(DRAFT_COLLECTIONS.outbox).doc(event.id), { ...event, pending: true, leaseOwner: null, leaseExpiresAt: null }, 'event');
    },
    async audit(entry) {
      set(col('audit_log').doc(randomUUID()), {
        actorUserId: entry.actorUserId, targetUserId: null, action: entry.action, beforeState: null, afterState: entry.afterState,
        reason: null, ipAddress: null, userAgent: null, createdAt: new Date().toISOString(),
      });
    },
    async feed(entry) {
      const id = randomUUID();
      set(col('trip_activity').doc(id), { id, ...entry, createdAt: new Date().toISOString() });
    },
    async loadLive(tripId): Promise<LiveTripRaw> {
      assertNoWrites('loadLive');
      const tripSnap = await tx.get(col('trips').doc(tripId));
      if (!tripSnap.exists) throw new Error('Trip not found');
      const trip = { id: tripId, ...(tripSnap.data() as Omit<Trip, 'id'>) } as Trip;
      const itinerarySnap = await tx.get(col('itineraries').where('tripId', '==', tripId).orderBy('createdAt', 'desc').orderBy('__name__', 'desc').limit(1));
      const itineraryDoc = itinerarySnap.docs[0];
      const itinerary = itineraryDoc ? ({ ...(itineraryDoc.data() as Itinerary), id: itineraryDoc.id }) : null;
      const activities = (await tx.get(col('tours').where('tripId', '==', tripId))).docs.map((doc) => normalizeActivity(doc.id, doc.data()));
      let details: ItineraryDetail[] = [];
      if (itinerary) {
        const detailDocs = (await tx.get(col('itinerary_details').where('itineraryId', '==', itinerary.id))).docs;
        liveDetailIds = detailDocs.map((doc) => doc.id);
        const byDetail = new Map<string, ItineraryChecklistItem[]>();
        for (let i = 0; i < liveDetailIds.length; i += 30) {
          const chunk = liveDetailIds.slice(i, i + 30);
          const children = await tx.get(col('itinerary_checklist_items').where('detailId', 'in', chunk));
          for (const doc of children.docs) {
            const item = { ...(doc.data() as ItineraryChecklistItem), id: doc.id };
            byDetail.set(item.detailId, [...(byDetail.get(item.detailId) ?? []), item]);
            checklistRefs.set(item.detailId, [...(checklistRefs.get(item.detailId) ?? []), doc.ref]);
          }
        }
        details = detailDocs.map((doc) => {
          const data = doc.data() as ItineraryDetail;
          return {
            ...data,
            id: doc.id,
            kind: (data.kind as ItineraryDetailKind) ?? 'activity',
            position: Number(data.position ?? 0),
            estimatedCost: data.estimatedCost ?? null,
            estimatedCostCurrency: data.estimatedCostCurrency ?? null,
            checklistItems: (byDetail.get(doc.id) ?? []).sort((a, b) => a.position - b.position),
          };
        });
      }
      const bookings: BookingRecord[] = [];
      for (const kind of Object.keys(BOOKING_COLLECTIONS) as WbBookingKind[]) {
        const { collection, tripField } = BOOKING_COLLECTIONS[kind];
        const snap = await tx.get(col(collection).where(tripField, '==', tripId));
        bookings.push(...snap.docs.map((doc) => normalizeBooking(kind, doc.id, doc.data())));
      }
      return { trip, itinerary, activities, details, bookings };
    },
    async updateTrip(tripId, patch) {
      set(col('trips').doc(tripId), patch, true);
    },
    async createItinerary(itinerary) {
      set(col('itineraries').doc(itinerary.id), itinerary as unknown as Record<string, unknown>);
    },
    async updateItinerary(itineraryId, patch) {
      const fields: Record<string, unknown> = {};
      if (patch.dayThemes !== undefined) fields.dayThemes = patch.dayThemes;
      if (patch.planMarkdown !== undefined) fields.planMarkdown = patch.planMarkdown;
      if (Object.keys(fields).length) set(col('itineraries').doc(itineraryId), fields, true);
    },
    async insertActivity(activity) {
      set(col('tours').doc(activity.id), activity as unknown as Record<string, unknown>);
    },
    async updateActivity(activityId, patch) {
      const fields = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      if (Object.keys(fields).length) set(col('tours').doc(activityId), fields, true);
    },
    async deleteActivity(activityId) {
      remove(col('tours').doc(activityId));
    },
    async insertDetail(detail) {
      const { checklistItems, ...row } = detail;
      set(col('itinerary_details').doc(detail.id), { ...row, updatedAt: new Date().toISOString() });
      for (const item of checklistItems ?? []) set(col('itinerary_checklist_items').doc(item.id), item as unknown as Record<string, unknown>);
    },
    async updateDetail(detailId, patch) {
      const { checklistItems: _ignored, ...rest } = patch;
      const fields = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
      set(col('itinerary_details').doc(detailId), { ...fields, updatedAt: new Date().toISOString() }, true);
    },
    async replaceChecklist(detailId, items) {
      for (const ref of checklistRefs.get(detailId) ?? []) remove(ref);
      checklistRefs.set(detailId, items.map((item) => col('itinerary_checklist_items').doc(item.id)));
      for (const item of items) set(col('itinerary_checklist_items').doc(item.id), { ...item, detailId } as unknown as Record<string, unknown>);
    },
    async deleteDetail(detailId) {
      for (const ref of checklistRefs.get(detailId) ?? []) remove(ref);
      checklistRefs.delete(detailId);
      remove(col('itinerary_details').doc(detailId));
    },
    async insertBooking(booking) {
      set(col(BOOKING_COLLECTIONS[booking.kind].collection).doc(booking.id), newBookingDoc(booking));
    },
    async updateBooking(kind, id, patch) {
      const fields = bookingFields(kind, patch);
      if (Object.keys(fields).length) set(col(BOOKING_COLLECTIONS[kind].collection).doc(id), fields, true);
    },
    async deleteBooking(kind, id) {
      remove(col(BOOKING_COLLECTIONS[kind].collection).doc(id));
    },
    async activityHasSharedState(activityId, ownSourceType) {
      const expenses = (await query(col('expenses').where('sourceId', '==', activityId).limit(20), 'activityHasSharedState')).docs.map((doc) => doc.data());
      if (expenses.some((e) => !(ownSourceType && e.sourceType === ownSourceType && !list(e.payerIds).length))) return true;
      for (const [collection, field] of [['item_votes', 'itemId'], ['item_ratings', 'itemId']] as const) {
        if (!(await query(col(collection).where(field, '==', activityId).limit(1), 'activityHasSharedState')).empty) return true;
      }
      return false;
    },
    async sourceExpense(sourceType, sourceId) {
      const snap = await query(col('expenses').where('sourceId', '==', sourceId).limit(20), 'sourceExpense');
      const found = snap.docs.map((doc) => doc.data()).find((e) => e.sourceType === sourceType);
      return found ? { amount: Number(found.amount ?? 0) || 0, payerIds: list(found.payerIds) } : null;
    },
  };

  const flush = () => {
    for (const write of writes) {
      if (write.method === 'create') tx.create(write.ref, write.data);
      else if (write.method === 'set') tx.set(write.ref, write.data, { merge: Boolean(write.merge) });
      else tx.delete(write.ref);
    }
  };
  const createKinds = () => writes.filter((w): w is Extract<Write, { method: 'create' }> => w.method === 'create');
  return { api, flush, createKinds, detailIds: () => liveDetailIds };
};

const DEFAULT_PAGE = 20;
const draftsCol = () => getDb().collection(DRAFT_COLLECTIONS.drafts);
const byUpdatedDesc = (a: ItineraryDraft, b: ItineraryDraft): number =>
  a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.updatedAt < b.updatedAt ? 1 : -1;
const deleteWhere = async (collection: string, field: string, value: string): Promise<void> => {
  const db = getDb();
  for (;;) {
    const snap = await db.collection(collection).where(field, '==', value).limit(200).get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  }
};

export const firebaseDraftStore: DraftStore = {
  async runItineraryDraftTransaction(work) {
    const db = getDb();
    let lastCreates: Array<{ what: CreateKind }> = [];
    try {
      return await db.runTransaction(async (tx) => {
        const handle = fbTx(db, tx);
        const result = await work(handle.api);
        lastCreates = handle.createKinds();
        handle.flush();
        return result;
      });
    } catch (error) {
      if (isAlreadyExists(error)) {
        // Firestore does not say which create failed; lineage is the one that can race.
        const kinds = lastCreates.map((w) => w.what);
        throw new DraftStoreConflict(kinds.includes('lineage') ? 'lineage' : kinds[0] ?? 'revision');
      }
      throw error;
    }
  },
  // A consistent read of the live itinerary in a read-only transaction (no locks; agent read tools).
  async loadLiveTrip(tripId) {
    const db = getDb();
    return db.runTransaction((tx) => fbTx(db, tx).api.loadLive(tripId), { readOnly: true });
  },
  async getItineraryDraft(draftId) {
    const snap = await draftsCol().doc(draftId).get();
    return snap.exists ? stripListed(snap.data() as Record<string, unknown>) : null;
  },
  async listItineraryDraftsForTrip(tripId, viewerUserId, options = {}) {
    const limit = Math.min(Math.max(options.limit ?? DEFAULT_PAGE, 1), 100);
    const cursor: DraftListCursor | null = options.cursor ?? null;
    // Two queries, each restricted to what this viewer may see; nothing else is ever read.
    const page = (q: Query) => {
      let ordered = q.where('listed', options.includeClosed ? 'in' : '==', options.includeClosed ? [true, false] : true).orderBy('updatedAt', 'desc').orderBy('__name__', 'desc');
      if (cursor) ordered = ordered.startAfter(cursor.updatedAt, cursor.id);
      return ordered.limit(limit + 1).get();
    };
    const [shared, own] = await Promise.all([
      page(draftsCol().where('tripId', '==', tripId).where('visibility', '==', 'group')),
      page(draftsCol().where('tripId', '==', tripId).where('createdBy', '==', viewerUserId).where('visibility', '==', 'private')),
    ]);
    const merged = [...shared.docs, ...own.docs].map((doc) => stripListed(doc.data() as Record<string, unknown>)).sort(byUpdatedDesc);
    const drafts = merged.slice(0, limit);
    const last = drafts[drafts.length - 1];
    return { drafts, nextCursor: merged.length > limit && last ? { updatedAt: last.updatedAt, id: last.id } : null };
  },
  async getItineraryDraftRevision(draftId, revision) {
    const db = getDb();
    const [data, base] = await Promise.all([
      db.collection(DRAFT_COLLECTIONS.revisions).doc(revisionDocId(draftId, revision)).get(),
      db.collection(DRAFT_COLLECTIONS.bases).doc(revisionDocId(draftId, revision)).get(),
    ]);
    if (!data.exists) return null;
    const { tripId: _tripId, ...rest } = data.data() as Record<string, unknown>;
    return { ...(rest as unknown as ItineraryDraftRevision), baseSnapshot: (base.data()?.base ?? null) as ItineraryDraftRevision['baseSnapshot'] };
  },
  async listItineraryDraftRevisions(draftId, limit = 50) {
    const snap = await getDb().collection(DRAFT_COLLECTIONS.revisions).where('draftId', '==', draftId).orderBy('revision', 'desc').limit(limit).get();
    return snap.docs.map((doc) => {
      const { tripId: _tripId, ...rest } = doc.data();
      return rest as Omit<ItineraryDraftRevision, 'baseSnapshot'>;
    });
  },
  async listItineraryDraftApplications(draftId, limit = 50) {
    const snap = await getDb().collection(DRAFT_COLLECTIONS.applications).where('draftId', '==', draftId).orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((doc) => {
      const { idempotencyHash: _hash, ...rest } = doc.data();
      return rest as ItineraryDraftApplication;
    });
  },
  async listItineraryDraftFeedback(draftId, afterSequence, limit = 200) {
    const snap = await getDb().collection(DRAFT_COLLECTIONS.feedback).where('draftId', '==', draftId)
      .where('sequence', '>', afterSequence).orderBy('sequence', 'asc').limit(limit).get();
    return snap.docs.map((doc) => doc.data() as ItineraryDraftFeedback);
  },
  async claimDomainEvents(leaseOwner, limit, leaseSeconds) {
    const db = getDb();
    const now = new Date();
    const due = await db.collection(DRAFT_COLLECTIONS.outbox).where('pending', '==', true)
      .where('nextAttemptAt', '<=', now.toISOString()).orderBy('nextAttemptAt', 'asc').limit(limit).get();
    const claimed: DomainEvent[] = [];
    for (const doc of due.docs) {
      const event = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        const data = fresh.data();
        if (!data || data.pending !== true || (data.leaseExpiresAt && String(data.leaseExpiresAt) > now.toISOString())) return null;
        const attempts = Number(data.attempts ?? 0) + 1;
        tx.update(doc.ref, { leaseOwner, leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000).toISOString(), attempts });
        const { pending: _p, leaseOwner: _o, leaseExpiresAt: _e, ...rest } = data;
        return { ...(rest as DomainEvent), attempts };
      });
      if (event) claimed.push(event);
    }
    return claimed;
  },
  async completeDomainEvent(eventId, leaseOwner) {
    const db = getDb();
    const ref = db.collection(DRAFT_COLLECTIONS.outbox).doc(eventId);
    await db.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data();
      if (data?.leaseOwner !== leaseOwner) return;
      tx.update(ref, { pending: false, dispatchedAt: new Date().toISOString(), leaseOwner: null, leaseExpiresAt: null });
    });
  },
  async failDomainEvent(eventId, leaseOwner, error, retryAt) {
    const db = getDb();
    const ref = db.collection(DRAFT_COLLECTIONS.outbox).doc(eventId);
    await db.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data();
      if (data?.leaseOwner !== leaseOwner) return;
      tx.update(ref, { nextAttemptAt: retryAt.toISOString(), lastError: error.slice(0, 200), leaseOwner: null, leaseExpiresAt: null });
    });
  },
  async listDraftsByAuthor(userId) {
    const snap = await draftsCol().where('createdBy', '==', userId).get();
    return snap.docs.map((doc) => stripListed(doc.data())).sort(byUpdatedDesc);
  },
  async listFeedbackByAuthor(userId) {
    const snap = await getDb().collection(DRAFT_COLLECTIONS.feedback).where('authorUserId', '==', userId).get();
    return snap.docs.map((doc) => doc.data() as ItineraryDraftFeedback);
  },
  async eraseDraftAuthor(userId) {
    const db = getDb();
    let touched = 0;
    for (const doc of (await draftsCol().where('createdBy', '==', userId).get()).docs) {
      if (doc.data().visibility === 'private') {
        for (const collection of [DRAFT_COLLECTIONS.feedback, DRAFT_COLLECTIONS.applications, DRAFT_COLLECTIONS.bases, DRAFT_COLLECTIONS.revisions]) {
          await deleteWhere(collection, 'draftId', doc.id);
        }
        await doc.ref.delete();
      } else {
        await doc.ref.update({ createdBy: FORMER_MEMBER_ID, sharedBy: null });
      }
      touched += 1;
    }
    for (const [collection, field, patch] of [
      [DRAFT_COLLECTIONS.revisions, 'author.userId', { 'author.userId': null }],
      [DRAFT_COLLECTIONS.feedback, 'authorUserId', { authorUserId: null }],
      [DRAFT_COLLECTIONS.applications, 'actorUserId', { actorUserId: null }],
    ] as const) {
      for (;;) {
        const snap = await db.collection(collection).where(field, '==', userId).limit(200).get();
        if (snap.empty) break;
        const batch = db.batch();
        snap.docs.forEach((doc) => batch.update(doc.ref, patch));
        await batch.commit();
        touched += snap.size;
      }
    }
    return touched;
  },
  async pruneDomainEvents(before, limit) {
    const snap = await getDb().collection(DRAFT_COLLECTIONS.outbox).where('pending', '==', false)
      .where('dispatchedAt', '<', before.toISOString()).orderBy('dispatchedAt', 'asc').limit(limit).get();
    const batch = getDb().batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    if (!snap.empty) await batch.commit();
    return snap.size;
  },
  async pruneItineraryDrafts(before, limit) {
    const snap = await draftsCol().where('status', 'in', ['discarded', 'superseded'])
      .where('updatedAt', '<', before.toISOString()).orderBy('updatedAt', 'asc').limit(limit).get();
    for (const doc of snap.docs) {
      for (const collection of [DRAFT_COLLECTIONS.feedback, DRAFT_COLLECTIONS.applications, DRAFT_COLLECTIONS.bases, DRAFT_COLLECTIONS.revisions]) {
        await deleteWhere(collection, 'draftId', doc.id);
      }
      await doc.ref.delete();
    }
    return snap.size;
  },
  async pruneItineraryDraftRevisions(draftId, keep, pinned) {
    const db = getDb();
    const snap = await db.collection(DRAFT_COLLECTIONS.revisions).where('draftId', '==', draftId).orderBy('revision', 'desc').get();
    const doomed = snap.docs.map((doc) => Number(doc.data().revision)).slice(keep).filter((revision) => !pinned.includes(revision));
    for (const revision of doomed) {
      const batch = db.batch();
      batch.delete(db.collection(DRAFT_COLLECTIONS.revisions).doc(revisionDocId(draftId, revision)));
      batch.delete(db.collection(DRAFT_COLLECTIONS.bases).doc(revisionDocId(draftId, revision)));
      await batch.commit();
    }
    return doomed.length;
  },
};
