// The `wb-itinerary/v1` exchange format (docs/implementation_plans/mcp-a2a-agent-integration-plan.md §4).
// One definition serves MCP tool input, A2A data parts, draft storage and the review screen.
// Structural rules live in the Zod schema; rules that need the trip (dates, day numbers) live in
// validateItineraryPayload.
import { z } from 'zod';
import { PlanningError } from '../../services/planningOperations';
import { ACTIVITY_TYPES } from '../../utils/activityTypes';
import { PRICE_TIERS, WB_BOOKING_KINDS, WB_ITINERARY_SCHEMA, WB_TRANSFER_TYPES, type WbDay, type WbItinerary } from '../../types';

export const ITINERARY_LIMITS = {
  maxDays: 60,
  maxItemsPerDay: 40,
  maxUnscheduled: 100,
  maxItems: 1000,
  maxPayloadBytes: 256 * 1024,
  maxTextBytes: 2 * 1024,
  maxTitleChars: 300,
  maxGuideBytes: 32 * 1024,
  maxChecklistEntries: 100,
  maxChecklistEntryChars: 300,
  maxAssumptions: 20,
  maxOpenQuestions: 20,
  maxRemovals: 100,
  maxPatchOperations: 100,
  maxSavePlaces: 20,
  maxSaveBookings: 20,
  maxMapsUrlBytes: 1024,
  maxPlaceDetailBytes: 512,
  maxCost: 10_000_000,
  maxBookings: 100,
  maxReferenceChars: 100,
  maxRooms: 50,
} as const;

const utf8Bytes = (value: string): number => Buffer.byteLength(value, 'utf8');

/** Throws PAYLOAD_TOO_LARGE past the itinerary byte limit (checked before validation, on any entry point). */
export const assertItineraryPayloadSize = (payload: unknown): void => {
  const bytes = Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8');
  if (bytes > ITINERARY_LIMITS.maxPayloadBytes) throw new PlanningError('PAYLOAD_TOO_LARGE', 413, `The itinerary is ${bytes} bytes; the limit is ${ITINERARY_LIMITS.maxPayloadBytes}.`);
};

const boundedText = (maxBytes: number) =>
  z.string().refine((value) => utf8Bytes(value) <= maxBytes, { message: `must be at most ${maxBytes} bytes` });

const text = boundedText(ITINERARY_LIMITS.maxTextBytes);
const title = z.string().trim().min(1).max(ITINERARY_LIMITS.maxTitleChars);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/, 'must be 1-64 letters, digits, _ . : or -');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:mm (24-hour)');
const currency = z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code such as EUR');
const cost = z.number().finite().min(0).max(ITINERARY_LIMITS.maxCost);

/** True only for a real calendar date written as YYYY-MM-DD. */
export const isIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
const isoDate = z.string().refine(isIsoDate, { message: 'must be a real date written YYYY-MM-DD' });

export const wbTargetSchema = z.strictObject({
  type: z.enum(['activity', 'itinerary_detail', ...WB_BOOKING_KINDS]),
  id: z.string().min(1).max(128),
});

/** Removals reach only activities and day-plan items; bookings are removed in the app. */
const removalTargetSchema = z.strictObject({
  type: z.enum(['activity', 'itinerary_detail']),
  id: z.string().min(1).max(128),
});

const GOOGLE_MAPS_SUBDOMAIN = /^maps\.google\.[a-z]{2,3}(?:\.[a-z]{2})?$/;
const GOOGLE_APEX_DOMAIN = /^(?:www\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/;

/**
 * True only for https Google Maps URLs (never fetched server-side; stored as a traveler link).
 * Accepts maps.app.goo.gl, goo.gl/maps, maps.google.<tld>, and google.<tld>/maps.
 */
export const isGoogleMapsUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed || utf8Bytes(trimmed) > ITINERARY_LIMITS.maxMapsUrlBytes) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'maps.app.goo.gl') return true;
  if (host === 'goo.gl') return parsed.pathname === '/maps' || parsed.pathname.startsWith('/maps/');
  if (GOOGLE_MAPS_SUBDOMAIN.test(host)) return true;
  if (GOOGLE_APEX_DOMAIN.test(host)) return parsed.pathname === '/maps' || parsed.pathname.startsWith('/maps/');
  return false;
};

const googleMapsUrl = z.string().refine(isGoogleMapsUrl, { message: 'must be an https Google Maps URL' });

