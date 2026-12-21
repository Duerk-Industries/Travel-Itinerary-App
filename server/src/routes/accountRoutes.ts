import { removeGroupMemberWithCleanup } from '../agents/core/travelerRemoval';
import { Router, type Request } from 'express';
import { recordServerEvent } from '../analytics/ingestService';
import { z } from 'zod';
import bodyParser from 'body-parser';
import { authenticate, createToken } from '../auth';
import { getUserBlogDefaultPublic, setUserBlogDefaultPublic, getUserRole, writeAuditLog, getUserPackingListV2, getUserPackingPreferencesV2, listPackingPresetsV2, replaceUserPackingPreferencesV2, reconcileUserPackingListsV2 } from '../db';
import { isFeatureEnabled } from '../services/entitlementService';
import {
  deleteWebUserAndCleanup,
  acceptFamilyRelationship,
  createFamilyRelationship,
  listFamilyRelationships,
  rejectFamilyRelationship,
  removeFamilyRelationship,
  getWebUserProfile,
  setInitialWebUserPassword,
  updateWebUserPassword,
  updateFamilyProfile,
  updateWebUserProfile,
  endUserSessions,
  listFellowTravelers,
  createFellowTraveler,
  updateFellowTraveler,
  removeFellowTraveler,
  addGroupMember,
  createGroupWithMembers,
  attachInviteToTrip,
  listGroupInvitesForUser,
  listGroupsForUser,
  removeGroupMember,
  searchUsersByEmail,
  deleteGroup,
  listGroupMembers,
  ensureUserInTrip,
  removeGroupInvite,
  acceptGroupInvite,
  rejectGroupInvite,
  getTripById,
  listUserEmails,
  addUserEmail,
  createUserEmailVerification,
  setPrimaryUserEmail,
  removeUserEmail,
  getUserPackingList,
  replaceUserPackingList,
} from '../db';
import { sendShareEmailBestEffort, sendTripInviteEmailBestEffort, sendVerificationEmailBestEffort } from '../mailer';
import { logError } from '../logger';
import { revokeAllAgentGrantsForUser } from '../agents/auth/agentGrantService';
import { disconnectUser } from '../socket';
import { getAuthFlag } from '../config/authFlags';
import { assertUnderTravelerLimit, canUseFeature, getUserTierKey } from '../services/entitlementService';
import { getParsingAccess, isPremiumEnabled } from '../services/premiumOptionsService';
import { EntitlementError } from '../errors';
import { TokenPayload } from '../auth';
import { newPasswordProblem, normalizeNewPassword } from '../utils/passwordPolicy';
import { buildUserDataExport } from '../services/userDataExport';
import { getErasureJobForUser, listErasureJobsForUser, requestErasure } from '../services/privacyRightsService';
import type { PrivacyErasureJob } from '../types';
import { cancelAllSubscriptionsForUser, syncEmailToStripeCustomer } from '../billing/accountBillingLifecycle';
import { accountPasswordRateLimit } from '../services/httpRateLimitService';
import { declareDateOfBirth, isAgeGateEnforced, isAgeVerificationRequired, recordAppleAgeRange } from '../services/ageVerificationService';
import { MINIMUM_ACCOUNT_AGE_YEARS } from '../services/registrationAgeGate';
import { getPrivacyStatus, savePrivacyChoice } from '../services/privacyConsentService';

// Account management (profile, password, deletion) for authenticated web users.
const router = Router();
router.use(bodyParser.json());
router.use(authenticate);

const privacyChoiceSchema = z.object({
  revision: z.number().int().nonnegative(),
  productAnalytics: z.boolean().optional(),
  optionalDiagnostics: z.boolean().optional(),
  platform: z.enum(['web', 'ios', 'android']),
}).strict().refine((value) => value.productAnalytics !== undefined || value.optionalDiagnostics !== undefined);

const hasPrivacySignal = (req: Request): boolean =>
  req.get('Sec-GPC') === '1' || req.get('DNT') === '1';

/** Rollout context: role from the token, device zone from the client's X-Device-Timezone header (Phase 6). */
const collectionContext = (req: Request) => {
  const zone = req.get('X-Device-Timezone');
  return {
    role: (req as any).user?.role as string | undefined,
    deviceTimezone: zone && /^[A-Za-z0-9_+\-/]{1,64}$/.test(zone) ? zone : null,
  };
};

// Profile default for public trip blogs (opt-out; on by default). A blog is published publicly
// only when every traveler's default is on. Travelers and followers always see the blog.
router.get('/blog-defaults', async (req, res) => {
  try {
    res.json({ publicByDefault: await getUserBlogDefaultPublic((req as any).user.userId) });
  } catch (error) {
    logError('[blog] default read failed', error);
    res.status(500).json({ error: 'Unable to read blog defaults' });
  }
});

router.patch('/blog-defaults', async (req, res) => {
  if (typeof req.body?.publicByDefault !== 'boolean') {
    res.status(400).json({ error: 'publicByDefault must be true or false' });
    return;
  }
  try {
    await setUserBlogDefaultPublic((req as any).user.userId, req.body.publicByDefault);
    res.json({ publicByDefault: req.body.publicByDefault });
  } catch (error) {
    logError('[blog] default update failed', error);
    res.status(500).json({ error: 'Unable to save blog defaults' });
  }
});

