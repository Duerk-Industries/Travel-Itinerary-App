/** Rules for a newly chosen password; mirrors server/src/utils/passwordPolicy.ts. Signing in accepts older, shorter ones. */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;

/** Why a new password cannot be used, or null when it can. */
export const newPasswordProblem = (value: string): string | null => {
  const { length } = value.trim();
  if (length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  return null;
};
