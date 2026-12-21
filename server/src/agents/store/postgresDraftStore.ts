import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import * as postgres from '../../db.postgres';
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
  WbBookingKind,
} from '../../types';
import {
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

const UNIQUE_VIOLATION = '23505';
const isUniqueViolation = (error: unknown): boolean => {
  const e = error as { code?: string; message?: string } | null;
  return e?.code === UNIQUE_VIOLATION || /duplicate key|unique constraint/i.test(String(e?.message ?? ''));
};

const json = (value: unknown): string => JSON.stringify(value);
const parse = <T>(value: unknown): T => (typeof value === 'string' ? JSON.parse(value) : value) as T;
const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value ?? ''));
const num = (value: unknown): number | null => (value == null || value === '' ? null : Number(value));

const ACTIVITY_COLUMNS = `
  tu.id, tu.user_id as "userId", tu.trip_id as "tripId", tu.status,
  COALESCE(NULLIF(tu.activity_type, ''), 'Tour') as "activityType",
  COALESCE(to_char(tu.date, 'YYYY-MM-DD'), '') as date,
  tu.near_lodging_id as "nearLodgingId", tu.name, tu.start_location as "startLocation",
  tu.lat, tu.lng, tu.geo_city as "geoCity", tu.coordinate_source as "coordinateSource", tu.catalog_id as "catalogId",
  tu.day_position as "dayPosition", tu.day_order_pinned as "dayOrderPinned",
  tu.start_time as "startTime", tu.duration, tu.cost::numeric as cost,
  tu.estimated_cost as "estimatedCost", tu.estimated_cost_currency as "estimatedCostCurrency",
  to_char(tu.free_cancel_by, 'YYYY-MM-DD') as "freeCancelBy", tu.booked_on as "bookedOn", tu.reference, tu.notes,
  COALESCE(tu.paid_by, '[]'::jsonb) as "paidBy", COALESCE(tu.traveler_ids, '[]'::jsonb) as "travelerIds",
  tu.created_at as "createdAt"`;

const mapActivity = (row: any): Activity => ({
  ...row,
  status: normalizeItineraryStatus(row.status),
  cost: Number(row.cost ?? 0),
  estimatedCost: num(row.estimatedCost),
  estimatedCostCurrency: row.estimatedCostCurrency ?? null,
  lat: num(row.lat),
  lng: num(row.lng),
  dayPosition: row.dayPosition == null ? null : Number(row.dayPosition),
  dayOrderPinned: Boolean(row.dayOrderPinned),
  notes: row.notes ?? '',
  paidBy: Array.isArray(parse(row.paidBy)) ? parse(row.paidBy) : [],
  travelerIds: Array.isArray(parse(row.travelerIds)) ? parse(row.travelerIds) : [],
  createdAt: iso(row.createdAt),
});

/** Column names for the Activity fields the draft engine writes. */
const ACTIVITY_FIELD_COLUMNS: Partial<Record<keyof Activity, string>> = {
  status: 'status', activityType: 'activity_type', date: 'date', name: 'name', startLocation: 'start_location',
  startTime: 'start_time', duration: 'duration', notes: 'notes', lat: 'lat', lng: 'lng',
  coordinateSource: 'coordinate_source', dayPosition: 'day_position', estimatedCost: 'estimated_cost',
  estimatedCostCurrency: 'estimated_cost_currency', cost: 'cost', reference: 'reference',
  freeCancelBy: 'free_cancel_by', bookedOn: 'booked_on',
};

// Bookings: one normalized record (BookingRecord), three tables. A field missing from a kind's map
// is not stored for that kind.
const BOOKING_TABLES: Record<WbBookingKind, string> = { lodging: 'lodgings', transfer: 'flights', car_rental: 'car_rentals' };
const BOOKING_COLUMNS: Record<WbBookingKind, Partial<Record<keyof BookingRecord, string>>> = {
  lodging: {
    status: 'status', name: 'name', startDate: 'check_in_date', endDate: 'check_out_date', startTime: 'check_in_time', endTime: 'check_out_time', location: 'address', rooms: 'rooms',
    cost: 'total_cost', costPerNight: 'cost_per_night', refundBy: 'refund_by', lat: 'lat', lng: 'lng', coordinateSource: 'coordinate_source', notes: 'notes',
  },
  transfer: {
    status: 'status', startDate: 'departure_date', endDate: 'arrival_date', startTime: 'departure_time', endTime: 'arrival_time',
    location: 'departure_location', endLocation: 'arrival_location', provider: 'carrier', serviceNumber: 'flight_number',
    transferType: 'transfer_type', cost: 'cost', reference: 'booking_reference',
  },
  car_rental: {
    status: 'status', startDate: 'pickup_date', endDate: 'dropoff_date', startTime: 'pickup_time', endTime: 'dropoff_time', location: 'pickup_location', endLocation: 'dropoff_location',
    provider: 'vendor', vehicle: 'model', cost: 'cost', reference: 'reference', notes: 'notes',
  },
};
const DATE_FIELDS = new Set<keyof BookingRecord>(['startDate', 'endDate', 'refundBy']);
/** A three-letter place is an airport code, stored upper-cased beside the place (as insertFlight does). */
const airportCode = (place: unknown): string | null => (typeof place === 'string' && /^[A-Za-z]{3}$/.test(place.trim()) ? place.trim().toUpperCase() : null);

