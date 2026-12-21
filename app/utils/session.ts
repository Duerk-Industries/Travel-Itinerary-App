import AsyncStorage from '@react-native-async-storage/async-storage';

const sessionKey = 'stp.session';
const sessionTokenKey = 'stp.session.token';
// Unlike iOS keychain entries, app storage is removed on uninstall. This
// credential-free marker prevents reinstall from restoring an old sign-in.
const nativeSessionMarkerKey = 'stp.session.secure';
const lastTripByEmailKey = 'stp.session.lastTripByEmail';
const asyncItineraryByEmailKey = 'stp.session.asyncItinerary';

// A server-issued JWT and its local session are deliberately aligned. After
// this period the phone must make an online sign-in before cached trip data is
// eligible for offline unlock again.
const sessionDurationMs = 30 * 24 * 60 * 60 * 1000;

const canAccessWebStorage = (): boolean =>
  typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';

// Serialize native reads/writes/logout so a slow save cannot recreate a session
// after logout. SecureStore holds the entire session in a single device-only entry.
let nativeSessionWork: Promise<unknown> = Promise.resolve();
const withNativeSession = <T>(work: () => Promise<T>): Promise<T> => {
  const next = nativeSessionWork.catch(() => undefined).then(work);
  nativeSessionWork = next;
  return next;
};
const removeLegacyNativeSession = async (): Promise<void> => {
  await Promise.all([AsyncStorage.removeItem(sessionKey), AsyncStorage.removeItem(sessionTokenKey)]);
};

const normalizeTripOwnerKey = (email?: string | null): string | null => {
  const normalized = String(email ?? '').trim().toLowerCase();
  return normalized || null;
};

const parseLastTripMap = (raw: string | null): Record<string, string> => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.entries(parsed).reduce<Record<string, string>>((acc, [key, value]) => {
      if (typeof value === 'string' && value.trim()) {
        acc[key] = value;
      }
      return acc;
    }, {});
  } catch {
    return {};
  }
};

const loadLastTripMap = (): Record<string, string> => {
  if (!canAccessWebStorage()) return {};
  return parseLastTripMap(window.localStorage.getItem(lastTripByEmailKey));
};

const saveLastTripMap = (lastTrips: Record<string, string>): void => {
  if (!canAccessWebStorage()) return;
  window.localStorage.setItem(lastTripByEmailKey, JSON.stringify(lastTrips));
};

const loadLastTripMapAsync = async (): Promise<Record<string, string>> => {
  if (canAccessWebStorage()) return loadLastTripMap();
  try {
    return parseLastTripMap(await AsyncStorage.getItem(lastTripByEmailKey));
  } catch {
    return {};
  }
};

const saveLastTripMapAsync = async (lastTrips: Record<string, string>): Promise<void> => {
  if (canAccessWebStorage()) {
    saveLastTripMap(lastTrips);
    return;
  }
  try {
    await AsyncStorage.setItem(lastTripByEmailKey, JSON.stringify(lastTrips));
  } catch {
    // Ignore storage failures; session persistence is best effort.
  }
};

// Pending/failed/completed AI itinerary generation jobs, persisted separately from the
// main session blob (and keyed by email like lastTripByEmail) so a page refresh doesn't
// lose the "generating..." banner, and one user's browser session can't see another's.
const parseAsyncItineraryByEmailMap = (raw: string | null): Record<string, Record<string, unknown>> => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, Record<string, unknown>>;
  } catch {
    return {};
  }
};

const loadAsyncItineraryByEmailMap = (): Record<string, Record<string, unknown>> => {
  if (!canAccessWebStorage()) return {};
  return parseAsyncItineraryByEmailMap(window.localStorage.getItem(asyncItineraryByEmailKey));
};

const saveAsyncItineraryByEmailMap = (value: Record<string, Record<string, unknown>>): void => {
  if (!canAccessWebStorage()) return;
  window.localStorage.setItem(asyncItineraryByEmailKey, JSON.stringify(value));
};

