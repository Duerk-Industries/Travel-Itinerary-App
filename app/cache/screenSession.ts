import type { ScreenCache } from './screenCache';

// Session credentials are held only in memory, outside query keys and persisted data.
// A cache keeps every token issued during its session: the server re-issues the token on
// profile/email changes, and callbacks created before that still carry the older one.
type Session = { current: string; known: Set<string> };
const sessions = new Map<ScreenCache, Session>();
export const normalizeEnvironment = (environment: string) => environment.replace(/\/$/, '');

export const registerScreenSession = (cache: ScreenCache, token: string) => {
  sessions.set(cache, { current: token, known: new Set([token]) });
  return () => { sessions.delete(cache); };
};
/** Adopt a re-issued token without replacing the cache (and remounting the screens under it). */
export const updateScreenSessionToken = (cache: ScreenCache, token: string) => {
  const session = sessions.get(cache);
  if (!session) return;
  session.current = token; session.known.add(token);
};
/** The latest token for a cache; background refreshes use it instead of the token a read started with. */
export const currentScreenToken = (cache: ScreenCache): string | undefined => sessions.get(cache)?.current;
const owns = (cache: ScreenCache, token?: string | null) => !!token && (sessions.get(cache)?.known.has(token) ?? false);

export const findScreenSession = (url: string, token: string): ScreenCache | undefined =>
  [...sessions.keys()].find(cache => {
    const environment = normalizeEnvironment(cache.owner.environment);
    return cache.isActive && owns(cache, token) && (url === environment || url.startsWith(`${environment}/`));
  });

type ResumeListener = { environment: string; token: string; resume: () => void };
const resumes = new Set<ResumeListener>();
export const areScreenReadsPaused = (environment: string, token?: string | null): boolean =>
  [...sessions.keys()].some(cache => cache.isActive && normalizeEnvironment(cache.owner.environment) === normalizeEnvironment(environment) &&
    owns(cache, token) && cache.readsPaused);
export const subscribeScreenReadResume = (environment: string, token: string, resume: () => void) => {
  const listener = { environment: normalizeEnvironment(environment), token, resume }; resumes.add(listener);
  return () => { resumes.delete(listener); };
};
export const notifyScreenReadResume = (cache: ScreenCache) => {
  queueMicrotask(() => {
    if (!cache.isActive || cache.readsPaused) return;
    const environment = normalizeEnvironment(cache.owner.environment);
    for (const listener of resumes) if (listener.environment === environment && owns(cache, listener.token)) listener.resume();
  });
};
