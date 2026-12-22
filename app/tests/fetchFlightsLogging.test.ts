/**
 * @jest-environment jsdom
 */
import { fetchFlightsForTrip } from '../tabs/transfers';

const load = () => fetchFlightsForTrip({ backendUrl: 'https://test.example', activeTripId: 'trip-a', token: 'session-a' });

test('logs a failed load, but not one cancelled by changing page', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  global.fetch = jest.fn().mockRejectedValueOnce(Object.assign(new Error('old'), { name: 'AbortError' })).mockRejectedValueOnce(new Error('offline')) as jest.Mock;
  await expect(load()).rejects.toMatchObject({ name: 'AbortError' });
  expect(log).not.toHaveBeenCalled();
  await expect(load()).rejects.toThrow('offline');
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
});
