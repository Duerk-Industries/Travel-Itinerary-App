import { visiblePlanningDetails } from './planningPrivacy';
import { formatMoney } from '../../packages/domain/src/money';
import { isFlightTransfer } from './transferCategory';
import { MapApp, buildMapUrl } from './mapLinks';
import { formatClockTime, formatTimeOfDay } from './timeFormat';

type FlightLike = {
  privateFieldsHidden?: boolean;
  currency?: string | null;
  transfer_type?: string;
  transferType?: string;
  id: string;
  departure_date?: string;
  departureDate?: string;
  departure_time?: string;
  departureTime?: string;
  arrival_date?: string | null;
  arrivalDate?: string | null;
  arrival_time?: string;
  arrivalTime?: string;
  departure_airport_code?: string;
  arrival_airport_code?: string;
  departureAirportCode?: string;
  arrivalAirportCode?: string;
  carrier?: string;
  flight_number?: string;
  flightNumber?: string;
  booking_reference?: string;
  bookingReference?: string;
  layover_location?: string;
  layover_location_code?: string;
  layover_duration?: string;
  cost?: number;
};

type LodgingLike = {
  privateFieldsHidden?: boolean;
  currency?: string | null;
  id: string;
  name: string;
  checkInDate: string;
  checkOutDate: string;
  rooms?: string;
  refundBy?: string;
  totalCost?: string;
  costPerNight?: string;
  address?: string;
};

type TourLike = {
  privateFieldsHidden?: boolean;
  currency?: string | null;
  id: string;
  name: string;
  date: string;
  startTime?: string;
  startLocation?: string;
  duration?: string;
  cost?: string;
  freeCancelBy?: string;
  bookedOn?: string;
  reference?: string;
};

type CarRentalLike = {
  currency?: string | null;
  id: string;
  pickupLocation: string;
  pickupDate: string;
  dropoffLocation: string;
  dropoffDate: string;
  vendor?: string;
  model?: string;
};

type ItineraryDetail = {
  id: string;
  day: number;
  time?: string | null;
  activity: string;
  cost?: number | null;
};

export type DetailItem = { label: string; value: string; onPress?: () => void; linkUrl?: string | null };

export type OverviewRow = {
  dayLabel: string;
  dateLabel: string;
  type: 'activity' | 'flight' | 'lodging' | 'tour' | 'rental';
  label: string;
  time?: string | null;
  meta?: any;
  detailUrl?: string | null;
  detailLabel?: string | null;
};

const parseDate = (value?: string | null): Date | null => {
  if (!value) return null;
  const text = String(value).trim();
  const parts = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const d = parts ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) : new Date(text);
  return Number.isNaN(d.valueOf()) ? null : d;
};

const toMinutes = (value?: string | null): number | null => {
  if (!value) return null;
  const match = value.match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
};

const compareByTimeThenLabel = (a: OverviewRow, b: OverviewRow) => {
  const aMinutes = toMinutes(a.time);
  const bMinutes = toMinutes(b.time);
  if (aMinutes != null && bMinutes != null && aMinutes !== bMinutes) return aMinutes - bMinutes;
  if (aMinutes != null && bMinutes == null) return -1;
  if (aMinutes == null && bMinutes != null) return 1;
  return a.label.localeCompare(b.label);
};

export const formatFriendlyDate = (dateStr?: string | null, timeStr?: string | null): string | null => {
  if (!dateStr) return null;
  const date = parseDate(dateStr);
  if (!date || Number.isNaN(date.valueOf())) return dateStr;
  const dateText = date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  if (timeStr) {
    const match = timeStr.match(/(\d{1,2}):(\d{2})/);
    if (match) {
      const withTime = new Date(date);
      withTime.setHours(Number(match[1]), Number(match[2]), 0, 0);
      const timeText = formatTimeOfDay(withTime);
      return `${dateText} at ${timeText}`;
    }
  }
  return dateText;
};