/** True only for https URLs without credentials (never fetched server-side; stored as a traveler link). */
export const isHttpsUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed || utf8Bytes(trimmed) > ITINERARY_LIMITS.maxMapsUrlBytes) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password && Boolean(parsed.hostname);
};

const httpsUrl = z.string().refine(isHttpsUrl, { message: 'must be an https URL' });
const placeDetailText = boundedText(ITINERARY_LIMITS.maxPlaceDetailBytes);

export const locationSchema = z.strictObject({
  name: text.nullish(),
  address: text.nullish(),
  lat: z.number().finite().min(-90).max(90).nullish(),
  lng: z.number().finite().min(-180).max(180).nullish(),
  mapsUrl: googleMapsUrl.nullish(),
});

export const placeDetailsSchema = z.strictObject({
  openingHours: placeDetailText.nullish(),
  neighborhood: placeDetailText.nullish(),
  transit: placeDetailText.nullish(),
  rating: z.number().finite().min(0).max(5).nullish(),
  reviewCount: z.number().int().min(0).max(100_000_000).nullish(),
  priceTier: z.enum(PRICE_TIERS).nullish(),
  highlights: placeDetailText.nullish(),
  bookingTips: placeDetailText.nullish(),
  websiteUrl: httpsUrl.nullish(),
  phone: boundedText(64).nullish(),
  accessibility: placeDetailText.nullish(),
  savedList: placeDetailText.nullish(),
});

const sourceEvidenceFields = z.strictObject({
  kind: z.enum(['email', 'web', 'user', 'ai']),
  provider: boundedText(100).nullish(), messageId: boundedText(500).nullish(),
  itemKey: boundedText(200).nullish(),
  subject: boundedText(300).nullish(), url: httpsUrl.nullish(),
  receivedAt: z.string().datetime({ offset: true }).nullish(),
  evidence: z.enum(['confirmation', 'quote', 'cancellation', 'suggestion']).nullish(),
  reason: boundedText(500).nullish(),
});

/** Earlier assistants also sent a mailbox id (accountId). It is not needed, so it is dropped rather than refused or stored. */
export const sourceEvidenceSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('accountId' in value)) return value;
  const { accountId: _dropped, ...rest } = value as Record<string, unknown>;
  return rest;
}, sourceEvidenceFields);

const itemBase = {
  ref: key,
  wbTarget: wbTargetSchema.nullish(),
  title,
  time: time.nullish(),
  notes: text.nullish(),
  source: sourceEvidenceSchema.nullish(),
};

/** Booking facts: a person applies them (§ booked items and real costs). */
const bookingFacts = {
  status: z.enum(['Proposed', 'Needs Booking', 'Booked']).nullish(),
  cost: cost.nullish(),
  costCurrency: currency.nullish(),
  reference: z.string().trim().min(1).max(ITINERARY_LIMITS.maxReferenceChars).nullish(),
};

export const activityItemSchema = z.strictObject({
  ...itemBase,
  ...bookingFacts,
  kind: z.literal('activity'),
  activityType: z.enum(ACTIVITY_TYPES).nullish(),
  durationMinutes: z.number().int().min(0).max(24 * 60).nullish(),
  location: locationSchema.nullish(),
  placeDetails: placeDetailsSchema.nullish(),
  estimatedCost: cost.nullish(),
  estimatedCostCurrency: currency.nullish(),
  freeCancelBy: isoDate.nullish(),
  bookedOn: boundedText(100).nullish(),
  needsBooking: z.boolean().nullish(),
});

const placeItemSchema = z.strictObject({
  ...itemBase,
  kind: z.literal('place'),
  location: locationSchema.nullish(),
  placeDetails: placeDetailsSchema.nullish(),
  estimatedCost: cost.nullish(),
  estimatedCostCurrency: currency.nullish(),
});

const noteItemSchema = z.strictObject({ ...itemBase, kind: z.literal('note') });

const checklistItemSchema = z.strictObject({
  ...itemBase,
  kind: z.literal('checklist'),
  entries: z.array(z.string().trim().min(1).max(ITINERARY_LIMITS.maxChecklistEntryChars)).max(ITINERARY_LIMITS.maxChecklistEntries).nullish(),
});

export const itemSchema = z.discriminatedUnion('kind', [activityItemSchema, placeItemSchema, noteItemSchema, checklistItemSchema]);

const bookingBase = {
  ref: key,
  wbTarget: wbTargetSchema.nullish(),
  title,
  ...bookingFacts,
  source: sourceEvidenceSchema.nullish(),
};
const place = boundedText(300);

