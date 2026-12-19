jest.mock('../../src/db', () => ({ getAirportByIataCode: jest.fn() }));
jest.mock('../../src/services/tripTimezoneService', () => ({ resolveTripTimezone: jest.fn(), timezoneForCoordinates: jest.fn() }));
import * as db from '../../src/db';
import { resolveTripTimezone, timezoneForCoordinates } from '../../src/services/tripTimezoneService';
import { localClock, tripClock } from '../../src/agents/core/tripClock';
import type { Flight } from '../../src/types';

it('uses the destination day across the date line and DST boundaries', () => {
  expect(localClock(new Date('2027-01-01T01:30:00Z'), 'America/Los_Angeles')).toEqual({ date: '2026-12-31', time: '17:30' });
  expect(localClock(new Date('2027-01-01T18:30:00Z'), 'Asia/Tokyo')).toEqual({ date: '2027-01-02', time: '03:30' });
  expect(localClock(new Date('2027-03-14T07:30:00Z'), 'America/New_York').time).toBe('03:30');
});
it('uses the latest arrived destination, excluding cancelled and future flights', async () => {
  (db.getAirportByIataCode as jest.Mock).mockImplementation(async code => ({ lat: code === 'JFK' ? 40 : 35, lng: code === 'JFK' ? -74 : 139 }));
  (timezoneForCoordinates as jest.Mock).mockImplementation(lat => lat === 40 ? 'America/New_York' : 'Asia/Tokyo');
  const flights = [
    { arrivalAirportCode: 'JFK', arrivalDate: '2027-04-12', arrivalTime: '09:00', status: 'Booked' },
    { arrivalAirportCode: 'NRT', arrivalDate: '2027-04-14', arrivalTime: '12:00', status: 'Booked' },
    { arrivalAirportCode: 'NRT', arrivalDate: '2027-04-13', arrivalTime: '12:00', status: 'Cancelled' },
  ] as Flight[];
  expect(await tripClock('trip', 'user', flights, new Date('2027-04-13T15:00:00Z'))).toMatchObject({ timezone: 'America/New_York', date: '2027-04-13', timezoneSource: 'arrival' });
});
it('labels UTC fallback and honors an explicit trip timezone', async () => {
  (resolveTripTimezone as jest.Mock).mockResolvedValue(null);
  expect(await tripClock('trip', 'user', [], new Date('2027-01-01T00:00:00Z'))).toMatchObject({ timezone: 'UTC', timezoneSource: 'utc_fallback' });
  expect(await tripClock('trip', 'user', [], new Date('2027-01-01T00:00:00Z'), 'Pacific/Honolulu')).toMatchObject({ date: '2026-12-31', timezoneSource: 'override' });
});
