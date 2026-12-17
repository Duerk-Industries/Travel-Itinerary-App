import type { Query, QueryKey } from '@tanstack/react-query';
import type { ScreenCache } from './screenCache';

/** A deep copy of plain JSON data; structuredClone skips the stringify/parse round trip. */
export const copyJson = (value: unknown): unknown =>
  typeof globalThis.structuredClone === 'function' ? globalThis.structuredClone(value) : JSON.parse(JSON.stringify(value));

type View = { apply: (data: unknown) => void; current: () => boolean; unavailable?: () => void; waiting?: boolean };
/** Distinct URLs with registered views, and views per URL (several screens can show the same list). */
const MAX_KEYS = 80;
const MAX_VIEWS_PER_KEY = 8;
const dirty = new WeakMap<ScreenCache, Set<string>>();
const views = new WeakMap<ScreenCache, Map<string, Set<View>>>();
const writeCancelled = new WeakMap<ScreenCache, Map<string, Promise<void>>>();
const hash = (key: QueryKey) => JSON.stringify(key);

const stillCurrent = (view: View) => { try { return view.current(); } catch { return false; } };

export const bindHttpView = (cache: ScreenCache, key: QueryKey, view: View) => {
  view.waiting = true;
  const entries = views.get(cache) ?? new Map<string, Set<View>>();
  const id = hash(key);
  const set = entries.get(id) ?? new Set<View>();
  for (const existing of set) if (!stillCurrent(existing)) set.delete(existing);
  set.add(view);
  // A screen that reads repeatedly registers a view per read; keep the newest few.
  while (set.size > MAX_VIEWS_PER_KEY) set.delete(set.values().next().value!);
  // Re-insert so the map's order is least-recently-used first.
  entries.delete(id); entries.set(id, set);
  while (entries.size > MAX_KEYS) entries.delete(entries.keys().next().value!);
  views.set(cache, entries);
  return () => { view.waiting = false; };
};
const currentViews = (cache: ScreenCache, id: string): View[] => {
  const set = views.get(cache)?.get(id);
  if (!set) return [];
  for (const view of set) if (!stillCurrent(view)) set.delete(view);
  if (!set.size) views.get(cache)?.delete(id);
  return [...set];
};
export const isCurrentHttpView = (cache: ScreenCache, query: Query): boolean =>
  cache.isActive && currentViews(cache, hash(query.queryKey)).length > 0;
export const publishHttpView = (cache: ScreenCache, query: Query) => {
  const id = hash(query.queryKey);
  dirty.get(cache)?.delete(id);
  if (!cache.isActive || cache.readsPaused) return;
  for (const view of currentViews(cache, id)) {
    if (view.waiting) continue; // Its own read applies the response.
    try { view.apply(copyJson(query.state.data)); } catch { views.get(cache)?.get(id)?.delete(view); }
  }
};
export const revokeHttpView = (cache: ScreenCache, key: QueryKey, previous: unknown) => {
  const id = hash(key);
  for (const view of currentViews(cache, id)) {
    try {
      if (view.unavailable) view.unavailable();
      else if (Array.isArray(previous)) view.apply([]);
    } catch { /* One screen's handler must not stop the others being cleared. */ }
  }
  views.get(cache)?.delete(id);
};
export const markHttpDirty = (cache: ScreenCache, query: Query) => {
  const keys = dirty.get(cache) ?? new Set<string>(); keys.add(hash(query.queryKey)); dirty.set(cache, keys);
};
export const isHttpDirty = (cache: ScreenCache, key: QueryKey) => dirty.get(cache)?.has(hash(key)) ?? false;

/** A write cancelled this read; `finished` settles once the write's invalidation is done. */
export const markWriteCancelled = (cache: ScreenCache, query: Query, finished: Promise<void>) => {
  const entries = writeCancelled.get(cache) ?? new Map<string, Promise<void>>();
  const id = hash(query.queryKey);
  entries.set(id, finished); writeCancelled.set(cache, entries);
  void finished.then(() => { if (entries.get(id) === finished) entries.delete(id); });
};
export const writeThatCancelled = (cache: ScreenCache, key: QueryKey): Promise<void> | undefined =>
  writeCancelled.get(cache)?.get(hash(key));

export const forgetHttpQuery = (cache: ScreenCache, key: QueryKey) => {
  views.get(cache)?.delete(hash(key)); dirty.get(cache)?.delete(hash(key));
};
export const clearHttpViews = (cache: ScreenCache) => { views.delete(cache); dirty.delete(cache); writeCancelled.delete(cache); };
