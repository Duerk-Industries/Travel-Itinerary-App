import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth';
import { EntitlementError } from '../errors';
import { logError } from '../logger';
import { canUseFeature, assertCanUseFeature } from '../services/entitlementService';
import { PlanningError } from '../services/planningOperations';
import type { UserRole } from '../types';
import { assertItineraryPayloadSize } from '../agents/core/itinerarySchema';
import {
  addRevision,
  applyDraft,
  createDraft,
  discardDraft,
  forkDraft,
  DRAFT_LIMITS,
  DraftValidationError,
  listApplications,
  listDrafts,
  listRevisions,
  previewDraft,
  restoreRevision,
  shareDraft,
  undoApplication,
  UndoConflictError,
  type DraftActor,
} from '../agents/core/itineraryDraftService';
import { addFeedback, getFeedbackSince } from '../agents/core/agentFeedbackService';
import { kickDraftOutbox } from '../agents/core/draftOutboxDispatcher';
import { pruneRevisionsAfterWrite } from '../agents/core/draftRevisionPruning';
import { decideProposal, dismissedProposals } from '../agents/core/proposalDecisions';
import { getTripReview, setTripReview } from '../services/tripReviewService';
import { applicationDto, diffDto, draftDto, revisionDto, restoreRedactedEstimates, revisionSummaryDto, type DtoOptions } from './itineraryDraftDtos';

// /api/trips/:id/itinerary-drafts (plan task 1.23). Mounted with its own 320 KiB JSON parser
// ahead of the global 100 KB one (see app.ts); the itinerary itself is limited to 256 KiB.

export const ITINERARY_DRAFT_BODY_LIMIT = '320kb';

const router = Router({ mergeParams: true });
router.use(authenticate);

type AuthedRequest = Request & { user: { userId: string; role?: UserRole } };
const actorOf = (req: Request): DraftActor => ({ userId: (req as AuthedRequest).user.userId, kind: 'human' });
const roleOf = (req: Request): UserRole => (req as AuthedRequest).user.role ?? 'user';
const tripIdOf = (req: Request): string => String(req.params.id);
const draftIdOf = (req: Request): string => String(req.params.draftId);

