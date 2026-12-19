import { randomUUID } from 'crypto';
import * as db from '../../db';
import { canonicalOperationHash, PlanningError } from '../../services/planningOperations';
import type {
  DraftFeedbackKind,
  ItineraryDetailReactionValue,
  ItineraryDraft,
  ItineraryDraftApplication,
  ItineraryDraftFeedback,
  ItineraryDraftRevision,
  WbItem,
  WbBooking,
} from '../../types';
import { DraftStoreConflict } from '../store/draftStoreTypes';
import { canViewDraft, type DraftActor } from './itineraryDraftService';

// Reactions, comments and answers on a draft (plan task 1.22). Keyed by draft, revision, and
// optionally an item ref or an open question. A private draft takes feedback only from its author
// (nobody else can see it). Reactions reuse the itinerary reaction values (1 / -1), not its storage.

const MAX_TEXT = 2048;

export interface FeedbackInput {
  revision: number;
  kind: DraftFeedbackKind;
  itemRef?: string | null;
  questionId?: string | null;
  /** 1 or -1 for a reaction; text for a comment or an answer. */
  value: string | ItineraryDetailReactionValue;
}

const itemsOf = (revision: Pick<ItineraryDraftRevision, 'payload'>): Array<WbItem | WbBooking> => [
  ...revision.payload.days.flatMap((day) => day.items),
  ...(revision.payload.unscheduled ?? []),
  ...(revision.payload.bookings ?? []),
];
const itemHash = (item: WbItem | WbBooking | undefined): string | null => (item ? canonicalOperationHash(item).slice(0, 24) : null);

export const addFeedback = async (actor: DraftActor, tripId: string, draftId: string, input: FeedbackInput): Promise<ItineraryDraftFeedback> => {
  let value: string;
  if (input.kind === 'reaction') {
    if (input.value !== 1 && input.value !== -1 && input.value !== 'up' && input.value !== 'down') throw new PlanningError('INVALID_FEEDBACK', 422, 'A reaction is 1 or -1.');
    value = input.value === 1 || input.value === 'up' ? 'up' : 'down';
    if (!input.itemRef) throw new PlanningError('INVALID_FEEDBACK', 422, 'React to an item.');
  } else {
    value = String(input.value ?? '').trim();
    if (!value || value.length > MAX_TEXT) throw new PlanningError('INVALID_FEEDBACK', 422, `Write 1 to ${MAX_TEXT} characters.`);
    if (input.kind === 'answer' && !input.questionId) throw new PlanningError('INVALID_FEEDBACK', 422, 'Answer a question.');
  }
  try {
    return await db.itineraryDraftStore().runItineraryDraftTransaction(async (tx) => {
      if (!(await tx.memberAccess(tripId, actor.userId))) throw new PlanningError('TRIP_FORBIDDEN', 404, 'Trip not found.');
      const draft = await tx.getDraft(draftId);
      if (!draft || draft.tripId !== tripId || !canViewDraft(draft, actor.userId)) throw new PlanningError('DRAFT_NOT_FOUND', 404, 'Draft not found.');
      if (draft.status === 'discarded') throw new PlanningError('DRAFT_CLOSED', 409, 'This draft was discarded.');
      const revision = await tx.getRevision(draftId, input.revision);
      if (!revision) throw new PlanningError('REVISION_NOT_FOUND', 404, 'Revision not found.');
      let hash: string | null = null;
      if (input.itemRef) {
        const item = itemsOf(revision).find((candidate) => candidate.ref === input.itemRef);
        if (!item) throw new PlanningError('INVALID_FEEDBACK', 422, 'That item is not in this revision.');
        hash = itemHash(item);
      }
      if (input.questionId && !(revision.payload.openQuestions ?? []).some((q) => q.id === input.questionId)) {
        throw new PlanningError('INVALID_FEEDBACK', 422, 'That question is not in this revision.');
      }
      const sequence = draft.feedbackSequence + 1;
      const feedback: ItineraryDraftFeedback = {
        id: randomUUID(), tripId, draftId, revision: input.revision, sequence, itemRef: input.itemRef ?? null,
        questionId: input.questionId ?? null, kind: input.kind, authorUserId: actor.userId, value, itemHash: hash,
        createdAt: new Date().toISOString(),
      };
      await tx.createFeedback(feedback);
      await tx.putDraft({ ...draft, feedbackSequence: sequence });
      return feedback;
    });
  } catch (error) {
    if (error instanceof DraftStoreConflict) throw new PlanningError('CONCURRENT_UPDATE', 409, 'Someone commented at the same moment. Try again.');
    throw error;
  }
};

export interface FeedbackView extends ItineraryDraftFeedback {
  /** The item changed (or went away) in the latest revision since this feedback was given. */
  outdated: boolean;
}

export interface FeedbackSince {
  draft: ItineraryDraft;
  feedback: FeedbackView[];
  /** Revisions people wrote in the app since `sinceRevision` (a model's next input). */
  humanRevisions: Array<{ revision: number; createdAt: string; summary: string | null }>;
  applications: Array<Pick<ItineraryDraftApplication, 'id' | 'revision' | 'createdAt' | 'undoneAt'> & { operations: number }>;
  cursor: { sequence: number; revision: number };
}

/** Everything new on a draft since a cursor: feedback, human revisions and apply outcomes. */
export const getFeedbackSince = async (
  actor: DraftActor, tripId: string, draftId: string, cursor: { sequence?: number; revision?: number } = {},
): Promise<FeedbackSince> => {
  const store = db.itineraryDraftStore();
  const draft = await store.getItineraryDraft(draftId);
  if (!draft || draft.tripId !== tripId || !canViewDraft(draft, actor.userId) || !(await db.ensureUserInTrip(tripId, actor.userId))) {
    throw new PlanningError('DRAFT_NOT_FOUND', 404, 'Draft not found.');
  }
  const [rows, latest, revisions, applications] = await Promise.all([
    store.listItineraryDraftFeedback(draftId, cursor.sequence ?? 0, 200),
    store.getItineraryDraftRevision(draftId, draft.latestRevision),
    store.listItineraryDraftRevisions(draftId, 50),
    store.listItineraryDraftApplications(draftId, 50),
  ]);
  const latestItems = new Map(latest ? itemsOf(latest).map((item) => [item.ref, item]) : []);
  const feedback = rows.map((row) => ({
    ...row,
    outdated: Boolean(row.itemRef) && (row.revision !== draft.latestRevision && itemHash(latestItems.get(row.itemRef!)) !== row.itemHash),
  }));
  const sinceRevision = cursor.revision ?? 0;
  return {
    draft,
    feedback,
    humanRevisions: revisions
      .filter((r) => r.revision > sinceRevision && r.author.kind === 'human')
      .map((r) => ({ revision: r.revision, createdAt: r.createdAt, summary: r.summary }))
      .sort((a, b) => a.revision - b.revision),
    applications: applications.map((a) => ({ id: a.id, revision: a.revision, createdAt: a.createdAt, undoneAt: a.undoneAt ?? null, operations: a.operationIds.length })),
    cursor: { sequence: rows.length ? rows[rows.length - 1].sequence : cursor.sequence ?? 0, revision: draft.latestRevision },
  };
};
