// Per-call authorization for MCP tools and resources (implementation plan 2.15).
//
// The grant is re-read from the database on every call (authenticateAgent), so a revoked grant
// stops working immediately. Trip access is checked live here too: the trip must be in the grant,
// and the person must still be an active traveler on it (not removed, not a follower).
import { z } from 'zod';
import * as db from '../../db';
import { EntitlementError } from '../../errors';
import { PlanningError } from '../../services/planningOperations';
import { canUseFeature } from '../../services/entitlementService';
import { PastTripDateError } from '../../services/tripCreationChecks';
import type { AgentScope } from '../store/agentAuthStoreTypes';
import type { AgentAuth } from '../auth/authenticateAgent';

/**
 * A calendar day. Written this way, not as z.string().date(), because assistants read our input rules as JSON Schema and
 * some (Gemini) support only part of it: a rule one tool needs must not cost the traveler the whole connection.
 */
export const calendarDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => z.string().date().safeParse(day).success, 'Not a real date.');

/** An error a tool reports to the assistant with a stable code and next-step guidance. */
export class AgentToolError extends Error {
  constructor(public code: string, message: string, public guidance?: string) {
    super(message);
    this.name = 'AgentToolError';
  }
}

/** Where a traveler switches on photo permissions for an assistant that is already connected. */
export const PHOTO_PERMISSION_HELP = 'Ask the traveler to open Account → Preferences → Connected apps and agents in WanderBunnies and switch on the photo permissions for this assistant. They do not need to reconnect. The other photo tools appear in the next chat.';

export const requireScope = (auth: AgentAuth, scope: AgentScope): void => {
  if (!auth.scopes.includes(scope)) {
    throw new AgentToolError('INSUFFICIENT_SCOPE', `This connection was not granted "${scope}".`, 'Ask the traveler to reconnect the assistant and allow that access.');
  }
};

export const grantAllowsTrip = (auth: AgentAuth, tripId: string): boolean => auth.allTrips || auth.tripIds.includes(tripId);

/** Same message for "not in the grant", "not a traveler" and "no such trip", so ids cannot be probed. */
export const requireTripAccess = async (auth: AgentAuth, tripId: string): Promise<{ groupId: string }> => {
  const denied = new AgentToolError('TRIP_NOT_FOUND', 'Trip not found.', 'Call list_trips to see the trips this connection can use.');
  if (typeof tripId !== 'string' || !grantAllowsTrip(auth, tripId)) throw denied;
  const access = await db.ensureUserInTrip(tripId, auth.userId).catch(() => null);
  if (!access) throw denied;
  return access;
};

/** Costs need the costs:read scope and the traveler's cost_tracking entitlement. */
export const mayReadCosts = async (auth: AgentAuth): Promise<boolean> =>
  auth.scopes.includes('costs:read') && (await canUseFeature(auth.userId, 'cost_tracking', auth.role).catch(() => false));

/** Maps any error to a stable `code`, a message and what to do next. Shared by MCP tools and A2A skills. */
export const describeToolError = (error: unknown): { code: string; message: string; guidance?: string } => {
  let code = 'INTERNAL_ERROR';
  let message = 'Something went wrong. Try again later.';
  let guidance: string | undefined;
  if (error instanceof AgentToolError) ({ code, message, guidance } = error);
  else if (error instanceof PlanningError) {
    code = error.code; message = error.message;
    // A schema failure says where, so the model can fix it.
    const issues = (error as { issues?: Array<{ path?: unknown; message?: string }> }).issues;
    if (Array.isArray(issues) && issues.length) guidance = `Fix and send again: ${issues.slice(0, 10).map((i) => `${String(i.path ?? '')}: ${i.message ?? ''}`).join('; ')}`;
  }
  else if (error instanceof PastTripDateError) { code = 'PAST_TRIP_DATE'; message = error.message; guidance = 'Use dates that are not in the past.'; }
  else if (error instanceof EntitlementError) { code = error.code || 'ENTITLEMENT'; message = error.message; guidance = 'The traveler can check their plan in WanderBunnies.'; }
  else if (error && typeof error === 'object' && (error as { name?: string }).name === 'ZodError') { code = 'INVALID_INPUT'; message = 'The input did not match the tool schema.'; }
  return { code, message, ...(guidance ? { guidance } : {}) };
};

/** The MCP tool-error shape. */
export const toolErrorResult = (error: unknown) => ({
  isError: true as const,
  content: [{ type: 'text' as const, text: JSON.stringify({ error: describeToolError(error) }) }],
});

export const jsonResult = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
});
