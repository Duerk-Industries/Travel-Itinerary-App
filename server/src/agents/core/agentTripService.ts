import * as db from '../../db';
import { getEnvValue } from '../../env';
import { logError } from '../../logger';
import { HttpRateLimitExceededError, reserveRequestRateLimits } from '../../services/httpRateLimitService';
import { canonicalOperationHash, PlanningError } from '../../services/planningOperations';
import { recordUsage } from '../../services/entitlementService';
import { assertMayCreateTrip } from '../../services/tripCreationChecks';
import { defaultTripCurrency } from '../../services/tripCurrencyDefaults';
import { resolveTripPlaces } from '../../services/tripPlaceCatalog';
import type { UserRole } from '../../types';
import { AgentToolError } from '../mcp/access';
import { applicationIdForHash } from '../store/draftStoreTypes';
import { isIsoDate } from './itinerarySchema';

export const CREATE_TRIPS_PER_USER_PER_HOUR = 10;

const createTripsPerHour = (): number => {
  const configured = Number(getEnvValue('AGENT_CREATE_TRIP_PER_HOUR_LIMIT'));
  return Number.isInteger(configured) && configured > 0 ? configured : CREATE_TRIPS_PER_USER_PER_HOUR;
};

// Trips an outside assistant may create (spec §7.1, §12.2). The assistant never makes groups,
// memberships or invites: the trip goes into a group the person is already an active member of,
// the group's owner is untouched, and `createdBy` is attribution only.

export interface AgentTripActor {
  userId: string;
  role: UserRole;
  grantId: string;
  clientId: string;
}

export interface EligibleGroup {
  id: string;
  name: string;
  /** Whether the person owns the group. Member lists are never disclosed. */
  isOwner: boolean;
}

export const listEligibleGroups = async (userId: string): Promise<EligibleGroup[]> => {
  const groups = await db.listGroupsForUser(userId, 'name');
  return groups.slice(0, 100).map((group) => ({ id: group.id, name: String(group.name ?? '').slice(0, 200), isOwner: group.ownerId === userId }));
};

export interface CreateTripInput {
  groupId: string;
  name: string;
  /** Destination names (cities or regions). Matched against the catalog; unmatched names are reported back. */
  destinations?: string[];
  startDate?: string;
  endDate?: string;
  startMonth?: number;
  startYear?: number;
  durationDays?: number;
  currency?: string;
  description?: string;
}

export interface CreateTripResult {
  tripId: string;
  replayed: boolean;
  unresolvedDestinations: string[];
}

const invalid = (message: string): PlanningError => new PlanningError('INVALID_TRIP', 422, message);

/** Serializes one person's creations inside this process so two parallel calls cannot both pass the active-trip limit. */
const chains = new Map<string, Promise<unknown>>();
const serialized = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(work);
  chains.set(key, run);
  try {
    return await run;
  } finally {
    if (chains.get(key) === run) chains.delete(key);
  }
};

const validateDates = (input: CreateTripInput) => {
  const dated = input.startDate !== undefined || input.endDate !== undefined;
  const monthly = input.startMonth !== undefined || input.startYear !== undefined || input.durationDays !== undefined;
  if (dated && monthly) throw invalid('Give either startDate and endDate, or startMonth, startYear and durationDays. Not both.');
  if (dated) {
    if (!input.startDate || !input.endDate || !isIsoDate(input.startDate) || !isIsoDate(input.endDate)) throw invalid('startDate and endDate must both be real dates written YYYY-MM-DD.');
    if (input.endDate < input.startDate) throw invalid('endDate is before startDate.');
    const days = Math.round((Date.parse(input.endDate) - Date.parse(input.startDate)) / 86_400_000) + 1;
    if (days > 60) throw invalid('A trip can be at most 60 days long.');
    return { startDate: input.startDate, endDate: input.endDate, startMonth: null, startYear: null, durationDays: null };
  }
  if (monthly) {
    if (!input.startMonth || !input.startYear || !input.durationDays) throw invalid('startMonth, startYear and durationDays go together.');
    return { startDate: null, endDate: null, startMonth: input.startMonth, startYear: input.startYear, durationDays: input.durationDays };
  }
  return { startDate: null, endDate: null, startMonth: null, startYear: null, durationDays: null };
};