const lodgingBookingSchema = z.strictObject({
  ...bookingBase,
  kind: z.literal('lodging'),
    checkInTime: time.nullish(), checkOutTime: time.nullish(),
  checkInDate: isoDate,
  checkOutDate: isoDate,
  address: place.nullish(),
  location: locationSchema.nullish(),
  rooms: z.number().int().min(1).max(ITINERARY_LIMITS.maxRooms).nullish(),
  refundBy: isoDate.nullish(),
  notes: text.nullish(),
});

const transferBookingSchema = z.strictObject({
  ...bookingBase,
  kind: z.literal('transfer'),
  transferType: z.enum(WB_TRANSFER_TYPES).nullish(),
  departureDate: isoDate,
  departureTime: time.nullish(),
  arrivalDate: isoDate.nullish(),
  arrivalTime: time.nullish(),
  from: place.nullish(),
  to: place.nullish(),
  carrier: boundedText(100).nullish(),
  number: boundedText(40).nullish(),
});

const carRentalBookingSchema = z.strictObject({
  ...bookingBase,
  kind: z.literal('car_rental'),
    pickupTime: time.nullish(), dropoffTime: time.nullish(),
  pickupDate: isoDate,
  dropoffDate: isoDate.nullish(),
  pickupLocation: place.nullish(),
  dropoffLocation: place.nullish(),
  vendor: boundedText(100).nullish(),
  model: boundedText(100).nullish(),
  notes: text.nullish(),
});

export const bookingSchema = z.discriminatedUnion('kind', [lodgingBookingSchema, transferBookingSchema, carRentalBookingSchema]);

const daySchema = z.strictObject({
  dayNumber: z.number().int().min(1).max(ITINERARY_LIMITS.maxDays).nullish(),
  date: isoDate.nullish(),
  theme: text.nullish(),
  items: z.array(itemSchema).max(ITINERARY_LIMITS.maxItemsPerDay),
});

export const itinerarySchema = z.strictObject({
  schema: z.literal(WB_ITINERARY_SCHEMA),
  tripId: z.string().min(1).max(128),
  basedOnRevision: z.number().int().min(1).nullable(),
  basePlanningRevision: z.string().max(4096).nullish(),
  summary: text.nullish(),
  tripGuideMarkdown: boundedText(ITINERARY_LIMITS.maxGuideBytes).nullish(),
  days: z.array(daySchema).max(ITINERARY_LIMITS.maxDays),
  unscheduled: z.array(activityItemSchema.extend({ time: z.null().optional() })).max(ITINERARY_LIMITS.maxUnscheduled).optional(),
  bookings: z.array(bookingSchema).max(ITINERARY_LIMITS.maxBookings).optional(),
  removals: z.array(z.strictObject({ wbTarget: removalTargetSchema, reason: text.nullish() })).max(ITINERARY_LIMITS.maxRemovals).optional(),
  tripChanges: z.strictObject({
    startDate: isoDate.nullish(),
    endDate: isoDate.nullish(),
    destinations: z.array(z.strictObject({ locationId: z.string().min(1).max(200), name: z.string().min(1).max(300) })).min(1).max(10).nullish(),
    reason: boundedText(500).nullish(),
  }).nullish(),
  assumptions: z.array(text).max(ITINERARY_LIMITS.maxAssumptions).optional(),
  openQuestions: z.array(z.strictObject({ id: key, text })).max(ITINERARY_LIMITS.maxOpenQuestions).optional(),
});

// The Zod output must stay assignable to the hand-written shared type (types.ts).
type SchemaOutput = z.infer<typeof itinerarySchema>;
const assignable = (value: SchemaOutput): WbItinerary => value as WbItinerary;
void assignable;

// ---------------------------------------------------------------------------
// Patch operations for revise_itinerary (§7.1). Pure shape only; applying them is Phase 3.
// ---------------------------------------------------------------------------

export const dayRef = z.union([
  z.strictObject({ dayNumber: z.number().int().min(1).max(ITINERARY_LIMITS.maxDays) }),
  z.strictObject({ date: isoDate }),
  z.literal('unscheduled'),
]);

