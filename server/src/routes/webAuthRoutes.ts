import { Router } from 'express';
import bodyParser from 'body-parser';
import {
  claimInvitesForUser,
  consumeUserEmailVerificationToken,
  createEmailVerification,
  createWebUser,
  deleteUserRecord,
  ensureDefaultGroupForUser,
  findUserByIdentifier,
  getFeatureFlag,
  getPendingEmailVerification,
  getUserRole,
  ensureCurrentUserTier,
  markAccountEmailVerified,
  markUserEmailVerificationUsed,
  recordWebUserLogin,
  verifyWebUserCredentials,
} from '../db';
import { createToken } from '../auth';
import { logError, logInfo } from '../logger';
import { sendVerificationEmailBestEffort } from '../mailer';
import { getAuthFlag } from '../config/authFlags';
import { ensureAdminBootstrap, getCachedFeatureFlag, getSeededTierForEmail, isFeatureEnabled } from '../services/entitlementService';
import { isPremiumEnabled } from '../services/premiumOptionsService';
import { authLoginRateLimit, authRegistrationRateLimit, authConfirmationRateLimit, passwordResetRateLimit, reserveConfirmationCooldown, reservePasswordResetCooldown, HttpRateLimitExceededError } from '../services/httpRateLimitService';
import { validateRegistrationAge } from '../services/registrationAgeGate';
import { newPasswordProblem } from '../utils/passwordPolicy';
import { confirmAccountEmail, resendAccountConfirmation, findPasswordResetAccount, requestPasswordReset, resetPassword } from '../services/accountEmailService';

// Web auth routes for email/password login/registration.
const router = Router();
router.use(bodyParser.json());

const isInvalid = (value?: unknown, min = 2): boolean => {
  return typeof value !== 'string' || value.trim().length < min;
};

router.get('/register', (req, res) => {
  // This route is sometimes hit by browsers on startup; it's not a real action.
  res.status(200).send('GET /register is not an action.');
});

router.post('/register', authRegistrationRateLimit, async (req, res) => {
  const { firstName, lastName, email, password, passwordConfirm, dateOfBirth } = req.body ?? {};
  const confirmValue = typeof passwordConfirm === 'string' ? passwordConfirm : password;

  if (isInvalid(firstName) || isInvalid(lastName) || isInvalid(email, 5) || isInvalid(password, 1)) {
    res.status(400).json({ error: 'firstName, lastName, email (min 5 chars), and password are required' });
    return;
  }

  const passwordError = newPasswordProblem(password);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }

  if (password !== confirmValue) {
    res.status(400).json({ error: 'Passwords do not match' });
    return;
  }

  const age = validateRegistrationAge(dateOfBirth);
  if ('error' in age) {
    res.status(400).json({ error: age.error, code: 'AGE_GATE_REQUIRED' });
    return;
  }

  try {
    const user = await createWebUser(firstName.trim(), lastName.trim(), email.trim().toLowerCase(), password.trim(), undefined, age.dateOfBirth);
    await ensureCurrentUserTier(user.id, getSeededTierForEmail(user.email));
    if (user.emailVerified) {
      await ensureDefaultGroupForUser(user.id, user.email);
      await claimInvitesForUser(user.email, user.id);
      const { firstLogin } = await recordWebUserLogin(user.id);
      await ensureAdminBootstrap(user.id, user.email);
      const role = await getUserRole(user.id);
      const token = createToken({ userId: user.id, email: user.email, provider: 'email', role });
      res.status(201).json({ message: 'Account created', token, user, firstLogin });
      return;
    }
    const verification = await createEmailVerification(user.id);
    await sendVerificationEmailBestEffort(user.email, verification.token);
    res.status(201).json({
      message: 'Verification required. Check your email to confirm your account.',
      verificationRequired: true,
      verificationToken: process.env.NODE_ENV !== 'production' ? verification.token : undefined,
    });
  } catch (err: any) {
    if (err?.code === 'USER_EXISTS') {
      res.status(409).json({ error: 'User already exists' });
      return;
    }
    const message = (err as Error)?.message ?? '';
    const unavailable =
      (err as any)?.code === 'UNAVAILABLE' ||
      (err as any)?.code === 14 ||
      /UNAVAILABLE/i.test(message) ||
      /ECONNREFUSED/i.test(message);
    if (unavailable) {
      logError('Registration datastore unavailable', err);
      res.status(503).json({ error: 'Registration temporarily unavailable. Please try again.' });
      return;
    }
    logError('Failed to create user', err);
    if (process.env.NODE_ENV === 'test') {
      res.status(500).json({ error: 'Failed to create user', details: (err as Error)?.message });
      return;
    }
    res.status(500).json({ error: 'Failed to create user' });
  }
});

