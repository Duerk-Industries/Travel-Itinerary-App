import { ensureUserCanReadTrip } from '../db';

type PlanningKind = 'transfer' | 'lodging' | 'activity' | 'car_rental';

// Follower views describe the itinerary, never the underlying booking. Keep this
// allowlist at the serialization boundary, after image/rating enrichment.
const common = ['id', 'tripId', 'trip_id', 'status', 'lat', 'lng', 'geoCity', 'coordinateSource', 'averageRating', 'ratingCount'];
const fields: Record<PlanningKind, readonly string[]> = {
  transfer: ['transferType', 'departureDate', 'arrivalDate', 'departureTime', 'arrivalTime', 'departureLocation', 'departure_location', 'arrivalLocation', 'arrival_location', 'departureAirportCode', 'departure_airport_code', 'arrivalAirportCode', 'arrival_airport_code', 'departureAirportLabel', 'arrivalAirportLabel', 'departureLat', 'departureLng', 'arrivalLat', 'arrivalLng', 'layoverLocation', 'layover_location', 'layoverLocationCode', 'layover_location_code', 'layoverDuration', 'layover_duration', 'carrier', 'flightNumber'],
  lodging: ['name', 'checkInDate', 'check_in_date', 'checkOutDate', 'check_out_date', 'checkInTime', 'checkOutTime', 'address', 'placeId', 'place_id', 'imageUrl'],
  activity: ['name', 'activityType', 'date', 'startLocation', 'startTime', 'duration', 'nearLodgingId', 'dayPosition', 'dayOrderPinned', 'catalogId', 'photoSource'],
  car_rental: ['vendor', 'model', 'pickupLocation', 'pickupDate', 'pickupTime', 'dropoffLocation', 'dropoffDate', 'dropoffTime', 'dropoffLat', 'dropoffLng'],
};

export const followerPlanningResponse = async (userId: string, kind: PlanningKind, items: readonly unknown[]): Promise<unknown[]> => {
  const access = new Map<string, Awaited<ReturnType<typeof ensureUserCanReadTrip>>>();
  const result: unknown[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const tripId = String(row.tripId ?? row.trip_id ?? '');
    if (!tripId) continue;
    if (!access.has(tripId)) access.set(tripId, await ensureUserCanReadTrip(tripId, userId));
    const permission = access.get(tripId);
    if (!permission) continue;
    if (permission.access === 'member') { result.push(item); continue; }
    const projection: Record<string, unknown> = { privateFieldsHidden: true };
    for (const key of [...common, ...fields[kind]]) {
      const value = row[key];
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) projection[key] = value;
    }
    if (kind === 'activity' && row.image && typeof row.image === 'object') {
      const image = row.image as Record<string, unknown>;
      projection.image = Object.fromEntries(['url', 'credit', 'pageUrl'].filter(key => typeof image[key] === 'string').map(key => [key, image[key]]));
    }
    result.push(projection);
  }
  return result;
};
