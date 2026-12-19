import { canonicalOperationHash } from '../../services/planningOperations';
import type {
  DraftDiff,
  DraftFieldChange,
  DraftItemFields,
  DraftOperation,
  ItineraryDraftRevision,
  LiveItem,
  LiveProjection,
  WbBooking,
  WbItem,
  WbItemKind,
  WbLocation,
  WbPlaceDetails,
  WbTarget,
} from '../../types';
import { addDaysIso, dayNumberOf, daysBetweenIso, type TripCalendar } from './itinerarySchema';
import { emptyFields, isBookingKind, normalizeName, targetKey } from './liveProjection';

// Three-way diff between a draft revision, the live trip it was written against (its base) and
// the live trip now (spec §4–§5, plan task 1.11). Pure: no database access.
//
// Rules:
// - A field the draft leaves out (undefined) is never changed; `null` clears it.
// - Leaving an item out never removes it; only `removals[]` does, and only a person applies it.
// - Per field: draft == live → nothing to do; draft == base → the live side changed since, live
//   wins; live == base → a clean change; otherwise both changed → CONCURRENT_EDIT conflict.
// - Completed and Cancelled items never change (PROTECTED). A Booked item, a change to Booked, and
//   any real cost or confirmation number change only when a person applies it (requiresHuman).
// - Bookings (lodging, transfers, car rentals) are not on a day: they are diffed by their dates.
// - Operation ids hash the draft id and the operation's full content (including live values), so
//   an id stays the same while nothing relevant changes and disappears once applied.

export const DIFF_FIELDS: Array<keyof DraftItemFields> = [
  'title', 'day', 'time', 'durationMinutes', 'activityType', 'locationText', 'lat', 'lng',
  'notes', 'estimatedCost', 'estimatedCostCurrency', 'needsBooking', 'entries',
  'startDate', 'endDate', 'endTime', 'endLocationText', 'provider', 'serviceNumber', 'transferType', 'rooms', 'vehicle',
  'status', 'cost', 'costCurrency', 'reference', 'freeCancelBy', 'bookedOn',
];

/** Transfers and car rentals have no stored name: their title is a label, never a change. */
const skipsField = (kind: WbItemKind, field: keyof DraftItemFields): boolean =>
  isBookingKind(kind) && (field === 'day' || (field === 'title' && kind !== 'lodging'));

/** A change only a person may apply: anything that records a booking or a real cost. */
const isBookingFactChange = (change: DraftFieldChange): boolean =>
  change.field === 'cost' || change.field === 'costCurrency' || change.field === 'reference'
  || (change.field === 'status' && (change.to === 'Booked' || change.from === 'Booked'));

export type ProposedFields = { [K in keyof DraftItemFields]?: DraftItemFields[K] };

export interface ProposedItem {
  ref: string;
  lineageKey: string | null;
  wbTarget: WbTarget | null;
  kind: WbItemKind;
  fields: ProposedFields;
}

/** Lineage key → the live record an earlier apply created for it. */
export type LineageTargets = Map<string, WbTarget>;

const text = (value: string | null | undefined): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

export const locationText = (location: { name?: string | null; address?: string | null } | null | undefined): string | null | undefined => {
  if (location === undefined) return undefined;
  if (location === null) return null;
  const parts = [text(location.name), text(location.address)].filter((part): part is string => Boolean(part));
  return parts.length ? [...new Set(parts)].join(', ') : null;
};

const formatRating = (value: number): string =>
  (Number.isInteger(value) ? value.toFixed(1) : String(Math.round(value * 10) / 10));

const formatReviewCount = (value: number): string => Math.round(value).toLocaleString('en-US');

/**
 * Formats any filled-in structured place details and Google Maps URL into notes.
 * Unfilled/null fields are omitted completely; if nothing is filled in, `rawNotes` is returned as-is
 * (`undefined` stays `undefined`, `null` stays `null`).
 */
