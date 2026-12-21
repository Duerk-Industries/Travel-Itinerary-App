import { canonicalOperationHash } from '../../services/planningOperations';
import { parseDurationMinutes } from '../../utils/duration';
import { normalizeItineraryStatus } from '../../utils/itineraryStatus';
import type {
  Activity,
  DraftItemFields,
  ItineraryDetail,
  LiveItem,
  LiveProjection,
  WbBooking,
  WbBookingKind,
  WbItem,
  WbTransferBooking,
  WbItinerary,
  WbProposedStatus,
  WbTarget,
} from '../../types';
import { WB_BOOKING_KINDS, WB_ITINERARY_SCHEMA, WB_TRANSFER_TYPES } from '../../types';
import type { BookingRecord, LiveTripRaw } from '../store/draftStoreTypes';
import { addDaysIso, daysBetweenIso, toIsoDay, tripCalendar } from './itinerarySchema';

// Projects the live trip into the shape the draft engine compares against (spec §4, Phase 0
// record §0.4). Pure: no database access.

/** Statuses that mean the traveler committed to the item: undo and removals leave them alone. */
export const PROTECTED_STATUSES = new Set(['Booked', 'Completed', 'Cancelled']);
/** Statuses a draft never changes. A Booked item can change, but only when a person applies it. */
export const LOCKED_STATUSES = new Set(['Completed', 'Cancelled']);

export const isBookingKind = (kind: unknown): kind is WbBookingKind => (WB_BOOKING_KINDS as readonly unknown[]).includes(kind);

