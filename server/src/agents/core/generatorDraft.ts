import { isActivityType } from '../../utils/activityTypes';
import { parseDurationMinutes } from '../../utils/duration';
import type {
  DraftSuggestion,
  ItineraryGeneratedDetail,
  ItineraryGeneratedItems,
  Trip,
  WbActivityItem,
  WbDay,
  WbItem,
  WbItinerary,
} from '../../types';
import { WB_ITINERARY_SCHEMA } from '../../types';
import { normalizeName } from './liveProjection';
import { addDaysIso, daysBetweenIso, ITINERARY_LIMITS, tripCalendar } from './itinerarySchema';

// Converts the built-in generator's output into wb-itinerary/v1 (spec §8.3, plan task 1.30).
// Activities become activity items with their cost as an *estimate*; the generator's duplicate
// text lines are dropped; transfers, lodgings and car rentals become read-only suggestions.

const clip = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const clipText = (value: unknown, max = ITINERARY_LIMITS.maxTextBytes): string | null => {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, Math.floor(max / 4)) : null; // characters ≤ bytes / 4 keeps any UTF-8 within the byte limit
};
const timeOrNull = (value: unknown): string | null => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value ?? '').trim());
  if (!match) return null;
  const h = Number(match[1]); const m = Number(match[2]);
  return h < 24 && m < 60 ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` : null;
};
const money = (value: unknown): number | null => {
  const n = Number(String(value ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 && n <= ITINERARY_LIMITS.maxCost ? Math.round(n * 100) / 100 : null;
};

export const generatedResultToWbItinerary = (
  trip: Trip,
  result: { details: ItineraryGeneratedDetail[]; generatedItems: ItineraryGeneratedItems; planMarkdown?: string | null },
): { payload: WbItinerary; suggestions: DraftSuggestion[] } => {
  const calendar = tripCalendar(trip);
  const dayItems = new Map<number, WbItem[]>();
  const unscheduled: WbActivityItem[] = [];
  const namesByDay = new Map<number, Set<string>>();
  const dayOf = (date: string): number | null => {
    if (!calendar.startDate || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
    const day = daysBetweenIso(calendar.startDate, date.slice(0, 10)) + 1;
    return day >= 1 && day <= calendar.durationDays ? day : null;
  };
  const push = (day: number, item: WbItem) => {
    const items = dayItems.get(day) ?? [];
    if (items.length >= ITINERARY_LIMITS.maxItemsPerDay) return;
    items.push(item);
    dayItems.set(day, items);
  };

  result.generatedItems.activities.forEach((activity, index) => {
    const title = clip(activity.name, ITINERARY_LIMITS.maxTitleChars) || 'Suggested activity';
    const estimate = money(activity.cost);
    const item: WbActivityItem = {
      ref: `gen_act_${index + 1}`,
      kind: 'activity',
      title,
      activityType: isActivityType(activity.activityType) ? activity.activityType : null,
      durationMinutes: parseDurationMinutes(activity.duration),
      location: clip(activity.startLocation, 300) ? { name: clip(activity.startLocation, 300) } : null,
      notes: clipText(activity.notes),
      estimatedCost: estimate,
      estimatedCostCurrency: estimate != null ? (trip.currency || null) : null,
      needsBooking: false,
    };
    const day = dayOf(String(activity.date ?? ''));
    if (day == null) {
      if (unscheduled.length < ITINERARY_LIMITS.maxUnscheduled) unscheduled.push({ ...item, time: null });
      return;
    }
    push(day, { ...item, time: timeOrNull(activity.startTime) });
    const names = namesByDay.get(day) ?? new Set<string>();
    names.add(normalizeName(title));
    namesByDay.set(day, names);
  });

  result.details.forEach((detail, index) => {
    const day = Math.round(Number(detail.day));
    if (!(day >= 1 && day <= calendar.durationDays)) return;
    const title = clip(detail.activity, ITINERARY_LIMITS.maxTitleChars);
    if (!title) return;
    const kind = detail.kind ?? 'activity';
    // The generator writes each activity a second time as a text line; keep only the activity.
    if (kind === 'activity' && namesByDay.get(day)?.has(normalizeName(title))) return;
    const ref = `gen_det_${index + 1}`;
    const time = timeOrNull(detail.time);
    if (kind === 'place') push(day, { ref, kind: 'place', title, time, notes: clipText(detail.noteBody) });
    else push(day, { ref, kind: 'note', title, time, notes: clipText(detail.noteBody) });
  });

  const days: WbDay[] = Array.from({ length: calendar.durationDays }, (_, i) => ({
    dayNumber: i + 1,
    date: calendar.mode === 'dated' && calendar.startDate ? addDaysIso(calendar.startDate, i) : null,
    items: dayItems.get(i + 1) ?? [],
  }));

  let total = days.reduce((sum, day) => sum + day.items.length, 0) + unscheduled.length;
  while (total > ITINERARY_LIMITS.maxItems) {
    const longest = days.reduce((a, b) => (b.items.length > a.items.length ? b : a));
    longest.items.pop();
    total -= 1;
  }

  const guide = String(result.planMarkdown ?? '').trim();
  const payload: WbItinerary = {
    schema: WB_ITINERARY_SCHEMA,
    tripId: trip.id,
    basedOnRevision: null,
    summary: 'Generated itinerary',
    tripGuideMarkdown: guide ? guide.slice(0, Math.floor(ITINERARY_LIMITS.maxGuideBytes / 4)) : undefined,
    days,
    unscheduled,
  };

  const suggestions: DraftSuggestion[] = [
    ...result.generatedItems.transfers.slice(0, 20).map((t): DraftSuggestion => ({
      kind: 'transfer',
      title: clip(`${t.transferType ?? 'Transfer'}: ${t.departureLocation ?? ''} → ${t.arrivalLocation ?? ''}`, 200),
      details: { departureDate: clip(t.departureDate, 20), departureTime: clip(t.departureTime, 10), arrivalDate: clip(t.arrivalDate, 20), arrivalTime: clip(t.arrivalTime, 10), carrier: clip(t.carrier, 100) },
    })),
    ...result.generatedItems.lodgings.slice(0, 20).map((l): DraftSuggestion => ({
      kind: 'lodging',
      title: clip(l.name, 200) || 'Lodging',
      details: { checkInDate: clip(l.checkInDate, 20), checkOutDate: clip(l.checkOutDate, 20), address: clip(l.address, 300), estimatedCost: money(l.totalCost) },
    })),
    ...result.generatedItems.carRentals.slice(0, 10).map((c): DraftSuggestion => ({
      kind: 'car_rental',
      title: clip(`${c.vendor || 'Car rental'} ${c.model || ''}`, 200),
      details: { pickupLocation: clip(c.pickupLocation, 200), pickupDate: clip(c.pickupDate, 20), dropoffLocation: clip(c.dropoffLocation, 200), dropoffDate: clip(c.dropoffDate, 20), estimatedCost: money(c.cost) },
    })),
  ];
  return { payload, suggestions };
};