export const formatNotesWithPlaceInfo = (
  rawNotes: string | null | undefined,
  location: WbLocation | null | undefined,
  details: WbPlaceDetails | null | undefined,
): string | null | undefined => {
  const base = text(rawNotes);
  const lines: string[] = [];
  const pushIfMissing = (label: string, rawValue: string | null | undefined): void => {
    const val = text(rawValue);
    if (!val) return;
    if (base && base.includes(val)) return;
    lines.push(`${label}: ${val}`);
  };

  const hasRating = typeof details?.rating === 'number' && Number.isFinite(details.rating);
  const hasReviewCount = typeof details?.reviewCount === 'number' && Number.isFinite(details.reviewCount);
  const ratingText = hasRating
    ? `${formatRating(details!.rating!)}★${hasReviewCount ? ` (${formatReviewCount(details!.reviewCount!)} reviews)` : ''}`
    : (hasReviewCount ? `${formatReviewCount(details!.reviewCount!)} reviews` : null);
  const priceText = text(details?.priceTier);
  if (ratingText && priceText) {
    const summary = `${ratingText} · ${priceText}`;
    if (!base || !base.includes(summary)) lines.push(`Rating: ${summary}`);
  } else if (ratingText) {
    if (!base || !base.includes(ratingText)) lines.push(`${hasRating ? 'Rating' : 'Reviews'}: ${ratingText}`);
  } else if (priceText) {
    if (!base || !base.includes(`Price tier: ${priceText}`)) lines.push(`Price tier: ${priceText}`);
  }

  pushIfMissing('Hours', details?.openingHours);
  pushIfMissing('Neighborhood', details?.neighborhood);
  pushIfMissing('Transit', details?.transit);
  pushIfMissing('Highlights', details?.highlights);
  pushIfMissing('Booking tips', details?.bookingTips);
  pushIfMissing('Accessibility', details?.accessibility);
  pushIfMissing('Phone', details?.phone);
  pushIfMissing('Website', details?.websiteUrl);
  pushIfMissing('Saved list', details?.savedList);
  pushIfMissing('Google Maps', location?.mapsUrl);

  if (!lines.length) return base;
  return base ? `${base}\n${lines.join('\n')}` : lines.join('\n');
};

/** The fields one draft item proposes. Keys whose value is undefined mean "no change". */
export const proposedFields = (item: WbItem, day: number | null, position: number): ProposedFields => {
  const fields: ProposedFields = {
    kind: item.kind,
    title: item.title.trim(),
    day,
    position,
    time: text(item.time),
    notes: text(item.notes),
  };
  if (item.kind === 'activity') {
    Object.assign(fields, bookingFacts(item));
    if (item.status && item.status !== 'Booked') fields.needsBooking = item.status === 'Needs Booking';
    fields.activityType = item.activityType === undefined ? undefined : item.activityType ?? null;
    fields.durationMinutes = item.durationMinutes;
    fields.locationText = locationText(item.location);
    fields.lat = item.location === undefined ? undefined : item.location?.lat ?? null;
    fields.lng = item.location === undefined ? undefined : item.location?.lng ?? null;
    fields.notes = formatNotesWithPlaceInfo(item.notes, item.location, item.placeDetails);
    fields.estimatedCost = item.estimatedCost;
    fields.estimatedCostCurrency = text(item.estimatedCostCurrency)?.toUpperCase() ?? (item.estimatedCostCurrency === undefined ? undefined : null);
    fields.freeCancelBy = text(item.freeCancelBy);
    fields.bookedOn = text(item.bookedOn);
    if (!item.status) fields.needsBooking = item.needsBooking;
  }
  if (item.kind === 'place') {
    fields.notes = formatNotesWithPlaceInfo(item.notes, item.location, item.placeDetails);
    fields.estimatedCost = item.estimatedCost;
    fields.estimatedCostCurrency = text(item.estimatedCostCurrency)?.toUpperCase() ?? (item.estimatedCostCurrency === undefined ? undefined : null);
  }
  if (item.kind === 'checklist') {
    fields.entries = item.entries === undefined ? undefined : (item.entries ?? []).map((entry) => entry.trim()).filter(Boolean);
  }
  return fields;
};

/** A cost of 0 means "none recorded", the same as the live side. */
const realCost = (value: number | null | undefined): number | null | undefined => (value === undefined ? undefined : value && value > 0 ? value : null);

/** Booking facts of an item. An activity's status is only diffed for Booked; other statuses use needsBooking. */
const bookingFacts = (item: { kind: string; status?: string | null; cost?: number | null; costCurrency?: string | null; reference?: string | null }): ProposedFields => {
  const fields: ProposedFields = {
    cost: realCost(item.cost),
    costCurrency: text(item.costCurrency)?.toUpperCase() ?? (item.costCurrency === undefined ? undefined : null),
    reference: text(item.reference),
  };
  if (item.kind !== 'activity') fields.status = item.status === undefined ? undefined : item.status ?? null;
  else if (item.status === 'Booked') fields.status = 'Booked';
  return fields;
};