router.post('/resend-confirmation', authConfirmationRateLimit, async (req, res) => {
  const identifier = String(req.body?.identifier ?? req.body?.email ?? '').trim().toLowerCase();
  if (!identifier) {
    res.status(400).json({ error: 'identifier is required' });
    return;
  }
  try {
    const user = await findUserByIdentifier(identifier);
    await reserveConfirmationCooldown(user ? `account:${user.id}` : `identifier:${identifier}`);
    if (user) await resendAccountConfirmation(user.id);
    res.json({ message: 'If an account exists for this email, a confirmation link has been sent.' });
  } catch (err) {
    if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Failed to resend confirmation email.' });
  }
});

router.post('/login', authLoginRateLimit, async (req, res) => {
  const { identifier, email, password } = req.body ?? {};
  const loginIdentifier = String(identifier ?? email ?? '').trim().toLowerCase();
  const usernameEnabled = getAuthFlag('usernameLoginEnabled');

  // TEMPORARY: auth logging (remove later)
  logInfo('[web-auth] login attempt');
  if (isInvalid(loginIdentifier, 2) || isInvalid(password, 6)) {
    // TEMPORARY: auth logging (remove later)
    logInfo('[web-auth] login rejected: invalid payload');
    res.status(400).json({ error: 'identifier and password (min 6 chars) are required' });
    return;
  }
  if (!usernameEnabled && !loginIdentifier.includes('@')) {
    res.status(401).json({ error: 'Invalid email/username or password' });
    return;
  }

  try {
    const user = await verifyWebUserCredentials(loginIdentifier, password.trim());
    if (!user) {
      // TEMPORARY: auth logging (remove later)
      logInfo('[web-auth] login failed: invalid credentials');
      res.status(401).json({ error: 'Invalid email/username or password' });
      return;
    }
    if (!user.emailVerified) {
      const pending = await getPendingEmailVerification(user.id);
      if (pending && new Date(pending.expiresAt).getTime() < Date.now()) {
        await deleteUserRecord(user.id);
        res.status(410).json({ error: 'Confirmation link expired. Account deleted; please register again.' });
        return;
      }
      res.status(403).json({ error: 'Please confirm your email address before logging in.' });
      return;
    }
    await ensureDefaultGroupForUser(user.id, user.email);
    await ensureCurrentUserTier(user.id, getSeededTierForEmail(user.email));
    await claimInvitesForUser(user.email, user.id);
    const { firstLogin } = await recordWebUserLogin(user.id);
    await ensureAdminBootstrap(user.id, user.email);
    const role = await getUserRole(user.id);
    const token = createToken({ userId: user.id, email: user.email, provider: 'email', role });
    // TEMPORARY: auth logging (remove later)
    logInfo('[web-auth] login success');
    res.json({ message: 'Login successful', token, user, firstLogin });
  } catch (err) {
    const message = (err as Error)?.message ?? '';
    const unavailable =
      (err as any)?.code === 'UNAVAILABLE' ||
      (err as any)?.code === 14 ||
      /UNAVAILABLE/i.test(message) ||
      /ECONNREFUSED/i.test(message);
    if (unavailable) {
      logError('Login datastore unavailable', err);
      res.status(503).json({ error: 'Login temporarily unavailable. Please try again.' });
      return;
    }
    // TEMPORARY: auth logging (remove later)
    logError('Login failed with unexpected error', err);
    logError('Failed to login', err);
    res.status(500).json({ error: 'Failed to login' });
  }
});

