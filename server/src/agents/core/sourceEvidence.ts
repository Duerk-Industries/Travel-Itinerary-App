import { canonicalOperationHash, PlanningError } from '../../services/planningOperations';
import type { WbBooking, WbItem, WbItinerary } from '../../types';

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
