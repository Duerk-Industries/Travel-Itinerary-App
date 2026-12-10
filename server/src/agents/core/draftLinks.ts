// Deep link to a draft review (Phase 0 record §0.7). Mirrors draftReviewPath in
// app/utils/appRoutes.ts; keep the two in step.
export const draftReviewPath = (link: { tripId: string; draftId: string; revision?: number | null }): string => {
  const base = `/app/trips/${encodeURIComponent(link.tripId)}/drafts/${encodeURIComponent(link.draftId)}`;
  return link.revision != null && Number.isInteger(link.revision) && link.revision > 0 ? `${base}?rev=${link.revision}` : base;
};
