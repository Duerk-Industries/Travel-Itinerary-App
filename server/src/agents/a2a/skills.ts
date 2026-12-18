// The four A2A skills (plan task 5.4). Each is a thin adapter over the same agentOperations the MCP
// tools call, so the scope, feature and trip checks are identical. A2A does not enforce a skill's
// input schema, so each skill parses its own input with zod.
import { z } from 'zod';
import type { AgentAuth } from '../auth/authenticateAgent';
import { getFeedbackOp, getTripContextOp, proposeItineraryOp, shareItineraryOp } from '../core/agentOperations';
import { itinerarySchema } from '../core/itinerarySchema';
import type { AgentScope } from '../store/agentAuthStoreTypes';

const id = z.string().min(1).max(100);

export interface SkillContext {
  auth: AgentAuth;
  /** The client's message id: the receipt that makes a repeated message safe. */
  messageId: string;
  /** Free text sent beside the data, used only as a draft title. */
  summary: string | null;
  /** From the earlier task when this message continues one that asked for input. */
  previous: { draftId?: string; revision?: number } | null;
}

export interface SkillOutcome {
  result: Record<string, unknown>;
  /** input-required when the sender can resolve something and send again on the same task. */
  needsInput?: string;
  /** Kept on the task so a follow-up can continue the same draft. */
  taskMetadata?: Record<string, unknown>;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples: string[];
  /** The scope that must be granted before the task is created. */
  scope: AgentScope;
  input: z.ZodType<{ tripId: string } & Record<string, unknown>>;
  run: (input: any, ctx: SkillContext) => Promise<SkillOutcome>;
}

const tripContext: Skill = {
  id: 'trip-context',
  name: 'Trip context',
  description: 'Returns the planning context for one trip the traveler shared: dates, destinations, traveler count, shared interests, fixed bookings and the current itinerary (same content as get_trip_context). Send a data part {"skill":"trip-context","tripId":"…"}. Costs only if the traveler allowed them.',
  tags: ['trip', 'context', 'read'],
  examples: ['{"skill":"trip-context","tripId":"<trip id>"}'],
  scope: 'trips:read',
  input: z.object({ skill: z.literal('trip-context'), tripId: id }).strict(),
  run: async (input: { tripId: string }, ctx) => ({ result: await getTripContextOp(ctx.auth, input) as unknown as Record<string, unknown> }),
};

const itineraryIntake: Skill = {
  id: 'itinerary-intake',
  name: 'Itinerary intake',
  description: 'Saves a complete itinerary (wb-itinerary/v1) as a PRIVATE draft the traveler reviews in WanderBunnies. Nothing in their trip changes. Lodging, transfers and car rentals go in itinerary.bookings; status "Booked", real cost and the confirmation reference apply only after the traveler accepts them in the app. Send {"skill":"itinerary-intake","tripId":"…","itinerary":{…}} and optionally "draftId" to replace a draft this connection wrote. The task completes with an artifact {draftId, revision, diffSummary, reviewUrl}; if the draft conflicts with live data the task asks for input and you can send a corrected itinerary on the same task.',
  tags: ['itinerary', 'draft', 'write'],
  examples: ['{"skill":"itinerary-intake","tripId":"<trip id>","itinerary":{"schema":"wb-itinerary/v1","days":[]}}'],
  scope: 'itinerary:draft',
  input: z.object({ skill: z.literal('itinerary-intake'), tripId: id, itinerary: itinerarySchema, draftId: id.optional(), title: z.string().min(1).max(200).optional() }).strict(),
  run: async (input: { tripId: string; itinerary: never; draftId?: string; title?: string }, ctx) => {
    const draftId = input.draftId ?? ctx.previous?.draftId;
    // A follow-up on a waiting task replaces the draft that task made: it builds on the revision the task last returned
    // unless the agent says otherwise. People's later edits still end in REVISION_CONFLICT.
    const sent = input.itinerary as { basedOnRevision?: number | null };
    const itinerary = (draftId && !input.draftId && sent.basedOnRevision == null && ctx.previous?.revision
      ? { ...sent, basedOnRevision: ctx.previous.revision }
      : input.itinerary) as never;
    const result = await proposeItineraryOp(ctx.auth, 'a2a', {
      tripId: input.tripId,
      operationKey: `a2a:${ctx.messageId}`.slice(0, 100),
      itinerary,
      ...(draftId ? { draftId } : {}),
      ...((input.title ?? ctx.summary) ? { title: (input.title ?? ctx.summary ?? '').slice(0, 200) } : {}),
    });
    const conflicts = result.conflicts.length;
    return {
      result: result as unknown as Record<string, unknown>,
      taskMetadata: { draftId: result.draftId, revision: result.revision },
      ...(conflicts ? { needsInput: `${conflicts} change${conflicts === 1 ? '' : 's'} conflict with what travelers edited or booked. Send a corrected itinerary on this task, or leave them for the traveler at ${result.reviewUrl}.` } : {}),
    };
  },
};