const loadAsyncItineraryByEmailMapAsync = async (): Promise<Record<string, Record<string, unknown>>> => {
  if (canAccessWebStorage()) return loadAsyncItineraryByEmailMap();
  try {
    return parseAsyncItineraryByEmailMap(await AsyncStorage.getItem(asyncItineraryByEmailKey));
  } catch {
    return {};
  }
};

const saveAsyncItineraryByEmailMapAsync = async (value: Record<string, Record<string, unknown>>): Promise<void> => {
  if (canAccessWebStorage()) {
    saveAsyncItineraryByEmailMap(value);
    return;
  }
  try {
    await AsyncStorage.setItem(asyncItineraryByEmailKey, JSON.stringify(value));
  } catch {
    // Ignore storage failures; this is a best-effort UX nicety.
  }
};

export const loadAsyncItineraryByTrip = (email?: string | null): Record<string, unknown> => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return {};
  return loadAsyncItineraryByEmailMap()[ownerKey] ?? {};
};

export const loadAsyncItineraryByTripAsync = async (email?: string | null): Promise<Record<string, unknown>> => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return {};
  const all = await loadAsyncItineraryByEmailMapAsync();
  return all[ownerKey] ?? {};
};

export const saveAsyncItineraryByTrip = (value: Record<string, unknown>, email?: string | null): void => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return;
  const all = loadAsyncItineraryByEmailMap();
  if (value && Object.keys(value).length) {
    all[ownerKey] = value;
  } else {
    delete all[ownerKey];
  }
  saveAsyncItineraryByEmailMap(all);
};

export const saveAsyncItineraryByTripAsync = async (value: Record<string, unknown>, email?: string | null): Promise<void> => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return;
  const all = await loadAsyncItineraryByEmailMapAsync();
  if (value && Object.keys(value).length) {
    all[ownerKey] = value;
  } else {
    delete all[ownerKey];
  }
  await saveAsyncItineraryByEmailMapAsync(all);
};

export type StoredSession = {
  token: string;
  name: string;
  email?: string;
  role?: 'user' | 'admin';
  page?: string;
  pageHistory?: string[];
  tripId?: string | null;
  expiresAt: number;
};

export type LoadedSession = {
  token: string;
  name: string;
  email?: string;
  role?: 'user' | 'admin';
  page?: string;
  pageHistory?: string[];
  tripId?: string | null;
} | null;

const parseStoredSession = (raw: string | null): LoadedSession => {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as StoredSession;
    if (!data?.token || !data?.name || !data?.expiresAt) return null;
    if (Date.now() > data.expiresAt) return null;
    return {
      token: data.token,
      name: data.name,
      email: data.email,
      role: data.role,
      page: data.page,
      pageHistory: Array.isArray(data.pageHistory) ? data.pageHistory : undefined,
      tripId: data.tripId ?? null,
    };
  } catch {
    return null;
  }
};

export const loadSession = (): LoadedSession => {
  if (!canAccessWebStorage()) return null;
  const raw = window.localStorage.getItem(sessionKey);
  const parsed = parseStoredSession(raw);
  if (!parsed && raw) {
    window.localStorage.removeItem(sessionKey);
    window.localStorage.removeItem(sessionTokenKey);
  }
  return parsed;
};

