/** @jest-environment node */
import { ScreenCache } from '../cache/screenCache';
import { screenFetch } from '../cache/screenFetch';
import { areScreenReadsPaused, registerScreenSession, updateScreenSessionToken } from '../cache/screenSession';
import { httpCachePolicy } from '../cache/httpCachePolicy';
import { isCurrentHttpView } from '../cache/httpViews';
import * as storage from '../cache/screenCacheStorage';

jest.mock('../cache/screenCacheStorage', () => ({ read: jest.fn(async () => null), write: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) }));
const endpoint = 'https://test.example/api/activities?tripId=trip-a';
const auth = { Authorization: 'Bearer session-a' };
const clients: ScreenCache[] = []; const cleanups: Array<() => void> = [];
const session = (userId = 'alex', environment = 'https://test.example', token = 'session-a') => {
  const cache = new ScreenCache({ userId, environment }); cache.start(); clients.push(cache);
  cleanups.push(registerScreenSession(cache, token)); return cache;
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
beforeEach(() => { global.fetch = jest.fn(); jest.clearAllMocks(); });
afterEach(async () => { cleanups.splice(0).forEach(cleanup => cleanup()); await Promise.all(clients.splice(0).map(cache => cache.erase())); });

it('shows cached content before a fresh request and deduplicates simultaneous requests', async () => {
  session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'old' }]));
  await screenFetch(endpoint, { headers: auth });
  let resolve!: (response: Response) => void;
  network.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
  const preview = jest.fn();
  const one = screenFetch(endpoint, { headers: auth, onCached: preview });
  const two = screenFetch(endpoint, { headers: auth });
  await new Promise(done => setTimeout(done, 0));
  expect(preview).toHaveBeenCalledWith([{ id: 'old' }]);
  expect(network).toHaveBeenCalledTimes(2);
  resolve(json([{ id: 'fresh' }]));
  expect(await (await one).json()).toEqual([{ id: 'fresh' }]);
  expect(await (await two).json()).toEqual([{ id: 'fresh' }]);
});

it('retains last confirmed data on network/server failures but never on rejected access', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'saved' }])).mockResolvedValueOnce(json({ error: 'Unavailable' }, 503)).mockResolvedValueOnce(json({ error: 'Forbidden' }, 403));
  await screenFetch(endpoint, { headers: auth });
  const stale = await screenFetch(endpoint, { headers: auth });
  expect(stale.headers.get('X-WanderBunnies-Cache')).toBe('stale');
  expect(await stale.json()).toEqual([{ id: 'saved' }]);
  const denied = await screenFetch(endpoint, { headers: auth });
  expect(denied.status).toBe(403);
  expect(cache.client.getQueryData(['http', '/api/activities?tripId=trip-a'])).toBeUndefined();
  await new Promise(done => setTimeout(done, 0));
  expect(storage.remove).toHaveBeenCalled();
});

it('does not persist or return cached entitlements, billing, bank imports, permissions or admin reports', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  for (const path of ['/api/account', '/api/billing/status', '/api/plaid/candidates', '/api/admin/users', '/api/groups/g/members', '/api/trips/t/planning-capabilities']) {
    expect(httpCachePolicy(path)?.cachedView ?? false).toBe(false);
    network.mockResolvedValueOnce(json({ version: 1 })).mockResolvedValueOnce(json({ version: 2 }));
    const preview = jest.fn();
    await screenFetch(`https://test.example${path}`, { headers: auth });
    expect(await (await screenFetch(`https://test.example${path}`, { headers: auth, onCached: preview })).json()).toEqual({ version: 2 });
    expect(preview).not.toHaveBeenCalled();
  }
  cache.persist(); await new Promise(done => setTimeout(done, 0));
  const snapshot = JSON.parse((storage.write as jest.Mock).mock.calls.slice(-1)[0][1]);
  expect(snapshot.state.queries).toEqual([]);
});