export const formatFlightSummary = (flight: FlightLike): string => {
  const transferType = (flight as any).transfer_type || (flight as any).transferType || 'Flight';
  const carrier = flight.carrier || transferType;
  const number = flight.flight_number || flight.flightNumber || '';
  const depCode = flight.departure_airport_code || flight.departureAirportCode || 'DEP';
  const arrCode = flight.arrival_airport_code || flight.arrivalAirportCode || 'ARR';
  const depTime = flight.departure_time || flight.departureTime || '??:??';
  const arrTime = flight.arrival_time || flight.arrivalTime || '??:??';
  const flightNum = number ? ` ${number}` : '';
  return `${carrier}${flightNum} from ${depCode} to ${arrCode} at ${depTime} - ${arrTime}`;
};

export const formatFlightDetails = (flight: FlightLike): DetailItem[] => {
  const details: DetailItem[] = [];
  const ground = !isFlightTransfer(flight);
  if (ground) details.push({ label: 'Type', value: (flight as any).transfer_type || (flight as any).transferType });
  details.push({ label: ground ? 'Provider' : 'Flight', value: ground ? flight.carrier || 'N/A'
    : [flight.carrier, flight.flight_number || flight.flightNumber].filter(Boolean).join(' ') || 'N/A' });
  details.push({ label: 'Departure', value: flight.departure_airport_code || flight.departureAirportCode || 'N/A' });
  details.push({ label: 'Arrival', value: flight.arrival_airport_code || flight.arrivalAirportCode || 'N/A' });
  const depDate = flight.departure_date || flight.departureDate || '';
  const arrDate = flight.arrival_date || flight.arrivalDate || '';
  details.push({
    label: 'Departure Date',
    value: formatFriendlyDate(depDate, flight.departure_time || flight.departureTime || '') || 'N/A',
  });
  const arrivalDateUsed = arrDate || depDate;
  details.push({
    label: 'Arrival Date',
    value:
      formatFriendlyDate(arrivalDateUsed, flight.arrival_time || flight.arrivalTime || '') ||
      flight.arrival_time ||
      flight.arrivalTime ||
      'N/A',
  });
  if (flight.layover_location || flight.layover_location_code) {
    details.push({
      label: 'Layover',
      value: flight.layover_location || flight.layover_location_code || 'N/A',
    });
  }
  if (flight.layover_duration) details.push({ label: 'Layover Duration', value: flight.layover_duration });
  if (flight.booking_reference || flight.bookingReference) {
    details.push({ label: 'Booking Reference', value: flight.booking_reference || flight.bookingReference || '' });
  }
  if (flight.cost != null) details.push({ label: 'Cost', value: formatMoney(Number(flight.cost), flight.currency ?? 'USD') });
  return visiblePlanningDetails(flight.privateFieldsHidden, details);
};

export const formatLodgingSummary = (lodging: LodgingLike): string => {
  if (lodging.checkInDate) return `${lodging.name} at ${lodging.checkInDate}`;
  if (lodging.checkOutDate) return `${lodging.name} at ${lodging.checkOutDate}`;
  return lodging.name;
};

export const formatLodgingDetails = (lodging: LodgingLike, mapApp: MapApp = 'google'): DetailItem[] => {
  const address = lodging.address?.trim() ?? '';
  const addressLink = address ? buildMapUrl(address, mapApp) : null;
  return visiblePlanningDetails(lodging.privateFieldsHidden, [
    { label: 'Name', value: lodging.name },
    { label: 'Check-in', value: formatFriendlyDate(lodging.checkInDate) || lodging.checkInDate || 'N/A' },
    { label: 'Check-out', value: formatFriendlyDate(lodging.checkOutDate) || lodging.checkOutDate || 'N/A' },
    { label: 'Rooms', value: lodging.rooms || 'N/A' },
    { label: 'Refund By', value: formatFriendlyDate(lodging.refundBy) || lodging.refundBy || 'N/A' },
    { label: 'Address', value: address || 'N/A', linkUrl: addressLink ?? undefined },
    { label: 'Total Cost', value: lodging.totalCost ? formatMoney(Number(lodging.totalCost), lodging.currency ?? 'USD') : 'N/A' },
    { label: 'Cost Per Night', value: lodging.costPerNight ? formatMoney(Number(lodging.costPerNight), lodging.currency ?? 'USD') : 'N/A' },
  ]);
};