/** Column → value pairs for the fields of `values` this kind stores. */
const bookingColumns = (kind: WbBookingKind, values: BookingPatch): Array<[string, unknown]> => {
  const out: Array<[string, unknown]> = [];
  for (const [field, column] of Object.entries(BOOKING_COLUMNS[kind]) as Array<[keyof BookingRecord, string]>) {
    const value = (values as Record<string, unknown>)[field];
    if (value === undefined) continue;
    out.push([column, DATE_FIELDS.has(field) ? (value || null) : value]);
    if (kind === 'transfer' && field === 'location') out.push(['departure_airport_code', airportCode(value)]);
    if (kind === 'transfer' && field === 'endLocation') out.push(['arrival_airport_code', airportCode(value)]);
  }
  return out;
};

/** Date columns per table, read back as YYYY-MM-DD text (a JS Date would depend on the server's time zone). */
const BOOKING_DATE_COLUMNS: Record<WbBookingKind, [string, string]> = {
  lodging: ['check_in_date', 'check_out_date'], transfer: ['departure_date', 'arrival_date'], car_rental: ['pickup_date', 'dropoff_date'],
};
const day = (value: unknown): string => (value ? String(value).slice(0, 10) : '');
const jsonList = (value: unknown): string[] => { const list = parse<unknown>(value); return Array.isArray(list) ? list.map(String) : []; };

const mapBookingRow = (kind: WbBookingKind, row: any): BookingRecord => ({
  kind, id: row.id, tripId: row.trip_id, userId: row.user_id, status: normalizeItineraryStatus(row.status),
  name: kind === 'lodging' ? row.name ?? '' : '',
  startDate: day(row.start_day),
  endDate: day(row.end_day),
  startTime: (kind === 'transfer' ? row.departure_time : kind === 'lodging' ? row.check_in_time : row.pickup_time) ?? '',
  endTime: (kind === 'transfer' ? row.arrival_time : kind === 'lodging' ? row.check_out_time : row.dropoff_time) ?? '',
  location: (kind === 'lodging' ? row.address : kind === 'transfer' ? row.departure_location ?? row.departure_airport_code : row.pickup_location) ?? '',
  endLocation: (kind === 'transfer' ? row.arrival_location ?? row.arrival_airport_code : kind === 'car_rental' ? row.dropoff_location : '') ?? '',
  provider: (kind === 'transfer' ? row.carrier : kind === 'car_rental' ? row.vendor : '') ?? '',
  serviceNumber: kind === 'transfer' ? row.flight_number ?? '' : '',
  transferType: kind === 'transfer' ? row.transfer_type ?? 'Flight' : '',
  rooms: kind === 'lodging' ? Number(row.rooms ?? 1) : 0,
  vehicle: kind === 'car_rental' ? row.model ?? '' : '',
  cost: Number((kind === 'lodging' ? row.total_cost : row.cost) ?? 0),
  costPerNight: kind === 'lodging' ? Number(row.cost_per_night ?? 0) : 0,
  refundBy: kind === 'lodging' ? day(row.refund_by_day ?? row.refund_by) : '',
  lat: kind === 'lodging' ? num(row.lat) : null,
  lng: kind === 'lodging' ? num(row.lng) : null,
  coordinateSource: kind === 'lodging' ? (row.coordinate_source ?? null) : null,
  reference: (kind === 'transfer' ? row.booking_reference : kind === 'car_rental' ? row.reference : '') ?? '',
  notes: kind === 'transfer' ? '' : row.notes ?? '',
  travelerIds: jsonList(kind === 'transfer' ? row.passenger_ids : row.traveler_ids),
  paidBy: jsonList(row.paid_by),
});

const DETAIL_FIELD_COLUMNS: Partial<Record<keyof ItineraryDetail, string>> = {
  day: 'day', time: 'time', activity: 'activity', kind: 'kind', noteBody: 'note_body', placeId: 'place_id',
  position: 'position', estimatedCost: 'estimated_cost', estimatedCostCurrency: 'estimated_cost_currency',
};