router.get('/privacy-preferences', async (req, res) => {
  try {
    res.json(await getPrivacyStatus((req as any).user.userId, hasPrivacySignal(req), collectionContext(req)));
  } catch (error) {
    logError('[privacy] preference read failed', error);
    res.status(503).json({ error: 'Privacy preferences unavailable', code: 'PRIVACY_UNAVAILABLE' });
  }
});

router.patch('/privacy-preferences', async (req, res) => {
  const parsed = privacyChoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid privacy choice', code: 'INVALID_PRIVACY_CHOICE' });
    return;
  }
  try {
    res.json(await savePrivacyChoice((req as any).user.userId, parsed.data, hasPrivacySignal(req), collectionContext(req)));
  } catch (error) {
    const code = (error as Error & { code?: string }).code;
    if (code === 'PRIVACY_REVISION_CONFLICT') {
      res.status(409).json({ error: (error as Error).message, code });
    } else if (code === 'PRIVACY_PURPOSE_UNAVAILABLE') {
      res.status(403).json({ error: (error as Error).message, code });
    } else {
      logError('[privacy] preference update failed', error);
      res.status(503).json({ error: 'Privacy preferences unavailable', code: 'PRIVACY_UNAVAILABLE' });
    }
  }
});

/** Erasure job as shown to its subject: no internal hashes or raw IDs. */
const publicErasureJob = (job: PrivacyErasureJob) => ({
  id: job.id,
  scope: job.scope,
  status: job.status,
  requestedAt: job.requestedAt,
  dueAt: job.dueAt,
  completedAt: job.completedAt,
  steps: job.steps,
});

const ensureUserInGroup = async (groupId: string, userId: string): Promise<boolean> => {
  const groups = await listGroupsForUser(userId);
  return groups.some((group: any) => String(group.id) === String(groupId));
};

/**
 * Presets selected from a user's profile are copied into that user's editable
 * list. Keeping this operation on the server makes the profile list the
 * source of truth for trips and avoids a slow client-side read/merge/write
 * round trip.
 */
const materializeUserPackingPreset = async (userId: string, presetKey: string) => {
  const [preferences, personalItems, presets] = await Promise.all([
    getUserPackingPreferencesV2(userId),
    getUserPackingListV2(userId),
    listPackingPresetsV2(),
  ]);
  const preset = presets.find((candidate) => candidate.key === presetKey);
  if (!preset) throw new Error('Packing preset not found');

  // Migrate any older virtual profile selections at the same time. This keeps
  // existing users from losing items when they first use the new editable
  // profile-list behavior.
  const keysToMaterialize = new Set(preferences.presetKeys.filter((key) => key !== 'general'));
  keysToMaterialize.add(presetKey);
  const presetItems = presets
    .filter((candidate) => keysToMaterialize.has(candidate.key))
    .flatMap((candidate) => candidate.items.map((item) => ({ category: item.category, label: item.label })));

  return replaceUserPackingPreferencesV2(userId, ['general'], [...personalItems, ...presetItems]);
};

const reconcileUserPackingListsInBackground = (userId: string): void => {
  void reconcileUserPackingListsV2(userId).catch((err) => {
    logError('[account] background packing-list reconciliation failed', err);
  });
};

/**
 * Fire-and-forget audit write for account self-service mutations. Never
 * throws — a failed audit write must not fail the underlying mutation.
 */
const auditAccountAction = async (params: {
  userId: string;
  action: string;
  afterState?: Record<string, unknown>;
  beforeState?: Record<string, unknown>;
  reason: string;
}): Promise<void> => {
  try {
    await writeAuditLog({
      actorUserId: params.userId,
      targetUserId: params.userId,
      action: params.action as any,
      beforeState: params.beforeState,
      afterState: params.afterState,
      reason: params.reason,
    });
  } catch (err) {
    logError('[account] audit write failed', err);
  }
};

router.get('/', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const role = ((req as any).user as TokenPayload).role;
  const profile = await getWebUserProfile(userId);
  if (!profile) {
    res.status(401).json({ error: 'User not found' });
    return;
  }
  // tierKey drives client-side upsell/entry-point gating (e.g. showing the Home
  // page Ingest tile only to Premium/Pro) — it's not itself an authorization
  // check. Every ingestion endpoint re-checks tier server-side independently.
  const [costTracking, receiptScanning, aiItineraryGeneration, aiAssistantGuide, aiAssistantActions, tierKey, premiumEnabled, parsingAccess] = await Promise.all([
    canUseFeature(userId, 'cost_tracking', role),
    canUseFeature(userId, 'receipt_scanning', role),
    canUseFeature(userId, 'ai_itinerary_generation', role),
    canUseFeature(userId, 'ai_assistant_guide', role),
    canUseFeature(userId, 'ai_assistant_actions', role),
    getUserTierKey(userId),
    isPremiumEnabled(),
    getParsingAccess(userId, role),
  ]);
  // premiumEnabled is the master Premium switch; parsingAccess says which paste/upload/forwarding/Gmail/document
  // features this account can use right now, so the client shows only those.
  res.json({ ...profile, entitlements: { costTracking, receiptScanning, aiItineraryGeneration, aiAssistantGuide, aiAssistantActions }, tierKey, premiumEnabled, parsingAccess });
});