const itineraryFeedback: Skill = {
  id: 'itinerary-feedback',
  name: 'Itinerary feedback',
  description: 'Returns what travelers did with a draft this connection can see since the cursor: reactions, comments, answers, people\'s revisions and apply outcomes, without other travelers\' names. Send {"skill":"itinerary-feedback","tripId":"…","draftId":"…","cursor":{…}?,"sinceRevision":n?}; pass the returned cursor next time.',
  tags: ['feedback', 'read'],
  examples: ['{"skill":"itinerary-feedback","tripId":"<trip id>","draftId":"<draft id>"}'],
  scope: 'feedback:read',
  input: z.object({
    skill: z.literal('itinerary-feedback'),
    tripId: id,
    draftId: id,
    cursor: z.object({ sequence: z.number().int().min(0).optional(), revision: z.number().int().min(0).optional() }).strict().optional(),
    sinceRevision: z.number().int().min(0).optional(),
  }).strict(),
  run: async (input: { tripId: string; draftId: string; cursor?: { sequence?: number; revision?: number }; sinceRevision?: number }, ctx) => ({
    result: await getFeedbackOp(ctx.auth, {
      tripId: input.tripId,
      draftId: input.draftId,
      cursor: input.cursor ?? (input.sinceRevision !== undefined ? { revision: input.sinceRevision } : undefined),
    }) as unknown as Record<string, unknown>,
  }),
};

const shareItinerary: Skill = {
  id: 'share-itinerary',
  name: 'Ask to share the trip',
  description: 'Asks to share the trip with a follow link or by inviting people by email. NOTHING is shared or sent: the group owner must approve the request in WanderBunnies, and the artifact carries the review link to give them. Send {"skill":"share-itinerary","tripId":"…","mode":"follow_link"|"invites","recipients":[{"email":"…","role":"member"|"follower"}]}.',
  tags: ['share', 'write'],
  examples: ['{"skill":"share-itinerary","tripId":"<trip id>","mode":"follow_link"}'],
  scope: 'share:manage',
  input: z.object({
    skill: z.literal('share-itinerary'),
    tripId: id,
    mode: z.enum(['follow_link', 'invites']),
    recipients: z.array(z.object({ email: z.string().min(3).max(254), role: z.enum(['member', 'follower']) }).strict()).max(10).optional(),
  }).strict(),
  run: async (input: { tripId: string; mode: 'follow_link' | 'invites'; recipients?: Array<{ email: string; role: 'member' | 'follower' }> }, ctx) => ({
    result: await shareItineraryOp(ctx.auth, input) as unknown as Record<string, unknown>,
  }),
};

export const SKILLS: Skill[] = [tripContext, itineraryIntake, itineraryFeedback, shareItinerary];
export const skillById = (skillId: string): Skill | undefined => SKILLS.find((skill) => skill.id === skillId);