const columnValue = (field: string, value: unknown): unknown => {
  if (field === 'date' || field === 'freeCancelBy') return value ? value : null;
  if (field === 'paidBy' || field === 'travelerIds') return json(value ?? []);
  return value ?? null;
};

const mapDraftRow = (row: any): ItineraryDraft => parse<ItineraryDraft>(row.data);

const pgTx = (client: PoolClient, options: { lock?: boolean } = {}): DraftTx => {
  const q = <T extends import('pg').QueryResultRow = any>(sql: string, params: unknown[] = []) => client.query<T>(sql, params as any[]);
  const insertOrConflict = async (what: DraftStoreConflict['what'], sql: string, params: unknown[]): Promise<void> => {
    // The conflict aborts the whole transaction (the caller rethrows it), so no savepoint is
    // needed. Callers hold the trip or draft row lock, so on real Postgres a conflict only means
    // the record was written by an earlier, committed transaction.
    try {
      await q(sql, params);
    } catch (error) {
      if (isUniqueViolation(error)) throw new DraftStoreConflict(what);
      throw error;
    }
  };
  const patchRow = async (table: string, id: string, columns: Partial<Record<string, string>>, patch: Record<string, unknown>, touch?: string) => {
    const sets: string[] = []; const params: unknown[] = [id];
    for (const [field, value] of Object.entries(patch)) {
      const column = columns[field];
      if (!column || value === undefined) continue;
      params.push(columnValue(field, value));
      sets.push(`${column} = $${params.length}`);
    }
    if (touch) sets.push(`${touch} = NOW()`);
    if (!sets.length) return;
    await q(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = $1`, params);
  };

  return {
    provider: 'postgres',
    memberAccess: (tripId, userId) => postgres.ensureUserInTrip(tripId, userId),
    async groupOwnerId(groupId) {
      const { rows } = await q<{ ownerId: string }>('SELECT owner_id as "ownerId" FROM groups WHERE id = $1', [groupId]);
      return rows[0]?.ownerId ?? null;
    },
    async getDraft(draftId) {
      const { rows } = await q('SELECT data FROM itinerary_drafts WHERE id = $1 FOR UPDATE', [draftId]);
      return rows[0] ? mapDraftRow(rows[0]) : null;
    },
    async listActiveDrafts(tripId) {
      const { rows } = await q(`SELECT data FROM itinerary_drafts WHERE trip_id = $1 AND status IN ('open', 'partially_applied')`, [tripId]);
      return rows.map(mapDraftRow);
    },
    async putDraft(draft) {
      const { rowCount } = await q(
        'UPDATE itinerary_drafts SET visibility = $2, status = $3, latest_revision = $4, updated_at = $5, data = $6 WHERE id = $1',
        [draft.id, draft.visibility, draft.status, draft.latestRevision, draft.updatedAt, json(draft)]
      );
      if (!rowCount) {
        await q(
          `INSERT INTO itinerary_drafts (id, trip_id, created_by, visibility, status, latest_revision, updated_at, data)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [draft.id, draft.tripId, draft.createdBy, draft.visibility, draft.status, draft.latestRevision, draft.updatedAt, json(draft)]
        );
      }
    },
    async getRevision(draftId, revision) {
      const { rows } = await q('SELECT data, base FROM itinerary_draft_revisions WHERE draft_id = $1 AND revision = $2', [draftId, revision]);
      return rows[0] ? { ...parse<ItineraryDraftRevision>(rows[0].data), baseSnapshot: parse(rows[0].base) } : null;
    },
    async createRevision(revision) {
      const { baseSnapshot, ...rest } = revision;
      await insertOrConflict('revision',
        'INSERT INTO itinerary_draft_revisions (draft_id, revision, trip_id, created_at, data, base) VALUES ($1, $2, $3, $4, $5, $6)',
        [revision.draftId, revision.revision, revision.payload.tripId, revision.createdAt, json(rest), json(baseSnapshot)]);
    },
    async getApplicationByHash(hash) {
      const { rows } = await q('SELECT data FROM itinerary_draft_applications WHERE idempotency_hash = $1', [hash]);
      return rows[0] ? parse<ItineraryDraftApplication>(rows[0].data) : null;
    },
    async getApplication(id) {
      const { rows } = await q('SELECT data FROM itinerary_draft_applications WHERE id = $1 FOR UPDATE', [id]);
      return rows[0] ? parse<ItineraryDraftApplication>(rows[0].data) : null;
    },
    async createApplication(application, hash) {
      await insertOrConflict('application',
        'INSERT INTO itinerary_draft_applications (id, draft_id, trip_id, idempotency_hash, created_at, data) VALUES ($1, $2, $3, $4, $5, $6)',
        [application.id, application.draftId, application.tripId, hash, application.createdAt, json(application)]);
    },
    async updateApplication(application) {
      await q('UPDATE itinerary_draft_applications SET data = $2 WHERE id = $1', [application.id, json(application)]);
    },
    async getLineage(tripId, lineageKey) {
      const { rows } = await q(
        `SELECT trip_id as "tripId", lineage_key as "lineageKey", target_type, target_id, draft_id as "draftId",
                application_id as "applicationId", created_at as "createdAt"
         FROM itinerary_draft_lineage WHERE trip_id = $1 AND lineage_key = $2`, [tripId, lineageKey]);
      const row = rows[0];
      return row ? { tripId: row.tripId, lineageKey: row.lineageKey, target: { type: row.target_type, id: row.target_id }, draftId: row.draftId, applicationId: row.applicationId, createdAt: iso(row.createdAt) } : null;
    },
    async createLineage(record: DraftLineageRecord) {
      await insertOrConflict('lineage',
        `INSERT INTO itinerary_draft_lineage (trip_id, lineage_key, target_type, target_id, draft_id, application_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [record.tripId, record.lineageKey, record.target.type, record.target.id, record.draftId, record.applicationId, record.createdAt]);
    },
    async deleteLineage(tripId, lineageKey) {
      await q('DELETE FROM itinerary_draft_lineage WHERE trip_id = $1 AND lineage_key = $2', [tripId, lineageKey]);
    },
    async createFeedback(feedback) {
      await insertOrConflict('feedback',
        'INSERT INTO itinerary_draft_feedback (draft_id, sequence, trip_id, created_at, data) VALUES ($1, $2, $3, $4, $5)',
        [feedback.draftId, feedback.sequence, feedback.tripId, feedback.createdAt, json(feedback)]);
    },
    async enqueueEvent(event: DomainEvent) {
      await insertOrConflict('event',
        `INSERT INTO domain_event_outbox (id, kind, trip_id, dedupe_key, pending, attempts, next_attempt_at, created_at, data)
         VALUES ($1, $2, $3, $4, TRUE, 0, $5, $6, $7)`,
        [event.id, event.kind, event.tripId, event.dedupeKey, event.nextAttemptAt, event.createdAt, json(event)]);
    },
    async audit(entry) {
      await postgres.writeAuditLog({ actorUserId: entry.actorUserId, action: entry.action, afterState: entry.afterState });
    },
    async feed(entry) {
      await postgres.writeActivity(entry.tripId, entry.actorUserId, entry.type, entry.title, entry.summary, entry.metadata);
    },
    async loadLive(tripId): Promise<LiveTripRaw> {
      // Serializes applies, undos and revision writes per trip.
      if (options.lock !== false) await q('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
      const trip = await postgres.getTripById(tripId);
      if (!trip) throw new Error('Trip not found');
      const itineraryRows = await q(
        `SELECT id, trip_id as "tripId", destination, days, budget, plan_markdown as "planMarkdown", day_themes as "dayThemes", created_at as "createdAt"
         FROM itineraries WHERE trip_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [tripId]);
      const itineraryRow = itineraryRows.rows[0];
      const itinerary: Itinerary | null = itineraryRow
        ? { ...itineraryRow, userId: '', budget: num(itineraryRow.budget), dayThemes: parse(itineraryRow.dayThemes) ?? null, createdAt: iso(itineraryRow.createdAt) }
        : null;
      const activities = (await q(`SELECT ${ACTIVITY_COLUMNS} FROM tours tu WHERE tu.trip_id = $1`, [tripId])).rows.map(mapActivity);
      let details: ItineraryDetail[] = [];
      if (itinerary) {
        const detailRows = (await q(
          `SELECT id, itinerary_id as "itineraryId", day, time, activity, cost, kind, place_id as "placeId", note_body as "noteBody",
                  position, estimated_cost as "estimatedCost", estimated_cost_currency as "estimatedCostCurrency", updated_at as "updatedAt"
           FROM itinerary_details WHERE itinerary_id = $1`, [itinerary.id])).rows;
        const children = (await q(
          `SELECT c.id, c.detail_id as "detailId", c.position, c.label, c.checked_by as "checkedBy", c.checked_at as "checkedAt", c.created_at as "createdAt"
           FROM itinerary_checklist_items c JOIN itinerary_details d ON d.id = c.detail_id WHERE d.itinerary_id = $1`, [itinerary.id])).rows;
        const byDetail = new Map<string, ItineraryChecklistItem[]>();
        for (const child of children) {
          const item: ItineraryChecklistItem = { ...child, position: Number(child.position), checkedAt: child.checkedAt ? iso(child.checkedAt) : null, createdAt: iso(child.createdAt) };
          byDetail.set(child.detailId, [...(byDetail.get(child.detailId) ?? []), item]);
        }
        details = detailRows.map((row: any) => ({
          ...row,
          day: Number(row.day),
          position: Number(row.position ?? 0),
          cost: num(row.cost),
          estimatedCost: num(row.estimatedCost),
          kind: (row.kind as ItineraryDetailKind) ?? 'activity',
          updatedAt: row.updatedAt ? iso(row.updatedAt) : null,
          checklistItems: (byDetail.get(row.id) ?? []).sort((a, b) => a.position - b.position),
        }));
      }
      const bookings: BookingRecord[] = [];
      for (const kind of Object.keys(BOOKING_TABLES) as WbBookingKind[]) {
        const [start, end] = BOOKING_DATE_COLUMNS[kind];
        const extraDate = kind === 'lodging' ? `, to_char(refund_by, 'YYYY-MM-DD') as refund_by_day` : '';
        const { rows } = await q(
          `SELECT *, to_char(${start}, 'YYYY-MM-DD') as start_day, to_char(${end}, 'YYYY-MM-DD') as end_day${extraDate} FROM ${BOOKING_TABLES[kind]} WHERE trip_id = $1`,
          [tripId]);
        bookings.push(...rows.map((row: any) => mapBookingRow(kind, row)));
      }
      return { trip, itinerary, activities, details, bookings };
    },
    async updateTrip(tripId, patch) {
      const columns = { startDate: 'start_date', endDate: 'end_date', startMonth: 'start_month', startYear: 'start_year', durationDays: 'duration_days', locationIds: 'location_ids' };
      for (const [field, column] of Object.entries(columns)) {
        const value = patch[field as keyof typeof columns];
        if (value !== undefined) await q(`UPDATE trips SET ${column} = $2 WHERE id = $1`, [tripId, Array.isArray(value) ? json(value) : value]);
      }
    },
    async createItinerary(itinerary) {
      await q(
        `INSERT INTO itineraries (id, trip_id, destination, days, budget, plan_markdown, day_themes, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [itinerary.id, itinerary.tripId, itinerary.destination, itinerary.days, itinerary.budget ?? null,
          itinerary.planMarkdown ?? null, itinerary.dayThemes ? json(itinerary.dayThemes) : null, itinerary.createdAt]);
    },
    async updateItinerary(itineraryId, patch) {
      if (patch.dayThemes !== undefined) await q('UPDATE itineraries SET day_themes = $2 WHERE id = $1', [itineraryId, patch.dayThemes ? json(patch.dayThemes) : null]);
      if (patch.planMarkdown !== undefined) await q('UPDATE itineraries SET plan_markdown = $2 WHERE id = $1', [itineraryId, patch.planMarkdown]);
    },
    async insertActivity(a) {
      await q(
        `INSERT INTO tours (id, user_id, trip_id, status, activity_type, date, name, start_location, start_time, duration, cost,
                            free_cancel_by, booked_on, reference, notes, paid_by, traveler_ids, lat, lng, coordinate_source, day_position,
                            estimated_cost, estimated_cost_currency, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
        [a.id, a.userId, a.tripId, a.status, a.activityType, a.date || null, a.name, a.startLocation, a.startTime, a.duration, a.cost,
          a.freeCancelBy || null, a.bookedOn, a.reference, a.notes ?? '', json(a.paidBy ?? []), json(a.travelerIds ?? []), a.lat ?? null, a.lng ?? null,
          a.coordinateSource ?? null, a.dayPosition ?? null, a.estimatedCost ?? null, a.estimatedCostCurrency ?? null, a.createdAt]);
    },
    updateActivity: (id, patch) => patchRow('tours', id, ACTIVITY_FIELD_COLUMNS as Record<string, string>, patch as Record<string, unknown>),
    async deleteActivity(id) { await q('DELETE FROM tours WHERE id = $1', [id]); },
    async insertDetail(d) {
      await q(
        `INSERT INTO itinerary_details (id, itinerary_id, day, time, activity, cost, kind, place_id, note_body, position,
                                        estimated_cost, estimated_cost_currency, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
        [d.id, d.itineraryId, d.day, d.time ?? null, d.activity, d.cost ?? null, d.kind ?? 'note', d.placeId ?? null, d.noteBody ?? null,
          d.position ?? 0, d.estimatedCost ?? null, d.estimatedCostCurrency ?? null]);
      for (const item of d.checklistItems ?? []) {
        await q('INSERT INTO itinerary_checklist_items (id, detail_id, position, label) VALUES ($1, $2, $3, $4)', [item.id, d.id, item.position, item.label]);
      }
    },
    updateDetail: (id, patch) => patchRow('itinerary_details', id, DETAIL_FIELD_COLUMNS as Record<string, string>, patch as Record<string, unknown>, 'updated_at'),
    async replaceChecklist(detailId, items) {
      await q('DELETE FROM itinerary_checklist_items WHERE detail_id = $1', [detailId]);
      for (const item of items) {
        await q(
          'INSERT INTO itinerary_checklist_items (id, detail_id, position, label, checked_by, checked_at) VALUES ($1, $2, $3, $4, $5, $6)',
          [item.id, detailId, item.position, item.label, item.checkedBy ?? null, item.checkedAt ?? null]);
      }
    },
    async deleteDetail(id) {
      await q('DELETE FROM itinerary_checklist_items WHERE detail_id = $1', [id]);
      await q('DELETE FROM itinerary_details WHERE id = $1', [id]);
    },
    async insertBooking(b) {
      const people = json(b.travelerIds);
      const fixed: Array<[string, unknown]> = b.kind === 'transfer'
        ? [['id', b.id], ['user_id', b.userId], ['trip_id', b.tripId], ['passenger_name', ''], ['passenger_ids', people], ['paid_by', '[]']]
        : [['id', b.id], ['user_id', b.userId], ['trip_id', b.tripId], ['traveler_ids', people], ['paid_by', '[]']];
      // Required columns of the flights and car_rentals tables that a booking may leave empty.
      const defaults: Array<[string, unknown]> = b.kind === 'car_rental' ? [['prepaid', '']] : [];
      const columns = [...fixed, ...defaults, ...bookingColumns(b.kind, b)];
      await q(
        `INSERT INTO ${BOOKING_TABLES[b.kind]} (${columns.map(([c]) => c).join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        columns.map(([, v]) => v));
    },
    async updateBooking(kind, id, patch) {
      const columns = bookingColumns(kind, patch);
      if (!columns.length) return;
      await q(`UPDATE ${BOOKING_TABLES[kind]} SET ${columns.map(([c], i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...columns.map(([, v]) => v)]);
    },
    async deleteBooking(kind, id) {
      await q(`DELETE FROM ${BOOKING_TABLES[kind]} WHERE id = $1`, [id]);
    },
    async activityHasSharedState(activityId, ownSourceType) {
      const expenses = (await q('SELECT source_type, payer_ids FROM expenses WHERE source_id = $1 LIMIT 20', [activityId])).rows;
      if (expenses.some((e: any) => !(ownSourceType && e.source_type === ownSourceType && !jsonList(e.payer_ids).length))) return true;
      for (const sql of [
        'SELECT id FROM item_votes WHERE item_id = $1 LIMIT 1',
        'SELECT stars FROM item_ratings WHERE item_id = $1 LIMIT 1',
      ]) {
        if ((await q(sql, [activityId])).rows.length) return true;
      }
      return false;
    },
    async sourceExpense(sourceType, sourceId) {
      const row = (await q('SELECT amount, payer_ids FROM expenses WHERE source_type = $1 AND source_id = $2 LIMIT 1', [sourceType, sourceId])).rows[0];
      return row ? { amount: Number(row.amount ?? 0), payerIds: jsonList(row.payer_ids) } : null;
    },
  };
};

const DEFAULT_PAGE = 20;

export const postgresDraftStore: DraftStore = {
  runItineraryDraftTransaction: (work) => postgres.withPlanningTransaction((client) => work(pgTx(client))),
  // A consistent read of the live itinerary without the trip row lock (agent read tools).
  loadLiveTrip: (tripId) => postgres.withPlanningTransaction((client) => pgTx(client, { lock: false }).loadLive(tripId)),
  async getItineraryDraft(draftId) {
    const { rows } = await postgres.queryBlog('SELECT data FROM itinerary_drafts WHERE id = $1', [draftId]);
    return rows[0] ? mapDraftRow(rows[0]) : null;
  },
  async listItineraryDraftsForTrip(tripId, viewerUserId, options = {}) {
    const limit = Math.min(Math.max(options.limit ?? DEFAULT_PAGE, 1), 100);
    const cursor: DraftListCursor | null = options.cursor ?? null;
    const params: unknown[] = [tripId, viewerUserId, limit + 1];
    let cursorSql = '';
    if (cursor) {
      params.push(cursor.updatedAt, cursor.id);
      cursorSql = 'AND (updated_at < $4 OR (updated_at = $4 AND id < $5))';
    }
    const { rows } = await postgres.queryBlog(
      `SELECT data FROM itinerary_drafts
       WHERE trip_id = $1 ${options.includeClosed ? '' : "AND status NOT IN ('discarded', 'superseded')"} AND (visibility = 'group' OR created_by = $2) ${cursorSql}
       ORDER BY updated_at DESC, id DESC LIMIT $3`, params);
    const drafts = rows.map(mapDraftRow);
    const page = drafts.slice(0, limit);
    const last = page[page.length - 1];
    return { drafts: page, nextCursor: drafts.length > limit && last ? { updatedAt: last.updatedAt, id: last.id } : null };
  },
  async getItineraryDraftRevision(draftId, revision) {
    const { rows } = await postgres.queryBlog('SELECT data, base FROM itinerary_draft_revisions WHERE draft_id = $1 AND revision = $2', [draftId, revision]);
    return rows[0] ? { ...parse<ItineraryDraftRevision>(rows[0].data), baseSnapshot: parse(rows[0].base) } : null;
  },
  async listItineraryDraftRevisions(draftId, limit = 50) {
    const { rows } = await postgres.queryBlog('SELECT data FROM itinerary_draft_revisions WHERE draft_id = $1 ORDER BY revision DESC LIMIT $2', [draftId, limit]);
    return rows.map((row) => parse<Omit<ItineraryDraftRevision, 'baseSnapshot'>>(row.data));
  },
  async listItineraryDraftApplications(draftId, limit = 50) {
    const { rows } = await postgres.queryBlog('SELECT data FROM itinerary_draft_applications WHERE draft_id = $1 ORDER BY created_at DESC LIMIT $2', [draftId, limit]);
    return rows.map((row) => parse<ItineraryDraftApplication>(row.data));
  },
  async listItineraryDraftFeedback(draftId, afterSequence, limit = 200) {
    const { rows } = await postgres.queryBlog(
      'SELECT data FROM itinerary_draft_feedback WHERE draft_id = $1 AND sequence > $2 ORDER BY sequence ASC LIMIT $3', [draftId, afterSequence, limit]);
    return rows.map((row) => parse<ItineraryDraftFeedback>(row.data));
  },
  async claimDomainEvents(leaseOwner, limit, leaseSeconds) {
    const now = new Date();
    const until = new Date(now.getTime() + leaseSeconds * 1000);
    // Claim one row at a time with a conditional UPDATE: exactly one claimer wins each row on
    // every adapter, without depending on SKIP LOCKED (not available on pg-mem).
    const { rows } = await postgres.queryBlog(
      `SELECT id FROM domain_event_outbox WHERE pending = TRUE AND next_attempt_at <= $1
         AND (lease_expires_at IS NULL OR lease_expires_at <= $1)
       ORDER BY next_attempt_at ASC LIMIT $2`, [now, limit]);
    const claimed: DomainEvent[] = [];
    for (const { id } of rows) {
      const result = await postgres.queryBlog(
        `UPDATE domain_event_outbox SET lease_owner = $2, lease_expires_at = $3, attempts = attempts + 1
         WHERE id = $1 AND pending = TRUE AND (lease_expires_at IS NULL OR lease_expires_at <= $4)
         RETURNING data, attempts`, [id, leaseOwner, until, now]);
      if (result.rows[0]) claimed.push({ ...parse<DomainEvent>(result.rows[0].data), attempts: Number(result.rows[0].attempts) });
    }
    return claimed;
  },
  async completeDomainEvent(eventId, leaseOwner) {
    await postgres.queryBlog(
      `UPDATE domain_event_outbox SET pending = FALSE, dispatched_at = NOW(), lease_owner = NULL, lease_expires_at = NULL
       WHERE id = $1 AND lease_owner = $2`, [eventId, leaseOwner]);
  },
  async failDomainEvent(eventId, leaseOwner, error, retryAt) {
    await postgres.queryBlog(
      `UPDATE domain_event_outbox SET next_attempt_at = $3, last_error = $4, lease_owner = NULL, lease_expires_at = NULL
       WHERE id = $1 AND lease_owner = $2`, [eventId, leaseOwner, retryAt, error.slice(0, 200)]);
  },
  async listDraftsByAuthor(userId) {
    const { rows } = await postgres.queryBlog('SELECT data FROM itinerary_drafts WHERE created_by = $1 ORDER BY updated_at DESC', [userId]);
    return rows.map(mapDraftRow);
  },
  async listFeedbackByAuthor(userId) {
    const { rows } = await postgres.queryBlog(`SELECT data FROM itinerary_draft_feedback WHERE data->>'authorUserId' = $1`, [userId]);
    return rows.map((row) => parse<ItineraryDraftFeedback>(row.data));
  },
  async eraseDraftAuthor(userId) {
    let touched = 0;
    const own = (await postgres.queryBlog('SELECT id, visibility, data FROM itinerary_drafts WHERE created_by = $1', [userId])).rows;
    for (const row of own) {
      if (row.visibility === 'private') {
        for (const table of ['itinerary_draft_feedback', 'itinerary_draft_applications', 'itinerary_draft_revisions']) {
          await postgres.queryBlog(`DELETE FROM ${table} WHERE draft_id = $1`, [row.id]);
        }
        await postgres.queryBlog('DELETE FROM itinerary_drafts WHERE id = $1', [row.id]);
      } else {
        const draft = { ...mapDraftRow(row), createdBy: FORMER_MEMBER_ID, sharedBy: null };
        await postgres.queryBlog('UPDATE itinerary_drafts SET created_by = $2, data = $3 WHERE id = $1', [row.id, FORMER_MEMBER_ID, json(draft)]);
      }
      touched += 1;
    }
    const revisions = (await postgres.queryBlog(`SELECT draft_id, revision, data FROM itinerary_draft_revisions WHERE data->'author'->>'userId' = $1`, [userId])).rows;
    for (const row of revisions) {
      const data = parse<Record<string, any>>(row.data);
      await postgres.queryBlog('UPDATE itinerary_draft_revisions SET data = $3 WHERE draft_id = $1 AND revision = $2',
        [row.draft_id, row.revision, json({ ...data, author: { ...data.author, userId: null } })]);
      touched += 1;
    }
    const feedback = (await postgres.queryBlog(`SELECT draft_id, sequence, data FROM itinerary_draft_feedback WHERE data->>'authorUserId' = $1`, [userId])).rows;
    for (const row of feedback) {
      await postgres.queryBlog('UPDATE itinerary_draft_feedback SET data = $3 WHERE draft_id = $1 AND sequence = $2',
        [row.draft_id, row.sequence, json({ ...parse<Record<string, unknown>>(row.data), authorUserId: null })]);
      touched += 1;
    }
    const applications = (await postgres.queryBlog(`SELECT id, data FROM itinerary_draft_applications WHERE data->>'actorUserId' = $1`, [userId])).rows;
    for (const row of applications) {
      await postgres.queryBlog('UPDATE itinerary_draft_applications SET data = $2 WHERE id = $1', [row.id, json({ ...parse<Record<string, unknown>>(row.data), actorUserId: null })]);
      touched += 1;
    }
    return touched;
  },
  async pruneDomainEvents(before, limit) {
    const { rows } = await postgres.queryBlog(
      'SELECT id FROM domain_event_outbox WHERE pending = FALSE AND dispatched_at < $1 ORDER BY dispatched_at ASC LIMIT $2', [before, limit]);
    for (const { id } of rows) await postgres.queryBlog('DELETE FROM domain_event_outbox WHERE id = $1', [id]);
    return rows.length;
  },
  async pruneItineraryDrafts(before, limit) {
    const { rows } = await postgres.queryBlog(
      `SELECT id FROM itinerary_drafts WHERE status IN ('discarded', 'superseded') AND updated_at < $1 ORDER BY updated_at ASC LIMIT $2`,
      [before, limit]);
    for (const { id } of rows) {
      // Children first: pg-mem does not always apply ON DELETE CASCADE across composite keys.
      for (const table of ['itinerary_draft_feedback', 'itinerary_draft_applications', 'itinerary_draft_revisions']) {
        await postgres.queryBlog(`DELETE FROM ${table} WHERE draft_id = $1`, [id]);
      }
      await postgres.queryBlog('DELETE FROM itinerary_drafts WHERE id = $1', [id]);
    }
    return rows.length;
  },
  async pruneItineraryDraftRevisions(draftId, keep, pinned) {
    const { rows } = await postgres.queryBlog('SELECT revision FROM itinerary_draft_revisions WHERE draft_id = $1 ORDER BY revision DESC', [draftId]);
    const doomed = rows.map((row) => Number(row.revision)).slice(keep).filter((revision) => !pinned.includes(revision));
    for (const revision of doomed) {
      await postgres.queryBlog('DELETE FROM itinerary_draft_revisions WHERE draft_id = $1 AND revision = $2', [draftId, revision]);
    }
    return doomed.length;
  },
};

export const newDraftId = (): string => randomUUID();