/** A three-letter place is an airport code, stored upper-cased as the app's own flight writes do. */
const place = (value: string | null | undefined): string | null | undefined => {
  const trimmed = text(value);
  return trimmed && /^[A-Za-z]{3}$/.test(trimmed) ? trimmed.toUpperCase() : trimmed;
};

/** The fields one booking proposes. Fields it leaves out (undefined) are not changed. */
export const proposedBookingFields = (booking: WbBooking, position: number): ProposedFields => {
  const common: ProposedFields = { kind: booking.kind, title: booking.title.trim(), day: null, position, ...bookingFacts(booking) };
  if (booking.kind === 'lodging') {
    const addr = booking.address !== undefined ? text(booking.address) : locationText(booking.location);
    return {
      ...common,
      startDate: booking.checkInDate, time: text(booking.checkInTime), endTime: text(booking.checkOutTime),
      endDate: booking.checkOutDate,
      locationText: addr,
      lat: booking.location === undefined ? undefined : booking.location?.lat ?? null,
      lng: booking.location === undefined ? undefined : booking.location?.lng ?? null,
      rooms: booking.rooms,
      freeCancelBy: text(booking.refundBy),
      notes: formatNotesWithPlaceInfo(booking.notes, booking.location, null),
    };
  }
  if (booking.kind === 'transfer') {
    return {
      ...common, transferType: booking.transferType === undefined ? undefined : booking.transferType ?? null,
      startDate: booking.departureDate, time: text(booking.departureTime), endDate: text(booking.arrivalDate), endTime: text(booking.arrivalTime),
      locationText: place(booking.from), endLocationText: place(booking.to), provider: text(booking.carrier), serviceNumber: text(booking.number),
    };
  }
  // A new rental takes its company from the title when no vendor is given; a change never does.
  const vendor = booking.vendor !== undefined ? text(booking.vendor) : booking.wbTarget ? undefined : text(booking.title);
  return {
    ...common, time: text(booking.pickupTime), endTime: text(booking.dropoffTime), startDate: booking.pickupDate, endDate: text(booking.dropoffDate), locationText: text(booking.pickupLocation),
    endLocationText: text(booking.dropoffLocation), provider: vendor, vehicle: text(booking.model), notes: text(booking.notes),
  };
};

/** Every item of a revision, in day order, with its day number and lineage key. */
export const proposedItems = (revision: Pick<ItineraryDraftRevision, 'payload' | 'lineage'>, calendar: TripCalendar): ProposedItem[] => {
  const out: ProposedItem[] = [];
  const push = (item: WbItem, day: number | null, position: number) => out.push({
    ref: item.ref,
    lineageKey: revision.lineage[item.ref] ?? null,
    wbTarget: item.wbTarget ?? null,
    kind: item.kind,
    fields: proposedFields(item, day, position),
  });
  for (const day of revision.payload.days) {
    const dayNumber = dayNumberOf(day, calendar);
    day.items.forEach((item, index) => push(item, dayNumber, index));
  }
  (revision.payload.unscheduled ?? []).forEach((item, index) => push(item, null, index));
  (revision.payload.bookings ?? []).forEach((booking, index) => out.push({
    ref: booking.ref,
    lineageKey: revision.lineage[booking.ref] ?? null,
    wbTarget: booking.wbTarget ?? null,
    kind: booking.kind,
    fields: proposedBookingFields(booking, index),
  }));
  return out;
};

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => same(value, b[i]));
  return false;
};

const targetTypeFor = (kind: WbItemKind): WbTarget['type'] => (kind === 'activity' || isBookingKind(kind) ? kind : 'itinerary_detail');

const opId = (draftId: string, content: unknown): string => `op_${canonicalOperationHash({ draftId, content }).slice(0, 24)}`;

const finish = (draftId: string, op: Omit<DraftOperation, 'id'>): DraftOperation => ({ id: opId(draftId, op), ...op });

export interface DiffInput {
  draftId: string;
  revision: Pick<ItineraryDraftRevision, 'revision' | 'payload' | 'lineage' | 'baseSnapshot'>;
  live: LiveProjection;
  calendar: TripCalendar;
  lineageTargets: LineageTargets;
  /** Names of the trip's current destinations, for showing what a change replaces. */
  destinationNames?: string[];
}

