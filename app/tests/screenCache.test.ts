import { ScreenCache, clearScreenCache, screenCacheKey, screenQueryKey, CACHE_MAX_AGE_MS, PERSIST_DELAY_MS } from '../cache/screenCache';
import * as storage from '../cache/screenCacheStorage';

jest.mock('../cache/screenCacheStorage', () => {
  const values = new Map<string, string>();
  return { read: jest.fn(async (key: string) => values.get(key) ?? null),
    write: jest.fn(async (key: string, value: string) => { values.set(key, value); }),
    remove: jest.fn(async (key: string) => { values.delete(key); }),
  };
});
const owner = { userId: 'traveler', environment: 'https://test.example' };
const key = screenQueryKey('packing', 'trip-1');
const instances: ScreenCache[] = [];
const create = (scope = owner) => { const cache = new ScreenCache(scope); instances.push(cache); return cache; };
const seed = (cache: ScreenCache, data: unknown, persist = true, updatedAt = Date.now()) => {
  cache.client.setQueryDefaults(key, { meta: { persist } });
  cache.client.setQueryData(key, data, { updatedAt });
};
afterEach(async () => {
  for (const cache of instances.splice(0)) await cache.erase();
  jest.clearAllMocks();
});

test('persists and restores confirmed packing data across screen/client remounts', async () => {
  const cache = create();
  seed(cache, { items: [{ id: 'passport' }] });
  cache.persist(); cache.persist();
  // Wait for persistence queued before this read; erase is intentionally not used on navigation.
  await new Promise(resolve => setTimeout(resolve, 0));
  cache.stop();
  const restored = create(); await restored.restore();
  expect(restored.client.getQueryData(key)).toEqual({ items: [{ id: 'passport' }] });
});

test('separates accounts, environments and trip keys', async () => {
  const cache = create(); seed(cache, { items: ['private'] }); cache.persist();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (const scope of [{ ...owner, userId: 'other' }, { ...owner, environment: 'https://production.example' }]) {
    const other = create(scope); await other.restore();
    expect(other.client.getQueryData(key)).toBeUndefined();
  }
  expect(cache.client.getQueryData(screenQueryKey('packing', 'trip-2'))).toBeUndefined();
});

test('does not restore expired data or persist sensitive views', async () => {
  const cache = create(); seed(cache, ['old'], true, Date.now() - CACHE_MAX_AGE_MS - 1); cache.persist();
  await new Promise(resolve => setTimeout(resolve, 0));
  const restored = create(); await restored.restore();
  expect(restored.client.getQueryData(key)).toBeUndefined();
  cache.client.removeQueries({ queryKey: key });
  seed(cache, ['admin'], false); cache.persist();
  await new Promise(resolve => setTimeout(resolve, 0));
  const report = create(); await report.restore(); expect(report.client.getQueryData(key)).toBeUndefined();
});

test('logout waits for an in-flight storage write before erasing and blocks late persistence', async () => {
  const cache = create(); cache.start();
  let finish!: () => void;
  const write = jest.mocked(storage.write);
  const implementation = write.getMockImplementation()!;
  write.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  seed(cache, ['private']);
  cache.persist(); // Reads are batched; write now so the erase races an in-flight write.
  await Promise.resolve(); await Promise.resolve();
  const cleared = clearScreenCache(owner);
  finish(); await cleared;
  cache.persist(); await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  expect(await storage.read(screenCacheKey(owner))).toBeNull();
  expect(cache.client.getQueryData(key)).toBeUndefined();
  write.mockImplementation(implementation);
});

test('deduplicates concurrent reads and cancels a response before a newer save', async () => {
  const cache = create();
  let complete!: (data: string[]) => void;
  const fetcher = jest.fn(() => new Promise<string[]>(resolve => { complete = resolve; }));
  const first = cache.client.fetchQuery({ queryKey: key, queryFn: fetcher });
  const second = cache.client.fetchQuery({ queryKey: key, queryFn: fetcher });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const reads = Promise.allSettled([first, second]);
  await cache.client.cancelQueries({ queryKey: key });
  seed(cache, ['saved']); complete(['stale']); await reads;
  expect(cache.client.getQueryData(key)).toEqual(['saved']);
});

test('a large response cannot prevent smaller trip lists from being persisted', async () => {
  const cache = create(); seed(cache, ['small']);
  const large = ['http', '/api/trips/big/blog'];
  cache.client.setQueryDefaults(large, { meta: { persist: true } });
  cache.client.setQueryData(large, { body: 'x'.repeat(2_100_000) });
  cache.persist(); await new Promise(resolve => setTimeout(resolve, 0));
  const restored = create(); await restored.restore();
  expect(restored.client.getQueryData(key)).toEqual(['small']);
  expect(restored.client.getQueryData(large)).toBeUndefined();
});

describe('batched persistence', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  afterEach(() => { jest.useRealTimers(); });

  test('coalesces a burst of successful reads into one disk write', async () => {
    jest.useFakeTimers();
    const cache = create(); cache.start();
    seed(cache, ['one']);
    cache.client.setQueryDefaults(['packing', 'trip-2'], { meta: { persist: true } });
    cache.client.setQueryData(['packing', 'trip-2'], ['two']);
    expect(storage.write).not.toHaveBeenCalled();
    jest.advanceTimersByTime(PERSIST_DELAY_MS);
    jest.useRealTimers(); await settle();
    expect(storage.write).toHaveBeenCalledTimes(1);
    const saved = (storage.write as jest.Mock).mock.calls[0][1] as string;
    expect(saved).toContain('one'); expect(saved).toContain('two');
  });

  test('flushPersist writes a pending batch immediately and is a no-op otherwise', async () => {
    const cache = create(); cache.start();
    cache.flushPersist(); await settle();
    expect(storage.write).not.toHaveBeenCalled();
    seed(cache, ['flushed']);
    cache.flushPersist(); await settle();
    expect(storage.write).toHaveBeenCalledTimes(1);
  });

  test('stopping a session saves its pending batch, but logout erases it without writing', async () => {
    const kept = create(); kept.start(); seed(kept, ['kept']);
    kept.stop(); await settle();
    expect(storage.write).toHaveBeenCalledTimes(1);
    const restored = create(); await restored.restore();
    expect(restored.client.getQueryData(key)).toEqual(['kept']);
    jest.mocked(storage.write).mockClear();
    const other = { userId: 'someone', environment: 'https://test.example' };
    const erased = create(other); erased.start();
    erased.client.setQueryDefaults(key, { meta: { persist: true } }); erased.client.setQueryData(key, ['private']);
    await clearScreenCache(other); await settle();
    expect(storage.write).not.toHaveBeenCalled();
    expect(await storage.read(screenCacheKey(other))).toBeNull();
  });

  test('logout still blocks a write queued by a session that already stopped', async () => {
    const cache = create(); cache.start();
    let finish!: () => void;
    const write = jest.mocked(storage.write);
    const implementation = write.getMockImplementation()!;
    write.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    seed(cache, ['first']); cache.persist();          // in flight
    seed(cache, ['second']); cache.stop();            // stop flushes a second, queued write
    while (!finish) await Promise.resolve();          // the first write has started
    const cleared = clearScreenCache(owner);          // the stopped session is still reachable
    finish(); await cleared;
    expect(write).toHaveBeenCalledTimes(1);
    expect(await storage.read(screenCacheKey(owner))).toBeNull();
    write.mockImplementation(implementation);
  });
});
