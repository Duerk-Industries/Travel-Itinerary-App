import { canonicalOperationHash, PlanningError } from '../../services/planningOperations';
import type { LiveProjection, WbBooking, WbItem, WbItinerary } from '../../types';
import { targetKey } from './liveProjection';

export const sourcedItems = (payload: WbItinerary): Array<WbItem | WbBooking> => [
  ...payload.days.flatMap(day => day.items), ...(payload.unscheduled ?? []), ...(payload.bookings ?? []),
];

export const emailLineage = (item: WbItem | WbBooking, tripId: string, userId: string): string | null => {
  if (item.source?.kind !== 'email' || !item.source.messageId) return null;
  // Item keys distinguish several reservations/flight legs in one message. No raw
  // mailbox identifiers or references enter lineage ids, sockets, or logs.
  const itemKey = item.source.itemKey ?? canonicalOperationHash({ kind: item.kind, title: item.title.trim().toLowerCase(),
    ...('checkInDate' in item ? { date: item.checkInDate } : {}),
    ...('departureDate' in item ? { date: item.departureDate, from: item.from, to: item.to } : {}),
    ...('pickupDate' in item ? { date: item.pickupDate } : {}),
  });
  return `email_${canonicalOperationHash({ tripId, userId, provider: item.source.provider ?? 'gmail',
    account: item.source.accountId ?? '', message: item.source.messageId, itemKey, kind: item.kind })}`;
};

export const validateSourceEvidence = (payload: WbItinerary): void => {
  const seen = new Set<string>();
  for (const item of sourcedItems(payload)) {
    const identity = emailLineage(item, payload.tripId, '');
    if (identity && seen.has(identity)) throw new PlanningError('DUPLICATE_EMAIL_ITEM', 422, 'This email item is already in the draft. Use a different itemKey for each reservation or flight leg.');
    if (identity) seen.add(identity);
    if ('status' in item && item.status === 'Booked' && item.source?.kind === 'email' && item.source.evidence !== 'confirmation') {
      throw new PlanningError('CONFIRMATION_REQUIRED', 422, 'An email quote, cancellation, or suggestion is not a booking confirmation. Save it as Proposed for review.');
    }
  }
};

/**
 * An assistant that newly marks something Booked must say what confirms it, and name the email
 * when it came from one (the id is what prevents a second import). Items already Booked in the
 * trip, or in the draft's previous revision, pass: the assistant is only carrying them along.
 */
export const requireBookedEvidence = (payload: WbItinerary, previous: WbItinerary | null, live: Pick<LiveProjection, 'items'>): void => {
  const isBooked = (item: WbItem | WbBooking): boolean => 'status' in item && item.status === 'Booked';
  const carried = new Set(previous ? sourcedItems(previous).filter(isBooked).map((item) => item.ref) : []);
  const bookedLive = new Set(live.items.filter((item) => item.status === 'Booked').map((item) => targetKey(item.target)));
  for (const item of sourcedItems(payload)) {
    if (!isBooked(item) || carried.has(item.ref) || (item.wbTarget && bookedLive.has(targetKey(item.wbTarget)))) continue;
    if (item.source?.evidence !== 'confirmation' || item.source.kind === 'ai') {
      throw new PlanningError('CONFIRMATION_REQUIRED', 422, `"${item.title}" is marked Booked without saying what confirms it. Add source with evidence "confirmation" and kind "email", "web" or "user" (the traveler told you it is booked), or use status "Proposed".`);
    }
    if (item.source.kind === 'email' && !item.source.messageId) {
      throw new PlanningError('EMAIL_ID_REQUIRED', 422, `"${item.title}" comes from an email but has no source.messageId. Add the email's id from the mailbox tool, so importing the same email again does not add it twice.`);
    }
  }
};