export const savePlaceItemSchema = z.strictObject({
  source: sourceEvidenceSchema.nullish(),
  wbTarget: wbTargetSchema.nullish(),
  title,
  activityType: z.enum(ACTIVITY_TYPES).nullish(),
  time: time.nullish(),
  durationMinutes: z.number().int().min(0).max(24 * 60).nullish(),
  location: locationSchema.nullish(),
  placeDetails: placeDetailsSchema.nullish(),
  notes: text.nullish(),
  estimatedCost: cost.nullish(),
  estimatedCostCurrency: currency.nullish(),
  needsBooking: z.boolean().nullish(),
  ...bookingFacts,
  freeCancelBy: isoDate.nullish(),
  bookedOn: boundedText(100).nullish(),
});

const saveBookingBase = {
  source: sourceEvidenceSchema.nullish(),
  ref: key.optional(),
  wbTarget: wbTargetSchema.nullish(),
  title,
  ...bookingFacts,
};

export const saveBookingInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...saveBookingBase,
    kind: z.literal('lodging'),
    checkInTime: time.nullish(), checkOutTime: time.nullish(),
    checkInDate: isoDate,
    checkOutDate: isoDate,
    address: place.nullish(),
    location: locationSchema.nullish(),
    rooms: z.number().int().min(1).max(ITINERARY_LIMITS.maxRooms).nullish(),
    refundBy: isoDate.nullish(),
    notes: text.nullish(),
  }),
  z.strictObject({
    ...saveBookingBase,
    kind: z.literal('transfer'),
    transferType: z.enum(WB_TRANSFER_TYPES).nullish(),
    departureDate: isoDate,
    departureTime: time.nullish(),
    arrivalDate: isoDate.nullish(),
    arrivalTime: time.nullish(),
    from: place.nullish(),
    to: place.nullish(),
    carrier: boundedText(100).nullish(),
    number: boundedText(40).nullish(),
  }),
  z.strictObject({
    ...saveBookingBase,
    kind: z.literal('car_rental'),
    pickupTime: time.nullish(), dropoffTime: time.nullish(),
    pickupDate: isoDate,
    dropoffDate: isoDate.nullish(),
    pickupLocation: place.nullish(),
    dropoffLocation: place.nullish(),
    vendor: boundedText(100).nullish(),
    model: boundedText(100).nullish(),
    notes: text.nullish(),
  }),
]);

export const saveBookingActivityInputSchema = savePlaceItemSchema.extend({
  day: dayRef.optional(),
});

export const patchOperationSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add_item'), day: dayRef, item: itemSchema, position: z.number().int().min(0).max(ITINERARY_LIMITS.maxItemsPerDay).optional() }),
  z.strictObject({ op: z.literal('add_booking'), booking: bookingSchema }),
  z.strictObject({ op: z.literal('update_item'), ref: key, set: z.record(z.string(), z.unknown()) }),
  z.strictObject({ op: z.literal('move_item'), ref: key, toDay: dayRef, position: z.number().int().min(0).max(ITINERARY_LIMITS.maxItemsPerDay).optional() }),
  z.strictObject({ op: z.literal('remove_item'), ref: key }),
  z.strictObject({ op: z.literal('set_day_theme'), day: dayRef, theme: text.nullable() }),
]);

export const patchRequestSchema = z.strictObject({
  draftId: z.string().min(1).max(128),
  basedOnRevision: z.number().int().min(1),
  operationKey: z.string().min(8).max(128),
  operations: z.array(patchOperationSchema).min(1).max(ITINERARY_LIMITS.maxPatchOperations),
});

// ---------------------------------------------------------------------------
// Trip calendar: dated trips use real dates; month-only trips use day numbers over a stored
// placeholder start (app/utils/tripDates.ts nextMonthStart). See Phase 0 record §0.4.
// ---------------------------------------------------------------------------

export interface TripCalendarInput {
  id: string;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  startMonth?: number | null;
  startYear?: number | null;
  durationDays?: number | null;
  /** The trip currency: a booking's real cost must be in it. */
  currency?: string | null;
}

export interface TripCalendar {
  mode: 'dated' | 'month';
  /** Real first day (dated) or the stored placeholder start (month), YYYY-MM-DD, if known. */
  startDate: string | null;
  durationDays: number;
}