// The answer never says whether an account exists.
router.post('/password-reset/request', passwordResetRateLimit, async (req, res) => {
  const identifier = String(req.body?.identifier ?? '').trim().toLowerCase();
  if (!identifier) {
    res.status(400).json({ error: 'Enter your email or username.' });
    return;
  }
  try {
    const user = await findPasswordResetAccount(identifier);
    await reservePasswordResetCooldown(user ? `account:${user.id}` : `identifier:${identifier}`);
    const token = user ? await requestPasswordReset(user.id) : null;
    res.json({
      message: 'If an account exists, we sent a link to its email address. The link works for one hour.',
      resetToken: process.env.NODE_ENV === 'test' ? token ?? undefined : undefined,
    });
  } catch (err) {
    if (err instanceof HttpRateLimitExceededError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(429).json({ error: err.message });
      return;
    }
    logError('Failed to send a password reset link', err);
    res.status(500).json({ error: 'The link could not be sent. Please try again.' });
  }
});

router.post('/password-reset/confirm', passwordResetRateLimit, async (req, res) => {
  const { token, newPassword, newPasswordConfirm } = req.body ?? {};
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
    if (typeof token !== 'string' || !(await resetPassword(token.trim(), newPassword))) {
      res.status(400).json({ error: 'This link has expired or was already used. Ask for a new one.', code: 'RESET_LINK_INVALID' });
      return;
    }
    res.json({ message: 'Your password was changed and other devices were signed out. You can now sign in.' });
  } catch (err) {
    logError('Failed to reset a password', err);
    res.status(500).json({ error: 'Your password could not be changed. Please try again.' });
  }
});

router.get('/confirm', async (req, res) => {
  const token = String(req.query.token ?? '').trim();
  if (!token) {
    res.status(400).json({ error: 'token is required' });
    return;
  }
  try {
    const { status, body } = await confirmAccountEmail(token);
    res.status(status).json(body);
  } catch (err) {
    logError('Failed to confirm email', err);
    res.status(500).json({ error: 'Failed to confirm email' });
  }
});