it('invalidates trip and financial dependencies after a write and never restores pre-save data', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  const expenseUrl = 'https://test.example/api/expenses?tripId=trip-a';
  network.mockResolvedValueOnce(json([{ id: 'booking-old' }])).mockResolvedValueOnce(json([{ id: 'expense-old' }])).mockResolvedValueOnce(json({ id: 'saved' })).mockResolvedValueOnce(json([{ id: 'booking-new' }]));
  await screenFetch(endpoint, { headers: auth }); await screenFetch(expenseUrl, { headers: auth });
  await screenFetch('https://test.example/api/expenses', { headers: auth, method: 'POST', body: '{}' });
  expect(cache.client.getQueryState(['http', '/api/activities?tripId=trip-a'])?.isInvalidated).toBe(true);
  cache.persist(); await new Promise(done => setTimeout(done, 0));
  expect((storage.write as jest.Mock).mock.calls.slice(-1)[0][1]).not.toContain('expense-old');
  const preview = jest.fn();
  expect(await (await screenFetch(endpoint, { headers: auth, onCached: preview })).json()).toEqual([{ id: 'booking-new' }]);
  expect(preview).not.toHaveBeenCalled();
});

it('updates the current view on background refresh without applying data to a navigated-away view', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'first' }])).mockResolvedValueOnce(json([{ id: 'second' }])).mockResolvedValueOnce(json([{ id: 'third' }]));
  let active = true; const view = jest.fn();
  await screenFetch(endpoint, { headers: auth, onCached: view, isCurrent: () => active });
  expect(view).not.toHaveBeenCalled(); // caller applies its own first response once
  await cache.client.refetchQueries({ predicate: query => isCurrentHttpView(cache, query) });
  expect(view).toHaveBeenLastCalledWith([{ id: 'second' }]);
  active = false; view.mockClear();
  await cache.client.refetchQueries({ queryKey: ['http'] });
  expect(view).not.toHaveBeenCalled();
});

it('does not leak cached data across accounts, environments or trip IDs', async () => {
  session(); session('sam', 'https://test.example', 'session-b'); session('alex', 'https://prod.example', 'session-a');
  const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json(['alex-trip-a'])).mockResolvedValueOnce(json(['sam-trip-a'])).mockResolvedValueOnce(json(['alex-prod'])).mockResolvedValueOnce(json(['alex-trip-b']));
  await screenFetch(endpoint, { headers: auth });
  const preview = jest.fn();
  expect(await (await screenFetch(endpoint, { headers: { Authorization: 'Bearer session-b' }, onCached: preview })).json()).toEqual(['sam-trip-a']);
  expect(await (await screenFetch(endpoint.replace('test.example', 'prod.example'), { headers: auth, onCached: preview })).json()).toEqual(['alex-prod']);
  expect(await (await screenFetch(endpoint.replace('trip-a', 'trip-b'), { headers: auth, onCached: preview })).json()).toEqual(['alex-trip-b']);
  expect(preview).not.toHaveBeenCalled();
});

