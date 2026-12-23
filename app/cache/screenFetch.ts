import { bindHttpView, copyJson, isHttpDirty, markHttpDirty, markWriteCancelled, revokeHttpView, writeThatCancelled } from './httpViews';
import { isCancelledError, type Query, type QueryKey } from '@tanstack/react-query';
import { currentScreenToken, findScreenSession, normalizeEnvironment } from './screenSession';
import { httpCachePolicy, mutationCategories, validHttpPayload, type HttpCacheCategory } from './httpCachePolicy';
import type { ScreenCache } from './screenCache';

export type ScreenFetchOptions = RequestInit & {
  /** Display saved server data while the fresh request runs. Never pass a draft setter. */
  onCached?: (value: unknown) => void;
  /**
   * Reject a callback after navigation, filtering or unmount. Required for background updates:
   * without it `onCached` only receives the saved preview for this call.
   */
  isCurrent?: () => boolean;
  onUnavailable?: () => void;
};
class HttpResult extends Error { constructor(readonly response: Response) { super(`HTTP ${response.status}`); } }
const asResponse = (data: unknown, stale = false): Response => new Response(JSON.stringify(data), {
  status: 200, headers: { 'Content-Type': 'application/json', ...(stale ? { 'X-WanderBunnies-Cache': 'stale' } : {}) },
});
const cancelled = () => Object.assign(new Error('The request is no longer current.'), { name: 'AbortError' });
const copy = copyJson;
const DENIED = [401, 402, 403, 404];
type PendingWrite = { categories: HttpCacheCategory[]; finished: Promise<void> };
const pendingWrites = new WeakMap<ScreenCache, Set<PendingWrite>>();
const waitForWrites = async (cache: ScreenCache, category: HttpCacheCategory): Promise<void> => {
  // Another save can start while an earlier one settles.
  for (;;) {
    const pending = [...(pendingWrites.get(cache) ?? [])].filter(write => write.categories.includes(category));
    if (!pending.length) return;
    await Promise.all(pending.map(write => write.finished));
  }
};

const authorization = (headers?: HeadersInit): string | undefined => {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get('Authorization') ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === 'authorization')?.[1];
  return Object.entries(headers).find(([key]) => key.toLowerCase() === 'authorization')?.[1];
};
const forCaller = <T,>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(cancelled()); };
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
};
/** Background refreshes rerun this request later; send the session's latest token, not the one it started with. */
const withLatestToken = (cache: ScreenCache, input: RequestInfo | URL, init: RequestInit, started: string | undefined): RequestInit => {
  const latest = currentScreenToken(cache);
  if (!latest || latest === started) return init;
  const headers = new Headers(init.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined));
  headers.set('Authorization', `Bearer ${latest}`);
  return { ...init, headers };
};

const write = async (cache: ScreenCache, pathname: string, input: RequestInfo | URL, init: RequestInit): Promise<Response> => {
  const categories = mutationCategories(pathname);
  if (!categories.length) return globalThis.fetch(input, init);
  const affected = (query: Query) => categories.includes(query.meta?.httpCategory as HttpCacheCategory);
  let finish = () => {};
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const pending = pendingWrites.get(cache) ?? new Set<PendingWrite>();
  const entry = { categories, finished };
  pending.add(entry); pendingWrites.set(cache, pending);
  // Reads already in flight would return pre-write data; their callers retry once this write settles.
  for (const query of cache.client.getQueryCache().getAll()) {
    if (affected(query) && query.state.fetchStatus === 'fetching') markWriteCancelled(cache, query, finished);
  }
  void cache.client.cancelQueries({ predicate: affected });
  try {
    const response = await globalThis.fetch(input, init);
    // Invalidate even if the calling screen closed: the server data changed either way.
    if (response.ok && cache.isActive) {
      for (const query of cache.client.getQueryCache().getAll().filter(affected)) markHttpDirty(cache, query);
      cache.persist();
      // Revalidate on next read; do not refresh an open form behind its draft.
      await cache.client.invalidateQueries({ predicate: affected, refetchType: 'none' });
      // A trip packing write returns the list it changed (and a tick returns nothing to change), so refetching
      // the open list would only rebuild it on the server a second time.
      const tripPackingWrite = /^\/api\/trips\/[^/]+\/packing-list(\/|$)/.test(pathname);
      if (!tripPackingWrite && /packing|members|groups|trip-templates/.test(pathname)) {
        void cache.client.invalidateQueries({ queryKey: ['packing'] });
      }
    }
    return response;
  } finally { pending.delete(entry); finish(); }
};

