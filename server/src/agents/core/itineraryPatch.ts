import type { WbBooking, WbDay, WbItem, WbItinerary } from '../../types';
import { PlanningError } from '../../services/planningOperations';
import { dayNumberOf, type TripCalendar } from './itinerarySchema';

// Applies revise_itinerary patch operations (spec §7.1) to a draft payload, producing the full
// next payload. Pure: the caller validates the result through wb-itinerary/v1 like any revision,
// so a patch can never produce something a full proposal could not.

type DayRef = { dayNumber: number } | { date: string } | 'unscheduled';

export type PatchOperation =
  | { op: 'add_item'; day: DayRef; item: WbItem; position?: number }
  | { op: 'add_booking'; booking: WbBooking }
  | { op: 'update_item'; ref: string; set: Record<string, unknown> }
  | { op: 'move_item'; ref: string; toDay: DayRef; position?: number }
  | { op: 'remove_item'; ref: string }
  | { op: 'set_day_theme'; day: DayRef; theme: string | null };

const bad = (message: string): PlanningError => new PlanningError('INVALID_PATCH', 422, message);

/** Fields a patch may never change: identity is the server's (ref and lineage) or the live record's (wbTarget). */
const LOCKED_FIELDS = new Set(['ref', 'kind', 'wbTarget']);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

interface Located { item: WbItem; list: WbItem[]; index: number; day: WbDay | null; booking?: boolean }

const locate = (payload: WbItinerary, ref: string): Located => {
  const bookings = payload.bookings ?? [];
  const bookingIndex = bookings.findIndex((booking) => booking.ref === ref);
  if (bookingIndex >= 0) return { item: bookings[bookingIndex] as unknown as WbItem, list: bookings as unknown as WbItem[], index: bookingIndex, day: null, booking: true };
  for (const day of payload.days) {
    const index = day.items.findIndex((item) => item.ref === ref);
    if (index >= 0) return { item: day.items[index], list: day.items, index, day };
  }
  const list = payload.unscheduled ?? [];
  const index = list.findIndex((item) => item.ref === ref);
  if (index >= 0) return { item: list[index], list, index, day: null };
  throw bad(`There is no item "${ref}" in this draft.`);
};

const sameDay = (day: WbDay, ref: { dayNumber: number } | { date: string }, calendar: TripCalendar): boolean => {
  if ('date' in ref) return day.date === ref.date;
  return dayNumberOf(day, calendar) === ref.dayNumber;
};

/** The day a reference points at; a day the draft does not have yet is created. */
const dayFor = (payload: WbItinerary, ref: { dayNumber: number } | { date: string }, calendar: TripCalendar): WbDay => {
  const found = payload.days.find((day) => sameDay(day, ref, calendar));
  if (found) return found;
  const created: WbDay = 'date' in ref ? { date: ref.date, items: [] } : { dayNumber: ref.dayNumber, items: [] };
  payload.days.push(created);
  payload.days.sort((a, b) => (dayNumberOf(a, calendar) ?? 0) - (dayNumberOf(b, calendar) ?? 0));
  return created;
};

const insertAt = <T>(list: T[], value: T, position?: number): void => {
  const at = position === undefined ? list.length : Math.min(position, list.length);
  list.splice(at, 0, value);
};

const allRefs = (payload: WbItinerary): Set<string> => new Set([
  ...payload.days.flatMap((day) => day.items.map((item) => item.ref)),
  ...(payload.unscheduled ?? []).map((item) => item.ref),
  ...(payload.bookings ?? []).map((booking) => booking.ref),
]);

const unscheduledItem = (item: WbItem): WbItem => {
  if (item.kind !== 'activity') throw bad('Only activities can be unscheduled. Give a note, place or checklist a day.');
  return { ...item, time: null };
};

export interface PatchOptions {
  calendar: TripCalendar;
  /** The caller may not see or write estimates: they are dropped from added items and updates. */
  allowEstimates: boolean;
}

