// Draft write tools (implementation plan 3.1, 3.2). Everything an assistant writes lands in a
// private draft the traveler reviews in the app: no tool here touches the live itinerary.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as db from '../../../db';
import { logError } from '../../../logger';
import { assertCanUseFeature } from '../../../services/entitlementService';
import { HttpRateLimitExceededError, reserveRequestRateLimits } from '../../../services/httpRateLimitService';
import { canonicalOperationHash, PlanningError } from '../../../services/planningOperations';
import { restoreRedactedEstimates } from '../../../routes/itineraryDraftDtos';
import type { ItineraryDraft, WbItinerary } from '../../../types';
import { getAgentConfig } from '../../config';
import { applicationIdForHash } from '../../store/draftStoreTypes';
import type { AgentAuth } from '../../auth/authenticateAgent';
import { draftReviewPath } from '../../core/draftLinks';
import { pruneRevisionsAfterWrite } from '../../core/draftRevisionPruning';
import { addRevision, forkDraft, previewDraft, type DraftActor } from '../../core/itineraryDraftService';
import {
  REVISIONS_PER_TRIP_PER_HOUR, REVISIONS_PER_USER_PER_DAY, draftUrl, finishWrite, getFeedbackOp, proposeItineraryOp, proposeTripChangesOp, rateLimited, requireOwnDraft, saveBookingsToDraftOp, savePlacesToDraftOp, writeResult,
  type ProposeArgs, type SaveBookingsArgs, type SavePlacesArgs, type TripChangesArgs,
} from '../../core/agentOperations';
import { applyPatchOperations, type PatchOperation } from '../../core/itineraryPatch';
import { assertItineraryPayloadSize, dayRef, itinerarySchema, patchOperationSchema, saveBookingActivityInputSchema, saveBookingInputSchema, savePlaceItemSchema, ITINERARY_LIMITS, tripCalendar } from '../../core/itinerarySchema';
import { AgentToolError, jsonResult, mayReadCosts, requireScope, requireTripAccess, toolErrorResult } from '../access';

export { REVISIONS_PER_TRIP_PER_HOUR, REVISIONS_PER_USER_PER_DAY, draftUrl, rateLimited, requireOwnDraft };

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Replaces, removes or cannot take back something, even if only in a draft: clients may ask the person first. */
const OVERWRITE = { ...WRITE, destructiveHint: true } as const;
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const id = z.string().min(1).max(100);
const operationKey = z.string().min(8).max(100).describe('A unique id you make up for this change (for example a UUID). Sending the same key again returns the first result instead of writing twice.');