it('one caller aborting does not cancel a deduplicated read needed by another view', async () => {
  session(); let finish!: (response: Response) => void;
  (global.fetch as jest.Mock).mockImplementation(() => new Promise<Response>(done => { finish = done; }));
  const controller = new AbortController();
  const one = screenFetch(endpoint, { headers: auth, signal: controller.signal });
  const two = screenFetch(endpoint, { headers: auth });
  const aborted = expect(one).rejects.toMatchObject({ name: 'AbortError' });
  await new Promise(done => setTimeout(done, 0)); controller.abort(); await aborted;
  finish(json(['still-current']));
  expect(await (await two).json()).toEqual(['still-current']);
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('a mutation cancels an old read so it cannot overwrite the next result', async () => {
  const cache = session(); let finish!: (response: Response) => void;
  const network = global.fetch as jest.Mock;
  network.mockImplementationOnce(() => new Promise<Response>(done => { finish = done; })).mockResolvedValueOnce(json({ id: 'saved' })).mockResolvedValueOnce(json(['fresh']));
  const old = screenFetch(endpoint, { headers: auth });
  await new Promise(done => setTimeout(done, 0));
  await screenFetch('https://test.example/api/activities', { headers: auth, method: 'POST', body: '{}' });
  finish(json(['stale']));
  // The interrupted read re-runs after the write instead of returning the pre-write response.
  expect(await (await old).json()).toEqual(['fresh']);
  expect(network).toHaveBeenCalledTimes(3);
  expect(cache.client.getQueryData(['http', '/api/activities?tripId=trip-a'])).toEqual(['fresh']);
});

it('works alongside the permission interceptor without recursively wrapping the raw network', async () => {
  const { installPermissionDeniedInterceptor } = await import('../utils/permissionDeniedInterceptor');
  session();
  const network = jest.fn(async () => json([{ id: 'ready' }]));
  global.fetch = network;
  installPermissionDeniedInterceptor();
  expect(await (await screenFetch(endpoint, { headers: auth })).json()).toEqual([{ id: 'ready' }]);
  expect(network).toHaveBeenCalledTimes(1);
});

it('does not invalidate trip data for read-only POST provider operations', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'saved' }])).mockResolvedValueOnce(json({ images: [] }));
  await screenFetch(endpoint, { headers: auth });
  await screenFetch('https://test.example/api/itinerary/images/batch', { headers: auth, method: 'POST', body: '{}' });
  expect(cache.client.getQueryState(['http', '/api/activities?tripId=trip-a'])?.isInvalidated).toBe(false);
});

it('does not replace a valid saved list with a malformed successful response', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'valid' }])).mockResolvedValueOnce(json({ unexpected: true }));
  await screenFetch(endpoint, { headers: auth });
  expect(await (await screenFetch(endpoint, { headers: auth })).json()).toEqual([{ id: 'valid' }]);
  expect(cache.client.getQueryData(['http', '/api/activities?tripId=trip-a'])).toEqual([{ id: 'valid' }]);
});

it('removes a cached object view when access is rejected during a background refresh', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  const url = 'https://test.example/api/trips/trip-a/blog';
  network.mockResolvedValueOnce(json({ days: [], title: 'Private title' })).mockResolvedValueOnce(json({ error: 'Forbidden' }, 403));
  const unavailable = jest.fn();
  await screenFetch(url, { headers: auth, onCached: jest.fn(), onUnavailable: unavailable, isCurrent: () => true });
  await cache.client.refetchQueries({ queryKey: ['http'] });
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(cache.client.getQueryData(['http', '/api/trips/trip-a/blog'])).toBeNull();
  await new Promise(done => setTimeout(done, 0));
  expect(storage.remove).toHaveBeenCalled();
});

it('keeps nested editing pauses balanced and resumes reads only after the last form closes', async () => {
  const { subscribeScreenReadResume } = await import('../cache/screenSession');
  const cache = session(); const resumed = jest.fn();
  const unsubscribe = subscribeScreenReadResume('https://test.example', 'session-a', resumed);
  const outer = cache.pauseReads(); const inner = cache.pauseReads();
  outer(); await Promise.resolve();
  expect(cache.readsPaused).toBe(true); expect(resumed).not.toHaveBeenCalled();
  inner(); await Promise.resolve();
  expect(cache.readsPaused).toBe(false); expect(resumed).toHaveBeenCalledTimes(1);
  inner(); await Promise.resolve(); expect(resumed).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it('does not replace an editing view when an earlier background read completes', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'initial' }])).mockResolvedValueOnce(json([{ id: 'changed' }]));
  const apply = jest.fn();
  await screenFetch(endpoint, { headers: auth, onCached: apply });
  const close = cache.pauseReads();
  await cache.client.refetchQueries({ queryKey: ['http'] });
  expect(apply).not.toHaveBeenCalled();
  expect(cache.client.getQueryData(['http', '/api/activities?tripId=trip-a'])).toEqual([{ id: 'changed' }]);
  close();
});