/**
 * Creates the trip with an id derived from the grant and operation key, so a retry finds the trip
 * the first call made instead of creating another (and never spends the usage twice).
 */
export const createTripForAgent = async (actor: AgentTripActor, input: CreateTripInput, operationKey: string): Promise<CreateTripResult> => {
  const name = input.name.trim();
  if (!name) throw invalid('The trip needs a name.');
  const dates = validateDates(input);
  const tripId = applicationIdForHash(canonicalOperationHash({ createTrip: actor.grantId, operationKey }));

  return serialized(actor.userId, async () => {
    const existing = await db.getTripById(tripId);
    if (existing) {
      // A retry. The same key with a different request is a mistake the model should hear about.
      if (existing.createdBy !== actor.userId || existing.groupId !== input.groupId || existing.name !== name) {
        throw new PlanningError('IDEMPOTENCY_CONFLICT', 409, 'This operation key was already used for a different trip.');
      }
      await db.agentAuthStore().addTripToGrant(actor.grantId, tripId);
      return { tripId, replayed: true, unresolvedDestinations: [] };
    }

    // Membership first, so a wrong group is reported as that and not as a plan limit. createTrip checks it again atomically.
    if (!(await listEligibleGroups(actor.userId)).some((group) => group.id === input.groupId)) {
      throw new PlanningError('GROUP_NOT_FOUND', 404, 'Group not found. Call list_groups to see where you can create a trip.');
    }
    await assertMayCreateTrip(actor.userId, actor.role, dates.endDate);
    try {
      await reserveRequestRateLimits({
        name: 'agent-create-trip-user',
        identities: [actor.userId],
        limit: createTripsPerHour(),
        windowMs: 3_600_000,
      });
    } catch (error) {
      if (error instanceof HttpRateLimitExceededError) {
        throw new AgentToolError('RATE_LIMITED', 'Too many trips created by assistants in the last hour. Slow down.', `Wait about ${error.retryAfterSeconds} seconds before creating another trip.`);
      }
      throw error;
    }
    const { places, unresolved } = await resolveTripPlaces(actor.userId, input.destinations ?? []);
    const locationIds = places.map((place) => place.id);
    const currency = input.currency?.trim().toUpperCase() || await defaultTripCurrency(actor.userId, locationIds, places[0]?.label);
    try {
      await db.createTrip(actor.userId, input.groupId, name, {
        description: input.description?.trim() || null,
        notes: null,
        destination: null,
        locationIds,
        mustSeeAttractions: [],
        ...dates,
        currency,
      }, { tripId, requireActiveMember: true });
    } catch (error) {
      if (/not an active member/i.test((error as Error).message)) throw new PlanningError('GROUP_NOT_FOUND', 404, 'Group not found. Call list_groups to see where you can create a trip.');
      throw error;
    }
    await recordUsage(actor.userId, 'trip_creations', 1, { windowKey: 'all-time', tripId }).catch((error) => logError('[agents.trips] usage record failed', error));
    await db.agentAuthStore().addTripToGrant(actor.grantId, tripId);
    await db.writeAuditLog({
      actorUserId: actor.userId,
      targetUserId: actor.userId,
      action: 'AGENT_TRIP_CREATED',
      afterState: { grantId: actor.grantId, clientId: actor.clientId, tripId, groupId: input.groupId, outcome: 'created' },
    }).catch((error) => logError('[agents.trips] audit write failed', error));
    return { tripId, replayed: false, unresolvedDestinations: unresolved };
  });
};