const DAY_MS = 86_400_000;
export const toIsoDay = (value: string | Date | null | undefined): string | null => {
  if (!value) return null;
  const text = value instanceof Date ? value.toISOString() : String(value);
  const day = text.slice(0, 10);
  return isIsoDate(day) ? day : null;
};
export const addDaysIso = (isoDay: string, days: number): string =>
  new Date(Date.parse(`${isoDay}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetweenIso = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** The 1st of the trip's month, when a month-only trip has no stored placeholder start. */
const monthPlaceholder = (trip: TripCalendarInput): string | null => {
  const month = Number(trip.startMonth);
  const year = Number(trip.startYear);
  if (!(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2200)) return null;
  return `${year}-${String(month).padStart(2, '0')}-01`;
};

export const tripCalendar = (trip: TripCalendarInput): TripCalendar => {
  const start = toIsoDay(trip.startDate) ?? (Number(trip.startMonth) > 0 ? monthPlaceholder(trip) : null);
  const end = toIsoDay(trip.endDate);
  const isMonth = Number(trip.startMonth) > 0 || !start || !end;
  const fromRange = start && end ? daysBetweenIso(start, end) + 1 : null;
  const declared = Number(trip.durationDays) > 0 ? Math.round(Number(trip.durationDays)) : null;
  const durationDays = Math.min(ITINERARY_LIMITS.maxDays, Math.max(1, (isMonth ? declared ?? fromRange : fromRange ?? declared) ?? 1));
  return { mode: isMonth ? 'month' : 'dated', startDate: start, durationDays };
};

/** The 1-based day a payload day refers to (validated input only). */
export const dayNumberOf = (day: Pick<WbDay, 'dayNumber' | 'date'>, calendar: TripCalendar): number | null => {
  if (calendar.mode === 'dated' && day.date && calendar.startDate) return daysBetweenIso(calendar.startDate, day.date) + 1;
  return day.dayNumber ?? null;
};

/** The ISO date stored on an Activity for a day (placeholder-based for month-only trips). */
export const storedDateForDay = (dayNumber: number | null, calendar: TripCalendar): string => {
  if (dayNumber == null || !calendar.startDate) return '';
  return addDaysIso(calendar.startDate, dayNumber - 1);
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; value: WbItinerary; bytes: number; itemCount: number }
  | { ok: false; issues: ValidationIssue[] };

const zodPath = (path: ReadonlyArray<PropertyKey>): string =>
  path.map((part) => (typeof part === 'number' ? `[${part}]` : `.${String(part)}`)).join('').replace(/^\./, '') || '(root)';

export const validateItineraryPayload = (raw: unknown, trip: TripCalendarInput): ValidationResult => {
  let bytes: number;
  try {
    bytes = utf8Bytes(JSON.stringify(raw) ?? '');
  } catch {
    return { ok: false, issues: [{ path: '(root)', message: 'must be JSON' }] };
  }
  if (bytes > ITINERARY_LIMITS.maxPayloadBytes) {
    return { ok: false, issues: [{ path: '(root)', message: `is ${bytes} bytes; the limit is ${ITINERARY_LIMITS.maxPayloadBytes}` }] };
  }
  const parsed = itinerarySchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.slice(0, 50).map((issue) => ({ path: zodPath(issue.path), message: issue.message })) };
  }
  const value = parsed.data as WbItinerary;
  const issues: ValidationIssue[] = [];
  if (value.tripId !== trip.id) issues.push({ path: 'tripId', message: 'does not match this trip' });

  const calendar = tripCalendar(trip);
  const endDate = calendar.mode === 'dated' && calendar.startDate ? addDaysIso(calendar.startDate, calendar.durationDays - 1) : null;
  const seenDays = new Set<number>();
  const refs = new Set<string>();
  const targets = new Set<string>();
  let itemCount = 0;
  const noteRef = (ref: string, path: string) => {
    if (refs.has(ref)) issues.push({ path, message: `ref "${ref}" is used more than once` });
    refs.add(ref);
  };
  const noteTarget = (target: { type: string; id: string } | null | undefined, path: string) => {
    if (!target) return;
    const k = `${target.type}:${target.id}`;
    if (targets.has(k)) issues.push({ path, message: 'the same wbTarget is used more than once' });
    targets.add(k);
  };

  value.days.forEach((day, index) => {
    const path = `days[${index}]`;
    let dayNumber: number | null = null;
    if (calendar.mode === 'dated') {
      if (!day.date) {
        issues.push({ path: `${path}.date`, message: 'is required for a trip with dates' });
      } else if (!calendar.startDate || !endDate || day.date < calendar.startDate || day.date > endDate) {
        issues.push({ path: `${path}.date`, message: `must be within the trip (${calendar.startDate} to ${endDate})` });
      } else {
        dayNumber = daysBetweenIso(calendar.startDate, day.date) + 1;
        if (day.dayNumber != null && day.dayNumber !== dayNumber) issues.push({ path: `${path}.dayNumber`, message: `must be ${dayNumber} for ${day.date}` });
      }
    } else {
      if (day.date) issues.push({ path: `${path}.date`, message: 'must be omitted: this trip has no fixed dates yet; use dayNumber' });
      if (day.dayNumber == null) issues.push({ path: `${path}.dayNumber`, message: 'is required for a trip without fixed dates' });
      else if (day.dayNumber > calendar.durationDays) issues.push({ path: `${path}.dayNumber`, message: `must be between 1 and ${calendar.durationDays}` });
      else dayNumber = day.dayNumber;
    }
    if (dayNumber != null) {
      if (seenDays.has(dayNumber)) issues.push({ path, message: `day ${dayNumber} appears more than once` });
      seenDays.add(dayNumber);
    }
    day.items.forEach((item, itemIndex) => {
      noteRef(item.ref, `${path}.items[${itemIndex}].ref`);
      noteTarget(item.wbTarget, `${path}.items[${itemIndex}].wbTarget`);
      itemCount += 1;
    });
  });
  (value.unscheduled ?? []).forEach((item, index) => {
    noteRef(item.ref, `unscheduled[${index}].ref`);
    noteTarget(item.wbTarget, `unscheduled[${index}].wbTarget`);
    if (item.wbTarget && item.wbTarget.type !== 'activity') issues.push({ path: `unscheduled[${index}].wbTarget`, message: 'an unscheduled item can only be an activity' });
    itemCount += 1;
  });
  (value.bookings ?? []).forEach((booking, index) => {
    const path = `bookings[${index}]`;
    noteRef(booking.ref, `${path}.ref`);
    noteTarget(booking.wbTarget, `${path}.wbTarget`);
    if (booking.wbTarget && booking.wbTarget.type !== booking.kind) issues.push({ path: `${path}.wbTarget`, message: `must point at a ${booking.kind} record` });
    const [start, end, label] = booking.kind === 'lodging' ? [booking.checkInDate, booking.checkOutDate, 'checkOutDate']
      : booking.kind === 'transfer' ? [booking.departureDate, booking.arrivalDate, 'arrivalDate']
        : [booking.pickupDate, booking.dropoffDate, 'dropoffDate'];
    if (end && end < start) issues.push({ path: `${path}.${label}`, message: 'must not be before the start date' });
    if (booking.kind === 'lodging' && booking.checkOutDate === booking.checkInDate) issues.push({ path: `${path}.checkOutDate`, message: 'must be after checkInDate' });
    itemCount += 1;
  });
  (value.removals ?? []).forEach((removal, index) => {
    const k = `${removal.wbTarget.type}:${removal.wbTarget.id}`;
    if (targets.has(k)) issues.push({ path: `removals[${index}]`, message: 'an item cannot be both kept and removed' });
    noteTarget(removal.wbTarget, `removals[${index}].wbTarget`);
  });
  if (value.tripChanges) {
    const { startDate: from, endDate: to } = value.tripChanges;
    if (Boolean(from) !== Boolean(to)) issues.push({ path: 'tripChanges', message: 'startDate and endDate go together' });
    else if (from && to && to < from) issues.push({ path: 'tripChanges.endDate', message: 'must not be before startDate' });
    else if (from && to && daysBetweenIso(from, to) + 1 > ITINERARY_LIMITS.maxDays) issues.push({ path: 'tripChanges.endDate', message: `a trip can be at most ${ITINERARY_LIMITS.maxDays} days long` });
  }
  const questionIds = new Set<string>();
  (value.openQuestions ?? []).forEach((question, index) => {
    if (questionIds.has(question.id)) issues.push({ path: `openQuestions[${index}].id`, message: `question id "${question.id}" is used more than once` });
    questionIds.add(question.id);
  });
  if (itemCount > ITINERARY_LIMITS.maxItems) issues.push({ path: '(root)', message: `has ${itemCount} items; the limit is ${ITINERARY_LIMITS.maxItems}` });

  return issues.length ? { ok: false, issues: issues.slice(0, 50) } : { ok: true, value, bytes, itemCount };
};

/** JSON Schema for clients (MCP resource wanderbunnies://schema/itinerary-v1, Agent Card). */
export const itineraryJsonSchema = (): Record<string, unknown> =>
  z.toJSONSchema(itinerarySchema, { target: 'draft-2020-12', unrepresentable: 'any' }) as Record<string, unknown>;
