import { getEnvValue } from '../../env';
import { stubAdapter } from './stubAdapter';
import { clamavHttpAdapter } from './clamavHttpAdapter';
import type { VirusScannerAdapter } from './types';

/**
 * Resolve the configured scanner. The default/legacy stub is development-only
 * and rejects production ingestion. Unknown values fail closed; production
 * uploads require a real per-file scanner.
 */
export const getVirusScanner = (): VirusScannerAdapter => {
  const raw = (getEnvValue('INGESTION_VIRUS_SCAN_PROVIDER') || '').trim().toLowerCase();
  switch (raw) {
    case 'clamav_http':
      return clamavHttpAdapter;
    case '':
    case 'stub':
    case 'cloud_native':
    case 'clamav': // Legacy labels do not attest to a real per-file scan.
      return stubAdapter;
    default:
      throw new Error('Unknown ingestion virus scanner provider');
  }
};

export { stubAdapter, clamavHttpAdapter };
export type { VirusScannerAdapter };
