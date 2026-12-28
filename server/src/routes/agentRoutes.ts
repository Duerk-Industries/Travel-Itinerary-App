// /api/agents: consent and Connected apps for outside assistants (implementation plan 2.10).
// Session-JWT authenticated (the signed-in person), never an agent token.
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, type TokenPayload } from '../auth';
import { EntitlementError } from '../errors';
import { logError } from '../logger';
import { assertCanUseFeature } from '../services/entitlementService';
import * as db from '../db';
import { AGENT_FEATURE_FLAG } from '../agents/auth/authenticateAgent';
import { approveConsent, ConsentError, denyConsent, getConsentDetails } from '../agents/auth/consentService';
import { revokeAgentGrant, setGrantScope, summarizeGrant, switchableScopes } from '../agents/auth/agentGrantService';
import { approveConnection, getDirectApplyOverview, revokeConnection, setDirectApplyEnabled } from '../agents/core/agentDelegationService';
import { approveShareRequest, listShareRequestsFor, loadShareRequestFor, rejectShareRequest, shareRequestDto } from '../agents/core/agentShareService';
import { PlanningError } from '../services/planningOperations';
import { AGENT_SCOPE_DESCRIPTIONS, SWITCHABLE_SCOPES } from '../agents/auth/scopes';
import { connectorUrl, listAssistants, isAssistantId } from '../agents/assistants';

const router = Router();
router.use(authenticate);
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

const userOf = (req: Request): TokenPayload => (req as Request & { user: TokenPayload }).user;

const fail = (res: Response, error: unknown): void => {
  if (error instanceof ConsentError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
  if (error instanceof PlanningError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
  if (error instanceof EntitlementError) { res.status(402).json({ error: error.message, code: error.code }); return; }
  logError('[agents.routes] request failed', error);
  res.status(500).json({ error: 'Something went wrong.' });
};

// Flag off for the top-level plugin surface: the feature does not exist (404). Tier denial: 402.
const failAgentFeatureGate = (res: Response, error: unknown): void => {
  if (error instanceof EntitlementError && error.code === 'FEATURE_DISABLED') { res.status(404).json({ error: 'Not found' }); return; }
  if (error instanceof EntitlementError) { res.status(402).json({ error: error.message, code: error.code }); return; }
  logError('[agents.routes] entitlement check failed', error);
  res.status(500).json({ error: 'Something went wrong.' });
};

const requireAgentFeature = async (req: Request): Promise<void> => {
  const user = userOf(req);
  await assertCanUseFeature(user.userId, AGENT_FEATURE_FLAG, user.role);
};

// Managing existing access remains available even while plugin access is disabled or a user's tier changes:
// travelers can always disconnect their own apps, and group owners can always inspect/disable direct-apply
// or reject/withdraw staged share requests.
router.get('/grants', async (req, res) => {
  try {
    const grants = (await db.agentAuthStore().listAgentGrantsForUser(userOf(req).userId)).filter((grant) => !grant.revokedAt);
    const trips = await db.listTrips(userOf(req).userId);
    const names = new Map(trips.map((trip) => [trip.id, String(trip.name ?? '')]));
    res.json({ grants: await Promise.all(grants.map(async (grant) => {
      const summary = summarizeGrant(grant);
      const permissions = (await switchableScopes(grant)).map((option) => ({ ...option, description: AGENT_SCOPE_DESCRIPTIONS[option.scope] }));
      return { ...summary, trips: summary.tripIds.map((id) => ({ id, name: names.get(id) ?? null })), permissions };
    })) });
  } catch (error) { fail(res, error); }
});

// Some assistants never ask again for a permission added after they connected, so the traveler can switch it here.
router.patch('/grants/:id/permissions', async (req, res) => {
  const parsed = z.strictObject({ scope: z.enum(SWITCHABLE_SCOPES as [string, ...string[]]), allowed: z.boolean() }).safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: 'Send { scope, allowed }.', code: 'INVALID_INPUT' }); return; }
  if (parsed.data.allowed) {
    try { await requireAgentFeature(req); } catch (error) { failAgentFeatureGate(res, error); return; }
  }
  try {
    const grant = await setGrantScope(userOf(req).userId, req.params.id, parsed.data.scope as (typeof SWITCHABLE_SCOPES)[number], parsed.data.allowed);
    if (!grant) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ scopes: grant.scopes });
  } catch (error) { fail(res, error); }
});

router.delete('/grants/:id', async (req, res) => {
  try {
    const grant = await db.agentAuthStore().getAgentGrant(req.params.id);
    // Same answer for someone else's grant and a missing one.
    if (!grant || grant.userId !== userOf(req).userId) { res.status(404).json({ error: 'Not found' }); return; }
    await revokeAgentGrant(grant.id, 'user', { actorUserId: userOf(req).userId });
    res.status(204).end();
  } catch (error) { fail(res, error); }
});

// --- Direct apply: inspecting, turning OFF, and revoking approvals remain available without tier/flag gating ---

