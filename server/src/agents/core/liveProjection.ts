import { canonicalOperationHash } from '../../services/planningOperations';
import { parseDurationMinutes } from '../../utils/duration';
import { normalizeItineraryStatus } from '../../utils/itineraryStatus';
import type {
  Activity,
  DraftItemFields,
  ItineraryDetail,
  LiveItem,
  LiveProjection,
  WbItem,
  WbItinerary,
  WbTarget,
} from '../../types';
import { WB_ITINERARY_SCHEMA } from '../../types';
import type { LiveTripRaw } from '../store/draftStoreTypes';
import { addDaysIso, daysBetweenIso, tripCalendar } from './itinerarySchema';

// Projects the live trip into the shape the draft engine compares against (spec §4, Phase 0
// record §0.4). Pure: no database access.

/** Statuses a draft never changes. */
export const PROTECTED_STATUSES = new Set(['Booked', 'Completed', 'Cancelled']);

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
  };
};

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
    items.push({ target: { type: 'activity', id: activity.id }, fields, protected: PROTECTED_STATUSES.has(status), status });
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
  return { ...withoutRevision, planningRevision: `lp1_${canonicalOperationHash(withoutRevision).slice(0, 32)}` };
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
    case 'activity':
      return {
        ...common, kind: 'activity', activityType: (f.activityType as never) ?? null, durationMinutes: f.durationMinutes,
        location: f.locationText || f.lat != null ? { name: f.locationText, lat: f.lat, lng: f.lng } : null,
        estimatedCost: f.estimatedCost, estimatedCostCurrency: f.estimatedCostCurrency, needsBooking: f.needsBooking,
      };
    case 'place':
      return { ...common, kind: 'place', estimatedCost: f.estimatedCost, estimatedCostCurrency: f.estimatedCostCurrency };
    case 'checklist':
      return { ...common, kind: 'checklist', entries: f.entries ?? [] };
    default:
      return { ...common, kind: 'note' };
  }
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
      items: projection.items.filter((item) => item.fields.day === dayNumber).map(itemFromFields),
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
    protectedTargets: projection.items.filter((item) => item.protected).map((item) => item.target),
  };
};