/** Estimates and real costs: both need costs:read and the plan's cost tracking. */
const COST_FIELDS = ['estimatedCost', 'estimatedCostCurrency', 'cost', 'costCurrency'] as const;

export const applyPatchOperations = (base: WbItinerary, operations: PatchOperation[], options: PatchOptions): WbItinerary => {
  const payload = clone(base);
  payload.unscheduled = payload.unscheduled ?? [];
  payload.removals = payload.removals ?? [];
  const { calendar } = options;

  for (const operation of operations) {
    switch (operation.op) {
      case 'add_item': {
        if (allRefs(payload).has(operation.item.ref)) throw bad(`The ref "${operation.item.ref}" is already used. Refs must be unique in the draft.`);
        let item = clone(operation.item) as WbItem & Record<string, unknown>;
        if (!options.allowEstimates) COST_FIELDS.forEach((field) => { delete item[field]; });
        if (operation.day === 'unscheduled') {
          item = unscheduledItem(item) as typeof item;
          insertAt(payload.unscheduled, item as WbItem, operation.position);
        } else {
          insertAt(dayFor(payload, operation.day, calendar).items, item as WbItem, operation.position);
        }
        break;
      }
      case 'add_booking': {
        if (allRefs(payload).has(operation.booking.ref)) throw bad(`The ref "${operation.booking.ref}" is already used. Refs must be unique in the draft.`);
        const booking = clone(operation.booking) as WbBooking & Record<string, unknown>;
        if (!options.allowEstimates) COST_FIELDS.forEach((field) => { delete booking[field]; });
        payload.bookings = [...(payload.bookings ?? []), booking as WbBooking];
        break;
      }
      case 'update_item': {
        const located = locate(payload, operation.ref);
        const next: Record<string, unknown> = { ...located.item };
        for (const [field, value] of Object.entries(operation.set)) {
          if (LOCKED_FIELDS.has(field) || field in Object.prototype) throw bad(`"${field}" cannot be changed with update_item.`);
          if (!options.allowEstimates && (COST_FIELDS as readonly string[]).includes(field)) continue;
          if (value === null) delete next[field]; else next[field] = value;
        }
        if (!located.day && !located.booking && next.time) next.time = null; // an unscheduled item has no time
        located.list[located.index] = next as unknown as WbItem;
        break;
      }
      case 'move_item': {
        const located = locate(payload, operation.ref);
        if (located.booking) throw bad('A booking has no day to move; change its dates with update_item.');
        located.list.splice(located.index, 1);
        if (operation.toDay === 'unscheduled') {
          insertAt(payload.unscheduled, unscheduledItem(located.item), operation.position);
        } else {
          insertAt(dayFor(payload, operation.toDay, calendar).items, located.item, operation.position);
        }
        break;
      }
      case 'remove_item': {
        const located = locate(payload, operation.ref);
        if (located.booking && located.item.wbTarget) throw bad('A draft cannot remove a booking that is already in the trip. The traveler removes it in the app.');
        located.list.splice(located.index, 1);
        // An item that mirrors a live record is an explicit removal (a person must approve it);
        // an item only the draft knows about simply goes away.
        const target = located.item.wbTarget;
        if (target && !payload.removals.some((r) => r.wbTarget.type === target.type && r.wbTarget.id === target.id)) {
          payload.removals.push({ wbTarget: target, reason: null });
        }
        break;
      }
      case 'set_day_theme': {
        if (operation.day === 'unscheduled') throw bad('Unscheduled items have no day theme.');
        dayFor(payload, operation.day, calendar).theme = operation.theme;
        break;
      }
    }
  }
  // Drop days a patch left empty and themeless that the draft did not have before.
  payload.days = payload.days.filter((day) => day.items.length > 0 || day.theme || base.days.some((d) => d.date === day.date && d.dayNumber === day.dayNumber));
  if (!payload.unscheduled.length) delete payload.unscheduled;
  if (!payload.removals.length) delete payload.removals;
  if (payload.bookings && !payload.bookings.length) delete payload.bookings;
  return payload;
};