it('no-store reads never downgrade an explicit offline download to a stale screen result', async () => {
  session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'old' }])).mockResolvedValueOnce(json({ error: 'Unavailable' }, 503));
  await screenFetch(endpoint, { headers: auth });
  const preview = jest.fn();
  const response = await screenFetch(endpoint, { headers: auth, cache: 'no-store', onCached: preview });
  expect(response.status).toBe(503); expect(preview).not.toHaveBeenCalled();
});

it('access rejection still clears a view while another dialog pauses ordinary refreshes', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  network.mockResolvedValueOnce(json([{ id: 'private' }])).mockResolvedValueOnce(json({ error: 'Forbidden' }, 403));
  const unavailable = jest.fn();
  await screenFetch(endpoint, { headers: auth, onCached: jest.fn(), isCurrent: () => true, onUnavailable: unavailable });
  const close = cache.pauseReads();
  await cache.client.refetchQueries({ queryKey: ['http'] });
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(cache.client.getQueryData(['http', '/api/activities?tripId=trip-a'])).toBeNull();
  close();
});

describe('screen views and writes', () => {
  const key = ['http', '/api/activities?tripId=trip-a'];
  const pending = () => { let resolve!: (response: Response) => void; return { promise: new Promise<Response>(done => { resolve = done; }), resolve: (r: Response) => resolve(r) }; };

  it('retains current HTTP views under memory pressure so background refresh still reaches them', async () => {
    const cache = session(); const network = global.fetch as jest.Mock;
    network.mockImplementation(async () => json([{ id: 'initial' }]));
    const apply = jest.fn();
    await screenFetch(endpoint, { headers: auth, onCached: apply, isCurrent: () => true });
    for (let i = 0; i < 85; i++) {
      await screenFetch(`https://test.example/api/activities?tripId=other-${i}`, { headers: auth });
    }
    expect(cache.client.getQueryCache().getAll().length).toBeLessThanOrEqual(80);
    expect(cache.client.getQueryData(key)).toEqual([{ id: 'initial' }]);
    network.mockImplementation(async () => json([{ id: 'updated' }]));
    await cache.client.refetchQueries({ predicate: query => isCurrentHttpView(cache, query) });
    expect(apply).toHaveBeenLastCalledWith([{ id: 'updated' }]);
  });

  it('a view opened during a save waits for confirmation before previewing or fetching its data', async () => {
    session(); const network = global.fetch as jest.Mock;
    network.mockResolvedValueOnce(json([{ id: 'old' }]));
    await screenFetch(endpoint, { headers: auth });
    const save = pending();
    network.mockImplementationOnce(() => save.promise).mockResolvedValueOnce(json([{ id: 'new' }]));
    const writing = screenFetch('https://test.example/api/activities', { method: 'POST', headers: auth, body: '{}' });
    const preview = jest.fn();
    const reading = screenFetch(endpoint, { headers: auth, onCached: preview });
    await new Promise(done => setTimeout(done, 0));
    expect(network).toHaveBeenCalledTimes(2);
    expect(preview).not.toHaveBeenCalled();
    save.resolve(json({ ok: true })); await writing;
    expect(await (await reading).json()).toEqual([{ id: 'new' }]);
    expect(preview).not.toHaveBeenCalled();
  });

  it('waits for all overlapping saves and lets a waiting reader abort independently', async () => {
    session(); const network = global.fetch as jest.Mock;
    const first = pending(); const second = pending();
    network.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
      .mockResolvedValueOnce(json([{ id: 'confirmed' }]));
    const one = screenFetch(endpoint, { headers: auth, method: 'POST', body: '{}' });
    const two = screenFetch(endpoint, { headers: auth, method: 'POST', body: '{}' });
    const controller = new AbortController();
    const aborted = screenFetch(endpoint, { headers: auth, signal: controller.signal });
    const rejection = expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    const reader = screenFetch(endpoint, { headers: auth });
    controller.abort(); await rejection;
    first.resolve(json({ ok: true })); await one;
    await new Promise(done => setTimeout(done, 0));
    expect(network).toHaveBeenCalledTimes(2);
    second.resolve(json({ error: 'save failed' }, 500)); await two;
    expect(await (await reader).json()).toEqual([{ id: 'confirmed' }]);
  });

  it('delivers background updates to every current screen showing the same list', async () => {
    const cache = session(); const network = global.fetch as jest.Mock;
    network.mockResolvedValueOnce(json([{ id: 'first' }])).mockResolvedValueOnce(json([{ id: 'first' }])).mockResolvedValueOnce(json([{ id: 'second' }]));
    const trips = jest.fn(); const details = jest.fn();
    await screenFetch(endpoint, { headers: auth, onCached: trips, isCurrent: () => true });
    await screenFetch(endpoint, { headers: auth, onCached: details, isCurrent: () => true });
    trips.mockClear(); details.mockClear();
    await cache.client.refetchQueries({ predicate: query => isCurrentHttpView(cache, query) });
    expect(trips).toHaveBeenLastCalledWith([{ id: 'second' }]);
    expect(details).toHaveBeenLastCalledWith([{ id: 'second' }]);
  });

  it('a caller without isCurrent gets the saved preview but is never registered for background updates', async () => {
    const cache = session(); const network = global.fetch as jest.Mock;
    network.mockResolvedValueOnce(json([{ id: 'saved' }])).mockResolvedValueOnce(json([{ id: 'fresh' }]));
    await screenFetch(endpoint, { headers: auth });
    const preview = jest.fn();
    await screenFetch(endpoint, { headers: auth, onCached: preview });
    expect(preview).toHaveBeenCalledWith([{ id: 'saved' }]);
    expect(isCurrentHttpView(cache, cache.client.getQueryCache().find({ queryKey: key })!)).toBe(false);
  });

  it('drops a screen once it stops being current, even when another screen keeps the list', async () => {
    const cache = session(); const network = global.fetch as jest.Mock;
    network.mockImplementation(async () => json([{ id: 'x' }])); // a fresh body per request, like a real fetch
    let first = true; const gone = jest.fn(); const kept = jest.fn();
    await screenFetch(endpoint, { headers: auth, onCached: gone, isCurrent: () => first });
    await screenFetch(endpoint, { headers: auth, onCached: kept, isCurrent: () => true });
    first = false; gone.mockClear(); kept.mockClear();
    await cache.client.refetchQueries({ predicate: query => isCurrentHttpView(cache, query) });
    expect(gone).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalled();
  });

  it('a read in flight when a write starts re-runs after the write instead of returning saved pre-write data', async () => {
    session(); const network = global.fetch as jest.Mock;
    network.mockResolvedValueOnce(json([{ id: 'old' }]));
    await screenFetch(endpoint, { headers: auth });
    const read = pending();
    network.mockImplementationOnce(() => read.promise).mockResolvedValueOnce(json({ ok: true })).mockResolvedValueOnce(json([{ id: 'new' }]));
    const inFlight = screenFetch(endpoint, { headers: auth });
    await new Promise(done => setTimeout(done, 0));
    await screenFetch('https://test.example/api/activities', { method: 'POST', headers: auth, body: '{}' });
    read.resolve(json([{ id: 'stale' }]));
    const response = await inFlight;
    expect(await response.json()).toEqual([{ id: 'new' }]);
    expect(response.headers.get('X-WanderBunnies-Cache')).toBeNull();
  });

  it('does not fall back to pre-write saved data when the retried read fails', async () => {
    session(); const network = global.fetch as jest.Mock;
    network.mockResolvedValueOnce(json([{ id: 'old' }]));
    await screenFetch(endpoint, { headers: auth });
    const read = pending();
    network.mockImplementationOnce(() => read.promise).mockResolvedValueOnce(json({ ok: true })).mockRejectedValueOnce(new TypeError('Network request failed'));
    const inFlight = screenFetch(endpoint, { headers: auth });
    await new Promise(done => setTimeout(done, 0));
    await screenFetch('https://test.example/api/activities', { method: 'POST', headers: auth, body: '{}' });
    read.resolve(json([{ id: 'stale' }]));
    await expect(inFlight).rejects.toThrow('Network request failed');
  });

  it('invalidates saved data after a successful write even if the calling screen closed meanwhile', async () => {
    const cache = session(); const network = global.fetch as jest.Mock;
    network.mockResolvedValueOnce(json([{ id: 'old' }]));
    await screenFetch(endpoint, { headers: auth });
    const save = pending(); let open = true;
    network.mockImplementationOnce(() => save.promise);
    const write = screenFetch('https://test.example/api/activities', { method: 'POST', headers: auth, body: '{}', isCurrent: () => open });
    open = false; save.resolve(json({ ok: true })); await write;
    expect(cache.client.getQueryState(key)?.isInvalidated).toBe(true);
    network.mockRejectedValueOnce(new TypeError('offline'));
    await expect(screenFetch(endpoint, { headers: auth })).rejects.toThrow('offline'); // no pre-save fallback
  });
});

