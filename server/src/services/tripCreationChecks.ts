import { assertCanUseFeature, assertUnderActiveTripLimit } from './entitlementService';
import type { UserRole } from '../types';

// The checks every way of creating a trip shares (the app's POST /api/trips and an assistant's
// create_trip): the trip_creation feature, the past-date rule and the active-trip limit, in that
// order. Admins bypass the last two.

export class PastTripDateError extends Error {
  constructor() {
    super('Non-admin users cannot create trips that end in the past.');
    this.name = 'PastTripDateError';
  }
}

export const isPastUtcDate = (value?: string | null): boolean => Boolean(value && value < new Date().toISOString().slice(0, 10));

/** Throws EntitlementError (feature off, limit reached) or PastTripDateError. */
export const assertMayCreateTrip = async (userId: string, role: UserRole | undefined, endDate: string | null): Promise<void> => {
  await assertCanUseFeature(userId, 'trip_creation', role as UserRole);
  if (role !== 'admin' && isPastUtcDate(endDate)) throw new PastTripDateError();
  await assertUnderActiveTripLimit(userId, role as UserRole);
};
