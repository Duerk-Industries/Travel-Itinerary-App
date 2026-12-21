import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'crypto';
import { DEFAULT_AUTH_SECRET, isUnsafeAuthSecret } from '../authConfig';
import { getEnvValue, isLocalEnv } from '../env';

// Push tokens are opaque bearer values (whoever holds an Expo push token can send that device a
// notification), so they're encrypted at rest using AES-256-GCM. Prefer the dedicated
// PUSH_TOKEN_ENCRYPTION_SECRET; when unset, derive a domain-separated key via HMAC from
// AUTH_SECRET so it never shares the raw JWT signing secret key material.

const resolveFallbackSecret = (): string => {
  const configured = getEnvValue('AUTH_SECRET');
  if (!isLocalEnv() && getEnvValue('NODE_ENV') !== 'test' && isUnsafeAuthSecret(configured)) {
    throw new Error('PUSH_TOKEN_ENCRYPTION_SECRET (or a non-default AUTH_SECRET) is required outside local development.');
  }
  return configured || DEFAULT_AUTH_SECRET;
};

const encryptionKey = (): Buffer => {
  const dedicated = getEnvValue('PUSH_TOKEN_ENCRYPTION_SECRET');
  if (dedicated) {
    return createHash('sha256').update(dedicated).digest();
  }
  return createHmac('sha256', resolveFallbackSecret()).update('push-token:v1').digest();
};

const legacyFallbackKey = (): Buffer | null => {
  if (getEnvValue('PUSH_TOKEN_ENCRYPTION_SECRET')) return null;
  return createHash('sha256').update(resolveFallbackSecret()).digest();
};

const decryptWithKey = (buffer: Buffer, key: Buffer): string => {
  const iv = buffer.subarray(0, 12);
  const authTag = buffer.subarray(12, 28);
  const encrypted = buffer.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
};

export const encryptPushToken = (value: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64');
};

export const decryptPushToken = (value: string): string => {
  const buffer = Buffer.from(value, 'base64');
  try {
    return decryptWithKey(buffer, encryptionKey());
  } catch (err) {
    const legacy = legacyFallbackKey();
    if (!legacy) throw err;
    return decryptWithKey(buffer, legacy);
  }
};

// Deterministic (unkeyed) hash used only for the notification_devices UNIQUE(user_id,
// push_token_hash) lookup/upsert key — the ciphertext above is randomized per encryption (fresh
// IV each time) so it can't serve that role itself.
export const hashPushToken = (value: string): string => createHash('sha256').update(value).digest('hex');
