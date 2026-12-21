/**
 * Who an email address belongs to. Anyone can type any address, at registration, as an extra address
 * or for a family profile, so only a confirmed address proves ownership.
 *
 * - `confirmed`: the account's owner proved they read mail at this address.
 * - `unconfirmed_account`: an account was created for this address, but nobody has proved they own it. The real owner
 *   may take it over; anything set before that (above all the password) came from someone who proved nothing.
 * - `unconfirmed_extra`: another account lists the address without proof. It must never block or capture the real owner.
 */
export type EmailOwnership = 'confirmed' | 'unconfirmed_account' | 'unconfirmed_extra';

export type EmailOwnerFacts = {
  /** The account's main address is this address. */
  isAccountEmail: boolean;
  /** The address itself is recorded as confirmed for this account. */
  addressConfirmed: boolean;
  /** The account's main address is confirmed; null or undefined on accounts older than the field, which count as confirmed. */
  accountConfirmed: boolean | null | undefined;
  /** A family profile somebody else made, which nobody has ever signed in to. */
  unclaimedFamilyProfile: boolean;
};

export const classifyEmailOwnership = (facts: EmailOwnerFacts): EmailOwnership => {
  if (facts.unclaimedFamilyProfile) return 'unconfirmed_account';
  if (facts.addressConfirmed) return 'confirmed';
  if (!facts.isAccountEmail) return 'unconfirmed_extra';
  return facts.accountConfirmed === false ? 'unconfirmed_account' : 'confirmed';
};

/** A family profile is only a placeholder until its person signs in; from then on nobody else may edit it. */
export const isUnclaimedFamilyProfile = (user: {
  provider?: string | null;
  googleId?: string | null;
  appleId?: string | null;
  firstLoginAt?: unknown;
}): boolean => user.provider === 'family' && !user.googleId && !user.appleId && !user.firstLoginAt;

/** Google marks an address it has not confirmed; such an address must not link or create an account. */
export const isGoogleEmailConfirmed = (profile: any): boolean =>
  ![profile?.emails?.[0]?.verified, profile?._json?.email_verified].some((value) => value === false || value === 'false');

export const emailTakenError = (): Error & { code: string } =>
  Object.assign(new Error('Email already in use'), { code: 'EMAIL_TAKEN' });