router.get('/trips/:tripId/direct-apply', async (req, res) => {
  try { res.json(await getDirectApplyOverview(userOf(req).userId, userOf(req).role, req.params.tripId)); } catch (error) { fail(res, error); }
});

router.put('/trips/:tripId/direct-apply', async (req, res) => {
  const parsed = z.strictObject({ allow: z.boolean() }).safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: 'Send { allow: true | false }.', code: 'INVALID_INPUT' }); return; }
  if (parsed.data.allow) {
    try { await requireAgentFeature(req); } catch (error) { failAgentFeatureGate(res, error); return; }
  }
  try {
    await setDirectApplyEnabled(userOf(req).userId, userOf(req).role, req.params.tripId, parsed.data.allow);
    res.json(await getDirectApplyOverview(userOf(req).userId, userOf(req).role, req.params.tripId));
  } catch (error) { fail(res, error); }
});

router.delete('/trips/:tripId/direct-apply/connections/:grantId', async (req, res) => {
  try {
    await revokeConnection(userOf(req).userId, req.params.tripId, req.params.grantId);
    res.json(await getDirectApplyOverview(userOf(req).userId, userOf(req).role, req.params.tripId));
  } catch (error) { fail(res, error); }
});

// --- Share requests: inspecting and rejecting/withdrawing remain available without tier/flag gating ---

router.get('/trips/:tripId/share-requests', async (req, res) => {
  try { res.json(await listShareRequestsFor(userOf(req).userId, req.params.tripId)); } catch (error) { fail(res, error); }
});

router.get('/share-requests/:id', async (req, res) => {
  try {
    const { request, isOwner } = await loadShareRequestFor(userOf(req).userId, req.params.id);
    res.json({ isOwner, request: shareRequestDto(request) });
  } catch (error) { fail(res, error); }
});

router.post('/share-requests/:id/reject', async (req, res) => {
  try { res.json({ request: await rejectShareRequest(userOf(req).userId, req.params.id) }); } catch (error) { fail(res, error); }
});

// Flag off: the feature does not exist (404). Tier denial: 402 like every other entitlement.
router.use((req, res, next) => {
  requireAgentFeature(req).then(() => next()).catch((error: unknown) => failAgentFeatureGate(res, error));
});

router.get('/consent/:uid', async (req, res) => {
  try { res.json(await getConsentDetails(req.params.uid, userOf(req).userId)); } catch (error) { fail(res, error); }
});

const approveBody = z.strictObject({ tripIds: z.array(z.string().min(1).max(100)).max(200).default([]), allTrips: z.boolean().default(false) });

router.post('/consent/:uid/approve', async (req, res) => {
  const parsed = approveBody.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: 'Choose the trips to share.', code: 'INVALID_INPUT' }); return; }
  try {
    const { redirectTo } = await approveConsent(req.params.uid, userOf(req).userId, parsed.data);
    res.json({ redirectTo });
  } catch (error) { fail(res, error); }
});

router.post('/consent/:uid/deny', async (req, res) => {
  try { res.json(await denyConsent(req.params.uid)); } catch (error) { fail(res, error); }
});

// --- Setup help: which assistants can connect, where to paste the address, and the person's choice ---

router.get('/assistants', async (req, res) => {
  try {
    const stored = await db.getUserPreferredAssistant(userOf(req).userId);
    res.json({ connectorUrl: connectorUrl(), assistants: listAssistants(), preferred: isAssistantId(stored) ? stored : null });
  } catch (error) { fail(res, error); }
});

router.put('/assistants/preferred', async (req, res) => {
  const parsed = z.strictObject({ assistantId: z.string().max(40).nullable() }).safeParse(req.body ?? {});
  if (!parsed.success || (parsed.data.assistantId !== null && !isAssistantId(parsed.data.assistantId))) {
    res.status(400).json({ error: 'Choose one of the listed assistants.', code: 'INVALID_INPUT' });
    return;
  }
  try {
    await db.setUserPreferredAssistant(userOf(req).userId, parsed.data.assistantId);
    res.json({ preferred: parsed.data.assistantId });
  } catch (error) { fail(res, error); }
});

router.post('/trips/:tripId/direct-apply/connections/:grantId', async (req, res) => {
  try {
    await approveConnection(userOf(req).userId, userOf(req).role, req.params.tripId, req.params.grantId);
    res.json(await getDirectApplyOverview(userOf(req).userId, userOf(req).role, req.params.tripId));
  } catch (error) { fail(res, error); }
});

router.post('/share-requests/:id/approve', async (req, res) => {
  const parsed = z.strictObject({ planningRevision: z.string().max(4096).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: 'Invalid request.', code: 'INVALID_INPUT' }); return; }
  try { res.json(await approveShareRequest(userOf(req).userId, userOf(req).role, req.params.id, parsed.data.planningRevision)); } catch (error) { fail(res, error); }
});

export default router;
