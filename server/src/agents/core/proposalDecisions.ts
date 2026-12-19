import * as db from '../../db';
import { PlanningError } from '../../services/planningOperations';
import { addFeedback } from './agentFeedbackService';
import { previewDraft, type DraftActor } from './itineraryDraftService';

export const DECISION_PREFIX = 'proposal:decision:';
export const dismissedProposals = async (draftId: string, userId: string): Promise<string[]> => {
  const decisions = new Map<string, boolean>();
  let sequence = 0;
  for (;;) {
    const rows = await db.itineraryDraftStore().listItineraryDraftFeedback(draftId, sequence, 200);
    for (const row of rows) {
      sequence = Math.max(sequence, row.sequence);
      if (row.authorUserId !== userId || row.kind !== 'comment' || !row.value.startsWith(DECISION_PREFIX)) continue;
      try {
        const value = JSON.parse(row.value.slice(DECISION_PREFIX.length));
        if (typeof value.operationId === 'string') decisions.set(value.operationId, value.decision === 'dismissed');
      } catch { /* Older or human-written comments are not decisions. */ }
    }
    if (rows.length < 200) break;
  }
  return [...decisions].filter(([, dismissed]) => dismissed).map(([id]) => id);
};

/** Uses the existing transactional feedback log, shared by Postgres and Firebase. */
export const decideProposal = async (actor: DraftActor, tripId: string, draftId: string, revision: number, operationId: string, decision: 'dismissed' | 'restored') => {
  const view = await previewDraft(actor, tripId, draftId, null);
  if (view.revision.revision !== revision) throw new PlanningError('REVISION_CONFLICT', 409, 'The proposal changed. Refresh before deciding.');
  const operation = view.diff.operations.find(op => op.id === operationId);
  if (!operation?.ref) throw new PlanningError('INVALID_PROPOSAL', 422, 'That proposal is no longer available.');
  await addFeedback(actor, tripId, draftId, { revision, kind: 'comment', itemRef: operation.ref,
    value: DECISION_PREFIX + JSON.stringify({ operationId, decision }) });
};
