/** @jest-environment node */
import { ScreenCache } from '../cache/screenCache';
import { registerScreenSession } from '../cache/screenSession';
import { isCurrentHttpView } from '../cache/httpViews';
import { fetchCarRentalsForTrip } from '../tabs/carRentals';
import { fetchLodgingsApi } from '../tabs/lodging';

jest.mock('../cache/screenCacheStorage', () => ({ read: jest.fn(async () => null), write: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) }));
const backendUrl = 'https://test.example';
let cache: ScreenCache; let unregister: () => void;
beforeEach(() => {
  cache = new ScreenCache({ userId: 'alex', environment: backendUrl }); cache.start();
  unregister = registerScreenSession(cache, 'session-a');
  global.fetch = jest.fn(async () => new Response(JSON.stringify([{ id: 'item-1' }]), { status: 200 })) as jest.Mock;
});
afterEach(async () => { unregister(); await cache.erase(); });
const registered = (path: string) => {
  const query = cache.client.getQueryCache().find({ queryKey: ['http', path] });
  return query ? isCurrentHttpView(cache, query) : false;
};

// A refetch after a save must not take over (or keep polling for) the screen that shows the list.
test('trip-item helpers register a cached view only when the caller supplies onCached and isCurrent', async () => {
  const apply = jest.fn();
  await fetchCarRentalsForTrip({ backendUrl, activeTripId: 'trip-a', token: 'session-a', onCached: apply, isCurrent: () => true });
  expect(registered('/api/car-rentals?tripId=trip-a')).toBe(true);

  await fetchCarRentalsForTrip({ backendUrl, activeTripId: 'trip-b', token: 'session-a' });
  expect(registered('/api/car-rentals?tripId=trip-b')).toBe(false);

  await fetchLodgingsApi(backendUrl, 'trip-c', 'session-a');
  expect(registered('/api/lodgings?tripId=trip-c')).toBe(false);
});

test('a post-save refetch without onCached leaves the main screen receiving background updates', async () => {
  const main = jest.fn();
  await fetchCarRentalsForTrip({ backendUrl, activeTripId: 'trip-a', token: 'session-a', onCached: main, isCurrent: () => true });
  await fetchCarRentalsForTrip({ backendUrl, activeTripId: 'trip-a', token: 'session-a' });
  main.mockClear();
  await cache.client.refetchQueries({ predicate: query => isCurrentHttpView(cache, query) });
  expect(main).toHaveBeenCalledWith([expect.objectContaining({ id: 'item-1' })]);
});
