import * as db from '../../db';
import { logError } from '../../logger';
import { DRAFT_LIMITS } from './itineraryDraftService';

// Keeps the newest 50 revisions of a draft, plus every revision an application or feedback
// points at (Phase 0 record §0.6). A fork copies its fork-point content into its own first
// revision, so pruning the source never breaks a fork. Best effort, after the write commits.
export const pruneDraftRevisions = async (draftId: string): Promise<number> => {
  const store = db.itineraryDraftStore();
  const [applications, feedback] = await Promise.all([
    store.listItineraryDraftApplications(draftId, 500),
    store.listItineraryDraftFeedback(draftId, 0, 1000),
  ]);
  const pinned = [...new Set([...applications.map((a) => a.revision), ...feedback.map((f) => f.revision)])];
  return store.pruneItineraryDraftRevisions(draftId, DRAFT_LIMITS.keepRevisions, pinned);
};

export const pruneRevisionsAfterWrite = (draftId: string): void => {
  void pruneDraftRevisions(draftId).catch((error) => logError('[itinerary-drafts] revision pruning failed', error));
};
