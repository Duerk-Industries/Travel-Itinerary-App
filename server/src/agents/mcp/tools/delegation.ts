// Tools that go beyond private drafts (implementation plan 4.3, 4.5): applying a draft directly,
// and asking to share a trip. Each is gated by scope, by a flag, and by a person's approval in the
// app, and none of those conditions implies another.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as db from '../../../db';
import { logError } from '../../../logger';
import { assertCanUseFeature } from '../../../services/entitlementService';
import { canonicalOperationHash } from '../../../services/planningOperations';
import type { AgentAuth } from '../../auth/authenticateAgent';
import { getAgentConfig } from '../../config';
import { applicationIdForHash } from '../../store/draftStoreTypes';
import { checkDirectApply } from '../../core/agentDelegationService';
import { shareReviewUrlPath, stageShareRequest } from '../../core/agentShareService';
import { kickDraftOutbox } from '../../core/draftOutboxDispatcher';
import { applyDraft, listApplications, previewDraft, type DraftActor } from '../../core/itineraryDraftService';
import { AgentToolError, jsonResult, requireScope, requireTripAccess, toolErrorResult } from '../access';
import { draftUrl, rateLimited, requireOwnDraft } from './drafts';

const id = z.string().min(1).max(100);
const operationKey = z.string().min(8).max(100).describe('A unique id you make up for this call. Sending it again returns the first result.');

const DENIALS: Record<string, string> = {
  FEATURE_OFF: 'Applying directly is switched off.',
  TRIP_SWITCH_OFF: 'The group owner has not allowed connected assistants to apply changes on this trip.',
  NOT_APPROVED: 'The group owner has not approved this connection to apply changes on this trip.',
  OWNER_CHANGED: 'The group has a new owner, who has not approved this connection.',
};

