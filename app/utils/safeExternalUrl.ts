import { Linking, Platform } from 'react-native';

/**
 * Validates that a URL uses an explicit http:// or https:// scheme.
 * Rejects javascript:, data:, file:, vbscript:, protocol-relative //, and malformed URLs.
 */
export const isSafeHttpUrl = (value: string | null | undefined): boolean => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

/**
 * Validates a same-origin relative path (must start with a single `/` and not `//` or `/\`).
 */
export const isSafeRelativeAppPath = (value: string | null | undefined): boolean => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\');
};

/**
 * Resolves a validated relative app path against `backendUrl`, returning null if unsafe.
 */
export const resolveSafeBackendPathUrl = (
  backendUrl: string | null | undefined,
  relativePath: string | null | undefined
): string | null => {
  if (!isSafeHttpUrl(backendUrl) || !isSafeRelativeAppPath(relativePath)) return null;
  const base = backendUrl!.trim().replace(/\/+$/, '');
  const candidate = `${base}${relativePath!.trim()}`;
  return isSafeHttpUrl(candidate) ? candidate : null;
};

/**
 * Safely opens an external http(s) URL.
 * - Rejects any non-http(s) scheme (e.g. javascript:, data:).
 * - On web, opens with `noopener,noreferrer` to prevent tabnabbing and Referer leakage.
 */
export const openSafeExternalUrl = async (value: string | null | undefined): Promise<boolean> => {
  if (!isSafeHttpUrl(value)) return false;
  const normalized = value!.trim();
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(normalized, '_blank', 'noopener,noreferrer');
    return true;
  }
  await Linking.openURL(normalized);
  return true;
};