export const diffAgainstLive = ({ draftId, revision, live, calendar, lineageTargets, destinationNames }: DiffInput): DraftDiff => {
  const liveByKey = new Map(live.items.map((item) => [targetKey(item.target), item]));
  // Activities and their dates stay put when a trip's dates move, so the base day is renumbered like the live one.
  const base0 = revision.baseSnapshot;
  const dayShift = base0?.mode === 'dated' && live.mode === 'dated' && base0.startDate && live.startDate ? daysBetweenIso(live.startDate, base0.startDate) : 0;
  const baseByKey = new Map((base0?.items ?? []).map((item) => [targetKey(item.target), dayShift && item.target.type === 'activity' && item.fields.day != null
    ? { ...item, fields: { ...item.fields, day: item.fields.day + dayShift } } : item]));
  const operations: DraftOperation[] = [];
  const matchedTargets = new Set<string>();

  const tripCurrency = (live.currency || '').toUpperCase() || null;
  /** Specifying the trip's own currency is equivalent to default (null), so it produces no redundant diff. */
  const normalizeCostCurrency = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    const upper = value.trim().toUpperCase();
    return tripCurrency && upper === tripCurrency ? null : upper || null;
  };

  for (const proposed of proposedItems(revision, calendar)) {
    if (proposed.fields.costCurrency !== undefined) {
      proposed.fields = { ...proposed.fields, costCurrency: normalizeCostCurrency(proposed.fields.costCurrency) as string | null };
    }
    const fromLineage = proposed.lineageKey ? lineageTargets.get(proposed.lineageKey) ?? null : null;
    const target = proposed.wbTarget ?? fromLineage;
    const common = {
      ref: proposed.ref,
      itemKind: proposed.kind,
      title: proposed.fields.title ?? '',
      day: proposed.fields.day ?? null,
      moved: false,
      requiresHuman: false,
      humanReason: null,
      possibleDuplicateOf: null,
    };
    const human = (changes: DraftFieldChange[], booked: boolean) => (booked || changes.some(isBookingFactChange)
      ? { requiresHuman: true, humanReason: 'booking' as const }
      : {});

    if (!target) {
      const changes = addChanges(proposed.fields);
      operations.push(finish(draftId, { ...common, kind: 'add', target: null, selectable: true, changes, ...human(changes, false), possibleDuplicateOf: duplicateHint(proposed, live.items, matchedTargets) }));
      continue;
    }
    const key = targetKey(target);
    matchedTargets.add(key);
    const current = liveByKey.get(key);
    if (!current) {
      const reason = proposed.wbTarget && !baseByKey.has(key) && !fromLineage ? 'UNKNOWN_TARGET' : 'DELETED_IN_LIVE';
      operations.push(finish(draftId, { ...common, kind: 'conflict', target, selectable: false, changes: [], conflict: { reason } }));
      continue;
    }
    if (target.type !== targetTypeFor(proposed.kind) || current.fields.kind !== proposed.kind) {
      operations.push(finish(draftId, { ...common, kind: 'conflict', target, selectable: false, changes: [], conflict: { reason: 'KIND_MISMATCH' } }));
      continue;
    }
    // An item this draft added has no base: treat the draft's own value as the base, so later
    // human edits to it win until a newer revision changes that field again.
    const base = baseByKey.get(key)?.fields ?? null;
    const clean: DraftFieldChange[] = [];
    const contested: DraftFieldChange[] = [];
    for (const field of DIFF_FIELDS) {
      const to = proposed.fields[field];
      if (to === undefined || skipsField(proposed.kind, field)) continue;
      if (field === 'needsBooking' && current.fields.needsBooking === null) continue; // status outside Proposed/Needs Booking
      const from = current.fields[field];
      if (same(to, from)) continue;
      const baseValue = base ? base[field] : to;
      if (same(to, baseValue)) continue;
      if (same(from, baseValue)) clean.push({ field, from, to });
      else contested.push({ field, from, to, base: baseValue });
    }
    if (!clean.length && !contested.length) continue;
    const changed = [...clean, ...contested];
    if (current.protected) {
      operations.push(finish(draftId, {
        ...common, kind: 'conflict', target, selectable: false, changes: changed,
        conflict: { reason: 'PROTECTED', fields: changed.map((c) => c.field as keyof DraftItemFields) },
      }));
      continue;
    }
    const booked = current.status === 'Booked';
    if (clean.length) {
      operations.push(finish(draftId, { ...common, kind: 'update', target, selectable: true, changes: clean, moved: clean.some((c) => c.field === 'day'), ...human(clean, booked) }));
    }
    if (contested.length) {
      operations.push(finish(draftId, {
        ...common, kind: 'conflict', target, selectable: true, changes: contested, moved: contested.some((c) => c.field === 'day'), ...human(contested, booked),
        conflict: { reason: 'CONCURRENT_EDIT', fields: contested.map((c) => c.field as keyof DraftItemFields) },
      }));
    }
  }

  for (const removal of revision.payload.removals ?? []) {
    const key = targetKey(removal.wbTarget);
    const current = liveByKey.get(key);
    if (!current) continue; // already gone
    const common = {
      ref: null, target: removal.wbTarget, itemKind: current.fields.kind, title: current.fields.title, day: current.fields.day,
      moved: false, requiresHuman: true, humanReason: 'removal' as const, possibleDuplicateOf: null,
      changes: [{ field: 'title' as const, from: current.fields.title, to: null }],
    };
    // A draft never removes something the traveler booked.
    operations.push(current.protected || current.status === 'Booked'
      ? finish(draftId, { ...common, kind: 'conflict', selectable: false, conflict: { reason: 'PROTECTED' } })
      : finish(draftId, { ...common, kind: 'remove', selectable: true }));
  }

  const baseThemes = revision.baseSnapshot?.dayThemes ?? {};
  for (const day of revision.payload.days) {
    if (day.theme === undefined) continue;
    const dayNumber = dayNumberOf(day, calendar);
    if (dayNumber == null) continue;
    const to = text(day.theme) ?? null;
    const from = live.dayThemes[String(dayNumber)] ?? null;
    const base = baseThemes[String(dayNumber)] ?? null;
    const op = threeWay('set_theme', 'theme', to, from, base, { day: dayNumber, title: `Day ${dayNumber} theme` });
    if (op) operations.push(finish(draftId, op));
  }
  if (revision.payload.tripGuideMarkdown !== undefined) {
    const to = text(revision.payload.tripGuideMarkdown) ?? null;
    const op = threeWay('set_guide', 'guide', to, live.guideMarkdown, revision.baseSnapshot?.guideMarkdown ?? null, { day: null, title: 'Trip guide' });
    if (op) operations.push(finish(draftId, op));
  }

  operations.push(...tripOperations(draftId, revision, live, destinationNames ?? []));

  const summary = { added: 0, updated: 0, moved: 0, removed: 0, conflicts: 0, other: 0 };
  for (const op of operations) {
    if (op.kind === 'add') summary.added += 1;
    else if (op.kind === 'update') { summary.updated += 1; if (op.moved) summary.moved += 1; }
    else if (op.kind === 'remove') summary.removed += 1;
    else if (op.kind === 'conflict') summary.conflicts += 1;
    else summary.other += 1;
  }
  return { draftId, revision: revision.revision, planningRevision: live.planningRevision, operations, summary };
};