export const registerDelegationTools = (server: McpServer, auth: AgentAuth): void => {
  const actor: DraftActor = { userId: auth.userId, kind: 'agent', grantId: auth.grantId, clientId: auth.clientId };

  if (auth.scopes.includes('itinerary:apply')) {
    server.registerTool('apply_draft', {
      title: 'Apply your draft to the trip',
      description: 'Applies changes from a draft THIS connection wrote to the live trip, but only when the group owner has turned this on for the trip and approved this connection. Otherwise it returns requiresHumanApproval with a link the traveler uses to review and apply it themselves. New items arrive as Proposed or Needs Booking, never Booked. It cannot remove live items, change booked, completed or cancelled items, or touch real costs; those are left for a person. Omit operationIds to apply everything allowed.',
      inputSchema: z.object({
        tripId: id,
        draftId: id,
        revision: z.number().int().min(1).optional().describe('Defaults to the latest revision.'),
        operationIds: z.array(id).min(1).max(120).optional().describe('Change ids from the diff. Omit to apply every change you may apply.'),
        operationKey,
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (args: { tripId: string; draftId: string; revision?: number; operationIds?: string[]; operationKey: string }) => {
      try {
        requireScope(auth, 'itinerary:apply');
        await assertCanUseFeature(auth.userId, 'itinerary_drafts', auth.role);
        await requireTripAccess(auth, args.tripId);
        const view = await previewDraft(actor, args.tripId, args.draftId, args.revision ?? null);
        requireOwnDraft(auth, view.draft);
        const reviewUrl = draftUrl(args.tripId, args.draftId, view.revision.revision);

        // Everything below is read now, at the moment of the call, so a revoked approval stops the very next apply.
        const gate = await checkDirectApply(auth, args.tripId);
        if (!gate.ok) {
          return jsonResult({ requiresHumanApproval: true, reason: gate.reason, message: DENIALS[gate.reason], reviewUrl, notice: 'Nothing was changed. Tell the traveler to open the link, review the draft and apply it.' });
        }

        // A retry of an apply that already ran returns its receipt, even though nothing is left to select now.
        const applicationId = applicationIdForHash(canonicalOperationHash({ actor: auth.userId, tripId: args.tripId, operationKey: args.operationKey }));
        const earlier = (await listApplications(actor, args.tripId, args.draftId)).find((a) => a.id === applicationId);
        if (earlier) return jsonResult({ applied: earlier.operationIds.length, applicationId, replayed: true, reviewUrl });

        const byId = new Map(view.diff.operations.map((op) => [op.id, op]));
        let ids: string[];
        if (args.operationIds) {
          for (const opId of args.operationIds) {
            const op = byId.get(opId);
            if (!op) throw new AgentToolError('OPERATIONS_STALE', 'The draft or the trip changed. Read the draft again.', 'Call get_itinerary with the draftId and apply again.');
            if (op.requiresHuman) throw new AgentToolError('HUMAN_REVIEW_REQUIRED', 'Removing live items needs a person to review it.', `Leave it out; the traveler can apply it at ${reviewUrl}`);
            if (op.conflict) throw new AgentToolError('CONFLICT_REQUIRES_HUMAN', 'This change conflicts with something people edited or booked.', `The traveler can resolve it at ${reviewUrl}`);
          }
          ids = args.operationIds;
        } else {
          ids = view.diff.operations.filter((op) => op.selectable && !op.requiresHuman && !op.conflict).map((op) => op.id).slice(0, 120);
        }
        const leftForPerson = view.diff.operations.filter((op) => op.requiresHuman || op.conflict).length;
        if (!ids.length) return jsonResult({ applied: 0, leftForPerson, reviewUrl, notice: 'Nothing here can be applied without a person.' });

        await rateLimited(auth, args.tripId);
        const result = await applyDraft(actor, args.tripId, args.draftId, { revision: view.revision.revision, operationIds: ids, operationKey: args.operationKey });
        kickDraftOutbox();
        void db.writeAuditLog({
          actorUserId: auth.userId, targetUserId: auth.userId, action: 'AGENT_DRAFT_APPLIED',
          afterState: { grantId: auth.grantId, clientId: auth.clientId, tripId: args.tripId, draftId: args.draftId, applicationId: result.application.id, operations: ids.length },
        }).catch((error) => logError('[agents.apply] audit write failed', error));
        return jsonResult({
          notice: 'Applied. The group was notified. New items are Proposed or Needs Booking. Costs were not changed.',
          applied: ids.length, applicationId: result.application.id, replayed: result.replayed, leftForPerson, reviewUrl,
        });
      } catch (error) {
        return toolErrorResult(error);
      }
    });
  }

  if (auth.scopes.includes('share:manage')) {
    server.registerTool('share_itinerary', {
      title: 'Ask to share the trip',
      description: 'Asks to share this trip, either with a follow link or by inviting people by email (as members or followers). NOTHING is shared or sent by this call: it creates a request the GROUP OWNER must approve in WanderBunnies, and you get a link to give them. Asking twice for the same thing returns the same request.',
      inputSchema: z.object({
        tripId: id,
        mode: z.enum(['follow_link', 'invites']),
        recipients: z.array(z.object({ email: z.string().min(3).max(254), role: z.enum(['member', 'follower']) }).strict()).max(10).optional().describe('Required for invites; leave out for a follow link.'),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (args: { tripId: string; mode: 'follow_link' | 'invites'; recipients?: Array<{ email: string; role: 'member' | 'follower' }> }) => {
      try {
        requireScope(auth, 'share:manage');
        await requireTripAccess(auth, args.tripId);
        await rateLimited(auth, args.tripId);
        const { request, created } = await stageShareRequest({ userId: auth.userId, grantId: auth.grantId, clientId: auth.clientId, clientName: auth.clientName }, args.tripId, args);
        return jsonResult({
          notice: 'Nothing has been shared or sent. The group owner must approve this request in WanderBunnies before anything happens. Give them the link.',
          requestId: request.id,
          status: request.status,
          alreadyRequested: !created,
          expiresAt: request.expiresAt,
          reviewUrl: new URL(shareReviewUrlPath(request.tripId, request.id), getAgentConfig().webOrigin).toString(),
        });
      } catch (error) {
        return toolErrorResult(error);
      }
    });
  }
};
