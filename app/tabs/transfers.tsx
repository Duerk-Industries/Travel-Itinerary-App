import { screenFetch as fetch } from '../cache/screenFetch';
import { formatMoney, amountInTripCurrency } from '../../packages/domain/src/money';
import IconText from '../components/IconText';
import { useLayoutBreakpoints } from '../hooks/useLayoutBreakpoints';
import TransferSummaryCard from '../components/TransferSummaryCard';
import { layoutMetrics, resolveComponentTheme as resolveStyleTheme, themeStyle, getAppTheme as getStyleTheme, type AppTheme } from '../theme/theme';


import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { singlePayerIds } from '../utils/payerSelection';
import { FlightDetailsDialog, GroundTransferDetailsDialog } from '../components/TransferDetailsDialog';
import { TRANSFER_TYPES as CANONICAL_TRANSFER_TYPES, normalizeTransferType } from '../utils/transferTypes';
import type { TransferMode } from '../../server/src/types';
import TransferDirections from '../components/TransferDirections';
import type { MapApp } from '../utils/mapLinks';
import HotelAddressPicker from '../components/HotelAddressPicker';
import { transferLocationFieldLabel, transferLocationLabel, type TransferActivity, type TransferHotel } from '../utils/transferHotels';
import { isFlightTransfer } from '../utils/transferCategory';
import { airportDisplayForCode } from '../utils/airportDisplay';
import type { PlanningCoordinates } from '../../server/src/types';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View, type ViewStyle } from 'react-native';
import { SharedScrollView as ScrollView } from '../components/SharedScrollView';
import Modal from '../components/KeyboardAwareModal';
import HorizontalTableScroll from '../components/HorizontalTableScroll';
import DropdownOptionButton from '../components/DropdownOptionButton';
import { formatDateLong } from '../utils/formatDateLong';
import { sanitizeCostInput } from '../utils/sanitizeCost';
import { normalizeDateString } from '../utils/normalizeDateString';
import { FlightEditingForm, GroundTransferEditingForm } from '../components/TransferEditingForm';
import { toWebStyle } from '../utils/webStyle';
import { buildMemberDisplayLookup, formatTravelerListDisplay } from '../utils/memberDisplay';
import { normalizeTimeInput } from '../utils/normalizeTimeInput';
import { formatRating, normalizeRatingFields } from '../utils/votes';
import { ItemRating } from '../components/StarRating';
import EditableDataGrid, { type GridCellError, type GridColumn } from '../components/EditableDataGrid';
import DateField from '../components/DateField';

import { fixedTableColumn } from '../utils/tableColumns';
import CsvTransferControls from '../components/CsvTransferControls';
import { startItemSaveTask } from '../utils/analytics/track';
import { formatClockTime } from '../utils/timeFormat';
import {
  ITINERARY_STATUSES,
  DEFAULT_NEW_ITINERARY_STATUS,
  LEGACY_ITINERARY_STATUS,
  type ItineraryStatus,
  normalizeItineraryStatus,
  shouldRelaxRequiredFields,
} from '../utils/itineraryStatus';

export interface Flight {
  privateFieldsHidden?: boolean;
  conversionCurrency?: string | null;
  conversionStatus?: 'converted' | 'unresolved';
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  currency?: string | null;
  departureLat?: number | null; departureLng?: number | null; arrivalLat?: number | null; arrivalLng?: number | null;
  id: string;
  status?: ItineraryStatus;
  transfer_type?: TransferType;
  transferType?: TransferType;
  netVotes?: number;
  userVote?: -1 | 1 | null;
  averageRating?: number | null;
  ratingCount?: number;
  userStars?: number | null;
  passenger_name: string;
  passenger_ids?: string[];
  arrival_date?: string | null;
  trip_id: string;
  departure_date: string;
  departure_location?: string;
  departure_airport_code?: string;
  departure_time: string;
  arrival_location?: string;
  arrival_airport_code?: string;
  layover_location?: string;
  layover_location_code?: string;
  layover_duration?: string;
  arrival_time: string;
  cost: number;
  carrier: string;
  flight_number: string;
  booking_reference: string;
  paid_by?: string[];
  paidBy?: string[];
  passengerInGroup?: boolean;
  departure_airport_label?: string;
  arrival_airport_label?: string;
  layover_airport_label?: string;
  departureAirportLabel?: string;
  arrivalAirportLabel?: string;
  layoverAirportLabel?: string;
}

export type TransferType = TransferMode;
export const TRANSFER_TYPES: TransferType[] = [...CANONICAL_TRANSFER_TYPES];

export type FlightDraft = {
  status: ItineraryStatus;
  transferType: TransferType;
  passengerName: string;
  passengerIds: string[];
  departureDate: string;
  arrivalDate: string;
  departureLocation: string;
  departureAirportCode: string;
  departureTime: string;
  arrivalLocation: string;
  arrivalAirportCode: string;
  layoverLocation: string;
  layoverLocationCode: string;
  layoverDuration: string;
  arrivalTime: string;
  cost: string;
  carrier: string;
  flightNumber: string;
  bookingReference: string;
  paidBy: string[];
};

export type FlightEditDraft = {
  status: ItineraryStatus;
  transferType: TransferType;
  passengerName: string;
  passengerIds: string[];
  departureDate: string;
  arrivalDate: string;
  departureLocation: string;
  departureAirportCode: string;
  departureTime: string;
  arrivalLocation: string;
  arrivalAirportCode: string;
  layoverLocation: string;
  layoverLocationCode: string;
  layoverDuration: string;
  arrivalTime: string;
  cost: string;
  carrier: string;
  flightNumber: string;
  bookingReference: string;
  paidBy: string[];
};

export type FlightCreateDraft = {
  status: ItineraryStatus;
  transferType: TransferType;
  passengerName: string;
  passengerIds: string[];
  departureLocation?: string;
  departureDate: string;
  arrivalDate: string;
  arrivalLocation?: string;
  departureAirportCode: string;
  departureTime: string;
  arrivalAirportCode: string;
  arrivalTime: string;
  layoverLocation: string;
  layoverLocationCode: string;
  layoverDuration: string;
  cost: string;
  carrier: string;
  flightNumber: string;
  bookingReference: string;
};

export const filterAirportOptionLabels = (options: string[], query: string): string[] => {
  const airportSuggestionLimit = 20;
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return options.slice(0, airportSuggestionLimit);
  return options.filter((opt) => opt.toLowerCase().includes(normalizedQuery)).slice(0, airportSuggestionLimit);
};

/**
 * Edit forms need a usable airport query even for legacy records that stored
 * only the IATA code, while newer API responses may also include a display
 * label. Prefer the label, then the stored location, then the code.
 */
