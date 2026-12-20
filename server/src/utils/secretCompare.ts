import { createHash, timingSafeEqual } from 'crypto';

/**
 * Constant-time string comparison for shared secrets and OAuth nonces.
 * Hashes both sides to fixed 32-byte SHA-256 digests before comparing so
 * neither value length nor prefix mismatches leak via timing.
 */
export const secretsEqual = (provided: string | undefined | null, expected: string | undefined | null): boolean => {
  if (!provided || !expected) return false;
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
};