router.get('/packing-list', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (await isFeatureEnabled('packing_lists_v2')) {
      const [preferences, items, presets] = await Promise.all([
        getUserPackingPreferencesV2(userId),
        getUserPackingListV2(userId),
        listPackingPresetsV2(),
      ]);
      res.json({ items, preferences, presets });
      return;
    }
    const items = await getUserPackingList(userId);
    res.json({ items });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.get('/packing-list-presets', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    const [preferences, presets] = await Promise.all([getUserPackingPreferencesV2(userId), listPackingPresetsV2()]);
    res.json({ preferences, presets });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.put('/packing-list-presets', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    const items = await getUserPackingListV2(userId);
    const result = await replaceUserPackingPreferencesV2(userId, Array.isArray(req.body?.presetKeys) ? req.body.presetKeys : [], items);
    reconcileUserPackingListsInBackground(userId);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.post('/packing-list-presets/:presetKey', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (!(await isFeatureEnabled('packing_lists_v2'))) {
      res.status(404).json({ error: 'Packing lists v2 is not enabled' });
      return;
    }
    const result = await materializeUserPackingPreset(userId, String(req.params.presetKey ?? '').trim());
    reconcileUserPackingListsInBackground(userId);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.put('/packing-list', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (await isFeatureEnabled('packing_lists_v2')) {
      const result = await replaceUserPackingPreferencesV2(
        userId,
        Array.isArray(req.body?.preferences?.presetKeys) ? req.body.preferences.presetKeys : Array.isArray(req.body?.presetKeys) ? req.body.presetKeys : ['general'],
        Array.isArray(req.body?.items) ? req.body.items : [],
      );
      reconcileUserPackingListsInBackground(userId);
      res.json(result);
      return;
    }
    const items = await replaceUserPackingList(userId, Array.isArray(req.body?.items) ? req.body.items : []);
    res.json({ items });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.delete('/packing-list/:itemId', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const itemId = String(req.params.itemId ?? '').trim();
  try {
    if (await isFeatureEnabled('packing_lists_v2')) {
      const [preferences, items] = await Promise.all([
        getUserPackingPreferencesV2(userId),
        getUserPackingListV2(userId),
      ]);
      const nextItems = items.filter((item) => item.id !== itemId);
      if (nextItems.length === items.length) {
        res.status(404).json({ error: 'Packing item not found' });
        return;
      }
      const result = await replaceUserPackingPreferencesV2(userId, preferences.presetKeys, nextItems);
      reconcileUserPackingListsInBackground(userId);
      res.json(result);
      return;
    }

    const items = await getUserPackingList(userId);
    const nextItems = items.filter((item: any) => item.id !== itemId);
    if (nextItems.length === items.length) {
      res.status(404).json({ error: 'Packing item not found' });
      return;
    }
    res.json({ items: await replaceUserPackingList(userId, nextItems) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// "Delete my analytics data" (analytics Phase 4): erases analytics and
// diagnostics linked to the account without deleting the account. Separate from
// withdrawing consent, which only stops future collection.
router.delete('/analytics-data', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const job = await requestErasure(userId, 'analytics', 'user');
    await writeAuditLog({
      actorUserId: userId,
      targetUserId: userId,
      action: 'PRIVACY_ERASURE_REQUESTED',
      afterState: { jobId: job.id, scope: job.scope, status: job.status },
      reason: 'User requested deletion of analytics data',
    }).catch(() => undefined);
    res.status(job.status === 'completed' ? 200 : 202).json(publicErasureJob(job));
  } catch (err) {
    logError('[account] analytics data erasure failed', err);
    res.status(500).json({ error: 'Failed to delete analytics data.' });
  }
});

router.get('/erasure-requests', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    res.json({ requests: (await listErasureJobsForUser(userId)).map(publicErasureJob) });
  } catch (err) {
    logError('[account] erasure request list failed', err);
    res.status(500).json({ error: 'Failed to load deletion requests.' });
  }
});

router.get('/erasure-requests/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const job = await getErasureJobForUser(userId, String(req.params.id)).catch(() => null);
  if (!job) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json(publicErasureJob(job));
});

router.get('/export', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const profile = await getWebUserProfile(userId);
  if (!profile) {
    res.status(401).json({ error: 'User not found' });
    return;
  }
  try {
    const exportBody = await buildUserDataExport(userId);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="wanderbunnies-export-${userId}.json"`,
    );
    res.json(exportBody);
  } catch (err) {
    logError('[account] export failed', err);
    res.status(500).json({ error: 'Failed to generate export.' });
  }
});

router.get('/age-verification', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const [required, enforced] = await Promise.all([isAgeVerificationRequired(userId), isAgeGateEnforced()]);
    res.json({ required, enforced, minimumAge: MINIMUM_ACCOUNT_AGE_YEARS });
  } catch (err) {
    logError('[account] age verification status failed', err);
    res.status(500).json({ error: 'Failed to load age verification status.' });
  }
});

router.post('/age-verification', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    const result = await declareDateOfBirth(userId, req.body?.dateOfBirth);
    if (result.ok) {
      res.json({ required: false });
      return;
    }
    if (result.code === 'UNDER_MINIMUM_AGE') {
      res.status(403).json({
        error: `You must be at least ${MINIMUM_ACCOUNT_AGE_YEARS} years old to use WanderBunnies.`,
        code: result.code,
      });
      return;
    }
    res.status(400).json({ error: 'dateOfBirth must be a valid YYYY-MM-DD date', code: result.code });
  } catch (err) {
    logError('[account] age verification failed', err);
    res.status(500).json({ error: 'Failed to save date of birth.' });
  }
});

// iOS shortcut: the client sends Apple's Declared Age Range lower bound. Only a
// confirmed 16+ is accepted; anything else tells the client to show the prompt.
router.post('/age-verification/apple', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    if (await recordAppleAgeRange(userId, req.body?.lowerBound)) {
      res.json({ required: false });
      return;
    }
    res.status(400).json({ error: 'Age range does not confirm the minimum age; use the date-of-birth prompt.', code: 'AGE_RANGE_NOT_CONFIRMED' });
  } catch (err) {
    logError('[account] Apple age range verification failed', err);
    res.status(500).json({ error: 'Failed to record age verification.' });
  }
});

router.patch('/profile', async (req, res) => {
  const user = (req as any).user as { userId: string; email: string };
  const body = req.body ?? {};
  const { firstName, lastName, email, homeAddress, preferredAirport, mapPreference, calendarPreference, appearancePreference, temperatureUnit, timeFormat } = req.body ?? {};
  const hasAnyProfileField = ['firstName', 'lastName', 'email', 'homeAddress', 'preferredAirport', 'mapPreference', 'calendarPreference', 'appearancePreference', 'temperatureUnit', 'timeFormat'].some((key) =>
    Object.prototype.hasOwnProperty.call(body, key)
  );
  if (Object.prototype.hasOwnProperty.call(body, 'calendarPreference') && calendarPreference !== 'google' && calendarPreference !== 'apple') {
    res.status(400).json({ error: 'Calendar preference must be google or apple' });
    return;
  }
  if (Object.prototype.hasOwnProperty.call(body, 'timeFormat') && timeFormat !== '12h' && timeFormat !== '24h') {
    res.status(400).json({ error: 'Time format must be 12h or 24h' });
    return;
  }
  if (!hasAnyProfileField) {
    res.status(400).json({ error: 'At least one field is required' });
    return;
  }
  try {
    const updated = await updateWebUserProfile(user.userId, {
      firstName: typeof firstName === 'string' ? firstName.trim() : undefined,
      lastName: typeof lastName === 'string' ? lastName.trim() : undefined,
      email: typeof email === 'string' ? email.trim().toLowerCase() : undefined,
      homeAddress: typeof homeAddress === 'string' ? homeAddress.trim() : undefined,
      preferredAirport: typeof preferredAirport === 'string' ? preferredAirport.trim() : undefined,
      mapPreference: typeof mapPreference === 'string' ? mapPreference.trim().toLowerCase() : undefined,
      calendarPreference,
      appearancePreference: typeof appearancePreference === 'string' ? appearancePreference.trim().toLowerCase() : undefined,
      temperatureUnit: typeof temperatureUnit === 'string' ? temperatureUnit.trim().toLowerCase() : undefined,
      timeFormat,
    });
    const role = await getUserRole(updated.id);
    const token = createToken({ userId: updated.id, email: updated.email, provider: 'email', role });
    res.json({ user: updated, token });
  } catch (err: any) {
    if (err?.code === 'EMAIL_TAKEN') {
      res.status(409).json({ error: 'Email already in use' });
      return;
    }
    if (err?.code === 'EMAIL_NOT_VERIFIED') {
      res.status(400).json({ error: 'Email must be linked and verified before setting it as primary.' });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

router.get('/emails', async (req, res) => {
  if (!getAuthFlag('multiEmailEnabled')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const userId = (req as any).user.userId as string;
  const emails = await listUserEmails(userId);
  res.json({ emails });
});

router.post('/emails', async (req, res) => {
  if (!getAuthFlag('multiEmailEnabled')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const userId = (req as any).user.userId as string;
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!email) {
    res.status(400).json({ error: 'email is required' });
    return;
  }
  try {
    const added = await addUserEmail(userId, email);
    const verification = await createUserEmailVerification(userId, email);
    await sendVerificationEmailBestEffort(added.email, verification.token, {
      path: '/confirm-email',
      subject: 'Confirm your added WanderBunnies email',
      intro: 'Please confirm this email address to use it for sign-in on your WanderBunnies account.',
    });
    await auditAccountAction({
      userId,
      action: 'ACCOUNT_EMAIL_ADDED',
      afterState: { email: added.email, verified: Boolean(added.verifiedAt) },
      reason: 'User added a secondary email',
    });
    res.status(201).json({ email: added, verificationRequired: true, verificationToken: process.env.NODE_ENV === 'test' ? verification.token : undefined });
  } catch (err: any) {
    if (err?.code === 'EMAIL_TAKEN') {
      res.status(409).json({ error: 'Email already in use' });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

router.post('/emails/:email/resend-verification', async (req, res) => {
  if (!getAuthFlag('multiEmailEnabled')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const userId = (req as any).user.userId as string;
  const email = String(req.params.email ?? '').trim().toLowerCase();
  if (!email) {
    res.status(400).json({ error: 'email is required' });
    return;
  }
  try {
    const verification = await createUserEmailVerification(userId, email);
    await sendVerificationEmailBestEffort(email, verification.token, {
      path: '/confirm-email',
      subject: 'Confirm your added WanderBunnies email',
      intro: 'Please confirm this email address to use it for sign-in on your WanderBunnies account.',
    });
    res.json({ message: 'Verification sent', verificationToken: process.env.NODE_ENV === 'test' ? verification.token : undefined });
  } catch (err: any) {
    if (err?.code === 'EMAIL_NOT_FOUND') {
      res.status(404).json({ error: 'Email not found' });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

router.patch('/emails/primary', async (req, res) => {
  if (!getAuthFlag('multiEmailEnabled')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const userId = (req as any).user.userId as string;
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!email) {
    res.status(400).json({ error: 'email is required' });
    return;
  }
  try {
    const emails = await setPrimaryUserEmail(userId, email);
    const profile = await getWebUserProfile(userId);
    const role = profile ? await getUserRole(profile.id) : null;
    const token = profile && role ? createToken({ userId: profile.id, email: profile.email, provider: 'email', role }) : null;
    await auditAccountAction({
      userId,
      action: 'ACCOUNT_EMAIL_PRIMARY_CHANGED',
      afterState: { primaryEmail: email },
      reason: 'User changed primary email',
    });
    // Best-effort sync to Stripe Customer — non-fatal on failure.
    syncEmailToStripeCustomer(userId, email).catch(() => undefined);
    res.json({ emails, token });
  } catch (err: any) {
    if (err?.code === 'EMAIL_NOT_VERIFIED') {
      res.status(400).json({ error: 'Email must be verified before it can become primary.' });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

router.delete('/emails/:email', async (req, res) => {
  if (!getAuthFlag('multiEmailEnabled')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const userId = (req as any).user.userId as string;
  const email = String(req.params.email ?? '').trim().toLowerCase();
  if (!email) {
    res.status(400).json({ error: 'email is required' });
    return;
  }
  try {
    const emails = await removeUserEmail(userId, email);
    await auditAccountAction({
      userId,
      action: 'ACCOUNT_EMAIL_REMOVED',
      afterState: { removedEmail: email, remainingCount: emails.length },
      reason: 'User removed a secondary email',
    });
    res.json({ emails });
  } catch (err: any) {
    if (err?.code === 'PRIMARY_EMAIL_IMMUTABLE') {
      res.status(400).json({ error: 'Primary email cannot be deleted.' });
      return;
    }
    if (err?.code === 'LAST_VERIFIED_EMAIL_REQUIRED') {
      res.status(400).json({ error: 'At least one verified email must remain on this account.' });
      return;
    }
    if (err?.code === 'EMAIL_NOT_FOUND') {
      res.status(404).json({ error: 'Email not found' });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

router.patch('/password', accountPasswordRateLimit, async (req, res) => {
  const userId = (req as any).user.userId as string;
  const { currentPassword, newPassword, newPasswordConfirm, disconnectAssistants = true } = req.body ?? {};
  if (!newPassword || !newPasswordConfirm) {
    res.status(400).json({ error: 'newPassword and newPasswordConfirm are required' });
    return;
  }
  const passwordError = newPasswordProblem(newPassword);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }
  if (newPassword !== newPasswordConfirm) {
    res.status(400).json({ error: 'Passwords do not match' });
    return;
  }
  try {
    const mode = typeof currentPassword === 'string' && currentPassword.trim().length > 0 ? 'change' : 'initial_setup';
    if (mode === 'change') {
      await updateWebUserPassword(userId, currentPassword, normalizeNewPassword(newPassword));
    } else {
      await setInitialWebUserPassword(userId, normalizeNewPassword(newPassword));
    }
    // A changed password ends every other session; assistants hold their own access, so they are disconnected too
    // unless the person chose to keep them. The password is already changed, so a failure here is reported, not thrown.
    let token: string | undefined;
    let assistantsDisconnected: number | null = 0;
    if (mode === 'change') {
      const { email, provider, role } = (req as any).user as TokenPayload;
      token = createToken({ userId, email, provider, role });
      disconnectUser(userId);
      if (disconnectAssistants !== false) {
        assistantsDisconnected = await revokeAllAgentGrantsForUser(userId, 'password_changed').catch((error) => {
          logError('[account] disconnecting assistants after a password change failed', error);
          return null;
        });
      }
    }
    await auditAccountAction({
      userId,
      action: 'ACCOUNT_PASSWORD_CHANGED',
      afterState: { mode, assistantsDisconnected },
      reason: mode === 'change' ? 'User rotated their password' : 'User set initial password',
    });
    res.json({ message: 'Password updated', ...(token ? { token, assistantsDisconnected } : {}) });
  } catch (err: any) {
    if (err?.code === 'INVALID_PASSWORD') {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }
    if (err?.code === 'PASSWORD_SETUP_NOT_REQUIRED') {
      res.status(400).json({ error: 'Current password is required to change password.' });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

// Signs out every other device, for everyone: people who use only Google or Apple have no password to change.
router.post('/sessions/revoke', accountPasswordRateLimit, async (req, res) => {
  const { userId, email, provider, role } = (req as any).user as TokenPayload;
  try {
    await endUserSessions(userId);
    disconnectUser(userId);
    const token = createToken({ userId, email, provider, role });
    await auditAccountAction({ userId, action: 'ACCOUNT_SESSIONS_REVOKED', reason: 'User signed out all other devices' });
    res.json({ message: 'All other devices were signed out.', token });
  } catch (err) {
    logError('[account] signing out other devices failed', err);
    res.status(500).json({ error: 'Other devices could not be signed out. Please try again.' });
  }
});

router.get('/family', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const relationships = await listFamilyRelationships(userId);
  res.json(relationships);
});

router.get('/fellow-travelers', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const travelers = await listFellowTravelers(userId);
  res.json(travelers);
});

router.post('/fellow-travelers', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const { firstName, lastName, email } = req.body ?? {};
  try {
    await createFellowTraveler(userId, String(firstName ?? ''), String(lastName ?? ''), email == null ? null : String(email));
    const travelers = await listFellowTravelers(userId);
    res.status(201).json(travelers);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.patch('/fellow-travelers/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const { firstName, lastName, email } = req.body ?? {};
  try {
    await updateFellowTraveler(userId, req.params.id, String(firstName ?? ''), String(lastName ?? ''), email == null ? null : String(email));
    const travelers = await listFellowTravelers(userId);
    res.json(travelers);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/fellow-travelers/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    await removeFellowTraveler(userId, req.params.id);
    const travelers = await listFellowTravelers(userId);
    res.json(travelers);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/family', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const { givenName, middleName, familyName, email, relationship } = req.body ?? {};
  try {
    await createFamilyRelationship(userId, { givenName, middleName, familyName, email, relationship });
    const relationships = await listFamilyRelationships(userId);
    res.status(201).json(relationships);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.patch('/family/:id/accept', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    await acceptFamilyRelationship(userId, req.params.id);
    const relationships = await listFamilyRelationships(userId);
    res.json(relationships);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.patch('/family/:id/reject', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    await rejectFamilyRelationship(userId, req.params.id);
    const relationships = await listFamilyRelationships(userId);
    res.json(relationships);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.patch('/family/:id/profile', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const { givenName, middleName, familyName, email, relationship } = req.body ?? {};
  try {
    await updateFamilyProfile(userId, req.params.id, { givenName, middleName, familyName, email, relationship });
    const relationships = await listFamilyRelationships(userId);
    res.json(relationships);
  } catch (err: any) {
    if (err?.code === 'EMAIL_TAKEN') {
      res.status(409).json({ error: 'Email already in use' });
      return;
    }
    res.status(400).json({ error: err.message });
  }
});

router.delete('/family/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    await removeFamilyRelationship(userId, req.params.id);
    const relationships = await listFamilyRelationships(userId);
    res.json(relationships);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/', async (req, res) => {
  const userId = (req as any).user.userId as string;
  try {
    // Audit BEFORE the cascade so we keep a durable record of the request
    // even if the delete aborts. `ON DELETE SET NULL` on the FK means a
    // successful cascade will null out actor/target while preserving the
    // action + reason text.
    await auditAccountAction({
      userId,
      action: 'ACCOUNT_DELETED',
      reason: 'User initiated account deletion',
    });
    // Cancel active Stripe subscriptions before wiping local records.
    await cancelAllSubscriptionsForUser(userId);
    // Durable erasure job (analytics Phase 4): archives consent evidence before
    // the cascade below removes it, unlinks telemetry and the cost ledger, and
    // tombstones the subject so late writers cannot re-link data. A failed step
    // is retried by the retention tick. Failure to persist the job must stop
    // deletion; a failed cleanup step retains its subject for later recovery.
    disconnectUser(userId);
    const erasureJob = await requestErasure(userId, 'account', 'user');
    if (process.env.USE_IN_MEMORY_DB === '1') {
      const p = require('../db').poolClient();
      try {
        await p.query('BEGIN');

        // Reassign groups the user owns when possible; otherwise clean up the group and its trips.
        const ownedGroupsRes = await p.query(`SELECT id FROM groups WHERE owner_id = $1`, [userId]);

        for (const g of ownedGroupsRes.rows) {
          const memberSnapshot = await p.query(`SELECT id, user_id as "userId", guest_name as "guestName" FROM group_members WHERE group_id = $1`, [g.id]);
          const newOwner =
            (memberSnapshot.rows as Array<{ userId: string | null }>).find(
              (m) => m.userId && m.userId !== userId
            )?.userId ?? null;

          if (newOwner) {
            await p.query(`UPDATE groups SET owner_id = $2 WHERE id = $1`, [g.id, newOwner]);
          } else {
            const tripRows = await p.query(`SELECT id FROM trips WHERE group_id = $1`, [g.id]);
            const tripIds = (tripRows.rows as Array<{ id: string }>).map((t) => t.id);
            if (tripIds.length) {
              await p.query(`DELETE FROM flights WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
              await p.query(`DELETE FROM lodgings WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
              await p.query(`DELETE FROM tours WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
              await p.query(`DELETE FROM expenses WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
              await p.query(`DELETE FROM itineraries WHERE trip_id = ANY($1::uuid[])`, [tripIds]);
              await p.query(`DELETE FROM trips WHERE id = ANY($1::uuid[])`, [tripIds]);
            }
            await p.query(`DELETE FROM group_invites WHERE group_id = $1`, [g.id]);
            await p.query(`DELETE FROM group_members WHERE group_id = $1`, [g.id]);
            await p.query(`DELETE FROM groups WHERE id = $1`, [g.id]);
          }
        }

        // Remove memberships and invites for the user.
        const membershipsToUpdate = await p.query(`SELECT id, group_id, user_id, added_by FROM group_members WHERE added_by = $1`, [userId]);
        for (const m of membershipsToUpdate.rows as Array<{ id: string; group_id: string; user_id: string | null; added_by: string | null }> ) {
          const ownerRes = await p.query(`SELECT owner_id FROM groups WHERE id = $1`, [m.group_id]);
          const ownerIdForGroup = ownerRes.rows[0]?.owner_id ?? null;
          const newAddedBy = ownerIdForGroup ?? m.user_id ?? m.added_by ?? userId;
          await p.query(`UPDATE group_members SET added_by = $2 WHERE id = $1`, [m.id, newAddedBy]);
        }
        await p.query(`DELETE FROM group_members WHERE user_id = $1`, [userId]);
        await p.query(`DELETE FROM group_invites WHERE invitee_user_id = $1`, [userId]);

        // Remove user-owned rows.
        await p.query(`DELETE FROM flight_shares WHERE user_id = $1 OR flight_id IN (SELECT id FROM flights WHERE user_id = $1)`, [userId]);
        await p.query(`DELETE FROM flights WHERE user_id = $1`, [userId]);
        await p.query(`DELETE FROM lodgings WHERE user_id = $1`, [userId]);
        await p.query(`DELETE FROM tours WHERE user_id = $1`, [userId]);
        await p.query(`DELETE FROM expenses WHERE user_id = $1`, [userId]);
        await p.query(`DELETE FROM traits WHERE user_id = $1`, [userId]);
        await p.query(`DELETE FROM family_relationships WHERE requester_id = $1 OR relative_id = $1`, [userId]);

        await p.query(`DELETE FROM web_users WHERE id = $1`, [userId]);
        await p.query(`DELETE FROM users WHERE id = $1`, [userId]);

        await p.query('COMMIT');
        if (erasureJob.status === 'completed') res.status(204).send();
        else res.status(202).json({ status: 'cleanup_pending', erasureJobId: erasureJob.id });
        return;
      } catch (err) {
        await p.query('ROLLBACK').catch(() => {});
        throw err;
      }
    }

    await deleteWebUserAndCleanup(userId);
    if (erasureJob.status === 'completed') res.status(204).send();
    else res.status(202).json({ status: 'cleanup_pending', erasureJobId: erasureJob.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.startsWith('Unable to cancel Stripe subscriptions:')) {
      res.status(400).json({ error: message });
      return;
    }
    logError('[account] account deletion failed', err);
    res.status(500).json({ error: 'Failed to delete account.' });
  }
});

router.get('/trips/:tripId/members', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const membership = await ensureUserInTrip(req.params.tripId, userId);
  if (!membership) {
    res.status(403).json({ error: 'Not authorized to view members for this trip' });
    return;
  }
  try {
    const members = await listGroupMembers(membership.groupId, userId);
    res.json(members);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.post('/trips/:tripId/members', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const role = ((req as any).user as TokenPayload).role;
  const membership = await ensureUserInTrip(req.params.tripId, userId);
  if (!membership) {
    res.status(403).json({ error: 'Not authorized to add members to this trip' });
    return;
  }
  const { email, guestName, firstName, lastName } = req.body as {
    email?: string;
    guestName?: string;
    firstName?: string;
    lastName?: string;
  };
  try {
    await assertUnderTravelerLimit(userId, membership.groupId, role);
    const result = await addGroupMember(userId, membership.groupId, { email, guestName, firstName, lastName });
    if (result.inviteId) {
      await attachInviteToTrip(result.inviteId, req.params.tripId);
    }
    if (result.email) {
      const trip = await getTripById(req.params.tripId);
      const tripName = trip?.name ?? 'Trip';
      const inviterEmail = (req as any).user?.email as string | undefined;
      await sendTripInviteEmailBestEffort(result.email, tripName, inviterEmail ?? null).catch(() => undefined);
    }
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof EntitlementError) {
      res.status(402).json({ error: err.message, code: err.code });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

router.delete('/trips/:tripId/members/:memberId', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const membership = await ensureUserInTrip(req.params.tripId, userId);
  if (!membership) {
    res.status(403).json({ error: 'Not authorized to remove members from this trip' });
    return;
  }
  try {
    try {
      await removeGroupMemberWithCleanup(userId, membership.groupId, req.params.memberId);
      res.status(204).send();
      return;
    } catch (err) {
      if ((err as Error).message === 'Member not found') {
        await removeGroupInvite(userId, req.params.memberId);
        res.status(204).send();
        return;
      }
      throw err;
    }
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Groups API (moved from groupRoutes.ts) for managing groups, members, invites, and sharing.
export const groupsRouter = Router();
groupsRouter.use(bodyParser.json());
groupsRouter.use(authenticate);

groupsRouter.get('/invites', async (req, res) => {
  const user = (req as any).user as { userId: string; email: string };
  try {
    const invites = await listGroupInvitesForUser(user.userId, user.email);
    res.json(invites);
  } catch (err) {
    logError('Failed to list group invites', err);
    res.status(503).json({ error: 'Invites temporarily unavailable. Please try again.' });
  }
});

groupsRouter.post('/invites/:id/accept', async (req, res) => {
  const user = (req as any).user as { userId: string; email: string };
  try {
    await acceptGroupInvite(req.params.id, user.userId, user.email);
    recordServerEvent({ userId: user.userId, eventName: 'invite_accepted', properties: { invite_type: 'group' } });
    res.status(204).send();
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

groupsRouter.post('/invites/:id/reject', async (req, res) => {
  const user = (req as any).user as { userId: string; email: string };
  try {
    await rejectGroupInvite(req.params.id, user.userId, user.email);
    res.status(204).send();
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

groupsRouter.get('/search-users', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.json([]);
    return;
  }
  const users = await searchUsersByEmail(q, userId);
  res.json(users);
});

groupsRouter.get('/', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const sort = String(req.query.sort ?? 'created') === 'name' ? 'name' : 'created';
  const groups = await listGroupsForUser(userId, sort as any);
  res.json(groups);
});

groupsRouter.post('/', async (req, res) => {
  const user = (req as any).user as { userId: string; email: string };
  const { name, members } = req.body as { name?: string; members?: Array<{ email?: string; guestName?: string }> };

  if (!name || !name.trim()) {
    res.status(400).json({ error: 'Group name is required' });
    return;
  }

  const normalizedMembers = Array.isArray(members) ? members : [];
  try {
    const { groupId, invites } = await createGroupWithMembers(user.userId, name.trim(), normalizedMembers);

    await Promise.all(
      invites.map(({ email }) => {
        const subject = `${user.email} invited you to a group: ${name}`;
        const body = [
          `Hi,`,
          ``,
          `${user.email} invited you to join the group "${name}".`,
          `Sign in to WanderBunnies to accept this invitation.`,
        ].join('\n');
        return sendShareEmailBestEffort(email, subject, body).catch(() => undefined);
      })
    );

    res.status(201).json({ id: groupId, invites });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

groupsRouter.post('/:id/members', async (req, res) => {
  const user = (req as any).user as TokenPayload & { userId: string; email: string };
  if (!(await ensureUserInGroup(req.params.id, user.userId))) {
    res.status(403).json({ error: 'Not authorized to add members to this group' });
    return;
  }
  const { email, guestName, firstName, lastName } = req.body as { email?: string; guestName?: string; firstName?: string; lastName?: string };
  const given = typeof firstName === 'string' ? firstName.trim() : '';
  const family = typeof lastName === 'string' ? lastName.trim() : '';
  if ((firstName !== undefined || lastName !== undefined) && (!given || !family)) {
    res.status(400).json({ error: 'firstName and lastName cannot be blank' });
    return;
  }
  const normalizedGuestName = guestName?.trim() || (given && family ? `${given} ${family}` : undefined);
  try {
    await assertUnderTravelerLimit(user.userId, req.params.id, user.role);
    const result = await addGroupMember(user.userId, req.params.id, {
      email,
      guestName: normalizedGuestName,
      firstName: given || undefined,
      lastName: family || undefined,
    });
    if (result.email && result.inviteId) {
      const subject = `${user.email} invited you to a group`;
      const body = `${user.email} invited you to join a group. Sign in to WanderBunnies to accept.`;
      await sendShareEmailBestEffort(result.email, subject, body);
    }
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof EntitlementError) {
      res.status(402).json({ error: err.message, code: err.code });
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

groupsRouter.delete('/:groupId/members/:memberId', async (req, res) => {
  const user = (req as any).user as { userId: string };
  if (!(await ensureUserInGroup(req.params.groupId, user.userId))) {
    res.status(403).json({ error: 'Not authorized to remove members from this group' });
    return;
  }
  try {
    await removeGroupMemberWithCleanup(user.userId, req.params.groupId, req.params.memberId);
    res.status(204).send();
  } catch (err) {
    if ((err as Error).message === 'Member not found') {
      await removeGroupInvite(user.userId, req.params.memberId);
      res.status(204).send();
      return;
    }
    res.status(400).json({ error: (err as Error).message });
  }
});

groupsRouter.get('/:id/members', async (req, res) => {
  const user = (req as any).user as { userId: string };
  if (!(await ensureUserInGroup(req.params.id, user.userId))) {
    res.status(403).json({ error: 'Not authorized to view members for this group' });
    return;
  }
  try {
    const members = await listGroupMembers(req.params.id, user.userId);
    res.json(members);
  } catch (err) {
    logError('[groups] failed to list group members', {
      groupId: req.params.id,
      userId: user.userId,
      error: (err as Error).message,
    });
    res.status(400).json({ error: (err as Error).message });
  }
});

groupsRouter.delete('/invites/:id', async (req, res) => {
  const user = (req as any).user as { userId: string };
  try {
    await removeGroupInvite(user.userId, req.params.id);
    res.status(204).send();
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/**
 * Bulk-cancel pending invites the caller owns. Each invite is processed
 * independently so one bad id (already-accepted, not-owned, etc.) does not
 * block the others. Returns `{ cancelled, failed }` so the client can show
 * which ones couldn't be removed without re-reading the full invite list.
 */
groupsRouter.post('/invites/bulk-cancel', async (req, res) => {
  const user = (req as any).user as { userId: string };
  const rawIds = req.body?.inviteIds;
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    res.status(400).json({ error: 'inviteIds must be a non-empty array.' });
    return;
  }
  const inviteIds = rawIds
    .map((id) => (typeof id === 'string' ? id.trim() : ''))
    .filter((id) => id.length > 0);
  if (inviteIds.length === 0) {
    res.status(400).json({ error: 'inviteIds must contain at least one non-empty string.' });
    return;
  }
  const cancelled: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  for (const id of inviteIds) {
    try {
      await removeGroupInvite(user.userId, id);
      cancelled.push(id);
    } catch (err) {
      failed.push({ id, error: (err as Error).message });
    }
  }
  res.json({ cancelled: cancelled.length, failed: failed.length, cancelledIds: cancelled, failedIds: failed });
});

groupsRouter.delete('/:id', async (req, res) => {
  const user = (req as any).user as { userId: string };
  if (!(await ensureUserInGroup(req.params.id, user.userId))) {
    res.status(403).json({ error: 'Not authorized to delete this group' });
    return;
  }
  try {
    await deleteGroup(user.userId, req.params.id);
    res.status(204).send();
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

export default router;
