import { Router } from 'express';
import bodyParser from 'body-parser';
import { createToken } from '../auth';
import {
  claimInvitesForUser,
  createEmailVerification,
  createWebUser,
  deleteUserRecord,
  ensureDefaultGroupForUser,
  findUserByIdentifier,
  getPendingEmailVerification,
  getUserRole,
  markEmailVerificationUsed,
  markUserEmailVerified,
  recordWebUserLogin,
  verifyWebUserCredentials,
  consumeEmailVerificationToken,
} from '../db';
import { sendVerificationEmailBestEffort } from '../mailer';
import { getAuthFlag } from '../config/authFlags';
import { ensureAdminBootstrap, getSeededTierForEmail } from '../services/entitlementService';
import { ensureCurrentUserTier } from '../db';
import { authLoginRateLimit, authRegistrationRateLimit, authConfirmationRateLimit, reserveConfirmationCooldown, HttpRateLimitExceededError } from '../services/httpRateLimitService';
import { validateRegistrationAge } from '../services/registrationAgeGate';

// Auth routes for device-based auth tokens (non-web).
const router = Router();
router.use(bodyParser.json());

const isInvalid = (value?: unknown, min = 2): boolean => {
  return typeof value !== 'string' || value.trim().length < min;
};

router.post('/register', authRegistrationRateLimit, async (req, res) => {
  const { firstName, lastName, email, password, passwordConfirm, dateOfBirth } = req.body ?? {};
  const confirmValue = typeof passwordConfirm === 'string' ? passwordConfirm : password;

  if (isInvalid(firstName) || isInvalid(lastName) || isInvalid(email, 5) || isInvalid(password, 6)) {
    res.status(400).json({ error: 'firstName, lastName, email (min 5 chars), and password (min 6 chars) are required' });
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
    if (user && !user.emailVerified) {
      const verification = await createEmailVerification(user.id);
      await sendVerificationEmailBestEffort(user.email, verification.token);
    }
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

// POST /email and POST /oauth were removed (October 2026): they issued a signed 30-day
// session token for any email address without a password, OAuth proof or verification,
// including admin tokens for the bootstrap admin emails. Google and Apple sign-in go
// through the verified OAuth callbacks in app.ts; email accounts use /register + /login.
// server/__tests__/admin-bootstrap.test.ts asserts both paths stay gone.

router.post('/login', authLoginRateLimit, async (req, res) => {
  const { identifier, email, password } = req.body ?? {};
  const loginIdentifier = String(identifier ?? email ?? '').trim().toLowerCase();
  if (!loginIdentifier || !password) {
    res.status(400).json({ error: 'identifier and password are required' });
    return;
  }
  if (!getAuthFlag('usernameLoginEnabled') && !loginIdentifier.includes('@')) {
    res.status(401).json({ error: 'Invalid email/username or password' });
    return;
  }
  try {
    const user = await verifyWebUserCredentials(loginIdentifier, password.trim());
    if (!user) {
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
    res.json({ message: 'Login successful', token, user, firstLogin });
  } catch {
    res.status(500).json({ error: 'Failed to login' });
  }
});

router.get('/confirm', async (req, res) => {
  const token = String(req.query.token ?? '').trim();
  if (!token) {
    res.status(400).json({ error: 'token is required' });
    return;
  }
  try {
    const verification = await consumeEmailVerificationToken(token);
    if (!verification) {
      res.status(400).json({ error: 'Invalid or expired confirmation link.' });
      return;
    }
    const expiresAt = new Date(verification.expiresAt).getTime();
    if (expiresAt < Date.now()) {
      await markEmailVerificationUsed(verification.id);
      await deleteUserRecord(verification.userId);
      res.status(410).json({ error: 'Confirmation link expired. Account deleted; please register again.' });
      return;
    }
    await markUserEmailVerified(verification.userId);
    await markEmailVerificationUsed(verification.id);
    await ensureDefaultGroupForUser(verification.userId, verification.email);
    await ensureCurrentUserTier(verification.userId, getSeededTierForEmail(verification.email));
    await claimInvitesForUser(verification.email, verification.userId);
    await ensureAdminBootstrap(verification.userId, verification.email);
    res.json({ message: 'Email confirmed. You can now log in.' });
  } catch {
    res.status(500).json({ error: 'Failed to confirm email' });
  }
});

export default router;
