import { isCurrentHttpView } from './httpViews';
import { registerScreenSession, updateScreenSessionToken } from './screenSession';
import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { addNetworkStateListener } from 'expo-network';
import { AppState } from 'react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { ScreenCache } from './screenCache';

/** `refresh` returns false when an open form has paused reads, so nothing was refreshed. */
type Scope = { cache: ScreenCache; ready: boolean; stale: boolean; refresh: () => boolean };
const ScreenCacheContext = createContext<Scope | null>(null);
export const useScreenCache = () => useContext(ScreenCacheContext);
export const FOREGROUND_REFRESH_MS = 60_000;

const AuthenticatedCache: React.FC<React.PropsWithChildren<{ cache: ScreenCache; token: string }>> = ({ cache, token, children }) => {
  const [ready, setReady] = useState(false);
  const [stale, setStale] = useState(false);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const refresh = useMemo(() => (): boolean => {
    if (cache.readsPaused) return false;
    void cache.client.refetchQueries({ predicate: query => {
      if (query.isActive()) return query.isStale();
      const staleTime = typeof query.meta?.httpStaleTime === 'number' ? query.meta.httpStaleTime : 0;
      return isCurrentHttpView(cache, query) && (query.state.status === 'error' || query.isStaleByTime(staleTime));
    } });
    return true;
  }, [cache]);
  // Register before descendant passive effects start their screen reads.
  useLayoutEffect(() => {
    cache.start();
    const unregister = registerScreenSession(cache, tokenRef.current);
    return () => { unregister(); cache.stop(); };
  }, [cache]);
  // The server re-issues the token on profile/email changes; keep the cache and the screens under it.
  useLayoutEffect(() => { updateScreenSessionToken(cache, token); }, [cache, token]);
  useEffect(() => {
    let active = true;
    void cache.restore().then(() => {
      if (active) {
        // Queries mounted while disk hydration was disabled must still revalidate.
        void cache.client.invalidateQueries({ refetchType: 'none' });
        setReady(true);
      }
    });
    const unsubscribe = cache.client.getQueryCache().subscribe(() => {
      setStale(cache.client.getQueryCache().getAll().some(query => isCurrentHttpView(cache, query) && query.state.status === 'error' && query.state.data != null));
    });
    const hidden = () => AppState.currentState === 'background' || (typeof document !== 'undefined' && document.hidden === true);
    const timer = setInterval(() => { if (!hidden()) refresh(); }, FOREGROUND_REFRESH_MS);
    let wasConnected: boolean | undefined;
    const network = addNetworkStateListener(state => {
      const connected = state.isConnected === true && state.isInternetReachable !== false;
      if (connected && wasConnected === false) refresh();
      wasConnected = connected;
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
      // The OS may end a backgrounded app without warning: save batched reads now.
      else cache.flushPersist();
    });
    const onVisibility = () => { if (hidden()) cache.flushPersist(); };
    const onFocus = () => { refresh(); };
    const flush = () => cache.flushPersist();
    const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
    if (hasWindow) {
      window.addEventListener('focus', onFocus);
      window.addEventListener('online', onFocus);
      window.addEventListener('pagehide', flush);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false; subscription.remove(); network.remove(); unsubscribe(); clearInterval(timer);
      if (hasWindow) {
        window.removeEventListener('focus', onFocus); window.removeEventListener('online', onFocus);
        window.removeEventListener('pagehide', flush);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [cache, refresh]);
  const value = useMemo(() => ({ cache, ready, stale, refresh }), [cache, ready, stale, refresh]);
  return <QueryClientProvider client={cache.client}><ScreenCacheContext.Provider value={value}>{children}</ScreenCacheContext.Provider></QueryClientProvider>;
};

export const ScreenCacheProvider: React.FC<React.PropsWithChildren<{ userId: string | null; environment: string; token: string | null }>> = ({ userId, environment, token, children }) => {
  // Keyed by account and server only: a re-issued token for the same account keeps this cache.
  const signedIn = Boolean(token);
  const cache = useMemo(() => userId && signedIn ? new ScreenCache({ userId, environment }) : null, [userId, environment, signedIn]);
  return cache && token ? <AuthenticatedCache key={cache.sessionId} cache={cache} token={token}>{children}</AuthenticatedCache> : <ScreenCacheContext.Provider value={null}>{children}</ScreenCacheContext.Provider>;
};