export const registerDraftTools = (server: McpServer, auth: AgentAuth): void => {
  const actor: DraftActor = { userId: auth.userId, kind: 'agent', grantId: auth.grantId, clientId: auth.clientId };
  const source = { kind: 'mcp' as const, grantId: auth.grantId, clientId: auth.clientId, agentName: auth.clientName?.slice(0, 100) ?? null };

  /** Scope, the itinerary_drafts feature, and error mapping for every draft tool. */
  const guarded = <A extends { tripId: string }>(scopes: Array<'trips:read' | 'itinerary:draft' | 'feedback:read'>, handler: (args: A) => Promise<unknown>) => async (args: A) => {
    try {
      scopes.forEach((scope) => requireScope(auth, scope));
      await assertCanUseFeature(auth.userId, 'itinerary_drafts', auth.role);
      await requireTripAccess(auth, args.tripId);
      return jsonResult(await handler(args));
    } catch (error) {
      return toolErrorResult(error);
    }
  };

  if (auth.scopes.includes('itinerary:draft')) {
    server.registerTool('propose_itinerary', {
      title: 'Propose an itinerary',
      description: 'Saves a complete itinerary (wb-itinerary/v1) as a PRIVATE draft for the traveler to review in WanderBunnies. It changes nothing in their trip. Read get_trip_context first. Leave out draftId to start a new draft; pass draftId and basedOnRevision (the draft\'s latest revision) to replace the content of a draft this connection wrote. Lodging, flights and other transfers, and car rentals go in `bookings` (not in days): add new ones, or change one already in the trip by giving its wbTarget from get_trip_context. When the traveler has a confirmation (for example in an email), set status \"Booked\", cost (the real total in the trip currency), reference (the confirmation number) and source (evidence \"confirmation\"; for an email also kind \"email\" and its messageId); activities take the same fields. The traveler must accept those in the app before they apply. Put anything else in notes. Estimates (estimatedCost) are guesses, never real expenses.',
      inputSchema: z.object({
        tripId: id,
        operationKey,
        draftId: id.optional().describe('Only to revise your own draft with a whole new itinerary. Omit to create a new draft.'),
        title: z.string().min(1).max(200).optional(),
        itinerary: itinerarySchema,
      }).strict(),
      annotations: OVERWRITE,
    }, async (args: ProposeArgs) => {
      try {
        return jsonResult(await proposeItineraryOp(auth, 'mcp', args));
      } catch (error) {
        return toolErrorResult(error);
      }
    });

    server.registerTool('save_places_to_draft', {
      title: 'Save places to a draft',
      description: 'Saves 1 to 20 places the traveler chose or asked for into a PRIVATE draft for the traveler to review in WanderBunnies. Appends to this connection\'s latest open draft on the trip (or creates a new private draft automatically) without requiring a full wb-itinerary/v1 document. Include any free details you already know: location (name, address, lat, lng, mapsUrl), activityType, durationMinutes, needsBooking, placeDetails (openingHours, neighborhood, transit, rating, reviewCount, priceTier, highlights, bookingTips, websiteUrl, phone, accessibility, savedList), and notes. Leave out any field you do not know—unfilled details are hidden and filled details appear in notes. Can also mark an activity Booked with source (evidence "confirmation"), cost, costCurrency, reference, freeCancelBy, bookedOn, or update an existing activity by wbTarget (what you leave out, including its day, stays as it is). New places are unscheduled unless you pass a day.',
      inputSchema: z.object({
        tripId: id,
        operationKey,
        draftId: id.optional().describe('Optional draftId to append to (must belong to this connection). Omit to append to your latest open draft on this trip or create a new one.'),
        title: z.string().min(1).max(200).optional().describe('Optional title used only if this call creates a new draft (defaults to "Saved places").'),
        day: dayRef.optional().describe('Where to place the spots: "unscheduled" (default), { "date": "YYYY-MM-DD" }, or { "dayNumber": 1 }.'),
        places: z.array(savePlaceItemSchema).min(1).max(ITINERARY_LIMITS.maxSavePlaces),
      }).strict(),
      annotations: WRITE,
    }, async (args: SavePlacesArgs) => {
      try {
        return jsonResult(await savePlacesToDraftOp(auth, 'mcp', args));
      } catch (error) {
        return toolErrorResult(error);
      }
    });

    server.registerTool('save_bookings_to_draft', {
      title: 'Save bookings or email confirmations to a draft',
      description: 'Saves 1 to 20 lodging, transfer (flight/train/bus/ferry), car rental, or activity items (bookings the traveler has confirmed, or options to consider) into a PRIVATE draft without building a full wb-itinerary/v1 payload. Appends to this connection\'s latest open draft on the trip (or creates a new private draft automatically). Set status "Booked" with real cost, costCurrency (foreign currencies are converted automatically when applied), reference, and refundBy/freeCancelBy for confirmed bookings, or status "Proposed"/"Needs Booking" for suggestions. Pass wbTarget (from get_trip_context) to update an existing booking or activity in place. The traveler reviews and applies booking changes in WanderBunnies. Include source evidence for email imports: kind email, provider (the mailbox provider, not the AI), messageId, itemKey (stable reservation or flight-leg key), subject, receivedAt, evidence confirmation/quote/cancellation/suggestion, url and reason. Every newly Booked item requires source.evidence "confirmation", and an email also its messageId; when the traveler tells you something is booked, use kind user. Quotes and suggestions must remain Proposed; cancellation emails require review rather than a new booking. Stable source keys prevent reimporting the same email item across AI connections. Lodging supports checkInTime/checkOutTime; car rentals support pickupTime/dropoffTime (HH:mm).',
      inputSchema: z.object({
        tripId: id,
        operationKey,
        draftId: id.optional().describe('Optional draftId to append to (must belong to this connection). Omit to append to your latest open draft on this trip or create a new one.'),
        title: z.string().min(1).max(200).optional().describe('Optional title used only if this call creates a new draft (defaults to "Imported bookings").'),
        bookings: z.array(saveBookingInputSchema).max(ITINERARY_LIMITS.maxSaveBookings).optional(),
        activities: z.array(saveBookingActivityInputSchema).max(ITINERARY_LIMITS.maxSaveBookings).optional(),
      }).strict().refine((v) => ((v.bookings?.length ?? 0) + (v.activities?.length ?? 0)) >= 1 && ((v.bookings?.length ?? 0) + (v.activities?.length ?? 0)) <= ITINERARY_LIMITS.maxSaveBookings, {
        message: `Provide between 1 and ${ITINERARY_LIMITS.maxSaveBookings} total bookings and activities.`,
      }),
      annotations: WRITE,
    }, async (args: SaveBookingsArgs) => {
      try {
        return jsonResult(await saveBookingsToDraftOp(auth, 'mcp', args));
      } catch (error) {
        return toolErrorResult(error);
      }
    });

    server.registerTool('propose_trip_changes', {
      title: 'Propose new trip dates or destinations',
      description: 'Proposes new real dates and/or a new list of destinations for an existing trip. It changes NOTHING by itself: the traveler accepts it in WanderBunnies. Give startDate and endDate together. destinations is the FULL new list, so repeat the ones to keep (from get_trip_context). Items already in the trip keep their own dates; the result says how many would fall outside the new ones. A newer proposal replaces your earlier one. Wait until it is accepted before you plan days that the current dates do not include.',
      inputSchema: z.object({
        tripId: id,
        operationKey,
        startDate: z.string().optional().describe('YYYY-MM-DD'),
        endDate: z.string().optional().describe('YYYY-MM-DD'),
        destinations: z.array(z.string().min(2).max(120)).min(1).max(10).optional().describe('City, region or country names, for example "Lisbon".'),
        reason: z.string().min(1).max(500).optional().describe('One sentence the traveler reads, for example "Your return flight is on 20 April".'),
      }).strict(),
      annotations: OVERWRITE,
    }, async (args: TripChangesArgs) => {
      try {
        return jsonResult(await proposeTripChangesOp(auth, 'mcp', args));
      } catch (error) {
        return toolErrorResult(error);
      }
    });

    server.registerTool('revise_itinerary', {
      title: 'Revise an itinerary draft',
      description: 'Makes small changes to a draft this connection wrote: add, update, move or remove items, add a booking (add_booking: lodging, transfer or car rental), or set a day theme. update_item and remove_item also reach bookings by ref; a booking already in the trip is only removed by the traveler. Give the draft\'s latest revision as basedOnRevision; if people changed it since, you get a REVISION_CONFLICT with the latest revision: read it with get_itinerary and try again. Removing an item that exists in the live trip only asks the traveler to remove it; they decide.',
      inputSchema: z.object({
        tripId: id,
        draftId: id,
        basedOnRevision: z.number().int().min(1),
        operationKey,
        operations: z.array(patchOperationSchema).min(1).max(ITINERARY_LIMITS.maxPatchOperations),
      }).strict(),
      annotations: OVERWRITE,
    }, guarded(['itinerary:draft'], async (args: { tripId: string; draftId: string; basedOnRevision: number; operationKey: string; operations: PatchOperation[] }) => {
      const current = await previewDraft(actor, args.tripId, args.draftId, null);
      requireOwnDraft(auth, current.draft);
      const operationHash = canonicalOperationHash({ revise: args.operationKey, draftId: args.draftId, basedOn: args.basedOnRevision, operations: args.operations });
      if (args.basedOnRevision !== current.draft.latestRevision) {
        const written = await db.itineraryDraftStore().getItineraryDraftRevision(args.draftId, args.basedOnRevision + 1);
        if (written?.operationHash === operationHash && written.author.userId === auth.userId) {
          return writeResult(actor, args.tripId, current.draft, written.revision, true);
        }
        throw new AgentToolError('REVISION_CONFLICT', `This draft is at revision ${current.draft.latestRevision}, not ${args.basedOnRevision}.`, 'Call get_itinerary with the draftId to read the latest revision (people may have edited it), then try again.');
      }
      await rateLimited(auth, args.tripId);
      const trip = await db.getTripById(args.tripId);
      if (!trip) throw new PlanningError('TRIP_FORBIDDEN', 404, 'Trip not found.');
      const next = applyPatchOperations(current.revision.payload, args.operations, { calendar: tripCalendar(trip), allowEstimates: await mayReadCosts(auth) });
      next.basedOnRevision = current.draft.latestRevision;
      assertItineraryPayloadSize(next);
      const { draft, revision, replayed } = await addRevision(actor, args.tripId, args.draftId, next, { operationHash });
      finishWrite(auth, args.tripId, draft.id, revision.revision, 'revise');
      return writeResult(actor, args.tripId, draft, revision.revision, Boolean(replayed));
    }));

    server.registerTool('fork_itinerary_draft', {
      title: 'Fork a shared draft',
      description: 'Makes your own PRIVATE copy of a draft the group can see (shared), so you can revise it without changing theirs. Use it when get_itinerary shows a shared draft written by someone else. Sending the same operationKey again returns the same copy.',
      inputSchema: z.object({ tripId: id, draftId: id, revision: z.number().int().min(1).optional().describe('Defaults to the latest revision.'), operationKey }).strict(),
      annotations: WRITE,
    }, guarded(['trips:read', 'itinerary:draft'], async (args: { tripId: string; draftId: string; revision?: number; operationKey: string }) => {
      const source0 = await previewDraft(actor, args.tripId, args.draftId, args.revision ?? null);
      await rateLimited(auth, args.tripId);
      const { draft, revision } = await forkDraft(actor, args.tripId, args.draftId, source0.revision.revision, args.operationKey, source);
      finishWrite(auth, args.tripId, draft.id, revision.revision, 'fork');
      return { ...(await writeResult(actor, args.tripId, draft, revision.revision, false)), forkedFrom: { draftId: args.draftId, revision: source0.revision.revision } };
    }));

    server.registerTool('share_draft_with_group', {
      title: 'Ask the traveler to share a draft',
      description: 'Returns the link where the traveler can share one of your private drafts with the group. NOTHING is shared by this call: only the traveler can share, in WanderBunnies, after reviewing the draft. Give them the link when they want the group to see it. Once a draft is shared you can no longer change it: fork it to continue.',
      inputSchema: z.object({ tripId: id, draftId: id }).strict(),
      annotations: READ,
    }, guarded(['itinerary:draft'], async (args: { tripId: string; draftId: string }) => {
      const current = await previewDraft(actor, args.tripId, args.draftId, null);
      // Only drafts an assistant wrote: a traveler's own pasted or edited drafts are shared in the app.
      if (current.draft.createdBy !== auth.userId || !current.draft.source.grantId) {
        throw new AgentToolError('DRAFT_NOT_YOURS', 'Only drafts written through an assistant connection can be shared this way.', 'The traveler can share their own drafts in WanderBunnies.');
      }
      const shared = current.draft.visibility === 'group';
      return {
        requiresHumanApproval: !shared,
        notice: shared
          ? 'The group can already see this draft.'
          : 'Nothing was shared. Tell the traveler to open the link, review the draft and press "Share with group".',
        draftId: current.draft.id,
        visibility: current.draft.visibility,
        reviewUrl: draftUrl(args.tripId, current.draft.id),
      };
    }));
  }

  if (auth.scopes.includes('feedback:read')) {
    server.registerTool('get_feedback', {
      title: 'Get feedback on a draft',
      description: 'Returns what travelers did with a draft since your last call: reactions, comments, proposals they dismissed or restored (kind "decision"; do not suggest a dismissed item again), answers to your open questions, revisions people made in the app, and whether changes were applied. Pass the cursor from the previous call (omit it the first time). Feedback on a private draft is only the author\'s own.',
      inputSchema: z.object({ tripId: id, draftId: id, cursor: z.object({ sequence: z.number().int().min(0).optional(), revision: z.number().int().min(0).optional() }).strict().optional() }).strict(),
      annotations: READ,
    }, async (args: { tripId: string; draftId: string; cursor?: { sequence?: number; revision?: number } }) => {
      try {
        return jsonResult(await getFeedbackOp(auth, args));
      } catch (error) {
        return toolErrorResult(error);
      }
    });
  }

};