const listed = (names: string[]): string | null => names.join('; ') || null;

/** New dates or destinations for the trip itself: always for a person to accept. */
const tripOperations = (draftId: string, revision: DiffInput['revision'], live: LiveProjection, currentNames: string[]): DraftOperation[] => {
  const proposed = revision.payload.tripChanges;
  const now = live.trip;
  if (!proposed || !now) return [];
  const base = revision.baseSnapshot?.trip ?? now;
  const common = { ref: null, target: null, itemKind: null, day: null, moved: false, requiresHuman: true, humanReason: 'trip' as const, possibleDuplicateOf: null, selectable: true };
  const build = (op: Pick<DraftOperation, 'title' | 'changes' | 'tripField'>, contested: boolean, note: string | null): DraftOperation =>
    ({ ...finish(draftId, { ...common, ...op, kind: contested ? 'conflict' : 'update_trip', ...(contested ? { conflict: { reason: 'CONCURRENT_EDIT' as const } } : {}) }), note });
  const out: DraftOperation[] = [];
  const { startDate, endDate } = proposed;
  if (startDate && endDate && (startDate !== now.startDate || endDate !== now.endDate)) {
    out.push(build({
      title: `Trip dates: ${startDate} to ${endDate}`, tripField: 'dates',
      changes: [{ field: 'startDate', from: now.startDate, to: startDate }, { field: 'endDate', from: now.endDate, to: endDate }],
    }, base.startDate !== now.startDate || base.endDate !== now.endDate, outsideNote(live, startDate, endDate)));
  }
  const ids = proposed.destinations?.map((d) => d.locationId);
  if (ids?.length && ids.join() !== now.locationIds.join()) {
    out.push(build({
      title: `Destinations: ${proposed.destinations!.map((d) => d.name).join('; ')}`, tripField: 'destinations',
      changes: [{ field: 'destinations', from: listed(currentNames) ?? now.destination, to: listed(proposed.destinations!.map((d) => d.name)) }],
    }, base.locationIds.join() !== now.locationIds.join(), null));
  }
  return out;
};

