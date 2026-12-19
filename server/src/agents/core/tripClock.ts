import * as db from '../../db';
import { resolveTripTimezone, timezoneForCoordinates } from '../../services/tripTimezoneService';
import { validTimezone } from '../../services/notificationTiming';
import type { Flight } from '../../types';

export const localClock = (instant: Date, timezone: string) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
};

/** Resolve offline, without interpreting the server or browser timezone as the destination. */
export const tripClock = async (tripId: string, userId: string, flights: Flight[], now = new Date(), override?: string) => {
  if (override && validTimezone(override)) return { ...localClock(now, override), timezone: override, timezoneSource: 'override' as const };
  const arrivals = flights.filter(f => f.status !== 'Cancelled' && f.arrivalAirportCode)
    .sort((a, b) => `${b.arrivalDate ?? b.departureDate} ${b.arrivalTime ?? ''}`.localeCompare(`${a.arrivalDate ?? a.departureDate} ${a.arrivalTime ?? ''}`));
  for (const flight of arrivals.slice(0, 20)) {
    const airport = await db.getAirportByIataCode(flight.arrivalAirportCode!).catch(() => null);
    if (!airport || airport.lat == null || airport.lng == null || (!airport.lat && !airport.lng)) continue;
    const timezone = timezoneForCoordinates(airport.lat, airport.lng);
    if (!timezone) continue;
    const local = localClock(now, timezone);
    const arrival = `${String(flight.arrivalDate ?? flight.departureDate).slice(0, 10)} ${flight.arrivalTime ?? '23:59'}`;
    if (arrival <= `${local.date} ${local.time}`) return { ...local, timezone, timezoneSource: 'arrival' as const };
  }
  const known = await resolveTripTimezone(tripId, userId).catch(() => null);
  const timezone = known && validTimezone(known) ? known : 'UTC';
  return { ...localClock(now, timezone), timezone, timezoneSource: known && validTimezone(known) ? 'trip' as const : 'utc_fallback' as const };
};