export const getFlightLocationForEdit = (
  location?: unknown,
  label?: unknown,
  code?: unknown
): string => {
  for (const value of [label, location, code]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

const isValidTime = (value: string): boolean => {
  const match = value.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours >= 0 && hours < 24 && minutes >= 0 && minutes < 60;
};

export const createInitialFlightCreateDraft = (): FlightCreateDraft => ({
  status: DEFAULT_NEW_ITINERARY_STATUS,
  transferType: 'Flight',
  passengerName: '',
  passengerIds: [],
  departureDate: new Date().toISOString().slice(0, 10),
  arrivalDate: new Date().toISOString().slice(0, 10),
  departureAirportCode: '',
  departureTime: '',
  arrivalAirportCode: '',
  arrivalTime: '',
  layoverLocation: '',
  layoverLocationCode: '',
  layoverDuration: '',
  cost: '',
  carrier: '',
  flightNumber: '',
  bookingReference: '',
});

export type GroupMemberOption = {
  id: string;
  userId?: string | null;
  guestName?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
   status?: 'active' | 'pending' | 'removed';
   removedAt?: string | null;
};

export type Trip = {
  id: string;
  groupId: string;
  groupName: string;
  name: string;
  description?: string | null;
  destination?: string | null;
  locationIds?: string[];
  mustSeeAttractions?: string[];
  departureCity?: string | null;
  departureLocation?: string | null;
  departureAirport?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  startMonth?: number | null;
  startYear?: number | null;
  durationDays?: number | null;
  currency?: string | null;
  createdAt: string;
};

export const createInitialFlightState = (): FlightDraft => ({
  status: DEFAULT_NEW_ITINERARY_STATUS,
  transferType: 'Flight',
  passengerName: '',
  passengerIds: [],
  departureDate: new Date().toISOString().slice(0, 10),
  arrivalDate: new Date().toISOString().slice(0, 10),
  departureLocation: '',
  departureAirportCode: '',
  departureTime: '08:00',
  arrivalLocation: '',
  arrivalAirportCode: '',
  layoverLocation: '',
  layoverLocationCode: '',
  layoverDuration: '',
  arrivalTime: '10:00',
  cost: '',
  carrier: '',
  flightNumber: '',
  bookingReference: '',
  paidBy: [],
});

export const canonicalizeMemberSelectionIds = (
  ids: string[] | null | undefined,
  members: Array<Pick<GroupMemberOption, 'id' | 'userId'>>
): string[] => {
  if (!Array.isArray(ids) || !ids.length) return [];
  const memberById = new Map(members.map((member) => [String(member.id), String(member.id)]));
  const memberByUserId = new Map(
    members
      .filter((member) => member.userId)
      .map((member) => [String(member.userId), String(member.id)])
  );
  return Array.from(
    new Set(
      ids
        .map((id) => String(id))
        .map((id) => memberById.get(id) ?? memberByUserId.get(id) ?? id)
        .filter((id) => memberById.has(id))
    )
  );
};

const getDefaultFlightDates = (trip?: Trip): { departureDate: string; arrivalDate: string } | null => {
  if (!trip) return null;
  const normalizedStart = normalizeDateString(trip.startDate ?? '');
  if (normalizedStart) {
    return { departureDate: normalizedStart, arrivalDate: normalizedStart };
  }
  if (trip.startYear && trip.startMonth) {
    const month = String(trip.startMonth).padStart(2, '0');
    const date = `${trip.startYear}-${month}-01`;
    return { departureDate: date, arrivalDate: date };
  }
  return null;
};

const getDefaultFlightDepartureLocation = (trip?: Trip): string | null => {
  if (!trip) return null;
  const raw =
    (trip as Trip)?.departureCity ??
    (trip as Trip)?.departureLocation ??
    (trip as Trip)?.departureAirport ??
    '';
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length ? trimmed : null;
};

export const createFlightDraftForTrip = (trip?: Trip, defaultPayerId?: string | null): FlightEditDraft => {
  const draft = createInitialFlightState() as FlightEditDraft;
  const dateDefaults = getDefaultFlightDates(trip);
  if (dateDefaults) {
    draft.departureDate = dateDefaults.departureDate;
    draft.arrivalDate = dateDefaults.arrivalDate;
  }
  const locationDefault = getDefaultFlightDepartureLocation(trip);
  if (locationDefault) {
    draft.departureLocation = locationDefault;
  }
  if (defaultPayerId) {
    draft.paidBy = [defaultPayerId];
  }
  return draft;
};

export const buildFlightPayload = (flight: FlightEditDraft, tripId?: string | null, defaultPayerId?: string | null) => {
  const trim = (v: string | null | undefined) => (v ?? '').trim();
  const departureDate = normalizeDateString(trim(flight.departureDate)) || new Date().toISOString().slice(0, 10);
  const arrivalDate = normalizeDateString(trim((flight as any).arrivalDate)) || departureDate;
  const departureTime = normalizeTimeInput(flight.departureTime);
  const arrivalTime = normalizeTimeInput(flight.arrivalTime);
  const departureLocation = trim(flight.departureLocation) || trim(flight.departureAirportCode);
  const arrivalLocation = trim(flight.arrivalLocation) || trim(flight.arrivalAirportCode);
  const layoverLocation = trim(flight.layoverLocation);
  const layoverLocationCode = trim(flight.layoverLocationCode);
  const passengerIds = Array.isArray(flight.passengerIds) ? flight.passengerIds.filter(Boolean) : [];
  return {
    status: normalizeItineraryStatus(flight.status, DEFAULT_NEW_ITINERARY_STATUS),
    transferType: normalizeTransferType(flight.transferType),
    passengerName: trim(flight.passengerName) || 'Traveler',
    passengerIds,
    departureDate,
    departureLocation,
    departureAirportCode: trim(flight.departureAirportCode) || departureLocation,
    departureTime: departureTime || '00:00',
    arrivalLocation,
    arrivalAirportCode: trim(flight.arrivalAirportCode) || arrivalLocation,
    layoverLocation,
    layoverLocationCode,
    layoverDuration: trim(flight.layoverDuration),
    arrivalDate,
    arrivalTime: arrivalTime || '00:00',
    cost: Number(sanitizeCostInput(flight.cost)) || 0,
    carrier: trim(flight.carrier),
    flightNumber: trim(flight.flightNumber),
    bookingReference: trim(flight.bookingReference),
    paidBy: singlePayerIds(flight.paidBy, defaultPayerId),
    ...(tripId ? { tripId } : {}),
  };
};

export const buildFlightPayloadForCreate = (
  draft: FlightCreateDraft | FlightEditDraft,
  tripId?: string | null,
  defaultPayerId?: string | null
): { payload?: any; error?: string } => {
  if (!tripId) return { error: 'Select an active trip before adding a transfer.' };
  const status = normalizeItineraryStatus((draft as FlightEditDraft).status, DEFAULT_NEW_ITINERARY_STATUS);
  const departureDate = (draft as FlightEditDraft).departureDate?.trim();
  const departureTime = normalizeTimeInput((draft as FlightEditDraft).departureTime);
  const arrivalTime = normalizeTimeInput((draft as FlightEditDraft).arrivalTime);
  const relaxed = shouldRelaxRequiredFields(status);
  if (!relaxed && !departureDate) return { error: 'Departure date is required.' };
  if (!relaxed && (!departureTime || !arrivalTime)) return { error: 'Departure and arrival times are required.' };
  if ((departureTime && !isValidTime(departureTime)) || (arrivalTime && !isValidTime(arrivalTime))) {
    return { error: 'Enter valid departure and arrival times (HH:MM).' };
  }
  if (!relaxed && (!Array.isArray(draft.passengerIds) || draft.passengerIds.filter(Boolean).length === 0)) {
    return { error: 'Select at least one passenger' };
  }
  const payload = buildFlightPayload(draft as FlightEditDraft, tripId, defaultPayerId);
  return { payload };
};

export const createFlightForTrip = async (params: {
  backendUrl: string;
  headers: Record<string, string>;
  draft: FlightCreateDraft;
  tripId: string | null;
  defaultPayerId?: string | null;
}): Promise<{ ok: boolean; error?: string }> => {
  const { backendUrl, headers, draft, tripId, defaultPayerId } = params;
  const { payload, error } = buildFlightPayloadForCreate(draft, tripId, defaultPayerId);
  if (error || !payload) return { ok: false, error };
  const res = await startItemSaveTask('transfers', false, tripId).request(`${backendUrl}/api/transfers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || 'Unable to save flight' };
  return { ok: true };
};

export const removeFlightApi = async (
  backendUrl: string,
  headers: Record<string, string>,
  id: string
): Promise<{ ok: boolean; error?: string }> => {
  const res = await fetch(`${backendUrl}/api/transfers/${id}`, { method: 'DELETE', headers });
  if (!res.ok) {
    let data: any = {};
    try {
      data = await res.json();
    } catch {
      // ignore
    }
    return { ok: false, error: data.error || 'Unable to delete flight' };
  }
  return { ok: true };
};

export const normalizeFlightFromApi = (f: any): Flight => ({
  departureLat: f.departureLat, departureLng: f.departureLng, arrivalLat: f.arrivalLat, arrivalLng: f.arrivalLng,
  ...f,
  status: normalizeItineraryStatus(f.status, LEGACY_ITINERARY_STATUS),
  transfer_type: normalizeTransferType(f.transfer_type || f.transferType),
  transferType: normalizeTransferType(f.transferType || f.transfer_type),
  netVotes: Number(f.netVotes ?? 0) || 0,
  userVote: f.userVote === 1 || f.userVote === -1 ? f.userVote : null,
  ...normalizeRatingFields(f),
  passenger_name: f.passenger_name ?? f.passengerName ?? '',
  passenger_ids: Array.isArray(f.passenger_ids)
    ? f.passenger_ids
    : Array.isArray(f.passengerIds)
      ? f.passengerIds
      : [],
  // Plain YYYY-MM-DD; a full timestamp (Postgres/in-memory DATE columns) would otherwise be
  // read in local time and land on the previous day in US time zones.
  departure_date: normalizeDateString(f.departure_date ?? f.departureDate ?? ''),
  departureDate: normalizeDateString(f.departureDate ?? f.departure_date ?? ''),
  arrival_date: (f.arrival_date ?? f.arrivalDate) ? normalizeDateString(f.arrival_date ?? f.arrivalDate) : null,
  departure_location: f.departure_location ?? f.departureLocation ?? '',
  arrival_location: f.arrival_location ?? f.arrivalLocation ?? '',
  layover_location: f.layover_location ?? f.layoverLocation ?? '',
  layover_location_code: f.layover_location_code ?? f.layoverLocationCode ?? '',
  layover_duration: f.layover_duration ?? f.layoverDuration ?? '',
  departure_airport_code: f.departure_airport_code ?? f.departureAirportCode ?? '',
  arrival_airport_code: f.arrival_airport_code ?? f.arrivalAirportCode ?? '',
  layover_airport_code: f.layover_airport_code ?? f.layoverAirportCode ?? '',
  departure_time: normalizeTimeInput(f.departure_time ?? f.departureTime, String(f.departure_time ?? f.departureTime ?? '')),
  arrival_time: normalizeTimeInput(f.arrival_time ?? f.arrivalTime, String(f.arrival_time ?? f.arrivalTime ?? '')),
  carrier: f.carrier ?? '',
  flight_number: f.flight_number ?? f.flightNumber ?? '',
  booking_reference: f.booking_reference ?? f.bookingReference ?? '',
  paidBy: Array.isArray(f.paidBy)
    ? f.paidBy
    : Array.isArray(f.paid_by)
      ? f.paid_by
      : [],
  paid_by: Array.isArray(f.paid_by)
    ? f.paid_by
    : Array.isArray(f.paidBy)
      ? f.paidBy
      : [],
  arrivalDate: (f.arrival_date ?? f.arrivalDate) ? normalizeDateString(f.arrival_date ?? f.arrivalDate) : null,
});

export const fetchFlightsForTrip = async ({
  backendUrl,
  activeTripId,
  token,
  onCached,
  isCurrent,
  freshOnly,
  onUnavailable,
}: {
  backendUrl: string;
  activeTripId: string | null;
  token?: string | null;
  onCached?: (items: Flight[]) => void;
  isCurrent?: () => boolean;
  freshOnly?: boolean;
  onUnavailable?: () => void;
}): Promise<Flight[]> => {
  if (!activeTripId || !token) return [];
  try {
    const res = await fetch(`${backendUrl}/api/transfers?tripId=${activeTripId}`, {
      headers: { Authorization: `Bearer ${token}` },
    ...(freshOnly ? { cache: 'no-store' as const } : {}),
    isCurrent,
    onUnavailable: () => { if (onUnavailable) onUnavailable(); else onCached?.([]); },
    onCached: onCached ? raw => { if (Array.isArray(raw)) onCached(raw.map(normalizeFlightFromApi)); } : undefined,
    });
    if (!res.ok) { if ([401, 402, 403, 404].includes(res.status)) (onUnavailable ? onUnavailable() : onCached?.([])); throw new Error('Unable to load trip details'); }
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('Invalid trip details response');
    return (data as any[]).map((f) => normalizeFlightFromApi(f));
  } catch (err) {
    // Changing page or trip cancels this on purpose; only real failures are worth logging.
    if ((err as Error)?.name !== 'AbortError') console.error('Failed to fetch flights', err);
    throw err;
  }
};

type FlightsTabProps = {
  mapApp?: MapApp;
  transferScope?: 'all' | 'flights' | 'ground';
  compactTransferCards?: boolean;
  lodgings?: TransferHotel[];
  activities?: TransferActivity[];
  backendUrl: string;
  userToken: string | null;
  activeTripId: string | null;
  flights: Flight[];
  setFlights: React.Dispatch<React.SetStateAction<Flight[]>>;
  groupMembers: GroupMemberOption[];
  defaultPayerId: string | null;
  formatMemberName: (member: GroupMemberOption) => string;
  payerName: (id: string) => string;
  headers: Record<string, string>;
  jsonHeaders: Record<string, string>;
  findActiveTrip: () => Trip | undefined;
  fetchGroupMembersForActiveTrip: () => Promise<void>;
  styles: Record<string, any>;
  airportOptions: string[];
  onSearchAirports: (q: string) => Promise<void> | void;
  externalEditFlightId?: string | null;
  onExternalEditHandled?: () => void;
  onDataChanged?: () => void;
  showList?: boolean;
  mode?: 'live' | 'wizard';
  readOnly?: boolean; // Prop added for read-only viewing of followed trips
  modalOverlayStyle?: Record<string, any>;
  modalCardStyle?: Record<string, any>;
  theme?: AppTheme;
  // Kill switch for row-tap-to-edit + sticky identity/actions columns
  // (implementation-plan-ux-remediation.md, Initiative A). Defaults to `true`
  // so existing callers that don't pass it (e.g. tests, the wizard's internal
  // usage) keep today's behavior; App.tsx wires this to the
  // feature_tap_to_edit_tables flag for the live table view.
  featureTapToEditTables?: boolean;
  // Ground-transfer CSV import/export (the Ground Transfers page only; flights are never imported from CSV).
  featureGroundTransferCsvImport?: boolean;
  featureGroundTransferCsvExport?: boolean;
  /** Server-decided: paste-a-confirmation parsing is a Premium option. Defaults on so isolated renders keep the button; the server enforces. */
  pasteParsingAllowed?: boolean;
};

type Airport = {
  name: string;
  city?: string;
  country?: string;
  iata_code?: string;
};

const AIRPORT_SUGGESTION_LIMIT = 20;

const fallbackAirports: Airport[] = [
  { name: 'John F. Kennedy International', city: 'New York', country: 'USA', iata_code: 'JFK' },
  { name: 'Los Angeles International', city: 'Los Angeles', country: 'USA', iata_code: 'LAX' },
  { name: 'Chicago O Hare International', city: 'Chicago', country: 'USA', iata_code: 'ORD' },
  { name: 'London Heathrow', city: 'London', country: 'UK', iata_code: 'LHR' },
  { name: 'Paris Charles de Gaulle', city: 'Paris', country: 'France', iata_code: 'CDG' },
  { name: 'Frankfurt Airport', city: 'Frankfurt', country: 'Germany', iata_code: 'FRA' },
  { name: 'Tokyo Haneda', city: 'Tokyo', country: 'Japan', iata_code: 'HND' },
  { name: 'Dubai International', city: 'Dubai', country: 'UAE', iata_code: 'DXB' },
];

const columns: { key: keyof Flight | 'actions' | 'costPerPerson' | 'rating'; label: string; minWidth?: number }[] = [
  { key: 'passenger_name', label: 'Passenger', minWidth: 130 },
  { key: 'status', label: 'Status', minWidth: 120 },
  { key: 'transfer_type', label: 'Type', minWidth: 120 },
  { key: 'rating', label: 'Rating', minWidth: 160 },
  { key: 'departure_date', label: 'Departure Date' },
  { key: 'departure_location', label: 'Departure Location' },
  { key: 'departure_time', label: 'Departure Time' },
  { key: 'arrival_date', label: 'Arrival Date' },
  { key: 'arrival_location', label: 'Arrival Location' },
  { key: 'arrival_time', label: 'Arrival Time' },
  { key: 'layover_duration', label: 'Layover' },
  { key: 'cost', label: 'Cost' },
  { key: 'costPerPerson', label: 'Cost / Person', minWidth: 140 },
  { key: 'carrier', label: 'Airline' },
  { key: 'flight_number', label: 'Flight Number' },
  { key: 'booking_reference', label: 'Booking Ref' },
  { key: 'paidBy', label: 'Paid by' },
  // Wide enough for Details, Edit and Delete side by side; narrower pushed Delete out of the cell.
  { key: 'actions', label: 'Actions', minWidth: 240 },
];

// Ground transfers lead with when and where, in this order; every other column keeps its place after them.
const GROUND_LEADING_COLUMNS = ['departure_date', 'departure_time', 'departure_location', 'arrival_location', 'arrival_date', 'arrival_time'];
const withGroundLeadingColumns = <T extends { key: string }>(cols: T[]): T[] => [
  ...GROUND_LEADING_COLUMNS.flatMap((key) => cols.filter((column) => column.key === key)),
  ...cols.filter((column) => !GROUND_LEADING_COLUMNS.includes(column.key)),
];

const FLIGHT_TABLE_COLUMN_ORDER = ['departure_date', 'departure_location', 'departure_time', 'arrival_date', 'arrival_location', 'arrival_time',
  'status', 'booking_reference', 'carrier', 'flight_number', 'layover_duration', 'passenger_name', 'cost', 'costPerPerson', 'actions'];
const withFlightColumns = <T extends { key: string; label: string }>(cols: T[]): T[] =>
  FLIGHT_TABLE_COLUMN_ORDER.flatMap(key => cols.filter(column => column.key === key))
    .map(column => column.key === 'costPerPerson' ? { ...column, label: 'Cost/Person' } : column);

// Shrinks the Edit/Delete buttons in the transfers table down to roughly
// one line of text tall, instead of the app-wide button paddings meant for standalone buttons.
const COMPACT_ACTION_BUTTON: ViewStyle = themeStyle('tabs_transfers_1', {  }, getStyleTheme('auto', null));


export const FlightsTab: React.FC<FlightsTabProps> = ({
  transferScope = 'all',
  compactTransferCards = false,
  mapApp,
  lodgings = [],
  activities = [],
  backendUrl,
  userToken,
  activeTripId,
  flights: allFlights,
  setFlights,
  groupMembers,
  defaultPayerId,
  formatMemberName,
  payerName,
  headers,
  jsonHeaders,
  findActiveTrip,
  fetchGroupMembersForActiveTrip,
  styles,
  airportOptions,
  onSearchAirports,
  externalEditFlightId,
  onExternalEditHandled,
  onDataChanged,
  showList = true,
  mode = 'live',
  readOnly = false,
  modalOverlayStyle,
  modalCardStyle,
  theme: _providedTheme,
  featureTapToEditTables = true,
  featureGroundTransferCsvImport = false,
  featureGroundTransferCsvExport = false,
  pasteParsingAllowed = true,
}) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const { isPhoneLayout } = useLayoutBreakpoints();
  const flights = useMemo(() => allFlights.filter(item => transferScope === 'all' || (transferScope === 'flights' ? isFlightTransfer(item) : !isFlightTransfer(item))), [allFlights, transferScope]);
  const allowedTransferTypes = useMemo(() => TRANSFER_TYPES.filter(type => transferScope === 'all' || (transferScope === 'flights' ? type === 'Flight' : type !== 'Flight')), [transferScope]);
  const initialDraft = (): FlightDraft => ({ ...createInitialFlightState(), transferType: transferScope === 'ground' ? 'Public Transit' : 'Flight' });
  const sectionTitle = transferScope === 'ground' ? 'Ground Transfers' : transferScope === 'flights' ? 'Flights' : 'Transfers';
  const ground = transferScope === 'ground';
  const showTransferCards = compactTransferCards && transferScope !== 'all';
  const privateFieldsHidden = flights.some(flight => flight.privateFieldsHidden);
  const tableColumns = useMemo(() => {
    const visible = columns.filter(column => (!privateFieldsHidden || !['passenger_name', 'passenger_ids', 'paidBy', 'paid_by', 'booking_reference', 'cost', 'costPerPerson'].includes(column.key)) && (Platform.OS !== 'web' || column.key !== 'actions') && (!ground || !['layover_duration', 'flight_number'].includes(column.key)))
      .map(column => ground && column.key === 'carrier' ? { ...column, label: 'Provider' } : column);
    return ground ? withGroundLeadingColumns(visible) : transferScope === 'flights' ? withFlightColumns(visible) : visible;
  }, [ground, transferScope, privateFieldsHidden]);
  const isWizard = mode === 'wizard';
  const containerRef = useRef<React.ElementRef<typeof View> | null>(null);
  const memberNames = useMemo(() => {
    return buildMemberDisplayLookup(groupMembers);
  }, [groupMembers]);
  const [flightSort, setFlightSort] = useState<{ key: string | null; direction: 'asc' | 'desc' }>({ key: null, direction: 'asc' });
  const sortedFlights = useMemo(() => {
    const safeDate = (value?: string | null) => {
      const text = String(value ?? '').trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '9999-12-31';
    };
    const safeTime = (value?: string | null) => {
      const text = String(value ?? '').trim();
      return /^\d{2}:\d{2}$/.test(text) ? text : '23:59';
    };
    const passengerLabel = (flight: Flight): string => {
      const ids = Array.isArray(flight.passenger_ids) ? flight.passenger_ids : [];
      return formatTravelerListDisplay(ids, flight.passenger_name, groupMembers);
    };
    const key = flightSort.key ?? 'departure_date';
    const direction = flightSort.direction === 'asc' ? 1 : -1;
    return [...flights].sort((a, b) => {
      const left = key === 'passenger_name' ? passengerLabel(a) : (a as any)[key];
      const right = key === 'passenger_name' ? passengerLabel(b) : (b as any)[key];
      const leftValue = key === 'cost' || key === 'netVotes' || key === 'averageRating' ? Number(left ?? 0) || 0 : String(left ?? '');
      const rightValue = key === 'cost' || key === 'netVotes' || key === 'averageRating' ? Number(right ?? 0) || 0 : String(right ?? '');
      if (leftValue === '' && rightValue !== '') return 1;
      if (rightValue === '' && leftValue !== '') return -1;
      const result = typeof leftValue === 'number' && typeof rightValue === 'number'
        ? leftValue - rightValue
        : String(leftValue).localeCompare(String(rightValue), undefined, { sensitivity: 'base', numeric: true });
      if (result !== 0) return result * direction;
      return safeDate(a.departure_date).localeCompare(safeDate(b.departure_date)) || safeTime(a.departure_time).localeCompare(safeTime(b.departure_time));
    });
  }, [flights, memberNames, flightSort]);
  const [tableEditing, setTableEditing] = useState(false);
  const [gridRows, setGridRows] = useState<Flight[]>([]);
  const [gridOriginalRows, setGridOriginalRows] = useState<Flight[]>([]);
  const [gridDeleteIds, setGridDeleteIds] = useState<Set<string>>(new Set());
  const [gridHistory, setGridHistory] = useState<Array<{ rows: Flight[]; deleteIds: string[] }>>([]);
  const [gridRedo, setGridRedo] = useState<Array<{ rows: Flight[]; deleteIds: string[] }>>([]);
  const [gridErrors, setGridErrors] = useState<GridCellError[]>([]);
  const [gridMessage, setGridMessage] = useState<string | null>(null);
  const [gridSaving, setGridSaving] = useState(false);

  const buildPassengerName = (ids: string[]) => {
    const names = ids.map((id) => memberNames.get(id) ?? memberNames.get(String(id).toLowerCase())).filter(Boolean) as string[];
    return names.join(', ');
  };

  const [newFlight, setNewFlight] = useState<FlightDraft>(initialDraft);
  const [showPassengerDropdown, setShowPassengerDropdown] = useState(false);
  const [passengerAnchor, setPassengerAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [selectedTransfer, setSelectedTransfer] = useState<Flight | null>(null);
  const [editingFlightId, setEditingFlightId] = useState<string | null>(null);
  const [editingFlight, setEditingFlight] = useState<FlightEditDraft | null>(null);
  const [airports, setAirports] = useState<Airport[]>([]);
  const [airportSuggestions, setAirportSuggestions] = useState<Airport[]>([]);
  // Full "City (CODE)" labels for every airport suggested or chosen so far. The code in a field is looked
  // up here first, so an airport that came from a server search (and is not in `airports`) still shows its name.
  const [airportLabelByCode, setAirportLabelByCode] = useState<Record<string, string>>({});
  const [airportAnchor, setAirportAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [airportAnchorInWindow, setAirportAnchorInWindow] = useState(false);
  const [airportTarget, setAirportTarget] = useState<'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover' | null>(null);
  const [airportQuery, setAirportQuery] = useState('');
  const airportSelectInProgressRef = useRef(false);
  const airportQueryRef = useRef('');
  const airportTargetRef = useRef<'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover' | null>(null);
  const [locationSuggestions, setLocationSuggestions] = useState<string[]>([]);
  const [locationTarget, setLocationTarget] = useState<'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover' | null>(null);
  const [showLocationOverlay, setShowLocationOverlay] = useState(false);
  const [locationFieldTarget, setLocationFieldTarget] = useState<'dep' | 'arr' | null>(null);
  const [locationSearch, setLocationSearch] = useState('');
  const locationSelectInProgressRef = useRef(false);
  const locationSearchRef = useRef('');
  const [isAddingRow] = useState(false);
  const passengerDropdownRef = useRef<React.ElementRef<typeof TouchableOpacity> | null>(null);
  const modalDepLocationRef = useRef<React.ElementRef<typeof TextInput> | null>(null);
  const modalArrLocationRef = useRef<React.ElementRef<typeof TextInput> | null>(null);
  const modalLayoverLocationRef = useRef<React.ElementRef<typeof TextInput> | null>(null);
  const [containerOffset, setContainerOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [isParsing, setIsParsing] = useState(false);

  const normalizePassengerName = (name: string): string => {
    const trimmed = name.trim().replace(/\s+/g, ' ');
    const parts = trimmed.toLowerCase().split(' ').filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]} ${parts[parts.length - 1]}`;
    }
    return trimmed.toLowerCase();
  };

  const buildLocalFlight = (draft: FlightEditDraft, id?: string): Flight => {
    const localId = id ?? `wizard-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const departureDate = normalizeDateString(draft.departureDate) || new Date().toISOString().slice(0, 10);
    const arrivalDate = normalizeDateString(draft.arrivalDate) || departureDate;
    return {
      id: localId,
      status: normalizeItineraryStatus(draft.status, DEFAULT_NEW_ITINERARY_STATUS),
      transfer_type: normalizeTransferType(draft.transferType),
      transferType: normalizeTransferType(draft.transferType),
      passenger_name: draft.passengerName || 'Traveler',
      passenger_ids: draft.passengerIds ?? [],
      trip_id: activeTripId ?? 'wizard',
      departure_date: departureDate,
      departure_location: draft.departureLocation || '',
      departure_airport_code: draft.departureAirportCode || '',
      departure_time: draft.departureTime || '00:00',
      arrival_date: arrivalDate,
      arrival_location: draft.arrivalLocation || '',
      arrival_airport_code: draft.arrivalAirportCode || '',
      layover_location: draft.layoverLocation || '',
      layover_location_code: draft.layoverLocationCode || '',
      layover_duration: draft.layoverDuration || '',
      arrival_time: draft.arrivalTime || '00:00',
      cost: Number(draft.cost) || 0,
      carrier: draft.carrier || 'UNKNOWN',
      flight_number: draft.flightNumber || 'UNKNOWN',
      booking_reference: draft.bookingReference || 'UNKNOWN',
      paidBy: Array.isArray(draft.paidBy) ? draft.paidBy : [],
      paid_by: Array.isArray(draft.paidBy) ? draft.paidBy : [],
      passengerInGroup: true,
    };
  };

  const tripCurrency = findActiveTrip()?.currency ?? 'USD';
  const flightsTotal = useMemo(() => flights.reduce((sum, f) => sum + (amountInTripCurrency({ ...f, amount: f.cost }, tripCurrency) ?? 0), 0), [flights, tripCurrency]);

  const userMembers = useMemo(
    () => groupMembers.filter((m) => !m.guestName && m.status !== 'removed'),
    [groupMembers]
  );

  const sortedGridRows = useMemo(() => {
    const key = flightSort.key ?? 'departure_date';
    const direction = flightSort.direction === 'asc' ? 1 : -1;
    return [...gridRows].sort((a, b) => {
      const left = String((a as any)[key] ?? '');
      const right = String((b as any)[key] ?? '');
      return left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true }) * direction;
    });
  }, [gridRows, flightSort]);
  const sortFlightTable = (key: string) => setFlightSort((current) => current.key === key
    ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
    : { key, direction: 'asc' });
  const allGridColumns = useMemo<GridColumn<Flight>[]>(() => [
    { key: 'passenger_name', label: 'Passenger', width: 170, editor: 'text', getValue: (row) => row.passenger_name || '' },
    { key: 'status', label: 'Status', width: 135, editor: 'select', options: ITINERARY_STATUSES, getValue: (row) => normalizeItineraryStatus(row.status, LEGACY_ITINERARY_STATUS) },
    { key: 'transfer_type', label: 'Type', width: 120, editor: 'select', options: allowedTransferTypes, getValue: (row) => normalizeTransferType(row.transfer_type || row.transferType) },
    { key: 'departure_date', label: 'Departure Date', width: 145, editor: 'date', getValue: (row) => row.departure_date || '' },
    { key: 'departure_location', label: 'Departure Location', width: 190, editor: 'text', getValue: (row) => row.departure_location || row.departure_airport_code || '' },
    { key: 'departure_time', label: 'Departure Time', width: 125, editor: 'time', getValue: (row) => row.departure_time || '' },
    { key: 'arrival_date', label: 'Arrival Date', width: 135, editor: 'date', getValue: (row) => row.arrival_date || row.departure_date || '' },
    { key: 'arrival_location', label: 'Arrival Location', width: 190, editor: 'text', getValue: (row) => row.arrival_location || row.arrival_airport_code || '' },
    { key: 'arrival_time', label: 'Arrival Time', width: 120, editor: 'time', getValue: (row) => row.arrival_time || '' },
    { key: 'layover_duration', label: 'Layover', width: 120, editor: 'text', getValue: (row) => row.layover_duration || '' },
    { key: 'cost', label: 'Cost', width: 110, editor: 'decimal', getValue: (row) => String(row.cost ?? '') },
    { key: 'carrier', label: 'Airline', width: 150, editor: 'text', getValue: (row) => row.carrier || '' },
    { key: 'flight_number', label: 'Flight Number', width: 125, editor: 'text', getValue: (row) => row.flight_number || '' },
    { key: 'booking_reference', label: 'Booking Ref', width: 160, editor: 'text', getValue: (row) => row.booking_reference || '' },
    { key: 'averageRating', label: 'Rating', width: 110, editor: 'readonly', editable: false, getValue: (row) => formatRating(row.averageRating, row.ratingCount) },
    { key: 'actions', label: 'Actions', width: 100, editor: 'action', sticky: 'right', editable: false, sortable: false, getValue: () => '' },
  ], [allowedTransferTypes]);
  const gridColumns = useMemo(() => {
    const visible = allGridColumns.filter(column => !ground || !['layover_duration', 'flight_number'].includes(column.key))
      .map(column => ground && column.key === 'carrier' ? { ...column, label: 'Provider' } : column);
    if (transferScope === 'flights') return withFlightColumns([...visible, {
      key: 'costPerPerson', label: 'Cost/Person', width: 140, editor: 'readonly' as const, editable: false,
      getValue: (row: Flight) => formatMoney(row.passenger_ids?.length ? Number(row.cost || 0) / row.passenger_ids.length : 0, row.currency ?? tripCurrency),
    }]);
    return ground ? withGroundLeadingColumns(visible) : visible;
  }, [allGridColumns, ground, transferScope, tripCurrency]);
  const beginGridEdit = () => { if (readOnly) return; const snapshot = flights.map((row) => ({ ...row, passenger_ids: [...(row.passenger_ids ?? [])], paidBy: [...(row.paidBy ?? row.paid_by ?? [])] })); setGridRows(snapshot); setGridOriginalRows(snapshot); setGridDeleteIds(new Set()); setGridHistory([]); setGridRedo([]); setGridErrors([]); setGridMessage(null); setTableEditing(true); };
  const cancelGridEdit = () => { setTableEditing(false); setGridRows([]); setGridOriginalRows([]); setGridDeleteIds(new Set()); setGridHistory([]); setGridRedo([]); setGridErrors([]); setGridMessage(null); };
  const recordGridChange = (rows: Flight[], deleteIds: Set<string>) => { setGridHistory((items) => [...items.slice(-99), { rows: gridRows, deleteIds: Array.from(gridDeleteIds) }]); setGridRedo([]); setGridRows(rows); setGridDeleteIds(deleteIds); };
  const changeGridCell = (rowId: string, columnKey: string, rawValue: string) => {
    const column = gridColumns.find((item) => item.key === columnKey);
    const row = gridRows.find((item) => item.id === rowId);
    if (!row || !column || column.editor === 'readonly' || column.editor === 'action') return;
    if ((column.editor === 'date' && rawValue && !/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) || (column.editor === 'time' && rawValue && !/^\d{2}:\d{2}$/.test(rawValue))) { setGridErrors([{ rowId, columnKey, message: column.editor === 'date' ? 'Use YYYY-MM-DD.' : 'Use HH:mm.' }]); return; }
    if (column.editor === 'decimal' && rawValue && !/^\d*(\.\d*)?$/.test(rawValue)) { setGridErrors([{ rowId, columnKey, message: 'Enter a non-negative decimal.' }]); return; }
    setGridErrors((errors) => errors.filter((error) => !(error.rowId === rowId && error.columnKey === columnKey)));
    const value: any = columnKey === 'cost' ? Number(rawValue || 0) : rawValue;
    recordGridChange(gridRows.map((item) => item.id === rowId ? {
      ...item, [columnKey]: value,
      ...(columnKey === 'departure_date' && !isFlightTransfer(item) ? { arrival_date: rawValue } : {}),
    } : item), new Set(gridDeleteIds));
  };
  const undoGridChange = () => { const previous = gridHistory[gridHistory.length - 1]; if (!previous) return; setGridHistory((items) => items.slice(0, -1)); setGridRedo((items) => [...items, { rows: gridRows, deleteIds: Array.from(gridDeleteIds) }]); setGridRows(previous.rows); setGridDeleteIds(new Set(previous.deleteIds)); };
  const redoGridChange = () => { const next = gridRedo[gridRedo.length - 1]; if (!next) return; setGridRedo((items) => items.slice(0, -1)); setGridHistory((items) => [...items, { rows: gridRows, deleteIds: Array.from(gridDeleteIds) }]); setGridRows(next.rows); setGridDeleteIds(new Set(next.deleteIds)); };
  const toggleGridDelete = (rowId: string) => { const next = new Set(gridDeleteIds); if (next.has(rowId)) next.delete(rowId); else next.add(rowId); recordGridChange(gridRows, next); };
  const saveGridEdit = async () => {
    if (gridSaving || gridErrors.length) { if (gridErrors.length) setGridMessage('Fix the highlighted cells before saving.'); return; }
    setGridSaving(true);
    try {
      const originalById = new Map(gridOriginalRows.map((row) => [row.id, row]));
      for (const row of gridRows) {
        if (gridDeleteIds.has(row.id)) { const result = await removeFlightApi(backendUrl, headers, row.id); if (!result.ok) throw new Error(result.error || 'Unable to delete transfer.'); continue; }
        const original = originalById.get(row.id);
        if (!original || JSON.stringify(original) === JSON.stringify(row)) continue;
        const draft: FlightEditDraft = {
          status: normalizeItineraryStatus(row.status, DEFAULT_NEW_ITINERARY_STATUS), transferType: normalizeTransferType(row.transfer_type || row.transferType),
          passengerName: row.passenger_name || 'Traveler', passengerIds: row.passenger_ids ?? [], departureDate: row.departure_date || '', arrivalDate: row.arrival_date || row.departure_date || '',
          departureLocation: row.departure_location || row.departure_airport_code || '', departureAirportCode: row.departure_airport_code || row.departure_location || '', departureTime: row.departure_time || '',
          arrivalLocation: row.arrival_location || row.arrival_airport_code || '', arrivalAirportCode: row.arrival_airport_code || row.arrival_location || '', layoverLocation: row.layover_location || '', layoverLocationCode: row.layover_location_code || '', layoverDuration: row.layover_duration || '', arrivalTime: row.arrival_time || '', cost: String(row.cost ?? ''), carrier: row.carrier || '', flightNumber: row.flight_number || '', bookingReference: row.booking_reference || '', paidBy: row.paidBy ?? row.paid_by ?? [],
        };
        const response = await startItemSaveTask('transfers', true, activeTripId).request(`${backendUrl}/api/transfers/${row.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(buildFlightPayload(draft, undefined, defaultPayerId)) });
        const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || 'Unable to save transfer.');
      }
      onDataChanged ? onDataChanged() : await fetchFlights();
      cancelGridEdit();
    } catch (error: any) { setGridMessage(error?.message || 'Unable to save transfer changes.'); }
    finally { setGridSaving(false); }
  };

  const filterAirports = (query: string): Airport[] => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) return [];
    return airports
      .filter((a) => a.iata_code && a.iata_code.length === 3)
      .filter((a) => {
        const target = `${a.name ?? ''} ${a.city ?? ''} ${a.iata_code ?? ''}`.toLowerCase();
        return target.includes(q);
      })
      .slice(0, AIRPORT_SUGGESTION_LIMIT);
  };

  const parseAirportLabel = (label: string): Airport => {
    const codeMatch = label.match(/\(([A-Za-z0-9]{3,4})\)/);
    const code = codeMatch ? codeMatch[1].toUpperCase() : '';
    const city = label.replace(/\([^)]+\)/, '').trim() || label;
    return { name: label, city, country: undefined, iata_code: code };
  };

  const buildAirportSuggestions = (query: string): Airport[] => {
    const q = query.trim().toLowerCase();
    if (!q) {
      if (airportOptions.length) {
        return airportOptions.map(parseAirportLabel).slice(0, AIRPORT_SUGGESTION_LIMIT);
      }
      if (airports.length) return airports.slice(0, AIRPORT_SUGGESTION_LIMIT);
      return fallbackAirports;
    }
    if (airportOptions.length) {
      const parsed = filterAirportOptionLabels(airportOptions, query).map(parseAirportLabel);
      const filtered = parsed.filter((a) => `${a.name ?? ''} ${a.city ?? ''} ${a.iata_code ?? ''}`.toLowerCase().includes(q));
      return (filtered.length ? filtered : parsed).slice(0, AIRPORT_SUGGESTION_LIMIT);
    }
    return filterAirports(query);
  };

  const fetchAirportLabels = async (query: string): Promise<string[]> => {
    const trimmed = query.trim();
    if (!trimmed || !userToken || isWizard) return [];
    try {
      const res = await fetch(`${backendUrl}/api/transfers/locations?q=${encodeURIComponent(trimmed)}`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      if (!res.ok) return [];
      const data = (await res.json()) as string[];
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  };

  const measureContainerOffset = () => {
    const node = containerRef.current as any;
    if (!node) return;
    if (node.measureInWindow) {
      node.measureInWindow((x: number, y: number) => setContainerOffset({ x, y }));
    } else if (typeof node.getBoundingClientRect === 'function') {
      const rect = node.getBoundingClientRect();
      setContainerOffset({
        x: rect.left + (typeof window !== 'undefined' ? window.scrollX : 0),
        y: rect.top + (typeof window !== 'undefined' ? window.scrollY : 0),
      });
    }
  };

  const formatAirportLabel = (a: Airport): string => {
    const city = a.city || a.name;
    const code = a.iata_code ? ` (${a.iata_code})` : '';
    return `${city}${code}`;
  };

  const parseLayoverDuration = (value: string | null | undefined): { hours: string; minutes: string } => {
    const safe = value ?? '';
    const hoursMatch = safe.match(/(\d+)\s*h/i);
    const minutesMatch = safe.match(/(\d+)\s*m/i);
    const hours = hoursMatch ? hoursMatch[1] : '';
    const minutes = minutesMatch ? minutesMatch[1] : '';
    return { hours, minutes };
  };

  const formatLocationDisplay = (code?: string | null, label?: string | null): string =>
    airportDisplayForCode(code, label, airportLabelByCode, airports);

  const getColumnDisplayValue = (item: Flight, key: typeof columns[number]['key']): string => {
    const value = item[key as keyof Flight];
    const baseDisplay = value != null ? String(value) : '-';
    switch (key) {
      case 'transfer_type':
        return normalizeTransferType(item.transfer_type || item.transferType);
      case 'passenger_name': {
        const ids = Array.isArray(item.passenger_ids) ? item.passenger_ids : [];
        return formatTravelerListDisplay(ids, baseDisplay, groupMembers) || baseDisplay;
      }
      case 'departure_time':
      case 'arrival_time':
        return formatClockTime(baseDisplay);
      case 'cost':
        return formatMoney(Number(value) || 0, item.currency ?? findActiveTrip()?.currency ?? 'USD');
      case 'costPerPerson': {
        const count = Array.isArray(item.passenger_ids) ? item.passenger_ids.length : 0;
        const per = count ? (Number(item.cost) || 0) / count : Number(item.cost) || 0;
        return formatMoney(per, item.currency ?? findActiveTrip()?.currency ?? 'USD');
      }
      case 'booking_reference':
        return baseDisplay.toUpperCase();
      case 'paidBy':
        return Array.isArray(item.paidBy) && item.paidBy.length ? item.paidBy.map(payerName).join(', ') : '-';
      case 'departure_date':
      case 'arrival_date':
        return formatDateLong(baseDisplay);
      case 'departure_location':
        return ground ? transferLocationLabel(item.departure_location || '', lodgings, item.departure_date || '', activities) || '-' : formatLocationDisplay(item.departure_location, item.departure_airport_label || item.departureAirportLabel);
      case 'arrival_location':
        return ground ? transferLocationLabel(item.arrival_location || '', lodgings, item.arrival_date || item.departure_date || '', activities) || '-' : formatLocationDisplay(item.arrival_location, item.arrival_airport_label || item.arrivalAirportLabel);
      default:
        return baseDisplay;
    }
  };

  // Web ("on computer") gets columns sized to their actual content so a row renders on one
  // line instead of wrapping; native keeps the fixed widths since horizontal scroll there is
  // the more natural way to reach off-screen columns on a small viewport.
  const dynamicColumnWidths = useMemo<Record<string, number>>(() => {
    if (Platform.OS !== 'web') return {};
    const CHAR_WIDTH_PX = layoutMetrics.transfers_CHAR_WIDTH_PX;
    const CELL_PADDING_PX = layoutMetrics.transfers_CELL_PADDING_PX;
    const MAX_COLUMN_WIDTH_PX = layoutMetrics.transfers_MAX_COLUMN_WIDTH_PX;
    const widths: Record<string, number> = {};
    for (const col of tableColumns) {
      if (col.key === 'actions' || col.key === 'rating') continue;
      let longest = col.label.length;
      for (const item of sortedFlights) {
        const text = getColumnDisplayValue(item, col.key);
        if (text.length > longest) longest = text.length;
      }
      const estimated = Math.ceil(longest * CHAR_WIDTH_PX) + CELL_PADDING_PX;
      const minW = col.minWidth ?? 90;
      widths[col.key as string] = Math.max(minW, Math.min(estimated, MAX_COLUMN_WIDTH_PX));
    }
    return widths;
  }, [sortedFlights, groupMembers, airports, tableColumns, lodgings, activities]);
  const colWidth = (col: { key: typeof columns[number]['key']; minWidth?: number }) =>
    dynamicColumnWidths[col.key as string] ?? (col.minWidth ?? 120);

  const getLocationInputValue = (
    rawValue: string,
    activeTarget: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover' | null,
    currentTarget: typeof locationTarget | typeof airportTarget
  ): string => {
    if (currentTarget === activeTarget) {
      return rawValue;
    }
    return formatLocationDisplay(rawValue);
  };

  const setNewFlightPassengers = (ids: string[]) => {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    setNewFlight((prev) => ({
      ...prev,
      passengerIds: unique,
      passengerName: buildPassengerName(unique),
    }));
  };

  const setEditingFlightPassengers = (ids: string[]) => {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    setEditingFlight((prev) =>
      prev ? { ...prev, passengerIds: unique, passengerName: buildPassengerName(unique) } : prev
    );
  };


  const fetchFlights = async (token?: string) => {
    if (isWizard) return;
    if (!userToken || !activeTripId) {
      setFlights([]);
      return;
    }
    const list = await fetchFlightsForTrip({ backendUrl, activeTripId, token: token ?? userToken });
    setFlights(list);
  };


  const fetchLocationSuggestions = async (
    target: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover',
    text: string
  ) => {
    setLocationTarget(target);
    setLocationSearch(text);
    locationSearchRef.current = text.trim();
    if (!userToken && !isWizard) {
      setLocationSuggestions([]);
      return;
    }
    const q = text.trim();
    if (!q) {
      setLocationSuggestions([]);
      return;
    }
    if (isWizard && !userToken) {
      const suggestions = buildAirportSuggestions(q).map((a) => formatAirportLabel(a));
      setLocationSuggestions(suggestions);
      return;
    }
    try {
      void onSearchAirports(q);
    } catch {
      // Ignore background cache-warming errors.
    }
    const remote = await fetchAirportLabels(q);
    if (locationSearchRef.current !== q) return;
    if (remote.length) {
      setLocationSuggestions(remote);
      return;
    }
    const filtered = filterAirportOptionLabels(airportOptions, q);
    if (filtered.length) {
      setLocationSuggestions(filtered);
      return;
    }
    setLocationSuggestions(filterAirports(q).map((a) => formatAirportLabel(a)));
  };

  const togglePassengerDropdown = () => {
    if (showPassengerDropdown) {
      setShowPassengerDropdown(false);
      return;
    }
    const node = passengerDropdownRef.current as any;
    if (node?.measureInWindow) {
      node.measureInWindow((x: number, y: number, width: number, height: number) => {
        setPassengerAnchor(themeStyle('tabs_transfers_3', { x: x, y: y, width: width, height: height }, (theme ?? _styleTheme)));
        setShowPassengerDropdown(true);
      });
    } else {
      setShowPassengerDropdown(true);
    }
  };

  const showAirportDropdown = (target: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover', node: any, query: string) => {
    setAirportTarget(target);
    setAirportQuery(query);
    airportTargetRef.current = target;
    airportQueryRef.current = query.trim();
    setAirportSuggestions(buildAirportSuggestions(query));
    const inWindow = target.startsWith('modal-');
    setAirportAnchorInWindow(inWindow);
    if (!inWindow) {
      measureContainerOffset();
    }
    if (query.trim()) {
      try {
        void onSearchAirports(query);
      } catch {
        // ignore background errors
      }
      void (async () => {
        const remote = await fetchAirportLabels(query);
        if (!remote.length) return;
        if (airportTargetRef.current !== target || airportQueryRef.current !== query.trim()) return;
        setAirportSuggestions(remote.map(parseAirportLabel).slice(0, AIRPORT_SUGGESTION_LIMIT));
      })();
    }
    // measureInWindow is asynchronous — its callback lands on a later frame, not before this
    // function returns. The fallback anchor below must only apply when neither measurement path
    // is available; setting it unconditionally after firing measureInWindow was clobbering the
    // real (async) measurement with the placeholder {x:16, y:120} position on every keystroke
    // (showAirportDropdown re-runs on each onChangeText), which is what made the dropdown appear
    // stuck near the top of the screen instead of anchored under the field.
    if (node?.measureInWindow) {
      node.measureInWindow((x: number, y: number, width: number, height: number) => {
        if (inWindow) {
          setAirportAnchor(themeStyle('tabs_transfers_4', { x: x, y: y, width: width, height: height }, (theme ?? _styleTheme)));
        } else {
          setAirportAnchor(themeStyle('tabs_transfers_5', { x: x, containerOffset: containerOffset, y: y, width: width, height: height }, (theme ?? _styleTheme)));
        }
      });
    } else if (typeof node?.getBoundingClientRect === 'function') {
      const rect = node.getBoundingClientRect();
      const containerRect = (containerRef.current as any)?.getBoundingClientRect?.();
      const containerLeft = (containerRect?.left ?? 0) + (typeof window !== 'undefined' ? window.scrollX : 0);
      const containerTop = (containerRect?.top ?? 0) + (typeof window !== 'undefined' ? window.scrollY : 0);
      setAirportAnchor(themeStyle('tabs_transfers_6', { rect: rect, inWindow: inWindow, containerLeft: containerLeft, containerTop: containerTop }, (theme ?? _styleTheme)));
    } else {
      setAirportAnchor(themeStyle('tabs_transfers_7', {  }, (theme ?? _styleTheme)));
    }
  };

  const hideAirportDropdown = () => {
    setAirportTarget(null);
    airportTargetRef.current = null;
    setAirportAnchor(null);
    setAirportAnchorInWindow(false);
    setAirportSuggestions([]);
    setAirportQuery('');
    airportQueryRef.current = '';
  };

  const applyTopAirportSuggestion = (
    target: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover',
    value: string
  ) => {
    if (airportSelectInProgressRef.current) {
      airportSelectInProgressRef.current = false;
      return;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      if ((target === 'dep' || target === 'modal-dep') && editingFlight) {
        setEditingFlight((prev) => (prev ? { ...prev, departureLocation: '', departureAirportCode: '' } : prev));
      } else if ((target === 'arr' || target === 'modal-arr') && editingFlight) {
        setEditingFlight((prev) => (prev ? { ...prev, arrivalLocation: '', arrivalAirportCode: '' } : prev));
      } else if (target === 'modal-layover' && editingFlight) {
        setEditingFlight((prev) => (prev ? { ...prev, layoverLocation: '', layoverLocationCode: '' } : prev));
      }
      hideAirportDropdown();
      return;
    }
    const suggestions = airportSuggestions.length ? airportSuggestions : buildAirportSuggestions(trimmed);
    if (!suggestions.length) {
      hideAirportDropdown();
      return;
    }
    selectAirport(target, suggestions[0]);
  };

  const commitLocationOverlay = () => {
    if (locationSelectInProgressRef.current) {
      locationSelectInProgressRef.current = false;
      return;
    }
    const trimmed = locationSearch.trim();
    if (!trimmed) {
      closeLocationOverlay();
      return;
    }
    const top = locationSuggestions[0];
    if (!top) {
      closeLocationOverlay();
      return;
    }
    const codeMatch = top.match(/\(([A-Za-z]{3})\)/i);
    const code = codeMatch ? codeMatch[1].toUpperCase() : top;
    if (locationFieldTarget === 'dep') {
      setNewFlight((prev) => ({ ...prev, departureLocation: code, departureAirportCode: code }));
    } else if (locationFieldTarget === 'arr') {
      setNewFlight((prev) => ({ ...prev, arrivalLocation: code, arrivalAirportCode: code }));
    }
    closeLocationOverlay();
  };

  const selectAirport = (target: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover', airport: Airport) => {
    const code = airport.iata_code ?? '';
    if (code && (airport.city || airport.name)) {
      const label = formatAirportLabel(airport);
      setAirportLabelByCode((prev) => (prev[code.toUpperCase()] === label ? prev : { ...prev, [code.toUpperCase()]: label }));
    }
    if ((target === 'dep' || target === 'modal-dep') && editingFlight) {
      setEditingFlight((prev) => (prev ? { ...prev, departureLocation: code, departureAirportCode: code } : prev));
    } else if ((target === 'arr' || target === 'modal-arr') && editingFlight) {
      setEditingFlight((prev) => (prev ? { ...prev, arrivalLocation: code, arrivalAirportCode: code } : prev));
    } else if (target === 'modal-layover' && editingFlight) {
      setEditingFlight((prev) => (prev ? { ...prev, layoverLocation: code, layoverLocationCode: code } : prev));
    }
    hideAirportDropdown();
  };

  const TransferEditor = editingFlight && !isFlightTransfer(editingFlight) ? GroundTransferEditingForm : FlightEditingForm;

  const openFlightDetails = (flight: Flight) => {
    if (readOnly) return;
    setSelectedTransfer(null);
    const normalizedPassengerIds = canonicalizeMemberSelectionIds(
      Array.isArray(flight.passenger_ids) ? flight.passenger_ids : Array.isArray((flight as any).passengerIds) ? (flight as any).passengerIds : [],
      groupMembers
    );
    const normalizedPaidBy = canonicalizeMemberSelectionIds(
      Array.isArray(flight.paidBy) ? flight.paidBy : Array.isArray(flight.paid_by) ? flight.paid_by : [],
      groupMembers
    );
    setEditingFlightId(flight.id);
    const base: FlightEditDraft = {
      status: normalizeItineraryStatus((flight as any).status, LEGACY_ITINERARY_STATUS),
      transferType: normalizeTransferType(flight.transferType || flight.transfer_type),
      passengerName: flight.passenger_name,
      passengerIds: normalizedPassengerIds,
      departureDate: normalizeDateString(flight.departure_date),
      arrivalDate: normalizeDateString(flight.arrival_date || (flight as any).arrivalDate || flight.departure_date),
      departureLocation: !isFlightTransfer(flight) ? flight.departure_location || '' : getFlightLocationForEdit(
        flight.departure_location,
        flight.departure_airport_label || flight.departureAirportLabel,
        flight.departure_airport_code
      ),
      departureAirportCode: flight.departure_airport_code ?? '',
      departureTime: normalizeTimeInput(flight.departure_time, flight.departure_time),
      arrivalLocation: !isFlightTransfer(flight) ? flight.arrival_location || '' : getFlightLocationForEdit(
        flight.arrival_location,
        flight.arrival_airport_label || flight.arrivalAirportLabel,
        flight.arrival_airport_code
      ),
      arrivalAirportCode: flight.arrival_airport_code ?? '',
      layoverLocation: getFlightLocationForEdit(
        flight.layover_location,
        flight.layover_airport_label || flight.layoverAirportLabel,
        flight.layover_location_code
      ),
      layoverLocationCode: flight.layover_location_code ?? '',
      layoverDuration: flight.layover_duration ?? '',
      arrivalTime: normalizeTimeInput(flight.arrival_time, flight.arrival_time),
      cost: String(flight.cost ?? ''),
      carrier: flight.carrier,
      flightNumber: flight.flight_number,
      bookingReference: flight.booking_reference,
      paidBy: normalizedPaidBy,
    };
    if (base.paidBy.length === 0 && defaultPayerId) {
      base.paidBy = [defaultPayerId];
    }
    if (base.passengerIds.length) {
      base.passengerName = buildPassengerName(base.passengerIds) || base.passengerName;
    }
    setEditingFlight(base);
  };

  const closeFlightDetails = () => {
    setEditingFlightId(null);
    setEditingFlight(null);
    onExternalEditHandled?.();
  };

  useEffect(() => {
    if (!externalEditFlightId || editingFlightId === externalEditFlightId) return;
    const target = flights.find((f) => f.id === externalEditFlightId);
    if (target) {
      openFlightDetails(target);
    }
  }, [externalEditFlightId, flights, editingFlightId]);

  const saveFlightDetails = async () => {
    if (readOnly) return;
    if (!editingFlightId || !editingFlight) return;
    const relaxed = shouldRelaxRequiredFields(editingFlight.status);
    if (
      (editingFlight.departureTime && !isValidTime(editingFlight.departureTime)) ||
      (editingFlight.arrivalTime && !isValidTime(editingFlight.arrivalTime))
    ) {
      Alert.alert('Enter valid departure and arrival times (HH:MM).');
      return;
    }
    if (!relaxed && !editingFlight.passengerIds.length) {
      Alert.alert('Select at least one passenger');
      return;
    }
    if (editingFlightId === 'new' && !activeTripId && !isWizard) {
      Alert.alert('Select an active trip before adding a transfer.');
      return;
    }
    if (isWizard) {
      const localFlight = buildLocalFlight(
        { ...editingFlight, passengerName: buildPassengerName(editingFlight.passengerIds) || editingFlight.passengerName },
        editingFlightId === 'new' ? undefined : editingFlightId
      );
      setFlights((prev) => {
        if (editingFlightId === 'new') return [...prev, localFlight];
        return prev.map((flight) => (flight.id === editingFlightId ? { ...flight, ...localFlight } : flight));
      });
      closeFlightDetails();
      return;
    }
    if (!userToken) return;
    const saveTask = startItemSaveTask('transfers', editingFlightId !== 'new', activeTripId);
    let res: Response;
    if (editingFlightId === 'new') {
      const { payload, error } = buildFlightPayloadForCreate(
        { ...editingFlight, passengerName: buildPassengerName(editingFlight.passengerIds) || editingFlight.passengerName },
        activeTripId ?? null,
        defaultPayerId
      );
      if (error || !payload) {
        Alert.alert(error || 'Unable to add flight');
        saveTask.failed('validation');
        return;
      }
      res = await saveTask.request(`${backendUrl}/api/transfers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
    } else {
      const payload = buildFlightPayload(
        { ...editingFlight, passengerName: buildPassengerName(editingFlight.passengerIds) || editingFlight.passengerName },
        undefined,
        defaultPayerId
      );
      res = await saveTask.request(`${backendUrl}/api/transfers/${editingFlightId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      Alert.alert(data.error || 'Unable to update flight');
      return;
    }
    closeFlightDetails();
    onDataChanged ? onDataChanged() : fetchFlights();
  };


  const addFlight = async () => {
    if (readOnly) return false;
    if (!userToken) return false;
    if (!activeTripId) {
      Alert.alert('Select an active trip before adding a transfer.');
      return false;
    }
    const saveTask = startItemSaveTask('transfers', false, activeTripId);

    if (!shouldRelaxRequiredFields(newFlight.status) && !newFlight.passengerIds.length) {
      Alert.alert('Select at least one passenger');
      saveTask.failed('validation');
      return false;
    }
    const payload = buildFlightPayload(
      { ...newFlight, passengerName: buildPassengerName(newFlight.passengerIds) || newFlight.passengerName },
      activeTripId,
      defaultPayerId
    );
    const res = await saveTask.request(`${backendUrl}/api/transfers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        ...payload,
      }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      Alert.alert(data.error || 'Unable to save flight');
      return false;
    }

    setNewFlight(initialDraft());
    await fetchFlights();
    return true;
  };

  const removeFlight = async (id: string) => {
    if (readOnly) return;
    if (isWizard) {
      setFlights((prev) => prev.filter((flight) => flight.id !== id));
      return;
    }
    if (!userToken) return;
    const result = await removeFlightApi(backendUrl, headers, id);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to delete flight');
      return;
    }
    onDataChanged ? onDataChanged() : fetchFlights();
  };

  const rateFlight = async (id: string, stars: number) => {
    if (readOnly) return;
    try {
      const res = await fetch(`${backendUrl}/api/transfers/${id}/rating`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ stars }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Unable to submit rating');
      }
      setSelectedTransfer((current) => (current?.id === id ? { ...current, ...data } : current));
      onDataChanged ? onDataChanged() : await fetchFlights();
    } catch (err: any) {
      Alert.alert(err?.message || 'Unable to submit rating');
    }
  };

  const openLocationOverlay = (target: 'dep' | 'arr', initialValue: string) => {
    setLocationFieldTarget(target);
    setLocationTarget(target);
    setLocationSearch(initialValue || '');
    setShowLocationOverlay(true);
    fetchLocationSuggestions(target, initialValue || '');
  };

  const closeLocationOverlay = () => {
    setShowLocationOverlay(false);
    setLocationSuggestions([]);
    setLocationTarget(null);
    setLocationFieldTarget(null);
    setLocationSearch('');
  };

  const handlePasteAndParse = async () => {
    if (readOnly) return;
    if (!userToken) return;
    if (!activeTripId && !isWizard) {
      Alert.alert('Select an active trip before adding a transfer.');
      return;
    }
    const textToParse = pasteText.trim();
    if (!textToParse) {
      Alert.alert('Please paste some text first.');
      return;
    }

    setIsParsing(true);
    try {
      const res = await fetch(`${backendUrl}/api/transfers/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ text: textToParse }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to parse');
      }

      // Convert parsed data into our flight draft
      const primary = { ...(data.primary || {}), transferType: normalizeTransferType(data.primary?.transferType) };
      if (TRANSFER_TYPES.includes(primary.transferType) && !allowedTransferTypes.includes(primary.transferType)) {
        throw new Error(`This is ${primary.transferType === 'Flight' ? 'a flight. Add it from Flights' : 'a ground transfer. Add it from Ground Transfers'}.`);
      }
      const init = createFlightDraftForTrip(findActiveTrip(), defaultPayerId);
      init.transferType = allowedTransferTypes.includes(primary.transferType) ? primary.transferType : transferScope === 'ground' ? 'Other' : 'Flight';
      
      init.carrier = primary.carrier || '';
      init.flightNumber = primary.flightNumber || '';
      init.bookingReference = primary.bookingReference || '';
      init.departureDate = primary.departureDate || init.departureDate;
      init.departureLocation = primary.departureLocation || '';
      init.departureAirportCode = primary.departureAirportCode || '';
      init.departureTime = primary.departureTime || init.departureTime;
      init.arrivalDate = primary.arrivalDate || init.arrivalDate;
      init.arrivalLocation = primary.arrivalLocation || '';
      init.arrivalAirportCode = primary.arrivalAirportCode || '';
      init.arrivalTime = primary.arrivalTime || init.arrivalTime;
      init.layoverLocation = primary.layoverLocation || '';
      init.layoverLocationCode = primary.layoverLocationCode || '';
      init.layoverDuration = primary.layoverDuration || '';
      init.cost = primary.cost || '';
      
      if (groupMembers.length && primary.passengerName) {
        // Try to match passenger name to group members
        const lowerName = primary.passengerName.toLowerCase();
        const matchedMembers = groupMembers.filter(m => {
          const first = m.firstName?.toLowerCase() || '';
          const last = m.lastName?.toLowerCase() || '';
          const guest = m.guestName?.toLowerCase() || '';
          return (first && lowerName.includes(first)) || 
                 (last && lowerName.includes(last)) || 
                 (guest && lowerName.includes(guest));
        });
        if (matchedMembers.length > 0) {
          init.passengerIds = matchedMembers.map(m => m.id);
          init.passengerName = buildPassengerName(init.passengerIds) || primary.passengerName;
        } else {
          init.passengerName = primary.passengerName;
        }
      } else {
        init.passengerName = primary.passengerName || '';
      }

      setEditingFlightId('new');
      setEditingFlight(init);
      setShowPasteModal(false);
      setPasteText('');
    } catch (err: any) {
      Alert.alert(err.message || 'Unable to parse text');
    } finally {
      setIsParsing(false);
    }
  };

  const handleAddPress = () => {
    if (readOnly) return;
    if (!activeTripId && !isWizard) {
      Alert.alert('Select an active trip before adding a transfer.');
      return;
    }
    setEditingFlightId('new');
    const init = createFlightDraftForTrip(findActiveTrip(), defaultPayerId);
    init.transferType = transferScope === 'ground' ? 'Public Transit' : 'Flight';
    if (groupMembers.length) {
      const allIds = groupMembers.map((m) => m.id);
      init.passengerIds = allIds;
      init.passengerName = buildPassengerName(allIds) || init.passengerName;
    }
    setEditingFlight(init);
    setAirportTarget(null);
    setAirportAnchor(null);
    setAirportSuggestions([]);
    setLocationTarget(null);
    setLocationSuggestions([]);
  };

  useEffect(() => {
    if (defaultPayerId && editingFlight && editingFlight.paidBy.length === 0) {
      setEditingFlight((p) => (p ? { ...p, paidBy: [defaultPayerId] } : p));
    }
  }, [defaultPayerId, editingFlight]);

  useEffect(() => {
    if (airportOptions.length) {
      setAirports(airportOptions.map(parseAirportLabel));
    } else {
      setAirports(fallbackAirports);
    }
    measureContainerOffset();
  }, [airportOptions]);

  useEffect(() => {
    if (!locationTarget || !locationSearch.trim()) return;
    if (airportOptions.length) {
      const filtered = filterAirportOptionLabels(airportOptions, locationSearch);
      if (filtered.length) setLocationSuggestions(filtered);
    }
  }, [airportOptions, locationTarget, locationSearch]);

  useEffect(() => {
    if (!airportTarget) return;
    setAirportSuggestions(buildAirportSuggestions(airportQuery));
  }, [airportOptions, airportQuery, airportTarget]);

  useEffect(() => {
    fetchFlights();
  }, [activeTripId, userToken]);


  const containerStyle = showList
    ? [styles.card, styles.flightsSection]
    : [
        styles.flightsSection,
        themeStyle('tabs_transfers_8', {  }, (theme ?? _styleTheme)),
      ];

  return (
    <View
      style={[containerStyle, themeStyle('tabs_transfers_9', { showList: showList }, (theme ?? _styleTheme))]}
      ref={containerRef as any}
    >
      {showList ? (
        <>
      <View style={styles.row}>
        <Text style={styles.sectionTitle}>{sectionTitle}</Text>
        {transferScope === 'ground' && !tableEditing ? (
          <CsvTransferControls entity="transfers" backendUrl={backendUrl} headers={jsonHeaders} tripId={activeTripId} tripStart={findActiveTrip()?.startDate} tripEnd={findActiveTrip()?.endDate} rows={allFlights} styles={styles} theme={theme} enabledImport={featureGroundTransferCsvImport} enabledExport={featureGroundTransferCsvExport} readOnly={readOnly} onImported={onDataChanged} />
        ) : null}
        {!readOnly ? (
          <View style={themeStyle('tabs_transfers_10', {  }, (theme ?? _styleTheme))}>
            {!tableEditing && !showTransferCards && !isPhoneLayout ? <TouchableOpacity style={[styles.button, styles.outlineButton]} onPress={beginGridEdit} testID="transfer-table-edit"><Text style={styles.buttonText}>Edit table</Text></TouchableOpacity> : null}
            {tableEditing ? <>
              <TouchableOpacity style={[styles.button, styles.dangerButton]} onPress={cancelGridEdit} disabled={gridSaving} testID="transfer-table-cancel"><Text style={styles.dangerButtonText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity style={styles.button} onPress={saveGridEdit} disabled={gridSaving} testID="transfer-table-save"><Text style={styles.buttonText}>{gridSaving ? 'Saving…' : 'Save changes'}</Text></TouchableOpacity>
              <TouchableOpacity style={[styles.button, themeStyle('tabs_transfers_11', {  }, (theme ?? _styleTheme))]} onPress={undoGridChange} disabled={gridSaving || !gridHistory.length} testID="transfer-table-undo" accessibilityRole="button" accessibilityLabel="Undo transfer table change"><IconText style={styles.buttonText}>↶</IconText></TouchableOpacity>
              <TouchableOpacity style={[styles.button, themeStyle('tabs_transfers_12', {  }, (theme ?? _styleTheme))]} onPress={redoGridChange} disabled={gridSaving || !gridRedo.length} testID="transfer-table-redo" accessibilityRole="button" accessibilityLabel="Redo transfer table change"><IconText style={styles.buttonText}>↷</IconText></TouchableOpacity>
            </> : null}
            {!isPhoneLayout && pasteParsingAllowed ? <TouchableOpacity style={[styles.button, styles.outlineButton, themeStyle('tabs_transfers_13', {  }, (theme ?? _styleTheme))]} onPress={() => setShowPasteModal(true)} testID="transfer-paste">
              <Text style={styles.buttonText}>Paste Info</Text>
            </TouchableOpacity> : null}
            {!isPhoneLayout || isWizard ? <TouchableOpacity style={[styles.button, styles.roundButton]} onPress={handleAddPress} testID="transfer-add" accessibilityRole="button" accessibilityLabel="Add transfer">
              <IconText style={styles.buttonText}>+</IconText>
            </TouchableOpacity> : null}
          </View>
        ) : null}
      </View>
      {gridMessage ? <Text style={styles.helperText}>{gridMessage}</Text> : null}
      {tableEditing ? <HorizontalTableScroll style={styles.tableScroll} contentContainerStyle={styles.tableScrollContent}>
        <EditableDataGrid rows={sortedGridRows} columns={gridColumns} disabled={gridSaving} cellErrors={gridErrors} stagedDeleteIds={gridDeleteIds} onCellChange={changeGridCell} onDeleteRow={toggleGridDelete} onUndo={undoGridChange} onRedo={redoGridChange} sortKey={flightSort.key} sortDirection={flightSort.direction} onSort={sortFlightTable} styles={styles} theme={theme} />
      </HorizontalTableScroll> : null}
      {!tableEditing && showTransferCards ? (
        <View style={themeStyle('compactItemList', {}, theme)} testID={ground ? 'ground-transfer-summary-list' : 'flight-summary-list'}>
          {sortedFlights.map((flight) => (
            <View key={flight.id} style={styles.dayInfoCard}>
              <TransferSummaryCard flight={flight} members={groupMembers} showTravelers theme={theme}
                testID={`transfer-row-${flight.id}`} onPress={() => setSelectedTransfer(flight)} />
            </View>
          ))}
        </View>
      ) : null}
      {!tableEditing && !showTransferCards && !isPhoneLayout ? <>
      <HorizontalTableScroll
        style={styles.tableScroll}
        contentContainerStyle={styles.tableScrollContent}
      >
        <View style={styles.table}>
          <View style={[styles.tableRow, styles.tableHeader]}>
            {tableColumns.map((col, idx) => (
              <TouchableOpacity
                key={col.key}
                style={[
                  styles.cell,
                  fixedTableColumn(colWidth(col)),
                  col.key === 'actions' && Platform.OS === 'web' && featureTapToEditTables && (themeStyle('tabs_transfers_15', { theme: theme }, (theme ?? _styleTheme)) as any),
                  idx === tableColumns.length - 1 && styles.lastCell,
                ]}
                onPress={() => col.key !== 'actions' && sortFlightTable(String(col.key))}
              >
                <Text style={styles.headerText}>{col.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {sortedFlights.map((item) => (
            <TouchableOpacity key={item.id} style={styles.tableRow} testID={`transfer-row-${item.id}`} onPress={() => { setSelectedTransfer(item); }} activeOpacity={0.8}>
              {tableColumns.map((col, idx) => {
                const isLast = idx === tableColumns.length - 1;
                if (col.key === 'actions') {
                  return (
                    <View
                      key={`${item.id}-${col.key}`}
                      style={[
                        styles.cell,
                        styles.actionCell,
                        fixedTableColumn(colWidth(col)),
                        Platform.OS === 'web' && featureTapToEditTables && (themeStyle('tabs_transfers_16', { theme: theme }, (theme ?? _styleTheme)) as any),
                        isLast && styles.lastCell,
                      ]}
                    >
                      {!item.passengerInGroup ? <Text style={styles.warningText}>Passenger not in trip group</Text> : null}
                      <View style={styles.actionCell}>
                        <TouchableOpacity accessibilityRole="button" style={[styles.tableActionButton, styles.tableActionButtonPrimary, COMPACT_ACTION_BUTTON]}
                          onPress={() => setSelectedTransfer(item)} testID={`transfer-details-${item.id}`}>
                          <Text style={styles.buttonText}>Details</Text>
                        </TouchableOpacity>
                        {!readOnly ? (
                          <>
                            <TouchableOpacity style={[styles.tableActionButton, styles.tableActionButtonPrimary, COMPACT_ACTION_BUTTON]} onPress={() => openFlightDetails(item)} testID={`transfer-edit-${item.id}`}>
                              <Text style={styles.buttonText}>Edit</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={[styles.tableActionButton, styles.tableActionButtonDanger, COMPACT_ACTION_BUTTON]} onPress={() => removeFlight(item.id)} testID={`transfer-delete-${item.id}`}>
                              <Text style={styles.buttonText}>Delete</Text>
                            </TouchableOpacity>
                          </>
                        ) : (
                          <Text style={styles.cellText}>View only</Text>
                        )}
                      </View>
                      {!isFlightTransfer(item) && <TransferDirections compact lodgings={lodgings} departureDate={item.departure_date} arrivalDate={item.arrival_date || item.departure_date} origin={item.departure_location || item.departure_airport_label || item.departure_airport_code || ''}
                        destination={item.arrival_location || item.arrival_airport_label || item.arrival_airport_code || ''}
                        transferType={item.transfer_type || item.transferType || 'Flight'} mapApp={mapApp} styles={styles} />}
                    </View>
                  );
                }
                if (col.key === 'rating') {
                  return (
                    <View
                      key={`${item.id}-${col.key}`}
                      style={[
                        styles.cell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      <ItemRating status={item.status} averageRating={item.averageRating} ratingCount={item.ratingCount} userStars={item.userStars} readOnly={readOnly} onRate={(stars) => rateFlight(item.id, stars)} name="this transfer" testID={`transfer-table-rating-${item.id}`} theme={theme} />
                    </View>
                  );
                }
                const display = getColumnDisplayValue(item, col.key);
                return (
                  <View
                    key={`${item.id}-${col.key}`}
                    style={[
                      styles.cell,
                      fixedTableColumn(colWidth(col)),
                      isLast && styles.lastCell,
                    ]}
                  >
                    <Text style={styles.cellText}>{display as string}</Text>
                  </View>
                );
              })}
            </TouchableOpacity>
          ))}
          {isAddingRow ? (
            <View style={[styles.tableRow, styles.inputRow]}>
              {tableColumns.map((col, idx) => {
                const isLast = idx === tableColumns.length - 1;
                if (col.key === 'actions') {
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        styles.actionCell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      <Text style={styles.helperText}>Tap OK below to save</Text>
                    </View>
                  );
                }
                if (col.key === 'costPerPerson') {
                  const count = newFlight.passengerIds.length || 1;
                  const per = (Number(newFlight.cost) || 0) / count;
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      <Text style={styles.cellText}>{formatMoney(per, findActiveTrip()?.currency ?? 'USD')}</Text>
                    </View>
                  );
                }
                if (col.key === 'rating') {
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      <Text style={styles.cellText}>-</Text>
                    </View>
                  );
                }
                const valueMap: Record<string, string> = {
                  passenger_name: buildPassengerName(newFlight.passengerIds) || 'Select passengers',
                  status: normalizeItineraryStatus(newFlight.status, DEFAULT_NEW_ITINERARY_STATUS),
                  transfer_type: normalizeTransferType(newFlight.transferType),
                  departure_date: newFlight.departureDate,
                  departure_location: newFlight.departureLocation,
                  departure_time: newFlight.departureTime,
                  arrival_location: newFlight.arrivalLocation,
                  arrival_date: newFlight.arrivalDate,
                  arrival_time: newFlight.arrivalTime,
                  layover_duration: newFlight.layoverDuration,
                  cost: newFlight.cost,
                  carrier: newFlight.carrier,
                  flight_number: newFlight.flightNumber,
                  booking_reference: newFlight.bookingReference,
                };

                const setters: Record<string, (text: string) => void> = {
                  status: (text) => setNewFlight((prev) => ({ ...prev, status: normalizeItineraryStatus(text, DEFAULT_NEW_ITINERARY_STATUS) })),
                  transfer_type: (text) =>
                    setNewFlight((prev) => ({
                      ...prev,
                      transferType: TRANSFER_TYPES.includes(text as TransferType) ? (text as TransferType) : 'Flight',
                    })),
                  departure_date: (text) =>
                    setNewFlight((prev) => {
                      const nextArrival = ground || !prev.arrivalDate || prev.arrivalDate === prev.departureDate ? text : prev.arrivalDate;
                      return { ...prev, departureDate: text, arrivalDate: nextArrival };
                    }),
                  departure_location: (text) => setNewFlight((prev) => ({ ...prev, departureLocation: text })),
                  departure_time: (text) => setNewFlight((prev) => ({ ...prev, departureTime: text })),
                  arrival_location: (text) => setNewFlight((prev) => ({ ...prev, arrivalLocation: text })),
                  arrival_date: (text) => setNewFlight((prev) => ({ ...prev, arrivalDate: text })),
                  arrival_time: (text) => setNewFlight((prev) => ({ ...prev, arrivalTime: text })),
                  layover_duration: (text) => setNewFlight((prev) => ({ ...prev, layoverDuration: text })),
                  cost: (text) => setNewFlight((prev) => ({ ...prev, cost: sanitizeCostInput(text) })),
                  carrier: (text) => setNewFlight((prev) => ({ ...prev, carrier: text })),
                  flight_number: (text) => setNewFlight((prev) => ({ ...prev, flightNumber: text })),
                  booking_reference: (text) => setNewFlight((prev) => ({ ...prev, bookingReference: text.toUpperCase() })),
                };

                if (col.key === 'passenger_name') {
                  const displayName = valueMap.passenger_name || 'Select passengers';
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      <TouchableOpacity
                        style={[styles.input, styles.inlineInput, styles.dropdown, styles.passengerDropdown]}
                        onPress={togglePassengerDropdown}
                        ref={passengerDropdownRef}
                      >
                        <Text style={styles.cellText}>{displayName}</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                if (col.key === 'status') {
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      {Platform.OS === 'web' ? (
                        <select
                          value={valueMap.status}
                          onChange={(e) => setters.status(e.target.value)}
                          style={toWebStyle(styles.input, themeStyle('tabs_transfers_19', {  }, (theme ?? _styleTheme)))}
                        >
                          {ITINERARY_STATUSES.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Text style={styles.cellText}>{valueMap.status}</Text>
                      )}
                    </View>
                  );
                }
                if (col.key === 'transfer_type') {
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      {Platform.OS === 'web' ? (
                        <select
                          value={valueMap.transfer_type}
                          onChange={(e) => setters.transfer_type(e.target.value)}
                          style={toWebStyle(styles.input, themeStyle('tabs_transfers_20', {  }, (theme ?? _styleTheme)))}
                        >
                          {allowedTransferTypes.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Text style={styles.cellText}>{valueMap.transfer_type}</Text>
                      )}
                    </View>
                  );
                }

                if (col.key === 'departure_location' || col.key === 'arrival_location') {
                  const isDeparture = col.key === 'departure_location';
                  const rawValue = valueMap[col.key];
                  const label = rawValue || (isDeparture ? 'Departure location' : 'Arrival location');
                  const displayValue = getLocationInputValue(rawValue, isDeparture ? 'dep' : 'arr', locationTarget);
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        styles.locationField,
                        themeStyle('tabs_transfers_21', { fixedTableColumn: fixedTableColumn, colWidth: colWidth, col: col }, (theme ?? _styleTheme)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      {ground ? <View style={themeStyle('tabs_transfers_22', {  }, (theme ?? _styleTheme))}>
                        <HotelAddressPicker hotels={lodgings} activities={activities} date={isDeparture ? newFlight.departureDate : newFlight.arrivalDate || newFlight.departureDate}
                          styles={styles} testID={`ground-inline-${isDeparture ? 'departure' : 'arrival'}-hotel`} onSelect={setters[col.key]} />
                        <TextInput style={[styles.input, themeStyle('tabs_transfers_23', {  }, (theme ?? _styleTheme))]} value={transferLocationFieldLabel(rawValue, lodgings, isDeparture ? newFlight.departureDate : newFlight.arrivalDate || newFlight.departureDate, activities)} onChangeText={setters[col.key]} autoComplete="off" />
                      </View> : (
                      <TouchableOpacity
                        style={[styles.input, themeStyle('tabs_transfers_24', {  }, (theme ?? _styleTheme))]}
                        onPress={() => openLocationOverlay(isDeparture ? 'dep' : 'arr', rawValue)}
                      >
                        <Text style={[styles.cellText, !displayValue ? themeStyle('tabs_transfers_25', {  }, (theme ?? _styleTheme)) : null]}>
                          {displayValue || (isDeparture ? 'Select departure airport' : 'Select arrival airport')}
                        </Text>
                      </TouchableOpacity>
                      )}
                    </View>
                  );
                }

                if (col.key === 'departure_time' || col.key === 'arrival_time') {
                  return (
                    <View
                      key={`input-${col.key}`}
                      style={[
                        styles.cell,
                        fixedTableColumn(colWidth(col)),
                        isLast && styles.lastCell,
                      ]}
                    >
                      <DateField
                        mode="time"
                        value={valueMap[col.key]}
                        onChange={setters[col.key]}
                        styles={styles}
                        theme={theme}
                        testID={`transfer-new-${col.key === 'departure_time' ? 'departure' : 'arrival'}-time`}
                        accessibilityLabel={col.key === 'departure_time' ? 'Departure time' : 'Arrival time'}
                      />
                    </View>
                  );
                }

                return (
                  <View
                    key={`input-${col.key}`}
                    style={[
                      styles.cell,
                      fixedTableColumn(colWidth(col)),
                      isLast && styles.lastCell,
                    ]}
                  >
                    <TextInput
                      placeholder={col.label}
                      style={styles.cellInput}
                      value={valueMap[col.key]}
                      keyboardType={col.key === 'cost' ? 'numeric' : 'default'}
                      onChangeText={setters[col.key]}
                    />
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      </HorizontalTableScroll>
      </> : null}
      <View style={styles.totalRow}>
        {privateFieldsHidden ? <Text style={styles.helperText}>Booking details are private to travelers.</Text> : <Text style={styles.flightTitle}>Total {transferScope === 'ground' ? 'ground transfer' : transferScope === 'all' ? 'transfer' : 'flight'} cost: {formatMoney(flightsTotal, findActiveTrip()?.currency ?? 'USD')}</Text>}
      </View>
        </>
      ) : null}

      {showLocationOverlay ? (
        <View style={styles.dropdownOverlay}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close location list" style={styles.dropdownBackdrop} onPress={closeLocationOverlay} />
          <View style={styles.dropdownPortal}>
            <TextInput
              style={[styles.input, styles.inlineInput]}
              placeholder="Search airports or cities"
              value={locationSearch}
              onChangeText={(text: string) => {
                setLocationSearch(text);
                if (locationFieldTarget) fetchLocationSuggestions(locationFieldTarget, text);
              }}
              onBlur={() => commitLocationOverlay()}
              onKeyPress={(e: any) => {
                if (e?.nativeEvent?.key === 'Enter' || e?.nativeEvent?.key === 'Tab') {
                  commitLocationOverlay();
                }
              }}
              autoFocus
            />
            <ScrollView scrollPolicy="dialog" keyboardDismissMode="none" style={styles.dropdownScroll}>
              {locationSuggestions.map((loc) => (
                <DropdownOptionButton
                  key={`overlay-${loc}`}
                  styles={styles}
                  onPressIn={() => {
                    locationSelectInProgressRef.current = true;
                  }}
                  onPress={() => {
                    const codeMatch = loc.match(/\(([A-Za-z]{3})\)/i);
                    const code = codeMatch ? codeMatch[1].toUpperCase() : loc;
                    if (locationFieldTarget === 'dep') {
                      setNewFlight((prev) => ({ ...prev, departureLocation: code, departureAirportCode: code }));
                    } else if (locationFieldTarget === 'arr') {
                      setNewFlight((prev) => ({ ...prev, arrivalLocation: code, arrivalAirportCode: code }));
                    }
                    closeLocationOverlay();
                  }}
                >
                  <Text style={styles.cellText}>{loc}</Text>
                </DropdownOptionButton>
              ))}
              {!locationSuggestions.length ? <Text style={styles.helperText}>Type to search airports</Text> : null}
            </ScrollView>
          </View>
        </View>
      ) : null}

      {showPassengerDropdown && passengerAnchor ? (
        <View style={styles.passengerOverlay}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close passenger list" style={styles.passengerOverlayBackdrop} onPress={() => setShowPassengerDropdown(false)} />
          <View
            style={[
              styles.passengerOverlayList,
              themeStyle('tabs_transfers_26', { passengerAnchor: passengerAnchor }, (theme ?? _styleTheme)),
            ]}
          >
            {groupMembers.map((member) => {
              const name = formatMemberName(member);
              const selected = newFlight.passengerIds.includes(member.id);
              return (
                <DropdownOptionButton
                  key={member.id}
                  styles={styles}
                  onPress={() => {
                    const next = selected
                      ? newFlight.passengerIds.filter((id) => id !== member.id)
                      : [...newFlight.passengerIds, member.id];
                    setNewFlightPassengers(next);
                  }}
                >
                  <Text style={styles.cellText}>{`${selected ? '[x] ' : ''}${name}`}</Text>
                </DropdownOptionButton>
              );
            })}
          </View>
        </View>
      ) : null}
      {airportTarget && airportAnchor && !airportTarget.startsWith('modal-') ? (
        <View
          style={[
            styles.passengerOverlay,
            themeStyle('tabs_transfers_27', {  }, (theme ?? _styleTheme)),
          ]}
        >
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close airport list" style={[styles.passengerOverlayBackdrop, themeStyle('tabs_transfers_28', {  }, (theme ?? _styleTheme))]} onPress={hideAirportDropdown} />
          <View
            style={[
              styles.passengerOverlayList,
              themeStyle('tabs_transfers_29', { airportAnchor: airportAnchor }, (theme ?? _styleTheme)),
            ]}
          >
            {airportSuggestions.map((airport) => (
              <DropdownOptionButton
                key={`${airport.iata_code}-${airport.name}`}
                styles={styles}
                onPressIn={() => {
                  airportSelectInProgressRef.current = true;
                }}
                onPress={() => {
                  selectAirport(airportTarget, airport);
                  airportSelectInProgressRef.current = false;
                }}
              >
                <Text style={styles.cellText}>{formatAirportLabel(airport)}</Text>
              </DropdownOptionButton>
            ))}
          </View>
        </View>
      ) : null}
      {!readOnly && showPasteModal ? (
        <Modal transparent visible={showPasteModal} animationType="fade" onRequestClose={() => setShowPasteModal(false)}>
          <View style={[styles.passengerOverlay, themeStyle('tabs_transfers_30', {  }, (theme ?? _styleTheme))]}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close booking info" style={styles.passengerOverlayBackdrop} onPress={() => setShowPasteModal(false)} />
            <View style={[styles.modalCard, themeStyle('tabs_transfers_31', {  }, (theme ?? _styleTheme))]}>
              <Text style={styles.sectionTitle}>Paste Booking Info</Text>
              <Text style={styles.helperText}>Paste your flight confirmation email or text below, and our AI will extract the details.</Text>
              <TextInput
                style={[styles.input, themeStyle('tabs_transfers_32', {  }, (theme ?? _styleTheme))]}
                multiline
                placeholder="Paste email text or itinerary here…"
                value={pasteText}
                onChangeText={setPasteText}
                editable={!isParsing}
              />
              <View style={styles.row}>
                <TouchableOpacity style={[styles.button, styles.dangerButton]} onPress={() => { setShowPasteModal(false); setPasteText(''); }} disabled={isParsing}>
                  <Text style={styles.dangerButtonText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.button, isParsing && themeStyle('tabs_transfers_33', {  }, (theme ?? _styleTheme))]} onPress={handlePasteAndParse} disabled={isParsing}>
                  <Text style={styles.buttonText}>{isParsing ? 'Parsing…' : 'Parse & Add'}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      ) : null}
      {selectedTransfer ? React.createElement(isFlightTransfer(selectedTransfer) ? FlightDetailsDialog : GroundTransferDetailsDialog, {
        flight: selectedTransfer, backendUrl, headers, styles, theme, readOnly, mapApp, lodgings, activities,
        testID: isFlightTransfer(selectedTransfer) ? 'flight-screen-details' : 'ground-transfer-screen-details',
        onClose: () => setSelectedTransfer(null),
        onEdit: () => { const item = selectedTransfer; setSelectedTransfer(null); openFlightDetails(item); },
        onDelete: () => { const item = selectedTransfer; setSelectedTransfer(null); void removeFlight(item.id); },
        onRate: (stars: number) => rateFlight(selectedTransfer.id, stars),
      }) : null}
      <TransferEditor
        backendUrl={backendUrl}
        headers={headers}
        transferTypes={allowedTransferTypes}
        mapApp={mapApp}
        lodgings={lodgings}
        activities={activities}
        visible={!readOnly && Boolean(editingFlight && editingFlightId)}
        flightId={editingFlightId}
        flight={editingFlight}
        overlayStyle={modalOverlayStyle}
        cardStyle={modalCardStyle}
        airportAnchor={airportAnchorInWindow ? airportAnchor : null}
        airportTarget={airportAnchorInWindow ? airportTarget : null}
        airportSuggestions={airportAnchorInWindow ? airportSuggestions : []}
        formatAirportLabel={formatAirportLabel}
        onHideAirportDropdown={hideAirportDropdown}
        onSelectAirport={(target, airport) => {
          selectAirport(target, airport);
          airportSelectInProgressRef.current = false;
        }}
        onAirportOptionPressIn={() => {
          // Mirrors the guard already used by the non-modal airport dropdown further up this
          // file: clicking a dropdown option blurs the text input first, which fires onBlur ->
          // applyTopAirportSuggestion before the click/press event can complete. Without this,
          // that onBlur handler auto-selects the *first* suggestion (or clears the field) and
          // hides the dropdown out from under the click — so the option the user actually clicked
          // never gets selected. Only worked before when exactly one suggestion remained, because
          // then onBlur's own top-suggestion logic happened to pick the right one anyway.
          airportSelectInProgressRef.current = true;
        }}
        groupMembers={groupMembers}
        userMembers={userMembers}
        styles={styles}
        theme={theme}
        formatMemberName={formatMemberName}
        payerName={payerName}
        getLocationInputValue={getLocationInputValue}
        showAirportDropdown={showAirportDropdown}
        parseLayoverDuration={parseLayoverDuration}
        onAirportEnter={applyTopAirportSuggestion}
        setFlight={setEditingFlight}
        setPassengerIds={setEditingFlightPassengers}
        modalDepLocationRef={modalDepLocationRef}
        modalArrLocationRef={modalArrLocationRef}
        modalLayoverLocationRef={modalLayoverLocationRef}
        onClose={closeFlightDetails}
        onSave={saveFlightDetails}
      />
    </View>
  );
};

export const mergeFlightsFromApi = (list: Flight[]): Flight[] =>
  list.map((f) => normalizeFlightFromApi(f));