/** Items keep their own dates when the trip's change, so say how many would end up outside it. */
const outsideNote = (live: LiveProjection, startDate: string, endDate: string): string | null => {
  if (live.mode !== 'dated' || !live.startDate) return null;
  const newLength = daysBetweenIso(startDate, endDate) + 1;
  const count = live.items.filter((item) => {
    if (item.status === 'Cancelled') return false;
    if (item.target.type === 'itinerary_detail') return (item.fields.day ?? 0) > newLength; // day-plan items follow their day number
    if (item.target.type !== 'activity') return [item.fields.startDate, item.fields.endDate].some((d) => d && (d < startDate || d > endDate));
    const date = item.fields.day == null ? null : addDaysIso(live.startDate!, item.fields.day - 1);
    return Boolean(date && (date < startDate || date > endDate));
  }).length;
  return count ? `${count} item${count === 1 ? '' : 's'} already in the trip would fall outside these dates. ${count === 1 ? 'It stays' : 'They stay'} as ${count === 1 ? 'it is' : 'they are'}.` : null;
};

const threeWay = (
  kind: 'set_theme' | 'set_guide', field: 'theme' | 'guide', to: string | null, from: string | null, base: string | null,
  meta: { day: number | null; title: string }
): Omit<DraftOperation, 'id'> | null => {
  if (same(to, from) || same(to, base)) return null;
  const common = { ref: null, target: null, itemKind: null, moved: false, requiresHuman: false, humanReason: null, possibleDuplicateOf: null, ...meta };
  if (same(from, base)) return { ...common, kind, selectable: true, changes: [{ field, from, to }] };
  return { ...common, kind: 'conflict', selectable: true, changes: [{ field, from, to, base }], conflict: { reason: 'CONCURRENT_EDIT' } };
};

const addChanges = (fields: ProposedFields): DraftFieldChange[] => {
  const empty = emptyFields(fields.kind ?? 'note');
  const changes: DraftFieldChange[] = [];
  for (const field of [...DIFF_FIELDS, 'position'] as Array<keyof DraftItemFields>) {
    const to = fields[field];
    if (to === undefined || to === null) continue;
    if (field !== 'day' && field !== 'position' && same(to, empty[field])) continue;
    changes.push({ field, from: null, to });
  }
  return changes;
};

const duplicateHint = (proposed: ProposedItem, liveItems: LiveItem[], taken: Set<string>): WbTarget | null => {
  if (isBookingKind(proposed.kind)) return bookingDuplicateHint(proposed, liveItems, taken);
  const name = normalizeName(proposed.fields.title);
  if (!name) return null;
  const match = liveItems.find((item) => !taken.has(targetKey(item.target))
    && item.fields.day === (proposed.fields.day ?? null)
    && normalizeName(item.fields.title) === name);
  return match?.target ?? null;
};

/** The same kind starting the same day, and the same name, service number or company. */
const bookingDuplicateHint = (proposed: ProposedItem, liveItems: LiveItem[], taken: Set<string>): WbTarget | null => {
  const f = proposed.fields;
  const match = liveItems.find((item) => {
    if (taken.has(targetKey(item.target)) || item.fields.kind !== proposed.kind || item.fields.startDate !== (f.startDate ?? null)) return false;
    if (proposed.kind === 'lodging') return normalizeName(item.fields.title) === normalizeName(f.title);
    if (proposed.kind === 'transfer') return Boolean(f.serviceNumber) && normalizeName(item.fields.serviceNumber) === normalizeName(f.serviceNumber);
    return !f.provider || !item.fields.provider || normalizeName(item.fields.provider) === normalizeName(f.provider);
  });
  return match?.target ?? null;
};

/** The full field set an add operation creates (fields it does not mention take their empty value). */
export const fieldsForAdd = (op: DraftOperation): DraftItemFields => {
  const fields = { ...emptyFields(op.itemKind ?? 'note') } as Record<string, unknown>;
  for (const change of op.changes) fields[change.field] = change.to;
  return fields as unknown as DraftItemFields;
};
