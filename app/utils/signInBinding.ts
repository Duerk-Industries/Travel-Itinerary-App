import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';

// Ties a Google or Apple sign-in to the app that started it. The app keeps a secret and sends only its hash; the server
// exchanges the returned one-time code for a session only together with that secret. So a finished sign-in link that
// somebody else sends cannot sign a person in to the sender's account.

const KEY = 'signInVerifier';
const MAX_AGE_MS = 15 * 60 * 1000;

// On phones the sign-in returns to the same running app. On the web the page reloads, so the secret is stored.
let held: { verifier: string; startedAt: number } | null = null;

const storage = (): Storage | null => {
  try {
    return Platform.OS === 'web' && typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
};

/** Starts a sign-in and returns the challenge to send along. */
export const startSignInBinding = async (): Promise<string> => {
  const verifier = `${Crypto.randomUUID()}${Crypto.randomUUID()}`;
  held = { verifier, startedAt: Date.now() };
  try {
    storage()?.setItem(KEY, JSON.stringify(held));
  } catch {
    // Storage can be full or blocked; the sign-in then asks the person to try again.
  }
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier);
};

/** The secret of the sign-in this app started, or null when it started none recently. */
export const currentSignInVerifier = (): string | null => {
  let value = held;
  try {
    const stored = storage()?.getItem(KEY);
    if (!value && stored) value = JSON.parse(stored);
  } catch {
    // Unreadable storage counts as no sign-in.
  }
  return value && typeof value.verifier === 'string' && Date.now() - value.startedAt < MAX_AGE_MS ? value.verifier : null;
};

export const clearSignInBinding = (): void => {
  held = null;
  try {
    storage()?.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
};
