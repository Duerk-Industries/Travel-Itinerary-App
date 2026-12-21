/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import {
  clearSession,
  clearSessionAsync,
  loadAsyncItineraryByTrip,
  loadAsyncItineraryByTripAsync,
  loadLastActiveTripId,
  loadLastActiveTripIdAsync,
  loadSession,
  loadSessionAsync,
  saveAsyncItineraryByTrip,
  saveAsyncItineraryByTripAsync,
  saveSession,
  saveSessionAsync,
} from '../utils/session';

const createLocalStorageMock = () => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
  };
};

const localStorageMock = createLocalStorageMock();

beforeAll(() => {
  Object.defineProperty(global, 'window', {
    value: { localStorage: localStorageMock },
    configurable: true,
  });
});

describe('session persistence', () => {
  beforeEach(() => {
    localStorageMock.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    localStorageMock.clear();
  });

  test('saveSession and loadSession round-trip stored data', () => {
    saveSession('token-1', 'Traveler', 'overview', 'traveler@example.com', 'trip-1', [], 'admin');
    const session = loadSession();
    expect(session).not.toBeNull();
    expect(session?.token).toBe('token-1');
    expect(session?.name).toBe('Traveler');
    expect(session?.email).toBe('traveler@example.com');
    expect(session?.page).toBe('overview');
    expect(session?.tripId).toBe('trip-1');
    expect(session?.role).toBe('admin');
  });

  test('clearSession removes the stored entry', () => {
    saveSession('token-2', 'Traveler', 'overview', 'traveler@example.com', 'trip-2');
    expect(loadSession()).not.toBeNull();
    clearSession();
    expect(loadSession()).toBeNull();
  });

  test('last active trip remains available after logout for the same email', () => {
    saveSession('token-2', 'Traveler', 'overview', 'traveler@example.com', 'trip-2');
    clearSession();
    expect(loadSession()).toBeNull();
    expect(loadLastActiveTripId('traveler@example.com')).toBe('trip-2');
  });

  test('loadSession returns null when the entry has expired', () => {
    const nowSpy = jest.spyOn(Date, 'now');
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    nowSpy.mockReturnValueOnce(0).mockReturnValue(thirtyDaysMs + 1);
    saveSession('token-3', 'Traveler', 'overview', 'traveler@example.com', 'trip-3');
    expect(loadSession()).toBeNull();
  });

  test('async itinerary tracker map survives a page refresh (round-trips per email)', () => {
    saveAsyncItineraryByTrip({ 'trip-1': { jobId: 'job-1', status: 'pending' } }, 'traveler@example.com');
    expect(loadAsyncItineraryByTrip('traveler@example.com')).toEqual({
      'trip-1': { jobId: 'job-1', status: 'pending' },
    });
    // A different user on the same browser must not see it.
    expect(loadAsyncItineraryByTrip('someone-else@example.com')).toEqual({});
  });

  test('saving an empty async itinerary map clears the stored entry for that email', () => {
    saveAsyncItineraryByTrip({ 'trip-1': { jobId: 'job-1', status: 'pending' } }, 'traveler@example.com');
    saveAsyncItineraryByTrip({}, 'traveler@example.com');
    expect(loadAsyncItineraryByTrip('traveler@example.com')).toEqual({});
  });

  describe('native secure session persistence', () => {
    let originalWindow: unknown;

    beforeEach(async () => {
      originalWindow = (global as any).window;
      Object.defineProperty(global, 'window', {
        value: undefined,
        configurable: true,
      });
      await AsyncStorage.clear();
      await SecureStore.deleteItemAsync('stp.session');
    });

    afterEach(async () => {
      await AsyncStorage.clear();
      await SecureStore.deleteItemAsync('stp.session');
      Object.defineProperty(global, 'window', {
        value: originalWindow,
        configurable: true,
      });
    });

    test('saveSessionAsync and loadSessionAsync round-trip data without localStorage', async () => {
      await saveSessionAsync('native-token-1', 'Native Traveler', 'overview', 'native@example.com', 'native-trip-1', ['home'], 'user');

      const session = await loadSessionAsync();

      expect(session).toEqual({
        token: 'native-token-1',
        name: 'Native Traveler',
        email: 'native@example.com',
        role: 'user',
        page: 'overview',
        pageHistory: ['home'],
        tripId: 'native-trip-1',
      });
      expect(await loadLastActiveTripIdAsync('native@example.com')).toBe('native-trip-1');
      expect(await AsyncStorage.getItem('stp.session')).toBeNull();
      expect(await AsyncStorage.getItem('stp.session.token')).toBeNull();
      expect(SecureStore.setItemAsync).toHaveBeenCalledWith('stp.session', expect.stringContaining('native-token-1'), expect.objectContaining({ keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }));
    });

    test('migrates a legacy session before removing plaintext credentials', async () => {
      const stored = JSON.stringify({ token: 'legacy-token', name: 'Legacy', expiresAt: Date.now() + 60_000 });
      await AsyncStorage.setItem('stp.session', stored);
      await AsyncStorage.setItem('stp.session.token', 'legacy-token');
      expect((await loadSessionAsync())?.token).toBe('legacy-token');
      expect(await SecureStore.getItemAsync('stp.session')).toBe(stored);
      expect(await AsyncStorage.getItem('stp.session')).toBeNull();
      expect(await AsyncStorage.getItem('stp.session.token')).toBeNull();
    });

    test('never falls back to plaintext persistence when the keychain write fails', async () => {
      jest.spyOn(SecureStore, 'setItemAsync').mockRejectedValueOnce(new Error('Keychain unavailable'));
      await saveSessionAsync('private-token', 'Traveler');
      expect(await AsyncStorage.getItem('stp.session')).toBeNull();
      expect(await AsyncStorage.getItem('stp.session.token')).toBeNull();
      expect(await loadSessionAsync()).toBeNull();
    });

    test('a queued save finishes before logout deletes the session', async () => {
      const saving = saveSessionAsync('private-token', 'Traveler');
      const clearing = clearSessionAsync();
      await Promise.all([saving, clearing]);
      expect(await loadSessionAsync()).toBeNull();
      expect(await SecureStore.getItemAsync('stp.session')).toBeNull();
    });

    test('does not restore a keychain session left behind by an uninstall', async () => {
      await saveSessionAsync('previous-install-token', 'Traveler');
      await AsyncStorage.clear();
      expect(await loadSessionAsync()).toBeNull();
      expect(await SecureStore.getItemAsync('stp.session')).toBeNull();
    });

    test('logout disables restoration even when keychain deletion fails', async () => {
      await saveSessionAsync('private-token', 'Traveler');
      jest.spyOn(SecureStore, 'deleteItemAsync').mockRejectedValueOnce(new Error('Keychain locked'));
      await clearSessionAsync();
      expect(await loadSessionAsync()).toBeNull();
    });

    test('clearSessionAsync removes the native session but keeps last active trip', async () => {
      await saveSessionAsync('native-token-2', 'Native Traveler', 'overview', 'native@example.com', 'native-trip-2');

      await clearSessionAsync();

      expect(await loadSessionAsync()).toBeNull();
      expect(await loadLastActiveTripIdAsync('native@example.com')).toBe('native-trip-2');
    });

    test('async itinerary tracker map round-trips via native AsyncStorage', async () => {
      await saveAsyncItineraryByTripAsync(
        { 'native-trip-1': { jobId: 'native-job-1', status: 'completed', itineraryId: 'itin-1' } },
        'native@example.com'
      );
      expect(await loadAsyncItineraryByTripAsync('native@example.com')).toEqual({
        'native-trip-1': { jobId: 'native-job-1', status: 'completed', itineraryId: 'itin-1' },
      });
    });

    test('loadSessionAsync removes expired native sessions', async () => {
      const nowSpy = jest.spyOn(Date, 'now');
      const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
      nowSpy.mockReturnValueOnce(0).mockReturnValue(thirtyDaysMs + 1);
      await saveSessionAsync('native-token-3', 'Native Traveler', 'overview', 'native@example.com', 'native-trip-3');

      expect(await loadSessionAsync()).toBeNull();
      expect(AsyncStorage.removeItem).toHaveBeenCalledWith('stp.session');
      expect(AsyncStorage.removeItem).toHaveBeenCalledWith('stp.session.token');
    });
  });
});