router.get('/confirm-email', async (req, res) => {
  const token = String(req.query.token ?? '').trim();
  if (!token) {
    res.status(400).json({ error: 'token is required' });
    return;
  }
  if (!getAuthFlag('multiEmailEnabled')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  try {
    const verification = await consumeUserEmailVerificationToken(token);
    if (!verification) {
      res.status(400).json({ error: 'Invalid or expired confirmation link.' });
      return;
    }
    const expiresAt = new Date(verification.expiresAt).getTime();
    if (expiresAt < Date.now()) {
      await markUserEmailVerificationUsed(verification.id);
      res.status(410).json({ error: 'Confirmation link expired.' });
      return;
    }
    await markAccountEmailVerified(verification.userId, verification.email);
    await markUserEmailVerificationUsed(verification.id);
    res.json({ message: 'Email confirmed.' });
  } catch (err) {
    logError('Failed to confirm secondary email', err);
    res.status(500).json({ error: 'Failed to confirm email' });
  }
});

router.get('/features', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const [
    gridEditing,
    gridClipboard,
    standardizedDialogs,
    tapToEditTables,
    coverPhotoFallbackV2,
    quickStartTripWizard,
    // Unlike the six flags above (checked via raw getFeatureFlag — no DB row reads as "off" at
    // this endpoint specifically), these two go through isFeatureEnabled so a missing row
    // resolves the same way it does at the real write-endpoint gate (itineraryDataRoutes.ts):
    // fail-open. itinerary_item_kinds in particular has no feature-flags.yaml seed, so getting
    // this wrong would hide reaction/checklist UI in an environment where the actual API would
    // have accepted the request.
    itineraryReactions,
    itineraryItemKinds,
    itineraryDocumentImport,
    plaidMaster,
    plaidLink,
    activityLodgingImport,
    activityLodgingExport,
    csvExport,
    groundTransferImport,
    groundTransferExport,
    carRentalImport,
    carRentalExport,
    dayPlanImport,
    dayPlanExport,
    activityRecap,
    aiItineraryGeneration,
    premiumEnabled,
    itineraryDrafts,
  ] = await Promise.all([
    getCachedFeatureFlag('feature_grid_editing'),
    getCachedFeatureFlag('feature_grid_editing_clipboard'),
    getCachedFeatureFlag('feature_standardized_item_dialogs'),
    getCachedFeatureFlag('feature_tap_to_edit_tables'),
    getCachedFeatureFlag('feature_cover_photo_fallback_v2'),
    getCachedFeatureFlag('feature_quick_start_trip_wizard'),
    isFeatureEnabled('itinerary_reactions'),
    isFeatureEnabled('itinerary_item_kinds'),
    isFeatureEnabled('itinerary_document_import'),
    isFeatureEnabled('expense_import_plaid'),
    isFeatureEnabled('expense_import_plaid_link'),
    isFeatureEnabled('activity_lodging_csv_import'),
    isFeatureEnabled('activity_lodging_csv_export'),
    isFeatureEnabled('csv_export'),
    isFeatureEnabled('ground_transfer_csv_import'),
    isFeatureEnabled('ground_transfer_csv_export'),
    isFeatureEnabled('car_rental_csv_import'),
    isFeatureEnabled('car_rental_csv_export'),
    isFeatureEnabled('day_plan_csv_import'),
    isFeatureEnabled('day_plan_csv_export'),
    isFeatureEnabled('activity_recap'),
    // Read live: switching AI generation off must take effect at once (the other flags may lag a minute).
    getFeatureFlag('ai_itinerary_generation').then((flag) => flag?.enabled ?? true),
    isPremiumEnabled(),
    // Fail-closed flag (FAIL_CLOSED_FLAGS): a missing row hides the draft review UI.
    isFeatureEnabled('itinerary_drafts'),
  ]);
  res.json({
    usernameLoginEnabled: getAuthFlag('usernameLoginEnabled'),
    multiEmailEnabled: getAuthFlag('multiEmailEnabled'),
    appleOAuthEnabled: getAuthFlag('appleOAuthEnabled'),
    uiProviderButtonsEnabled: getAuthFlag('uiProviderButtonsEnabled'),
    featureGridEditing: gridEditing?.enabled === true,
    featureGridEditingClipboard: gridClipboard?.enabled === true,
    featureStandardizedItemDialogs: standardizedDialogs?.enabled === true,
    featureTapToEditTables: tapToEditTables?.enabled === true,
    featureCoverPhotoFallbackV2: coverPhotoFallbackV2?.enabled === true,
    featureQuickStartTripWizard: quickStartTripWizard?.enabled === true,
    featureItineraryReactions: itineraryReactions === true,
    featureItineraryItemKinds: itineraryItemKinds === true,
    featureItineraryDocumentImport: itineraryDocumentImport === true,
    featureExpenseImportPlaid: plaidMaster === true && plaidLink === true,
    featureActivityLodgingCsvImport: activityLodgingImport === true,
    featureActivityLodgingCsvExport: activityLodgingExport === true && csvExport === true,
    // Each extra entity needs its own flag on top of the activity/lodging import (or master export) flag.
    featureGroundTransferCsvImport: activityLodgingImport === true && groundTransferImport === true,
    featureGroundTransferCsvExport: groundTransferExport === true && csvExport === true,
    featureCarRentalCsvImport: activityLodgingImport === true && carRentalImport === true,
    featureCarRentalCsvExport: carRentalExport === true && csvExport === true,
    featureDayPlanCsvImport: activityLodgingImport === true && dayPlanImport === true,
    featureDayPlanCsvExport: dayPlanExport === true && csvExport === true,
    featureActivityRecap: activityRecap === true,
    featureAiItineraryGeneration: aiItineraryGeneration === true,
    // Master Premium switch: popup, trials, upgrade prompts and every Premium-only parsing option.
    featurePremium: premiumEnabled === true,
    featureItineraryDrafts: itineraryDrafts === true,
  });
});

export default router;