/** Case-folded, whitespace-collapsed, punctuation-stripped name used to spot legacy duplicates. */
export const normalizeName = (value: string | null | undefined): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const textOrNull = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};
const numberOrNull = (value: unknown): number | null => {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export const emptyFields = (kind: DraftItemFields['kind']): DraftItemFields => ({
  kind, title: '', day: null, time: null, durationMinutes: null, activityType: null, locationText: null,
  lat: null, lng: null, notes: null, estimatedCost: null, estimatedCostCurrency: null, needsBooking: null,
  entries: null, position: null,
});

export const targetKey = (target: WbTarget): string => `${target.type}:${target.id}`;

export const activityFields = (activity: Activity, startDate: string | null): DraftItemFields => {
  const date = String(activity.date ?? '').slice(0, 10);
  const status = normalizeItineraryStatus(activity.status);
  return {
    ...emptyFields('activity'),
    title: activity.name ?? '',
    day: date && startDate ? daysBetweenIso(startDate, date) + 1 : null,
    time: textOrNull(activity.startTime),
    durationMinutes: parseDurationMinutes(activity.duration),
    activityType: textOrNull(activity.activityType),
    locationText: textOrNull(activity.startLocation),
    lat: numberOrNull(activity.lat),
    lng: numberOrNull(activity.lng),
    notes: textOrNull(activity.notes),
    estimatedCost: numberOrNull(activity.estimatedCost),
    estimatedCostCurrency: textOrNull(activity.estimatedCostCurrency),
    needsBooking: status === 'Needs Booking' ? true : status === 'Proposed' ? false : null,
    position: numberOrNull(activity.dayPosition),
    status,
    cost: positiveOrNull(activity.cost),
    costCurrency: null,
    reference: textOrNull(activity.reference),
    freeCancelBy: textOrNull(activity.freeCancelBy),
    bookedOn: textOrNull(activity.bookedOn),
  };
};

/** A recorded cost of 0 means "none recorded". */
const positiveOrNull = (value: unknown): number | null => {
  const n = numberOrNull(value);
  return n != null && n > 0 ? n : null;
};

/** What people call a transfer or car rental, since those records have no name of their own. */
export const bookingLabel = (b: Pick<BookingRecord, 'kind' | 'name' | 'provider' | 'serviceNumber' | 'location' | 'endLocation' | 'transferType'>): string => {
  if (b.kind === 'lodging') return b.name || 'Lodging';
  if (b.kind === 'car_rental') return [b.provider, 'car rental'].filter(Boolean).join(' ') || 'Car rental';
  const service = [b.provider, b.serviceNumber].filter(Boolean).join(' ');
  const route = b.location && b.endLocation ? `${b.location} → ${b.endLocation}` : '';
  return [service || b.transferType || 'Transfer', route].filter(Boolean).join(' · ');
};

// Lodging records have no confirmation-number column: it is kept as one "Confirmation: …" line of
// the notes, and the draft engine reads it back as `reference`.
const CONFIRMATION_LINE = /^Confirmation: *(.+?) *$/m;

/** A lodging's notes, split into the text people wrote and the confirmation number. */
export const splitLodgingNotes = (notes: string | null | undefined): { notes: string | null; reference: string | null } => {
  const value = String(notes ?? '');
  const match = value.match(CONFIRMATION_LINE);
  return {
    notes: textOrNull(value.replace(CONFIRMATION_LINE, '').replace(/\n{2,}/g, '\n')),
    reference: match ? textOrNull(match[1]) : null,
  };
};

export const joinLodgingNotes = (notes: string | null, reference: string | null): string =>
  [textOrNull(notes), textOrNull(reference) ? `Confirmation: ${textOrNull(reference)}` : null].filter(Boolean).join('\n');

export const bookingFields = (b: BookingRecord): DraftItemFields => ({
  ...emptyFields(b.kind),
  title: bookingLabel(b),
  time: textOrNull(b.startTime),
  locationText: textOrNull(b.location),
  lat: b.kind === 'lodging' ? numberOrNull(b.lat) : null,
  lng: b.kind === 'lodging' ? numberOrNull(b.lng) : null,
  notes: b.kind === 'transfer' ? null : b.kind === 'lodging' ? splitLodgingNotes(b.notes).notes : textOrNull(b.notes),
  startDate: textOrNull(b.startDate),
  endDate: textOrNull(b.endDate),
  endTime: textOrNull(b.endTime),
  endLocationText: b.kind === 'lodging' ? null : textOrNull(b.endLocation),
  provider: b.kind === 'lodging' ? null : textOrNull(b.provider),
  serviceNumber: b.kind === 'transfer' ? textOrNull(b.serviceNumber) : null,
  transferType: b.kind === 'transfer' ? textOrNull(b.transferType) : null,
  rooms: b.kind === 'lodging' ? positiveOrNull(b.rooms) : null,
  vehicle: b.kind === 'car_rental' ? textOrNull(b.vehicle) : null,
  status: normalizeItineraryStatus(b.status),
  cost: positiveOrNull(b.cost),
  costCurrency: null,
  reference: b.kind === 'lodging' ? splitLodgingNotes(b.notes).reference : textOrNull(b.reference),
  freeCancelBy: b.kind === 'lodging' ? textOrNull(b.refundBy) : null,
  bookedOn: null,
});

export const detailFields = (detail: ItineraryDetail, legacyLine: boolean): DraftItemFields => {
  const kind = legacyLine ? 'note' : detail.kind === 'place' || detail.kind === 'checklist' ? detail.kind : 'note';
  const base: DraftItemFields = {
    ...emptyFields(kind),
    title: detail.activity ?? '',
    day: numberOrNull(detail.day),
    time: textOrNull(detail.time),
    notes: textOrNull(detail.noteBody),
    position: numberOrNull(detail.position),
  };
  if (kind === 'place') {
    base.estimatedCost = numberOrNull(detail.estimatedCost);
    base.estimatedCostCurrency = textOrNull(detail.estimatedCostCurrency);
  }
  if (kind === 'checklist') {
    base.entries = (detail.checklistItems ?? []).slice().sort((a, b) => a.position - b.position).map((item) => item.label);
  }
  return base;
};

/**
 * The live trip as LiveItems, applying the legacy-duplicate rule: an ItineraryDetail of kind
 * 'activity' is hidden when an Activity on the same day has the same normalized name, and
 * otherwise shown as a note marked `legacyActivityLine`.
 */
export const projectLive = (raw: LiveTripRaw): LiveProjection => {
  const calendar = tripCalendar(raw.trip);
  const items: LiveItem[] = [];
  const activityNamesByDay = new Map<number, Set<string>>();

  for (const activity of raw.activities) {
    const fields = activityFields(activity, calendar.startDate);
    const status = normalizeItineraryStatus(activity.status);
    items.push({ target: { type: 'activity', id: activity.id }, fields, protected: LOCKED_STATUSES.has(status), status });
    if (fields.day != null) {
      const names = activityNamesByDay.get(fields.day) ?? new Set<string>();
      names.add(normalizeName(activity.name));
      activityNamesByDay.set(fields.day, names);
    }
  }
  for (const detail of raw.details) {
    const legacy = (detail.kind ?? 'activity') === 'activity';
    if (legacy && activityNamesByDay.get(Number(detail.day))?.has(normalizeName(detail.activity))) continue;
    items.push({
      target: { type: 'itinerary_detail', id: detail.id },
      fields: detailFields(detail, legacy),
      protected: false,
      status: null,
      ...(legacy ? { legacyActivityLine: true } : {}),
    });
  }
  for (const booking of raw.bookings ?? []) {
    const status = normalizeItineraryStatus(booking.status);
    items.push({ target: { type: booking.kind, id: booking.id }, fields: bookingFields(booking), protected: LOCKED_STATUSES.has(status), status });
  }
  items.sort(compareLiveItems);

  const dayThemes = Object.fromEntries(
    Object.entries(raw.itinerary?.dayThemes ?? {}).filter(([, theme]) => typeof theme === 'string' && theme.trim())
  );
  const withoutRevision = {
    tripId: raw.trip.id,
    mode: calendar.mode,
    startDate: calendar.startDate,
    durationDays: calendar.durationDays,
    currency: raw.trip.currency ?? null,
    itineraryId: raw.itinerary?.id ?? null,
    items,
    dayThemes,
    guideMarkdown: textOrNull(raw.itinerary?.planMarkdown),
  };
  return {
    ...withoutRevision,
    planningRevision: `lp1_${canonicalOperationHash(withoutRevision).slice(0, 32)}`,
    trip: {
      startDate: calendar.mode === 'dated' ? calendar.startDate : null,
      endDate: calendar.mode === 'dated' ? toIsoDay(raw.trip.endDate) : null,
      locationIds: Array.isArray(raw.trip.locationIds) ? raw.trip.locationIds.map(String) : [],
      destination: textOrNull(raw.trip.destination),
    },
  };
};

const compareLiveItems = (a: LiveItem, b: LiveItem): number => {
  const day = (a.fields.day ?? Number.MAX_SAFE_INTEGER) - (b.fields.day ?? Number.MAX_SAFE_INTEGER);
  if (day) return day;
  const time = (a.fields.time ?? '99:99').localeCompare(b.fields.time ?? '99:99');
  if (time) return time;
  const position = (a.fields.position ?? 0) - (b.fields.position ?? 0);
  if (position) return position;
  return targetKey(a.target).localeCompare(targetKey(b.target));
};

const itemFromFields = (item: LiveItem): WbItem => {
  const f = item.fields;
  const common = { ref: targetKey(item.target), wbTarget: item.target, title: f.title, time: f.time, notes: f.notes };
  switch (f.kind) {
    case 'activity': {
      const status = f.status === 'Proposed' || f.status === 'Needs Booking' || f.status === 'Booked' ? f.status as WbProposedStatus : null;
      // Booked/Completed/Cancelled activity notes may hold ticket URLs, door codes, or voucher secrets.
      const omitNotes = f.status === 'Booked' || f.status === 'Completed' || f.status === 'Cancelled';
      const { notes: _omitted, ...commonWithoutNotes } = common;
      return {
        ...(omitNotes ? commonWithoutNotes : common),
        kind: 'activity', activityType: (f.activityType as never) ?? null, durationMinutes: f.durationMinutes,
        location: f.locationText || f.lat != null ? { name: f.locationText, lat: f.lat, lng: f.lng } : null,
        estimatedCost: f.estimatedCost, estimatedCostCurrency: f.estimatedCostCurrency, needsBooking: f.needsBooking,
        ...(status ? { status } : {}),
        ...(f.freeCancelBy ? { freeCancelBy: f.freeCancelBy } : {}),
        ...(f.bookedOn ? { bookedOn: f.bookedOn } : {}),
      };
    }
    case 'place':
      return { ...common, kind: 'place', estimatedCost: f.estimatedCost, estimatedCostCurrency: f.estimatedCostCurrency };
    case 'checklist':
      return { ...common, kind: 'checklist', entries: f.entries ?? [] };
    default:
      return { ...common, kind: 'note' };
  }
};

/**
 * A live booking in draft form, so an assistant can target it. Real costs, confirmation numbers and
 * notes (which often hold booking details) are never part of it (tripContextService allowlist).
 */
const bookingFromFields = (item: LiveItem): WbBooking => {
  const f = item.fields;
  const status = f.status === 'Proposed' || f.status === 'Needs Booking' || f.status === 'Booked' ? f.status as WbProposedStatus : null;
  const common = { ref: targetKey(item.target), wbTarget: item.target, title: f.title, status };
  if (f.kind === 'lodging') {
    return {
      ...common, kind: 'lodging', checkInTime: f.time, checkOutTime: f.endTime, checkInDate: f.startDate ?? '', checkOutDate: f.endDate ?? '', address: f.locationText, rooms: f.rooms ?? null,
      ...(f.freeCancelBy ? { refundBy: f.freeCancelBy } : {}),
      ...(f.lat != null && f.lng != null ? { location: { lat: f.lat, lng: f.lng } } : {}),
    };
  }
  if (f.kind === 'transfer') {
    const transferType = (WB_TRANSFER_TYPES as readonly string[]).includes(f.transferType ?? '') ? f.transferType as WbTransferBooking['transferType'] : null;
    return {
      ...common, kind: 'transfer', transferType, departureDate: f.startDate ?? '', departureTime: f.time, arrivalDate: f.endDate,
      arrivalTime: f.endTime ?? null, from: f.locationText, to: f.endLocationText ?? null, carrier: f.provider ?? null, number: f.serviceNumber ?? null,
    };
  }
  return {
    ...common, kind: 'car_rental', pickupTime: f.time, dropoffTime: f.endTime, pickupDate: f.startDate ?? '', dropoffDate: f.endDate ?? null, pickupLocation: f.locationText,
    dropoffLocation: f.endLocationText ?? null, vendor: f.provider ?? null, model: f.vehicle ?? null,
  };
};

/**
 * The live trip in `wb-itinerary/v1` form, so a model or a person can start a draft from it.
 * Month-only trips never expose the placeholder date. Booking data (references, actual costs,
 * payers) is not part of the format at all.
 */
export const liveToWbItinerary = (projection: LiveProjection): WbItinerary & { protectedTargets: WbTarget[] } => {
  const days = Array.from({ length: projection.durationDays }, (_, index) => {
    const dayNumber = index + 1;
    return {
      dayNumber,
      date: projection.mode === 'dated' && projection.startDate ? addDaysIso(projection.startDate, index) : null,
      theme: projection.dayThemes[String(dayNumber)] ?? null,
      items: projection.items.filter((item) => item.fields.day === dayNumber && !isBookingKind(item.fields.kind)).map(itemFromFields),
    };
  });
  const unscheduled = projection.items
    .filter((item) => item.fields.kind === 'activity' && item.fields.day == null)
    .map(itemFromFields) as WbItinerary['unscheduled'];
  return {
    schema: WB_ITINERARY_SCHEMA,
    tripId: projection.tripId,
    basedOnRevision: null,
    basePlanningRevision: projection.planningRevision,
    tripGuideMarkdown: projection.guideMarkdown,
    days,
    unscheduled,
    bookings: projection.items.filter((item) => isBookingKind(item.fields.kind)).map(bookingFromFields),
    protectedTargets: projection.items.filter((item) => item.protected).map((item) => item.target),
  };
};