export const loadSessionAsync = async (): Promise<LoadedSession> => {
  if (canAccessWebStorage()) return loadSession();
  return withNativeSession(async () => {
    try {
      const secure = await import('expo-secure-store');
      const options = { keychainAccessible: secure.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
      const saved = await secure.getItemAsync(sessionKey, options);
      const marker = await AsyncStorage.getItem(nativeSessionMarkerKey);
      const raw = marker === '1' ? saved : await AsyncStorage.getItem(sessionKey);
      const parsed = parseStoredSession(raw);
      if (parsed && marker !== '1' && raw !== null) {
        await secure.setItemAsync(sessionKey, raw, options);
        await AsyncStorage.setItem(nativeSessionMarkerKey, '1');
      }
      if (!parsed && saved) await secure.deleteItemAsync(sessionKey, options);
      if (!parsed) await AsyncStorage.removeItem(nativeSessionMarkerKey);
      await removeLegacyNativeSession();
      return parsed;
    } catch {
      // Never fall back to reading an unprotected bearer token when the keychain
      // is unavailable. A locked device can restore its secure entry on unlock.
      return null;
    }
  });
};

const buildSessionPayload = (
  token: string,
  name: string,
  page?: string,
  email?: string | null,
  tripId?: string | null,
  pageHistory?: string[],
  role?: 'user' | 'admin'
): StoredSession => ({
  token,
  name,
  email: email ?? undefined,
  role,
  page,
  pageHistory,
  tripId: tripId ?? undefined,
  expiresAt: Date.now() + sessionDurationMs,
});

export const saveSession = (
  token: string,
  name: string,
  page?: string,
  email?: string | null,
  tripId?: string | null,
  pageHistory?: string[],
  role?: 'user' | 'admin'
): void => {
  if (!canAccessWebStorage()) return;
  const payload = buildSessionPayload(token, name, page, email, tripId, pageHistory, role);
  window.localStorage.setItem(sessionKey, JSON.stringify(payload));
  window.localStorage.setItem(sessionTokenKey, token);
  saveLastActiveTripId(tripId ?? null, email ?? undefined);
};

export const saveSessionAsync = async (
  token: string,
  name: string,
  page?: string,
  email?: string | null,
  tripId?: string | null,
  pageHistory?: string[],
  role?: 'user' | 'admin'
): Promise<void> => {
  if (canAccessWebStorage()) {
    saveSession(token, name, page, email, tripId, pageHistory, role);
    return;
  }
  const payload = buildSessionPayload(token, name, page, email, tripId, pageHistory, role);
  await withNativeSession(async () => {
    try {
      const secure = await import('expo-secure-store');
      await secure.setItemAsync(sessionKey, JSON.stringify(payload), { keychainAccessible: secure.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
      await AsyncStorage.setItem(nativeSessionMarkerKey, '1');
      await removeLegacyNativeSession();
      await saveLastActiveTripIdAsync(tripId ?? null, email ?? undefined);
    } catch {
      // Keep the in-memory sign-in, without persisting credentials in plaintext.
      await AsyncStorage.removeItem(nativeSessionMarkerKey).catch(() => undefined);
      await removeLegacyNativeSession().catch(() => undefined);
    }
  });
};

export const clearSession = (): void => {
  if (!canAccessWebStorage()) return;
  window.localStorage.removeItem(sessionKey);
  window.localStorage.removeItem(sessionTokenKey);
};

export const clearSessionAsync = async (): Promise<void> => {
  if (canAccessWebStorage()) {
    clearSession();
    return;
  }
  await withNativeSession(async () => {
    // Disable restoration before attempting keychain deletion, even if the
    // keychain is temporarily locked or unavailable during logout.
    await AsyncStorage.removeItem(nativeSessionMarkerKey).catch(() => undefined);
    try {
      const secure = await import('expo-secure-store');
      await secure.deleteItemAsync(sessionKey, { keychainAccessible: secure.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    } finally { await removeLegacyNativeSession(); }
  }).catch(() => undefined);
};

export const loadLastActiveTripId = (email?: string | null): string | null => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return null;
  const lastTrips = loadLastTripMap();
  return lastTrips[ownerKey] ?? null;
};

export const loadLastActiveTripIdAsync = async (email?: string | null): Promise<string | null> => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return null;
  const lastTrips = await loadLastTripMapAsync();
  return lastTrips[ownerKey] ?? null;
};

export const saveLastActiveTripId = (tripId?: string | null, email?: string | null): void => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return;
  const lastTrips = loadLastTripMap();
  if (tripId && tripId.trim()) {
    lastTrips[ownerKey] = tripId;
  } else {
    delete lastTrips[ownerKey];
  }
  saveLastTripMap(lastTrips);
};

export const saveLastActiveTripIdAsync = async (tripId?: string | null, email?: string | null): Promise<void> => {
  const ownerKey = normalizeTripOwnerKey(email);
  if (!ownerKey) return;
  const lastTrips = await loadLastTripMapAsync();
  if (tripId && tripId.trim()) {
    lastTrips[ownerKey] = tripId;
  } else {
    delete lastTrips[ownerKey];
  }
  await saveLastTripMapAsync(lastTrips);
};