export const formatTourSummary = (tour: TourLike): string => {
  const location = tour.startLocation || 'Location TBD';
  const time = tour.startTime ? ` at ${formatClockTime(tour.startTime)}` : '';
  return time ? `${tour.name}${time} at ${location}` : `${tour.name} at ${location}`;
};

export const formatTourDetails = (tour: TourLike, onOpenLocation?: (address: string) => void): DetailItem[] => {
  const location = tour.startLocation?.trim() ?? '';
  return visiblePlanningDetails(tour.privateFieldsHidden, [
    { label: 'Name', value: tour.name },
    { label: 'Date', value: formatFriendlyDate(tour.date, tour.startTime) || tour.date || 'N/A' },
    { label: 'Start Time', value: formatClockTime(tour.startTime) || 'N/A' },
    { label: 'Start Location', value: location || 'N/A', onPress: location && onOpenLocation ? () => onOpenLocation(location) : undefined },
    { label: 'Duration', value: tour.duration || 'N/A' },
    { label: 'Booking Reference', value: tour.reference || 'N/A' },
    { label: 'Booked On', value: formatFriendlyDate(tour.bookedOn) || tour.bookedOn || 'N/A' },
    { label: 'Free Cancel By', value: formatFriendlyDate(tour.freeCancelBy) || tour.freeCancelBy || 'N/A' },
    { label: 'Cost', value: tour.cost ? formatMoney(Number(tour.cost), tour.currency ?? 'USD') : 'N/A' },
  ]);
};

export const formatRentalSummary = (rental: CarRentalLike, kind: 'pickup' | 'dropoff'): string => {
  const carType = rental.model || rental.vendor || 'Rental car';
  if (kind === 'pickup') {
    return `${carType} pickup at ${rental.pickupLocation || 'Pickup location'}`;
  }
  return `Return ${carType} to ${rental.dropoffLocation || 'Dropoff location'}`;
};