describe('session tokens and server URLs', () => {
  it('keeps the cache across a re-issued token and refreshes with the latest token', async () => {
    const cache = session(); const network = global.fetch as jest.Mock;
    network.mockImplementation(async () => json([{ id: 'x' }])); // a fresh body per request, like a real fetch
    await screenFetch(endpoint, { headers: auth, onCached: jest.fn(), isCurrent: () => true });
    updateScreenSessionToken(cache, 'session-b');
    // A callback created before the change still carries the old token and still uses the cache.
    const preview = jest.fn();
    await screenFetch(endpoint, { headers: auth, onCached: preview, isCurrent: () => true });
    expect(preview).toHaveBeenCalledWith([{ id: 'x' }]);
    network.mockClear();
    await cache.client.refetchQueries({ predicate: query => isCurrentHttpView(cache, query) });
    const headers = new Headers(network.mock.calls[0][1].headers);
    expect(headers.get('Authorization')).toBe('Bearer session-b');
    // A token never issued to this session does not reach it.
    network.mockClear();
    await screenFetch(endpoint, { headers: { Authorization: 'Bearer someone-else' } });
    expect(network.mock.calls[0][1].signal).toBeUndefined(); // raw fetch, not the cached query
  });

  it('matches a paused session whether or not the server URL ends in a slash', () => {
    const cache = session('alex', 'https://test.example/');
    const resume = cache.pauseReads();
    expect(areScreenReadsPaused('https://test.example', 'session-a')).toBe(true);
    expect(areScreenReadsPaused('https://test.example/', 'session-a')).toBe(true);
    resume();
    expect(areScreenReadsPaused('https://test.example', 'session-a')).toBe(false);
  });
});

it('does not refetch the open packing list after a trip packing write, but does after other packing writes', async () => {
  const cache = session(); const network = global.fetch as jest.Mock;
  const invalidate = jest.spyOn(cache.client, 'invalidateQueries');
  const refetchedPacking = () => invalidate.mock.calls.some(([filters]) => (filters as any)?.queryKey?.[0] === 'packing');
  network.mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(json({ items: [] }));
  await screenFetch('https://test.example/api/trips/t/packing-list/checks', { method: 'PATCH', headers: auth, body: '{}' });
  expect(refetchedPacking()).toBe(false);
  await screenFetch('https://test.example/api/account/packing-list', { method: 'PUT', headers: auth, body: '{}' });
  expect(refetchedPacking()).toBe(true);
});

it('shows the saved copy when the server is too busy to answer', async () => {
  session(); const network = global.fetch as jest.Mock;
  const view = { headers: auth, onCached: jest.fn(), isCurrent: () => true };
  network.mockResolvedValueOnce(json([{ id: 'x' }]));
  await screenFetch(endpoint, view);
  network.mockResolvedValue(new Response('Rate exceeded.', { status: 429 }));
  const response = await screenFetch(endpoint, view);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([{ id: 'x' }]);
});
