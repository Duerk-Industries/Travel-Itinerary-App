import * as db from '../../db';
import { PlanningError } from '../../services/planningOperations';
import { addFeedback } from './agentFeedbackService';
import { sourcedItems } from './sourceEvidence';
import { previewDraft, type DraftActor } from './itineraryDraftService';

export const DECISION_PREFIX = 'proposal:decision:';
/** What a stored decision row says, or null when the comment is not one. */
export const parseDecision = (row: { kind: string; value: string }): { operationId: string; decision: 'dismissed' | 'restored' } | null => {
  if (row.kind !== 'comment' || !row.value.startsWith(DECISION_PREFIX)) return null;
  try {
    const value = JSON.parse(row.value.slice(DECISION_PREFIX.length));
    if (typeof value.operationId !== 'string' || (value.decision !== 'dismissed' && value.decision !== 'restored')) return null;
    return { operationId: value.operationId, decision: value.decision };
  } catch { return null; } // Older or human-written comments are not decisions.
};

export const dismissedProposals = async (draftId: string, userId: string): Promise<string[]> => {
  const decisions = new Map<string, boolean>();
  let sequence = 0;
  for (;;) {
    const rows = await db.itineraryDraftStore().listItineraryDraftFeedback(draftId, sequence, 200);
    for (const row of rows) {
      sequence = Math.max(sequence, row.sequence);
      const decision = row.authorUserId === userId ? parseDecision(row) : null;
      if (decision) decisions.set(decision.operationId, decision.decision === 'dismissed');
    }
    if (rows.length < 200) break;
  }
  return [...decisions].filter(([, dismissed]) => dismissed).map(([id]) => id);
};

/** Names of what this traveler dismissed on any draft of the trip and has not restored, newest first. */
export const dismissedTitles = async (tripId: string, userId: string, limit = 60): Promise<string[]> => {
  const store = db.itineraryDraftStore();
  const rows = (await store.listFeedbackByAuthor(userId)).filter((row) => row.tripId === tripId && row.itemRef)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.sequence - b.sequence);
  const latest = new Map<string, { draftId: string; revision: number; ref: string; dismissed: boolean }>();
  for (const row of rows) {
    const decision = parseDecision(row);
    if (!decision) continue;
    const key = `${row.draftId}:${row.itemRef}`;
    latest.delete(key); // re-inserted so the order is by latest decision
    latest.set(key, { draftId: row.draftId, revision: row.revision, ref: row.itemRef!, dismissed: decision.decision === 'dismissed' });
  }
  const dismissed = [...latest.values()].filter((row) => row.dismissed).reverse().slice(0, limit);
  const keys = [...new Set(dismissed.map((row) => `${row.draftId}:${row.revision}`))];
  const payloads = new Map(await Promise.all(keys.map(async (key) => {
    const [draftId, revision] = [key.slice(0, key.lastIndexOf(':')), Number(key.slice(key.lastIndexOf(':') + 1))];
    return [key, (await store.getItineraryDraftRevision(draftId, revision))?.payload ?? null] as const;
  })));
  const titles = dismissed.map((row) => {
    const payload = payloads.get(`${row.draftId}:${row.revision}`);
    return payload ? sourcedItems(payload).find((item) => item.ref === row.ref)?.title : undefined;
  });
  return [...new Set(titles.filter((title): title is string => Boolean(title)))];
};

/** Uses the existing transactional feedback log, shared by Postgres and Firebase. */
export const decideProposal = async (actor: DraftActor, tripId: string, draftId: string, revision: number, operationId: string, decision: 'dismissed' | 'restored') => {
  const view = await previewDraft(actor, tripId, draftId, null);
  if (view.revision.revision !== revision) throw new PlanningError('REVISION_CONFLICT', 409, 'The proposal changed. Refresh before deciding.');
  const operation = view.diff.operations.find(op => op.id === operationId);
  if (!operation || (!operation.ref && !operation.tripField)) throw new PlanningError('INVALID_PROPOSAL', 422, 'That proposal is no longer available.');
  await addFeedback(actor, tripId, draftId, { revision, kind: 'comment', itemRef: operation.ref,
    value: DECISION_PREFIX + JSON.stringify({ operationId, decision }) });
};
