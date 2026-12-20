import { getEnvValue } from '../../env';
import type { VirusScannerAdapter, VirusScanResult } from './types';

/** A development stub cannot attest that production file bytes are clean. */
export const stubAdapter: VirusScannerAdapter = {
  name: 'stub',
  async scanBatch(): Promise<VirusScanResult> {
    const production = getEnvValue('NODE_ENV') === 'production' ||
      getEnvValue('APP_ENV')?.toLowerCase() === 'production' || Boolean(getEnvValue('K_SERVICE'));
    return production
      ? { status: 'FAILED', scannedAt: null, provider: 'stub_blocked_in_production' }
      : { status: 'SKIPPED', scannedAt: null, provider: 'stub' };
  },
};
