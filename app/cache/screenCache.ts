import { notifyScreenReadResume } from './screenSession';
import { clearHttpViews, forgetHttpQuery, isCurrentHttpView, isHttpDirty, publishHttpView } from './httpViews';
import { QueryClient, dehydrate, hydrate, type QueryKey } from '@tanstack/react-query';
import * as storage from './screenCacheStorage';

export type CacheOwner = { userId: string; environment: string };
export const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Successful reads are batched into one disk write; saves and logout write or erase immediately. */
export const PERSIST_DELAY_MS = 500;
export const cachePolicies = {
  trip: { staleTime: 30_000, persist: true },
  reference: { staleTime: 60 * 60_000, persist: true },
  sensitive: { staleTime: 0, persist: false },
} as const;
export const screenCacheKey = (owner: CacheOwner) =>
  `wb.screen-cache.v1.${encodeURIComponent(owner.environment.replace(/\/$/, ''))}.${encodeURIComponent(owner.userId)}`;
export const screenQueryKey = (resource: string, id?: string | null): QueryKey => [resource, id ?? 'account'];

let nextSessionId = 0;
const live = new Map<string, Set<ScreenCache>>();

/** One client per authenticated account/environment session. No credentials are persisted. */
export class ScreenCache {
  readonly sessionId = ++nextSessionId;
  readonly client = new QueryClient({ defaultOptions: { queries: {
    retry: false, staleTime: 30_000, gcTime: Infinity, refetchOnMount: 'always',
    refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  } } });
  readonly key: string;
  private active = true;
  private erased = false;
  private persistTimer?: ReturnType<typeof setTimeout>;
  /** Each saved query's JSON, reused until that query's data changes. */
  private serialized = new Map<string, { stamp: string; json: string }>();
  /** The snapshot last queued for storage, so an unchanged cache is not rewritten. */
  private lastWritten?: string;
  private pausedReads = 0;
  get readsPaused(): boolean { return this.pausedReads > 0; }
  pauseReads(): () => void {
    this.pausedReads += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true; this.pausedReads = Math.max(0, this.pausedReads - 1);
      if (!this.readsPaused && this.active) notifyScreenReadResume(this);
    };
  }
  get isActive(): boolean { return this.active; }
  private serial: Promise<unknown> = Promise.resolve();
  private unsubscribe?: () => void;
  private restoration?: Promise<void>;
  constructor(readonly owner: CacheOwner) {
    this.key = screenCacheKey(owner);
  }
  restore(): Promise<void> {
    return this.restoration ??= this.restoreFromStorage();
  }
  private async restoreFromStorage(): Promise<void> {
    try {
      const raw = await storage.read(this.key);
      if (!this.active || !raw || raw.length > 2_000_000) return;
      const saved = JSON.parse(raw);
      if (saved.version !== 1 || saved.owner !== this.key || !Array.isArray(saved.state?.queries)) return;
      const now = Date.now();
      // Hydration never restores mutations or trusts expired/future-dated entries.
      hydrate(this.client, { mutations: [], queries: saved.state.queries.filter((query: { state?: { dataUpdatedAt?: number }; meta?: { persist?: boolean } }) => {
        const time = query.state?.dataUpdatedAt;
        return query.meta?.persist === true && typeof time === 'number' && time <= now && now - time < CACHE_MAX_AGE_MS;
      }).slice(0, 40) });
    } catch { /* A read cache is disposable; storage failure must not block online loading. */ }
  }
  start(): void {
    this.active = true;
    this.erased = false;
    const clients = live.get(this.key) ?? new Set<ScreenCache>();
    clients.add(this); live.set(this.key, clients);
    this.unsubscribe?.();
    this.unsubscribe = this.client.getQueryCache().subscribe(event => {
      if (event.type === 'removed') forgetHttpQuery(this, event.query.queryKey);
      if (event.type === 'updated' && event.action.type === 'success') {
        if (event.query.meta?.httpCategory) publishHttpView(this, event.query);
        // Bound inactive memory entries without per-query timers surviving account teardown.
        const queries = this.client.getQueryCache().getAll();
        const excess = queries.length - 80;
        if (excess > 0) for (const query of queries.filter(query => !query.isActive() && query.state.fetchStatus !== 'fetching' && !isCurrentHttpView(this, query))
          .sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt).slice(0, excess)) {
          this.client.removeQueries({ queryKey: query.queryKey, exact: true });
        }
        this.schedulePersist();
      }
    });
  }
  /** Coalesce bursts of successful reads (a screen often loads several lists at once). */
  schedulePersist(): void {
    if (!this.active || this.erased || this.persistTimer) return;
    this.persistTimer = setTimeout(() => { this.persistTimer = undefined; this.persist(); }, PERSIST_DELAY_MS);
  }
  /** Write a pending batched snapshot now (app backgrounded, page hidden, session ending). */
  flushPersist(): void {
    if (this.persistTimer) this.persist();
  }
  persist(): void {
    if (this.persistTimer) { clearTimeout(this.persistTimer); this.persistTimer = undefined; }
    if (!this.active || this.erased) return;
    const state = dehydrate(this.client, { shouldDehydrateQuery: query =>
      query.meta?.persist === true && query.state.data != null && !isHttpDirty(this, query.queryKey) &&
      Date.now() - query.state.dataUpdatedAt < CACHE_MAX_AGE_MS,
      shouldDehydrateMutation: () => false,
    });
    const recent = state.queries.map(query => ({ ...query, state: { ...query.state, status: 'success' as const,
      error: null, fetchFailureCount: 0, fetchFailureReason: null, fetchStatus: 'idle' as const,
    } })).sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
    const parts: string[] = [];
    const seen = new Map<string, { stamp: string; json: string }>();
    let remaining = 1_998_000;
    for (const query of recent) {
      // Serialize each query once per data change; a 30s refresh of one list must not
      // re-stringify every other saved list.
      const stamp = `${query.state.dataUpdatedAt}|${query.state.dataUpdateCount}|${query.state.isInvalidated}`;
      let entry = this.serialized.get(query.queryHash);
      if (entry?.stamp !== stamp) {
        try { entry = { stamp, json: JSON.stringify(query) }; } catch { continue; }
      }
      seen.set(query.queryHash, entry);
      const size = entry.json.length;
      if (size > remaining) continue; // A large blog must not prevent smaller trip lists being saved.
      parts.push(entry.json); remaining -= size;
      if (parts.length === 40) break;
    }
    this.serialized = seen;
    const raw = `{"version":1,"owner":${JSON.stringify(this.key)},"state":{"mutations":[],"queries":[${parts.join(',')}]}}`;
    if (raw.length > 2_000_000 || raw === this.lastWritten) return;
    this.lastWritten = raw;
    this.serial = this.serial.catch(() => undefined).then(() => this.erased ? undefined : storage.write(this.key, raw)).catch(() => undefined);
  }
  discardPersisted(): void {
    this.lastWritten = undefined;
    // Remove the previous disk copy even if a replacement snapshot cannot be serialized.
    this.serial = this.serial.catch(() => undefined).then(() => storage.remove(this.key)).catch(() => undefined);
  }
  stop(): void {
    // Keep the last batched reads unless logout is erasing this snapshot.
    this.flushPersist();
    if (this.persistTimer) { clearTimeout(this.persistTimer); this.persistTimer = undefined; }
    this.active = false;
    clearHttpViews(this);
    this.restoration = undefined;
    this.unsubscribe?.();
    this.client.clear();
    this.serialized.clear();
    // Stay reachable by clearScreenCache until queued writes finish, so logout can still stop them.
    void this.serial.catch(() => undefined).then(() => {
      if (this.active) return; // Restarted (for example by a development double-mount).
      live.get(this.key)?.delete(this);
      if (!live.get(this.key)?.size) live.delete(this.key);
    });
  }
  async erase(): Promise<void> {
    this.erased = true;
    this.lastWritten = undefined;
    this.serialized.clear();
    this.stop();
    await this.serial.catch(() => undefined);
    await storage.remove(this.key);
  }
}

export const clearScreenCache = async (owner: CacheOwner): Promise<void> => {
  const key = screenCacheKey(owner);
  const instances = [...(live.get(key) ?? [])];
  if (instances.length) await Promise.all(instances.map(instance => instance.erase()));
  else await storage.remove(key);
};
