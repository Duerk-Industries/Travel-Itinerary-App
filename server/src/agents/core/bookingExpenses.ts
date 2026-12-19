import * as db from '../../db';
import { logError } from '../../logger';
import { bookingCurrency } from '../../services/tripMoneyService';
import type { DraftApplicationStep, TripMoneyMetadata, WbBookingKind } from '../../types';
import type { DraftTx, LiveTripRaw } from '../store/draftStoreTypes';
import { isBookingKind } from './liveProjection';

// The app keeps one ledger expense per lodging, transfer, car rental and dated activity (its
// "mirror": `source_type`/`source_id`), written by the item routes on every save. A draft that
// adds or changes those items keeps the mirror in step the same way, after the apply or undo has
// committed, from what the trip now holds: the cost a confirmation recorded then shows in the
// ledger like one typed in by hand. Payers and travelers come from the item itself.
//
// A new mirror for an activity needs a date and a real cost, so drafting an itinerary does not fill
// the ledger with zero-cost rows; one that already exists is kept current.

export const SOURCE_TYPES: Record<WbBookingKind | 'activity', string> = {
  lodging: 'lodging', transfer: 'flight', car_rental: 'car_rental', activity: 'activity',
};
const MONEY_RECORD_TYPES: Record<WbBookingKind | 'activity', TripMoneyMetadata['recordType']> = {
  lodging: 'lodging', transfer: 'flight', car_rental: 'car_rental', activity: 'activity',
};
const CATEGORIES: Record<WbBookingKind | 'activity', string> = {
  lodging: 'Lodging', transfer: 'Flights', car_rental: 'Car Rentals', activity: 'Activities',
};

type MirrorTarget = { type: WbBookingKind | 'activity'; id: string };

/** The activities and bookings an application touched, once each. */
export const mirrorTargets = (steps: DraftApplicationStep[]): MirrorTarget[] => {
  const seen = new Map<string, MirrorTarget>();
  for (const step of steps) {
    const type = step.target.type;
    if (type === 'activity' || isBookingKind(type)) seen.set(`${type}:${step.target.id}`, { type, id: step.target.id });
  }
  return [...seen.values()];
};

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Brings each touched item's mirror in line with the trip as it now is. Runs after the commit; a
 * failure is logged and leaves the trip change in place (the next save of the item in the app
 * rewrites the mirror).
 */
export const syncExpenseMirrors = async (
  context: { tripId: string; groupId: string; userId: string },
  targets: MirrorTarget[],
  read: <T>(work: (tx: DraftTx) => Promise<T>) => Promise<T>,
  currenciesByTarget?: Map<string, string | null>,
): Promise<void> => {
  if (!targets.length) return;
  try {
    const { live, existing } = await read(async (tx) => {
      const raw: LiveTripRaw = await tx.loadLive(context.tripId);
      const found = new Map<string, { amount: number; payerIds: string[] } | null>();
      for (const target of targets) found.set(target.id, await tx.sourceExpense(SOURCE_TYPES[target.type], target.id));
      return { live: raw, existing: found };
    });
    for (const target of targets) {
      const sourceType = SOURCE_TYPES[target.type];
      const mirror = existing.get(target.id) ?? null;
      const requestedCurrency = currenciesByTarget?.get(`${target.type}:${target.id}`) ?? undefined;
      const upsert = async (expenseDate: string, amount: number, payerIds: string[] | undefined, forIds: string[] | undefined) => {
        const effectiveDate = expenseDate || today();
        let currency: string | undefined = requestedCurrency ?? undefined;
        let amountInTripCurrency: number | null | undefined;
        let exchangeRateToTripCurrency: number | null | undefined;
        let exchangeRateDate: string | null | undefined;
        if (requestedCurrency) {
          const quoted = (await bookingCurrency(
            MONEY_RECORD_TYPES[target.type],
            { id: target.id, tripId: context.tripId, cost: amount, date: effectiveDate, currency: requestedCurrency },
            requestedCurrency,
          )) as {
            currency?: string | null;
            amountInTripCurrency?: number | null;
            exchangeRateToTripCurrency?: number | null;
            exchangeRateDate?: string | null;
          };
          currency = quoted.currency ?? requestedCurrency;
          amountInTripCurrency = quoted.amountInTripCurrency ?? null;
          exchangeRateToTripCurrency = quoted.exchangeRateToTripCurrency ?? null;
          exchangeRateDate = quoted.exchangeRateDate ?? null;
        }
        await db.upsertExpenseForSource({
          userId: context.userId, tripId: context.tripId, groupId: context.groupId, expenseDate: effectiveDate,
          category: CATEGORIES[target.type], amount, currency,
          ...(requestedCurrency ? { amountInTripCurrency, exchangeRateToTripCurrency, exchangeRateDate } : {}),
          payerIds: payerIds ?? [], forIds: forIds ?? [], sourceType, sourceId: target.id,
        });
      };
      if (target.type === 'activity') {
        const activity = live.activities.find((a) => a.id === target.id);
        const cost = Number(activity?.cost ?? 0) || 0;
        // As the activity routes do: a dated activity keeps its mirror current, an undated or deleted one has none.
        if (activity?.date && (cost > 0 || mirror)) await upsert(String(activity.date).slice(0, 10), cost, activity.paidBy, activity.travelerIds);
        else if (mirror && !activity?.date) await db.deleteExpenseForSource(sourceType, target.id, context.userId);
        continue;
      }
      const booking = (live.bookings ?? []).find((b) => b.kind === target.type && b.id === target.id);
      if (booking) await upsert(booking.startDate, Number(booking.cost) || 0, booking.paidBy, booking.travelerIds);
      else if (mirror) await db.deleteExpenseForSource(sourceType, target.id, context.userId);
    }
  } catch (error) {
    logError('Draft expense mirror sync failed', { tripId: context.tripId, error: error instanceof Error ? error.message : String(error) });
  }
};