export const buildOverviewRows = (params: {
  tripStartDate?: string | null;
  tripMonthLabel?: string | null;
  itineraryDetails: ItineraryDetail[];
  flights: FlightLike[];
  lodgings: LodgingLike[];
  tours: TourLike[];
  rentals?: CarRentalLike[];
}): OverviewRow[] => {
  const { tripStartDate, tripMonthLabel, itineraryDetails, flights, lodgings, tours, rentals = [] } = params;
  const startDate = parseDate(tripStartDate);

  const dayBuckets = new Map<string, { dayLabel: string; dateLabel: string; items: OverviewRow[] }>();
  const ensureBucket = (dayLabel: string, dateLabel: string) => {
    const key = `${dayLabel}-${dateLabel}`;
    if (!dayBuckets.has(key)) {
      dayBuckets.set(key, { dayLabel, dateLabel, items: [] });
    }
    return dayBuckets.get(key)!;
  };

  const getDayLabelForDate = (dateStr?: string) => {
    const date = parseDate(dateStr);
    if (!date || !startDate) return 'Day';
    const diff = Math.floor((date.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    return diff > 0 ? `Day ${diff}` : 'Day';
  };

  for (const detail of itineraryDetails) {
    const dateLabel = startDate
      ? new Date(startDate.getTime() + (detail.day - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
      : tripMonthLabel ?? `Day ${detail.day}`;
    const bucket = ensureBucket(`Day ${detail.day}`, dateLabel);
    bucket.items.push({
      dayLabel: bucket.dayLabel,
      dateLabel: bucket.dateLabel,
      type: 'activity',
      label: detail.activity,
      time: detail.time ?? null,
      meta: detail,
    });
  }

  for (const flight of flights) {
    const date = flight.departure_date || flight.departureDate;
    const bucket = ensureBucket(getDayLabelForDate(date), date || 'Date TBD');
    bucket.items.push({
      dayLabel: bucket.dayLabel,
      dateLabel: bucket.dateLabel,
      type: 'flight',
      label: formatFlightSummary(flight),
      time: flight.departure_time || flight.departureTime || null,
      meta: flight,
    });
  }

  for (const lodging of lodgings) {
    const date = lodging.checkInDate;
    const bucket = ensureBucket(getDayLabelForDate(date), date || 'Date TBD');
    bucket.items.push({
      dayLabel: bucket.dayLabel,
      dateLabel: bucket.dateLabel,
      type: 'lodging',
      label: formatLodgingSummary(lodging),
      time: null,
      meta: lodging,
    });
  }

  for (const tour of tours) {
    if (!tour.date) continue;
    const date = tour.date;
    const bucket = ensureBucket(getDayLabelForDate(date), date || 'Date TBD');
    bucket.items.push({
      dayLabel: bucket.dayLabel,
      dateLabel: bucket.dateLabel,
      type: 'tour',
      label: formatTourSummary(tour),
      time: tour.startTime || null,
      meta: tour,
    });
  }

  for (const rental of rentals) {
    if (rental.pickupDate) {
      const bucket = ensureBucket(getDayLabelForDate(rental.pickupDate), rental.pickupDate || 'Date TBD');
      bucket.items.push({
        dayLabel: bucket.dayLabel,
        dateLabel: bucket.dateLabel,
        type: 'rental',
        label: formatRentalSummary(rental, 'pickup'),
        time: null,
        meta: rental,
      });
    }
    if (rental.dropoffDate) {
      const bucket = ensureBucket(getDayLabelForDate(rental.dropoffDate), rental.dropoffDate || 'Date TBD');
      bucket.items.push({
        dayLabel: bucket.dayLabel,
        dateLabel: bucket.dateLabel,
        type: 'rental',
        label: formatRentalSummary(rental, 'dropoff'),
        time: null,
        meta: rental,
      });
    }
  }

  const orderedBuckets = Array.from(dayBuckets.values()).sort((a, b) => {
    const dateA = parseDate(a.dateLabel);
    const dateB = parseDate(b.dateLabel);
    if (dateA && dateB) return dateA.getTime() - dateB.getTime();
    return a.dateLabel.localeCompare(b.dateLabel);
  });

  const categoryOrder: OverviewRow['type'][] = ['activity', 'flight', 'lodging', 'tour', 'rental'];
  const rows: OverviewRow[] = [];
  let currentDayNumber = 1;
  const dayMs = 24 * 60 * 60 * 1000;
  const firstBucketDate = orderedBuckets.length ? parseDate(orderedBuckets[0].dateLabel) : null;
  let currentDate: Date | null = startDate ? new Date(startDate) : firstBucketDate;

  const addFreeDay = (dayNumber: number, date: Date) => {
    const dateLabel = date.toISOString().slice(0, 10);
    rows.push({
      dayLabel: `Day ${dayNumber}`,
      dateLabel,
      type: 'activity',
      label: 'Free Day',
      time: null,
      meta: { day: dayNumber },
    });
  };

  for (const bucket of orderedBuckets) {
    const bucketDate = parseDate(bucket.dateLabel);
    if (currentDate && bucketDate) {
      while (bucketDate.getTime() - currentDate.getTime() >= dayMs) {
        addFreeDay(currentDayNumber, currentDate);
        currentDayNumber++;
        currentDate = new Date(currentDate.getTime() + dayMs);
      }
      bucket.dayLabel = `Day ${currentDayNumber}`;
      // Normalize all items to the reassigned day/date
      bucket.items = bucket.items.map((item) => ({
        ...item,
        dayLabel: bucket.dayLabel,
        dateLabel: bucket.dateLabel,
      }));
      currentDate = new Date(bucketDate.getTime() + dayMs);
    }

    const grouped: Record<string, OverviewRow[]> = {};
    bucket.items.forEach((item) => {
      const key = item.type;
      grouped[key] = grouped[key] ?? [];
      grouped[key].push(item);
    });
    for (const type of categoryOrder) {
      const items = grouped[type] ?? [];
      items.sort(compareByTimeThenLabel);
      rows.push(...items);
    }
    currentDayNumber++;
  }

  return rows;
};
