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
import { listAgentGrantSummaries, revokeAgentGrant } from '../agents/auth/agentGrantService';

const router = Router();
router.use(authenticate);
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

const userOf = (req: Request): TokenPayload => (req as Request & { user: TokenPayload }).user;

// Flag off: the feature does not exist (404). Tier denial: 402 like every other entitlement.
router.use((req, res, next) => {
  const user = userOf(req);
  assertCanUseFeature(user.userId, AGENT_FEATURE_FLAG, user.role).then(() => next()).catch((error: unknown) => {
    if (error instanceof EntitlementError && error.code === 'FEATURE_DISABLED') { res.status(404).json({ error: 'Not found' }); return; }
    if (error instanceof EntitlementError) { res.status(402).json({ error: error.message, code: error.code }); return; }
    logError('[agents.routes] entitlement check failed', error);
    res.status(500).json({ error: 'Something went wrong.' });
  });
});

const fail = (res: Response, error: unknown): void => {
  if (error instanceof ConsentError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
  logError('[agents.routes] request failed', error);
  res.status(500).json({ error: 'Something went wrong.' });
};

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

router.get('/grants', async (req, res) => {
  try {
    const grants = (await listAgentGrantSummaries(userOf(req).userId)).filter((grant) => !grant.revokedAt);
    const trips = await db.listTrips(userOf(req).userId);
    const names = new Map(trips.map((trip) => [trip.id, String(trip.name ?? '')]));
    res.json({ grants: grants.map((grant) => ({ ...grant, trips: grant.tripIds.map((id) => ({ id, name: names.get(id) ?? null })) })) });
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

export default router;