const safe = (fn: (req: Request, res: Response) => Promise<void>): RequestHandler => (req, res) => {
  fn(req, res).catch((error: unknown) => {
    if (error instanceof DraftValidationError) { res.status(422).json({ error: error.message, code: error.code, issues: error.issues }); return; }
    if (error instanceof UndoConflictError) { res.status(409).json({ error: error.message, code: error.code, blockers: error.blockers }); return; }
    if (error instanceof PlanningError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
    if (error instanceof EntitlementError) { res.status(402).json({ error: error.message, code: error.code }); return; }
    logError('[itinerary-drafts] request failed', error);
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  });
};

// Flag off: the feature does not exist (404). Tier denial: 402 like every other entitlement.
router.use((req, res, next) => {
  assertCanUseFeature(actorOf(req).userId, 'itinerary_drafts', roleOf(req)).then(() => next()).catch((error: unknown) => {
    if (error instanceof EntitlementError && error.code === 'FEATURE_DISABLED') { res.status(404).json({ error: 'Not found' }); return; }
    if (error instanceof EntitlementError) { res.status(402).json({ error: error.message, code: error.code }); return; }
    logError('[itinerary-drafts] entitlement check failed', error);
    res.status(503).json({ error: 'Try again shortly.' });
  });
});

const dtoOptions = async (req: Request): Promise<DtoOptions> => ({
  showCosts: await canUseFeature(actorOf(req).userId, 'cost_tracking', roleOf(req)).catch(() => false),
});

const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown, res: Response): z.infer<T> | null => {
  const result = schema.safeParse(value);
  if (!result.success) {
    res.status(400).json({ error: 'Invalid request', code: 'INVALID_REQUEST', issues: result.error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return null;
  }
  return result.data;
};

const assertPayloadSize = assertItineraryPayloadSize;

const id = z.string().min(1).max(100);
const cursorSchema = z.object({ updatedAt: z.string().max(40), id: z.string().max(100) });

router.get('/daily-review', safe(async (req, res) => {
  res.json({ schedule: await getTripReview(tripIdOf(req), actorOf(req).userId) });
}));
router.put('/daily-review', safe(async (req, res) => {
  const input = parse(z.strictObject({ enabled: z.boolean(), timezone: z.string().min(1).max(100), time: z.string().max(5) }), req.body, res);
  if (!input) return;
  res.json({ schedule: await setTripReview(tripIdOf(req), actorOf(req).userId, input) });
}));

router.get('/', safe(async (req, res) => {
  const query = parse(z.object({ includeClosed: z.enum(['true', 'false']).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }), req.query, res);
  if (!query) return;
  let cursor = null;
  if (query.cursor) {
    try { cursor = cursorSchema.parse(JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'))); }
    catch { res.status(400).json({ error: 'Invalid cursor', code: 'INVALID_REQUEST' }); return; }
  }
  const page = await listDrafts(actorOf(req), tripIdOf(req), cursor, query.limit, query.includeClosed === 'true');
  res.json({
    drafts: page.drafts.map(draftDto),
    nextCursor: page.nextCursor ? Buffer.from(JSON.stringify(page.nextCursor)).toString('base64url') : null,
  });
}));

/** Paste-JSON import (plan task 1.35) and any other human-created draft. Always private. */
router.post('/', safe(async (req, res) => {
  const body = parse(z.object({ payload: z.unknown(), title: z.string().max(200).optional() }).strict(), req.body, res);
  if (!body) return;
  assertPayloadSize(body.payload);
  const { draft, revision } = await createDraft(actorOf(req), tripIdOf(req), { payload: body.payload, title: body.title, source: { kind: 'import' } });
  res.status(201).json({ draft: draftDto(draft), revision: revisionDto(revision, await dtoOptions(req)) });
}));

router.get('/:draftId', safe(async (req, res) => {
  const query = parse(z.object({ rev: z.coerce.number().int().min(1).optional() }), req.query, res);
  if (!query) return;
  const view = await previewDraft(actorOf(req), tripIdOf(req), draftIdOf(req), query.rev ?? null);
  const options = await dtoOptions(req);
  res.json({ draft: draftDto(view.draft), revision: revisionDto(view.revision, options), diff: diffDto(view.diff, options),
    dismissedOperationIds: await dismissedProposals(view.draft.id, actorOf(req).userId) });
}));

router.post('/:draftId/decisions', safe(async (req, res) => {
  const body = parse(z.object({ revision: z.number().int().min(1), operationId: z.string().min(1).max(200), decision: z.enum(['dismissed', 'restored']) }).strict(), req.body, res);
  if (!body) return;
  await decideProposal(actorOf(req), tripIdOf(req), draftIdOf(req), body.revision, body.operationId, body.decision);
  res.json({ dismissedOperationIds: await dismissedProposals(draftIdOf(req), actorOf(req).userId) });
}));

router.get('/:draftId/revisions', safe(async (req, res) => {
  const revisions = await listRevisions(actorOf(req), tripIdOf(req), draftIdOf(req));
  res.json({ revisions: revisions.map(revisionSummaryDto) });
}));

/** A person's edit in the review screen: a new revision with `author.kind = 'human'`. */
router.post('/:draftId/revisions', safe(async (req, res) => {
  const body = parse(z.object({ payload: z.unknown() }).strict(), req.body, res);
  if (!body) return;
  assertPayloadSize(body.payload);
  const options = await dtoOptions(req);
  let payload = body.payload;
  if (!options.showCosts) {
    // The editor was sent the payload without estimates; keep the ones it could not see.
    const latest = await previewDraft(actorOf(req), tripIdOf(req), draftIdOf(req), null);
    payload = restoreRedactedEstimates(payload, latest.revision.payload);
  }
  const { draft, revision } = await addRevision(actorOf(req), tripIdOf(req), draftIdOf(req), payload);
  pruneRevisionsAfterWrite(draft.id);
  kickDraftOutbox();
  res.status(201).json({ draft: draftDto(draft), revision: revisionDto(revision, options) });
}));

router.post('/:draftId/restore', safe(async (req, res) => {
  const body = parse(z.object({ revision: z.number().int().min(1) }).strict(), req.body, res);
  if (!body) return;
  const { draft, revision } = await restoreRevision(actorOf(req), tripIdOf(req), draftIdOf(req), body.revision);
  pruneRevisionsAfterWrite(draft.id);
  kickDraftOutbox();
  res.status(201).json({ draft: draftDto(draft), revision: revisionDto(revision, await dtoOptions(req)) });
}));

router.post('/:draftId/share', safe(async (req, res) => {
  const body = parse(z.object({ revision: z.number().int().min(1).optional() }).strict(), req.body ?? {}, res);
  if (!body) return;
  const draft = await shareDraft(actorOf(req), tripIdOf(req), draftIdOf(req), body.revision);
  kickDraftOutbox();
  res.json({ draft: draftDto(draft) });
}));

router.post('/:draftId/fork', safe(async (req, res) => {
  const body = parse(z.object({ revision: z.number().int().min(1), operationKey: z.string().min(8).max(100) }).strict(), req.body, res);
  if (!body) return;
  const { draft, revision } = await forkDraft(actorOf(req), tripIdOf(req), draftIdOf(req), body.revision, body.operationKey);
  res.status(201).json({ draft: draftDto(draft), revision: revisionDto(revision, await dtoOptions(req)) });
}));

router.post('/:draftId/discard', safe(async (req, res) => {
  const draft = await discardDraft(actorOf(req), tripIdOf(req), draftIdOf(req));
  res.json({ draft: draftDto(draft) });
}));

router.post('/:draftId/apply', safe(async (req, res) => {
  const body = parse(z.object({
    revision: z.number().int().min(1),
    operationIds: z.array(id).min(1).max(DRAFT_LIMITS.maxOperationsPerApply * 2),
    operationKey: z.string().min(8).max(100),
  }).strict(), req.body, res);
  if (!body) return;
  const result = await applyDraft(actorOf(req), tripIdOf(req), draftIdOf(req), body);
  kickDraftOutbox();
  // A refreshed preview of what is left, so the client never acts on a stale list.
  const view = await previewDraft(actorOf(req), tripIdOf(req), draftIdOf(req), body.revision);
  const options = await dtoOptions(req);
  res.json({ application: applicationDto(result.application), replayed: result.replayed, draft: draftDto(view.draft), diff: diffDto(view.diff, options) });
}));

router.get('/:draftId/applications', safe(async (req, res) => {
  const applications = await listApplications(actorOf(req), tripIdOf(req), draftIdOf(req));
  res.json({ applications: applications.map(applicationDto) });
}));

router.post('/:draftId/applications/:applicationId/undo', safe(async (req, res) => {
  const application = await undoApplication(actorOf(req), tripIdOf(req), draftIdOf(req), String(req.params.applicationId));
  kickDraftOutbox();
  res.json({ application: applicationDto(application) });
}));

router.get('/:draftId/feedback', safe(async (req, res) => {
  const query = parse(z.object({ sequence: z.coerce.number().int().min(0).optional(), revision: z.coerce.number().int().min(0).optional() }), req.query, res);
  if (!query) return;
  const since = await getFeedbackSince(actorOf(req), tripIdOf(req), draftIdOf(req), query);
  res.json({ ...since, draft: draftDto(since.draft) });
}));

router.post('/:draftId/feedback', safe(async (req, res) => {
  const body = parse(z.object({
    revision: z.number().int().min(1),
    kind: z.enum(['reaction', 'comment', 'answer']),
    itemRef: z.string().max(100).nullish(),
    questionId: z.string().max(100).nullish(),
    value: z.union([z.literal(1), z.literal(-1), z.string().max(2048)]),
  }).strict(), req.body, res);
  if (!body) return;
  const feedback = await addFeedback(actorOf(req), tripIdOf(req), draftIdOf(req), body);
  res.status(201).json({ feedback });
}));

export default router;
