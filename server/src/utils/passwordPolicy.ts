/** Rules for a newly chosen password. Signing in accepts older, shorter ones, so nobody is locked out. */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;

/** Sign-in trims what is typed, so a password must be trimmed before it is checked and stored. */
export const normalizeNewPassword = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Why a new password cannot be used, or null when it can. */
export const newPasswordProblem = (value: unknown): string | null => {
  const password = normalizeNewPassword(value);
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  return null;
};
