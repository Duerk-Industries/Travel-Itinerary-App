import {
  claimInvitesForUser,
  completePasswordReset,
  consumeEmailVerificationToken,
  createEmailVerification,
  createPasswordReset,
  deleteUserRecord,
  ensureCurrentUserTier,
  ensureDefaultGroupForUser,
  findUserByIdentifier,
  getUserById,
  markEmailVerificationUsed,
  markUserEmailVerified,
  writeAuditLog,
} from '../db';
import { revokeAllAgentGrantsForUser } from '../agents/auth/agentGrantService';
import { logError } from '../logger';
import { sendPasswordChangedEmailBestEffort, sendPasswordResetEmailBestEffort, sendVerificationEmailBestEffort } from '../mailer';
import { disconnectUser } from '../socket';
import { normalizeNewPassword } from '../utils/passwordPolicy';
import { ensureAdminBootstrap, getSeededTierForEmail } from './entitlementService';

type RouteResult = { status: number; body: Record<string, unknown> };

/** Follows a registration confirmation link. Only an account nobody ever confirmed is removed when its link has expired. */
export const confirmAccountEmail = async (token: string): Promise<RouteResult> => {
  const verification = await consumeEmailVerificationToken(token);
  if (!verification) return { status: 400, body: { error: 'Invalid or expired confirmation link.' } };
  const account = await getUserById(verification.userId);
  if (!account) return { status: 400, body: { error: 'Invalid or expired confirmation link.' } };
  // Older accounts have no confirmation recorded and count as confirmed.
  if (account.emailVerified !== false) {
    await markEmailVerificationUsed(verification.id);
    return { status: 200, body: { message: 'Your email is already confirmed. You can sign in.' } };
  }
  if (new Date(verification.expiresAt).getTime() < Date.now()) {
    await markEmailVerificationUsed(verification.id);
    if (account.provider !== 'email') return { status: 410, body: { error: 'Confirmation link expired. Please request a new one.' } };
    await deleteUserRecord(verification.userId);
    return { status: 410, body: { error: 'Confirmation link expired. Account deleted; please register again.' } };
  }
  await markUserEmailVerified(verification.userId);
  await markEmailVerificationUsed(verification.id);
  await ensureDefaultGroupForUser(verification.userId, verification.email);
  await ensureCurrentUserTier(verification.userId, getSeededTierForEmail(verification.email));
  await claimInvitesForUser(verification.email, verification.userId);
  await ensureAdminBootstrap(verification.userId, verification.email);
  return { status: 200, body: { message: 'Email confirmed. You can now sign in.' } };
};

/** Sends a new confirmation link, unless the account is already confirmed. */
export const resendAccountConfirmation = async (userId: string): Promise<void> => {
  const account = await getUserById(userId);
  if (!account || account.emailVerified !== false) return;
  const verification = await createEmailVerification(account.id);
  await sendVerificationEmailBestEffort(account.email, verification.token);
};

/** Emails a reset link to the account's main address. Returns the token so that tests can follow the link. */
export const requestPasswordReset = async (userId: string): Promise<string | null> => {
  const account = await getUserById(userId);
  if (!account?.email || account.email.endsWith('@placeholder.local')) return null;
  const { token } = await createPasswordReset(account.id, account.email);
  await sendPasswordResetEmailBestEffort(account.email, token);
  return token;
};

/** The account a reset request is about, if any. */
export const findPasswordResetAccount = (identifier: string) => findUserByIdentifier(identifier);

/** Sets the new password, ends every session and disconnects AI assistants. False when the link no longer works. */
export const resetPassword = async (token: string, newPassword: string): Promise<boolean> => {
  const reset = await completePasswordReset(token, normalizeNewPassword(newPassword));
  if (!reset) return false;
  // The password is already changed, so what follows is reported in the log and never undoes it.
  disconnectUser(reset.userId);
  const assistantsDisconnected = await revokeAllAgentGrantsForUser(reset.userId, 'password_changed').catch((error) => {
    logError('[account] disconnecting assistants after a password reset failed', error);
    return null;
  });
  await writeAuditLog({
    actorUserId: reset.userId,
    targetUserId: reset.userId,
    action: 'ACCOUNT_PASSWORD_CHANGED' as any,
    afterState: { mode: 'reset', assistantsDisconnected },
    reason: 'User reset a forgotten password by email',
  }).catch((error) => logError('[account] password reset audit failed', error));
  await sendPasswordChangedEmailBestEffort(reset.email);
  return true;
};