/** Explicit fetch import for screens/helpers; does not patch the platform fetch implementation. */
export const screenFetch = async (input: RequestInfo | URL, options: ScreenFetchOptions = {}): Promise<Response> => {
  const { onCached, isCurrent, onUnavailable, ...init } = options;
  if (options.isCurrent?.() === false || options.signal?.aborted) throw cancelled();
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const token = authorization(init.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined))?.replace(/^Bearer\s+/i, '');
  const cache = token ? findScreenSession(url, token) : undefined;
  if (!cache) return globalThis.fetch(input, init);
  const path = url.slice(normalizeEnvironment(cache.owner.environment).length);
  const pathname = path.split('?')[0];
  const method = (init.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
  const current = () => cache.isActive && !init.signal?.aborted && (isCurrent?.() ?? true);
  if (method !== 'GET') return write(cache, pathname, input, init);

  const policy = httpCachePolicy(pathname);
  if (!policy || init.cache === 'no-store') return globalThis.fetch(input, init);
  await forCaller(waitForWrites(cache, policy.category), init.signal);
  await cache.restore();
  if (!current()) throw cancelled();
  const key: QueryKey = ['http', path];
  const savedNow = () => policy.cachedView && !isHttpDirty(cache, key) ? cache.client.getQueryData(key) : undefined;
  let saved = savedNow();
  let finishRead = () => {};
  if (onCached && policy.cachedView) {
    // Only a caller that can say when it is no longer current receives later background updates.
    if (isCurrent) finishRead = bindHttpView(cache, key, { apply: onCached, current, unavailable: onUnavailable });
    if (saved != null && current()) {
      try { onCached(copy(saved)); }
      catch { saved = undefined; cache.client.removeQueries({ queryKey: key, exact: true }); cache.discardPersisted(); }
    }
  }
  const fetchOnce = () => forCaller(cache.client.fetchQuery({
    queryKey: key, staleTime: policy.staleTime,
    meta: { persist: policy.persist, httpCategory: policy.category, httpStaleTime: policy.staleTime },
    queryFn: async ({ signal }) => {
      await forCaller(waitForWrites(cache, policy.category), signal);
      if (signal.aborted) throw cancelled();
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      try {
        const response = await globalThis.fetch(input, { ...withLatestToken(cache, input, init, token), signal: controller.signal });
        if (DENIED.includes(response.status)) {
          revokeHttpView(cache, key, cache.client.getQueryData(key));
          cache.client.setQueryData(key, null);
          cache.discardPersisted();
        }
        if (!response.ok || response.status !== 200) throw new HttpResult(response);
        const contentType = response.headers?.get?.('Content-Type') ?? '';
        if (/^(image|audio|video)\/|application\/(octet-stream|pdf)/i.test(contentType)) throw new HttpResult(response);
        let value: unknown;
        // Read the body once: cloning first buffered every payload twice.
        const text = await response.text();
        try { value = JSON.parse(text); }
        catch { throw new HttpResult(new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers })); }
        if (!validHttpPayload(pathname, value)) throw new Error('The server returned an invalid response.');
        return value;
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
  }), init.signal);
  /** One read; `retry` means a write cancelled it and its result (if any) is pre-write data. */
  const readOnce = async (): Promise<{ value: unknown } | { retry: Promise<void> }> => {
    const updates = cache.client.getQueryState(key)?.dataUpdateCount ?? 0;
    try {
      const value = await fetchOnce();
      const blocking = writeThatCancelled(cache, key);
      if (blocking && (cache.client.getQueryState(key)?.dataUpdateCount ?? 0) === updates) return { retry: blocking };
      return { value };
    } catch (error) {
      const blocking = writeThatCancelled(cache, key);
      if (blocking && isCancelledError(error)) return { retry: blocking };
      throw error;
    }
  };
  try {
    let result = await readOnce();
    if ('retry' in result) {
      await result.retry;
      if (!current()) throw cancelled();
      result = await readOnce();
      if ('retry' in result) throw cancelled();
    }
    if (!current()) throw cancelled();
    return asResponse(result.value);
  } catch (error) {
    if (!current() || isCancelledError(error) || (error instanceof Error && error.name === 'AbortError')) throw cancelled();
    if (error instanceof HttpResult && DENIED.includes(error.response.status)) {
      cache.client.removeQueries({ queryKey: key, exact: true });
      cache.discardPersisted();
      return typeof error.response.clone === 'function' ? error.response.clone() : error.response;
    }
    // A write since this read started makes the saved copy pre-write data; don't offer it as a fallback.
    if (saved != null && savedNow() != null && policy.cachedView && (!(error instanceof HttpResult) || error.response.status === 429 || error.response.status >= 500)) {
      return asResponse(copy(saved), true);
    }
    if (error instanceof HttpResult) return typeof error.response.clone === 'function' ? error.response.clone() : error.response;
    throw error;
  } finally { finishRead(); }
};
