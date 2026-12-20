import { createHash } from 'crypto';

export { randomUUID } from 'crypto';
export const CryptoDigestAlgorithm = { SHA256: 'SHA-256' } as const;
export const digestStringAsync = async (_algorithm: string, value: string): Promise<string> =>
  createHash('sha256').update(value).digest('hex');
