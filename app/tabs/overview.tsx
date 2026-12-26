// @ts-nocheck
import { screenFetch as fetch } from '../cache/screenFetch';
import { formatMoney } from '../../packages/domain/src/money';
import ActivitySummaryCard from '../components/ActivitySummaryCard';
import IconText from '../components/IconText';
import TransferSummaryCard from '../components/TransferSummaryCard';
import CarRentalSummaryCard from '../components/CarRentalSummaryCard';
import { formatRentalDetails } from '../utils/carRentalDetails';
import Icon, { type IconName } from '../components/Icon';
import { describeTransferRoute } from '../utils/transferRoute';
export { describeTransferRoute } from '../utils/transferRoute';
import ActionDropdown from '../components/ActionDropdown';
import BannerPicturePicker from '../components/BannerPicturePicker';
import { resolveComponentTheme as resolveStyleTheme, themeStyle } from '../theme/theme';


import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// @ts-nocheck
import AddToCalendarButton from '../components/AddToCalendarButton';
import { activityCalendarEvent, uiTransferCalendarEvent, lodgingCalendarEvent, rentalCalendarEvent, makeCalendarEvent, type CalendarEvent } from '../utils/calendarEvents';
import { normalizeTransferType } from '../utils/transferTypes';
import { FlightDetailsDialog, GroundTransferDetailsDialog } from '../components/TransferDetailsDialog';
import { isFlightTransfer } from '../utils/transferCategory';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View, Image, type LayoutChangeEvent, useWindowDimensions } from 'react-native';
import { SharedScrollView as ScrollView } from '../components/SharedScrollView';
import { addDaysToIso, computeTripDays, validateTripDates } from '../utils/createTripWizard';
import { renderRichTextBlocks } from '../utils/richText';
import { buildBookingPriorities, BookingPriorityItem, BookingPriorityUrgency } from '../utils/bookingPriorities';
import {
  buildOverviewRows,
  type DetailItem,
  formatFlightDetails,
  formatTourDetails,
  type OverviewRow,
} from '../utils/overviewBuilder';
import { type MapApp } from '../utils/mapLinks';
import {
  computeEndDateFromDuration,
  formatMonthYear,
} from '../utils/tripDates';
import { buildMemberDisplayLookup, dedupeMembersByIdentity, formatMemberDisplayName } from '../utils/memberDisplay';
import { normalizeDateString } from '../utils/normalizeDateString';
import DayDropBar from '../components/DayDropBar';
import ItineraryDayBar from '../components/ItineraryDayBar';
import { useDropDrag } from '../hooks/useDropDrag';
import { formatDateLong } from '../utils/formatDateLong';
import { dayToOpen, localIsoDate } from '../utils/tripDayFocus';
import {
  buildFlightPayload,
  createFlightDraftForTrip,
  createInitialFlightState,
  type Flight,
  type FlightEditDraft,
  type GroupMemberOption,
} from '../tabs/transfers';
import {
  buildLodgingPayload,
  createInitialLodgingState,
  createLodgingDraftForTrip,
  createLodgingForTrip,
  saveLodgingApi,
  toLodgingDraft,
  type LodgingDraft,
} from '../tabs/lodging';
import {
  ACTIVITY_TYPES,
  buildActivityPayload,
  createInitialActivityState,
  createActivityForTrip,
  fetchActivitySuggestions,
  moveActivityToDay,
  type ActivityMoveNotice,
  type ActivityMedia,
  type ActivitySuggestion,
  type TourDraft,
} from '../tabs/activities';
import {
  buildCarRentalFromDraft,
  createInitialCarRentalDraft,
  type CarRental,
  type CarRentalDraft,
} from '../tabs/carRentals';
import AvatarStack from '../components/AvatarStack';
import { formatStayRange, stayDayNote } from '../utils/stayDates';
import DestinationPlaceholderCard from '../components/DestinationPlaceholderCard';
import ActivityEditForm from '../components/ActivityEditForm';
import CarRentalEditForm from '../components/CarRentalEditForm';
import { buildRentalDraftFromRow, buildTourDraftFromRow, getOverviewSaveFlags } from '../utils/overviewEditing';
import {
  buildDayEventsMap,
  flightMatchesDay,
  buildDayPlanLines,
  lodgingCoversDay,
  rentalMatchesDay,
  tourMatchesDay,
} from '../utils/overviewDayEvents';
import { FlightEditingForm, GroundTransferEditingForm } from '../components/TransferEditingForm';
import DateField from '../components/DateField';
import NearbyPlacesPanel from '../components/NearbyPlacesPanel';
import TripsLikeThis from '../components/TripsLikeThis';
import DayActivitiesOrdering from '../components/DayActivitiesOrdering';
import { orderDayActivities } from '../../packages/domain/src/dayOrder';
import { selectPlanningDayPoints } from '../../packages/domain/src/planningMapPoints';
import TripDayMap from '../components/TripDayMap';
import { type TripMapPoint } from '../utils/googleMaps';
import ConfirmDialog from '../components/ConfirmDialog';
import LodgingDialog from '../components/LodgingDialog';
import TripItemDetailsDialog from '../components/TripItemDetailsDialog';
import ReactionBar, { type ReactionSummary, type ReactionValue } from '../components/ReactionBar';
import GetYourGuideCta from '../components/GetYourGuideCta';
import GetYourGuideTourLink, { GetYourGuideDisclosure } from '../components/GetYourGuideTourLink';
import { canBookTour, useGetYourGuideTourLinks } from '../hooks/useGetYourGuideTourLinks';
import { optionalActivitiesForDay } from '../utils/optionalActivities';
import AddItemPopover, { type AddItemActivityOption, type AddItemKind } from '../components/AddItemPopover';
import NoteInputDialog, { type NoteSubmit } from '../components/NoteInputDialog';
import ChecklistInputDialog, { type ChecklistSubmit } from '../components/ChecklistInputDialog';
import ItineraryDocumentImport, { canShowItineraryDocumentImport } from '../components/ItineraryDocumentImport';
import ItineraryDraftsPanel from '../components/ItineraryDraftsPanel';
import InlineDraftProposals from '../components/InlineDraftProposals';
import TripAssistantToolsDialog from '../components/TripAssistantToolsDialog';
import { useAccountScopeKey } from '../hooks/useAccountScopeKey';
import type { DraftReviewLink } from '../utils/appRoutes';
// AsyncStorage is loaded lazily (see getAsyncStorage below) so the day-card
// cache import doesn't add @react-native-async-storage/async-storage to the
// module-evaluation graph of every tab that ends up importing this file.
type AsyncStorageModule = typeof import('@react-native-async-storage/async-storage').default;
let _asyncStoragePromise: Promise<AsyncStorageModule | null> | null = null;
const getAsyncStorage = (): Promise<AsyncStorageModule | null> => {
  if (!_asyncStoragePromise) {
    _asyncStoragePromise = import('@react-native-async-storage/async-storage')
      .then((mod) => mod.default ?? (mod as unknown as AsyncStorageModule))
      .catch(() => null);
  }
  return _asyncStoragePromise;
};
import { LEGACY_ITINERARY_STATUS, normalizeItineraryStatus } from '../utils/itineraryStatus';
import { useImageSourceGetter } from '../utils/imageSource';
import { formatTemperatureFromCelsius, normalizeTemperatureUnit, type TemperatureUnit } from '../utils/temperatureUnit';
import { printItinerary as openPrintableItinerary } from '../utils/printableItinerary';
import CsvTransferControls from '../components/CsvTransferControls';
import { startItemSaveTask } from '../utils/analytics/track';
import { formatClockTime } from '../utils/timeFormat';
import { scrollClearanceStyle, usePageScrollClearance } from '../contexts/PageScrollClearanceContext';

type Trip = {
  id: string;
  groupId: string;
  name: string;
  description?: string | null;
  notes?: string | null;
  destination?: string | null;
  locationIds?: string[];
  startDate?: string | null;
  endDate?: string | null;
  startMonth?: number | null;
  startYear?: number | null;
  durationDays?: number | null;
  currency?: string | null;
  createdAt: string;
};

type GroupView = {
  id: string;
  name: string;
  members: Array<{ id: string; userEmail?: string; email?: string; guestName?: string }>;
  invites?: Array<{ id: string; inviteeEmail: string; status: string }>;
};

type Lodging = {
  currency?: string | null;
  id: string;
  status?: string;
  name: string;
  checkInDate: string;
  checkOutDate: string;
  rooms: string;
  refundBy: string;
  totalCost: string;
  costPerNight: string;
  address: string;
  imageUrl?: string;
};

type Tour = {
  currency?: string | null;
  nearLodgingId?: import('../../server/src/types').Activity['nearLodgingId'];
  id: string;
  status?: string;
  date: string;
  name: string;
  startLocation: string;
  startTime: string;
  duration: string;
  cost: string;
  freeCancelBy: string;
  bookedOn: string;
  reference: string;
};

type ItineraryDetailKind = 'activity' | 'place' | 'note' | 'checklist';

type ChecklistChildRecord = {
  id: string;
  detailId: string;
  position: number;
  label: string;
  checkedBy?: string | null;
  checkedAt?: string | null;
  createdAt: string;
};

type ItineraryDetail = {
  id: string;
  day: number;
  time?: string | null;
  activity: string;
  cost?: number | null;
  kind?: ItineraryDetailKind;
  placeId?: string | null;
  noteBody?: string | null;
  position?: number;
  checklistItems?: ChecklistChildRecord[];
  reactions?: ReactionSummary;
};

const formatEtaSeconds = (seconds?: number | null): string | null => {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} min`;
};

type OverviewTabProps = {
  backendUrl: string;
  headers: Record<string, string>;
  jsonHeaders: Record<string, string>;
  trip: Trip | null;
  group: GroupView | null;
  attendees: Array<{
    id: string;
    userId?: string | null;
    guestName?: string;
    email?: string;
    userEmail?: string;
    firstName?: string;
    lastName?: string;
    status?: 'active' | 'pending' | 'removed';
    removedAt?: string | null;
  }>;
  flights: Flight[];
  lodgings: Lodging[];
  tours: Tour[];
  carRentals: CarRental[];
  defaultPayerId: string | null;
  styles: Record<string, any>;
  mapApp: MapApp;
  temperatureUnit?: TemperatureUnit;
  aiItineraryPending?: boolean;
  aiItineraryStageLabel?: string | null;
  aiItineraryStageDetail?: string | null;
  aiItineraryEtaSeconds?: number | null;
  aiItineraryFailedMessage?: string | null;
  onRetryAiItinerary?: (tripId: string) => void;
  /** Present only when AI itinerary generation is available; starts generation for the open trip. */
  onGenerateAiItinerary?: (tripId: string) => void;
  onDismissAiItineraryError?: (tripId: string) => void;
  onCancelAiItinerary?: (tripId: string) => void;
  // Reflects the `ai_itinerary_generation` feature flag (+ tier entitlement)
  // for the current user. When false, the Retry button is hidden since a
  // retry would just 402 again.
  aiItineraryGenerationAllowed?: boolean;
  editSignal?: number;
  goToDay1Signal?: number;
  onUpdateCurrency?: (tripId: string, currency: string) => void;
  onOpenShareTrip?: () => void;
  onOpenAddress: (address: string) => void;
  onRefreshTrips: () => void;
  onRefreshGroups: () => void;
  onRefreshGroupMembers: () => void;
  onFlightDataChanged: () => void;
  onLodgingDataChanged: () => void;
  onTourDataChanged: () => void;
  onCarRentalDataChanged?: () => void;
  onAddCarRental: (rental: CarRental) => void;
  onUpdateCarRental?: (id: string, draft?: CarRentalDraft) => boolean | void | Promise<boolean | void>;
  openFlightInFlightsTab: (flightId: string) => void;
  openLodgingDetails: (lodging: Lodging) => void;
  theme?: AppTheme;
  readOnly?: boolean;
  /** Move the inline day add buttons into the phone navigation's Add menu. */
  useBottomAddMenu?: boolean;
  /** One-shot request from the phone Add menu: open this item type's add form, then call onAutoOpenAddHandled. */
  autoOpenAdd?: 'flight' | 'lodging' | 'activity' | 'transfer' | 'rental' | 'person' | 'note' | 'checklist' | null;
  onAutoOpenAddHandled?: () => void;
  featureStandardizedItemDialogs?: boolean;
  // Kill switch for the designed gradient placeholder shown in place of a
  // missing day/trip cover photo (implementation-plan-ux-remediation.md,
  // Initiative B). Defaults to `true`; `false` reverts to the plain empty
  // fallback tile.
  featureCoverPhotoFallbackV2?: boolean;
  // Gate the reaction bar / checklist-item toggle interactions themselves (not just visibility)
  // against their server-side feature flags, so a disabled flag makes the control inert instead
  // of letting a tap reach a 403 that the global permissionDeniedInterceptor would otherwise pop
  // as a "Permission Denied" alert. Default `true` — both flags default to on server-side, and
  // these gate already-relied-upon controls rather than optional new UI, so the safer default
  // while the real value is still loading is "keep working," not "briefly go inert."
  featureItineraryReactions?: boolean;
  featureItineraryItemKinds?: boolean;
  featureItineraryDocumentImport?: boolean;
  // Itinerary drafts (fail-closed flag): review banner, draft review screen and JSON import.
  featureItineraryDrafts?: boolean;
  onOpenDraftHistory?: () => void;
  draftHistoryRefreshSignal?: number;
  currentUserId?: string | null;
  openDraftLink?: { tripId: string; draftId: string; revision: number | null } | null;
  onOpenDraftLinkHandled?: () => void;
  // Day-plan (notes, checklists, places) CSV import/export.
  featureDayPlanCsvImport?: boolean;
  featureDayPlanCsvExport?: boolean;
  userTier?: string | null;
  documentImportAllowed?: boolean;
  /** Defined in offline mode (including null when this trip has no itinerary). */
  cachedItinerary?: {
    id: string | null;
    planMarkdown: string | null;
    details: unknown[];
  } | null;
  onItineraryCacheChange?: (tripId: string, snapshot: {
    id: string | null;
    planMarkdown: string | null;
    details: unknown[];
  }) => void;
};

type DayCard = {
  date: string;
  label: string;
  items: string[];
  location?: string | null;
  title?: string;
  summary?: string;
};

type DetailSection = {
  calendarEvent?: CalendarEvent | null;
  title?: string;
  subtitle?: string;
  items: DetailItem[];
};

type DetailModalState = {
  title: string;
  sections: DetailSection[];
  kind?: 'flight' | 'lodging' | 'activity';
  item?: Flight | Lodging | Tour;
};

export const dedupeAttendees = (
  attendees: OverviewTabProps['attendees']
): OverviewTabProps['attendees'] => {
  return dedupeMembersByIdentity(attendees ?? []);
};

export const formatAttendeeLabel = (member: OverviewTabProps['attendees'][number]) => {
  return formatMemberDisplayName(member);
};

export const formatUserDisplayName = (member: {
  firstName?: string | null;
  lastName?: string | null;
  guestName?: string | null;
  email?: string | null;
  userEmail?: string | null;
}) => {
  return formatMemberDisplayName(member);
};

type DayLocationInfo = {
  flights: Flight[];
  lodgings: Lodging[];
  tours: Tour[];
  rentals: CarRental[];
};

type OverviewWeather = {
  date: string;
  icon: string;
  description?: string | null;
  temperatureHighC?: number | null;
  resolvedLocation?: string | null;
};

const normalizeWeatherLocationText = (value?: string | null): string =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .trim();

const usStatePattern =
  '(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|IA|ID|IL|IN|KS|KY|LA|MA|MD|ME|MI|MN|MO|MS|MT|NC|ND|NE|NH|NJ|NM|NV|NY|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VA|VT|WA|WI|WV|WY|Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming)';

const streetSuffixPattern =
  /\b(?:aly|alley|ave|avenue|blvd|boulevard|cir|circle|ct|court|dr|drive|hwy|highway|ln|lane|pkwy|parkway|pl|place|rd|road|st|street|ter|terrace|trl|trail|way)\b/i;

export const makeWeatherLocationGeofriendly = (
  location?: string | null,
  fallbackLocation?: string | null,
  options: { stripLodgingWords?: boolean } = {}
): string => {
  const original = normalizeWeatherLocationText(location);
  const fallback = normalizeWeatherLocationText(fallbackLocation);
  if (!original) return fallback;

  const commaParts = original.split(',').map((part) => part.trim()).filter(Boolean);
  if (commaParts.length >= 3) {
    const [last, secondLast] = [commaParts[commaParts.length - 1], commaParts[commaParts.length - 2]];
    const city = commaParts[commaParts.length - 3];
    const country = /^(?:us|usa|united states)$/i.test(last) ? 'US' : last;
    const state = secondLast.replace(/\b\d{5}(?:-\d{4})?\b/g, '').trim();
    if (city && state) return `${city}, ${state}, ${country}`.trim();
  }

  const stateMatch = original.match(new RegExp(`\\b(${usStatePattern})\\b`, 'i'));
  if (stateMatch?.index != null) {
    const beforeState = original.slice(0, stateMatch.index).trim();
    const afterState = original.slice(stateMatch.index + stateMatch[0].length).trim();
    const countryMatch = afterState.match(/\b(?:US|USA|United States)\b/i);
    const country = countryMatch ? 'US' : '';
    const state = stateMatch[0];
    const beforeTokens = beforeState.split(/\s+/).filter(Boolean);
    let suffixIndex = -1;
    for (let idx = beforeTokens.length - 1; idx >= 0; idx -= 1) {
      if (streetSuffixPattern.test(beforeTokens[idx])) {
        suffixIndex = idx;
        break;
      }
    }
    const cityTokens = beforeTokens.slice(suffixIndex + 1).filter((token) => !/^\d/.test(token));
    const city = cityTokens.join(' ').trim();
    if (city) return [city, state, country].filter(Boolean).join(', ');
  }

  if (options.stripLodgingWords) {
    const cleanedLodgingName = original
      .replace(/\b(?:airbnb|hotel|inn|suites?|resort|lodging|accommodations?|by ihg|express)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\s+-\s+$/g, '')
      .trim();
    if (cleanedLodgingName && cleanedLodgingName !== original) return cleanedLodgingName;
  }

  return original || fallback;
};

export const buildDayWeatherLocation = (info?: DayLocationInfo | null, fallbackLocation?: string | null) => {
  const fallback = String(fallbackLocation ?? '').trim();
  if (!info) return fallback;

  const lodging = info.lodgings[0];
  if (lodging) {
    const rawAddress = normalizeWeatherLocationText(lodging.address);
    const address = rawAddress ? makeWeatherLocationGeofriendly(rawAddress, fallback) : '';
    if (address) return address;
    return makeWeatherLocationGeofriendly(lodging.name, fallback, { stripLodgingWords: true }) || fallback;
  }

  const arrivalFlight = info.flights.find((flight) =>
    String(flight.arrival_airport_code ?? flight.arrival_location ?? '').trim()
  );
  if (arrivalFlight) {
    return String(arrivalFlight.arrival_airport_code ?? arrivalFlight.arrival_location ?? '').trim() || fallback;
  }

  return fallback;
};

export const isWithinOverviewWeatherWindow = (
  currentDateIso?: string | null,
  tripStartDateIso?: string | null,
  tripEndDateIso?: string | null
) => {
  const current = normalizeDateString(currentDateIso ?? '');
  const start = normalizeDateString(tripStartDateIso ?? '');
  const end = normalizeDateString(tripEndDateIso ?? tripStartDateIso ?? '');
  if (!current || !start || !end) return false;
  const currentTime = new Date(current).getTime();
  const startTime = new Date(start).getTime();
  const endTime = new Date(end).getTime();
  if ([currentTime, startTime, endTime].some((value) => Number.isNaN(value))) return false;
  const msPerDay = 24 * 60 * 60 * 1000;
  return currentTime >= startTime - 7 * msPerDay && currentTime <= endTime + msPerDay;
};

/** The day's optional activities plus template suggestions offered in the "Add activity" menu, in all. */
/** How long "Add activity" waits for template suggestions before opening the form without them. */
const SUGGESTION_WAIT_MS = 800;
const MAX_POPOVER_ACTIVITIES = 4;

const localTodayIso = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const OverviewTabView: React.FC<OverviewTabProps> = ({
  backendUrl,
  headers,
  jsonHeaders,
  trip,
  group,
  attendees,
  flights,
  lodgings,
  tours,
  carRentals,
  defaultPayerId,
  styles,
  mapApp,
  temperatureUnit = 'fahrenheit',
  aiItineraryPending,
  aiItineraryStageLabel,
  aiItineraryStageDetail,
  aiItineraryEtaSeconds,
  aiItineraryFailedMessage,
  onRetryAiItinerary,
  onGenerateAiItinerary,
  onDismissAiItineraryError,
  onCancelAiItinerary,
  aiItineraryGenerationAllowed = true,
  editSignal,
  goToDay1Signal,
  onUpdateCurrency,
  onOpenShareTrip,
  onOpenAddress,
  onRefreshTrips,
  onRefreshGroups,
  onRefreshGroupMembers,
  onFlightDataChanged,
  onLodgingDataChanged,
  onTourDataChanged,
  onCarRentalDataChanged,
  onAddCarRental,
  onUpdateCarRental,
  openFlightInFlightsTab: _openFlightInFlightsTab,
  openLodgingDetails,
  theme: _providedTheme,
  readOnly = false,
  autoOpenAdd = null,
  useBottomAddMenu = false,
  onAutoOpenAddHandled,
  featureStandardizedItemDialogs = false,
  featureCoverPhotoFallbackV2 = true,
  featureItineraryReactions = true,
  featureItineraryItemKinds = true,
  featureItineraryDocumentImport = false,
  featureItineraryDrafts = false,
  onOpenDraftHistory,
  draftHistoryRefreshSignal,
  currentUserId = null,
  openDraftLink = null,
  onOpenDraftLinkHandled,
  featureDayPlanCsvImport = false,
  featureDayPlanCsvExport = false,
  userTier,
  documentImportAllowed,
  cachedItinerary,
  onItineraryCacheChange,
}) => {
  const _styleTheme = useStyleTheme();
  const scrollClearance = usePageScrollClearance();
  const assistantScope = useAccountScopeKey(backendUrl, headers.Authorization ?? headers.authorization);
  const [assistantTool, setAssistantTool] = useState<{ kind: 'access' | 'assistant' | 'daily'; tripId: string; scope: number } | null>(null);
  const [localDraftLink, setLocalDraftLink] = useState<DraftReviewLink | null>(null);
  useEffect(() => { setAssistantTool(null); setLocalDraftLink(null); }, [trip?.id, assistantScope]);

  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const { width: viewportWidth, height: viewportHeight } = useWindowDimensions();
  const isPhoneLayout = viewportWidth < 700;
  const tripDateCellStyle = themeStyle('tabs_overview_98', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme));
  const isTabletLayout = viewportWidth >= 700 && viewportWidth < 1100;
  const dayHeroHeight = Math.max(190, Math.min(300, viewportWidth * (isPhoneLayout ? 0.52 : 0.3)));
  const lodgingThumbnailSize = isPhoneLayout ? 64 : isTabletLayout ? 72 : 80;
  const stripResizeMode = useCallback((style: any) => {
    const flattened = StyleSheet.flatten(style);
    if (!flattened || typeof flattened !== 'object' || !('resizeMode' in flattened)) {
      return style;
    }
    const { resizeMode: _resizeMode, ...rest } = flattened as Record<string, unknown>;
    return rest;
  }, []);
  const dayHeroImageStyle = useMemo(() => stripResizeMode(styles.dayHeroImage), [stripResizeMode, styles.dayHeroImage]);
  const lodgingImageStyle = useMemo(() => stripResizeMode(styles.lodgingImage), [stripResizeMode, styles.lodgingImage]);
  const getImageSource = useImageSourceGetter();
  const responsiveCardStyle = useMemo(
    () => (themeStyle('tabs_overview_1', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme))),
    [isPhoneLayout, _styleTheme]
  );
  const [itineraryDetails, setItineraryDetails] = useState<ItineraryDetail[]>([]);
  const [itineraryLoading, setItineraryLoading] = useState(false);
  const [itineraryId, setItineraryId] = useState<string | null>(null);
  // Bumped after a day-plan CSV import so the itinerary is read again, bypassing the cache.
  const [itineraryReload, setItineraryReload] = useState(0);
  useEffect(() => {
    if (draftHistoryRefreshSignal) setItineraryReload(count => count + 1);
  }, [draftHistoryRefreshSignal]);
  const [itineraryPlanMarkdown, setItineraryPlanMarkdown] = useState<string | null>(null);
  const [showItineraryPlanNotes, setShowItineraryPlanNotes] = useState(false);
  const [editingDetailId, setEditingDetailId] = useState<string | null>(null);
  const [detailDraft, setDetailDraft] = useState({ day: '1', time: '', activity: '', cost: '' });
  const [addPopoverOpen, setAddPopoverOpen] = useState(false);
  const [schedulingOptionalActivity, setSchedulingOptionalActivity] = useState(false);
  const [activeAddDialog, setActiveAddDialog] = useState<AddItemKind | null>(null);
  const [addPopoverDay, setAddPopoverDay] = useState<number | null>(null);
  const [addPopoverDate, setAddPopoverDate] = useState<string | null>(null);
  const [isEditingDayItems, setIsEditingDayItems] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [documentImportOpen, setDocumentImportOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [showCurrencyDropdown, setShowCurrencyDropdown] = useState(false);
  const [dateDraft, setDateDraft] = useState({
    mode: 'range' as 'range' | 'month',
    startDate: '',
    endDate: '',
    startMonth: '',
    startYear: '',
    durationDays: '',
  });
  const [selectedFlight, setSelectedFlight] = useState<Flight | null>(null);
  const [savingOverviewEdits, setSavingOverviewEdits] = useState(false);

  const [selectedTour, setSelectedTour] = useState<Tour | null>(null);
  const [selectedLodging, setSelectedLodging] = useState<Lodging | null>(null);
  const [detailModal, setDetailModal] = useState<DetailModalState | null>(null);
  const [itemToDelete, setItemToDelete] = useState<{
    kind: 'flight' | 'lodging' | 'activity';
    id: string;
    name: string;
  } | null>(null);
  const [showAddTraveler, setShowAddTraveler] = useState(false);
  const [travelerDraft, setTravelerDraft] = useState({ firstName: '', lastName: '', email: '' });
  const [pendingRemovalIds, setPendingRemovalIds] = useState<string[]>([]);
  const [showAddLodging, setShowAddLodging] = useState(false);
  const [tripLocationOptions, setTripLocationOptions] = useState<{ id: string; name: string }[]>([]);
  const [retryingAiItineraryTripId, setRetryingAiItineraryTripId] = useState<string | null>(null);

  // Once a retry lands (success or failure) the parent's tracker state changes — either
  // aiItineraryPending flips true, or aiItineraryFailedMessage gets a fresh value. Either
  // way, clear the local "retrying" flag so the button re-enables.
  useEffect(() => {
    setRetryingAiItineraryTripId(null);
  }, [aiItineraryPending, aiItineraryFailedMessage]);

  useEffect(() => {
    const ids = Array.isArray(trip?.locationIds) ? trip!.locationIds : [];
    if (!ids.length) {
      setTripLocationOptions([]);
      return;
    }
    let active = true;
    fetch(`${backendUrl}/api/places/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ ids }),
    })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (!active) return;
        const options = Array.isArray(data)
          ? data
              .map((item: any) => ({ id: String(item?.place_id ?? item?.id ?? ''), name: String(item?.name ?? '') }))
              .filter((item: { id: string; name: string }) => item.name)
          : [];
        setTripLocationOptions(options);
      })
      .catch(() => {
        if (active) setTripLocationOptions([]);
      });
    return () => {
      active = false;
    };
  }, [backendUrl, headers, trip?.id, trip?.locationIds]);
  const locationNames = useMemo(() => tripLocationOptions.map((o) => o.name), [tripLocationOptions]);
  const tripLocationLabel = locationNames.length ? locationNames.join(', ') : trip?.destination || '';
  const tripAttractionsLabel = Array.isArray(trip?.mustSeeAttractions) ? trip!.mustSeeAttractions.join(', ') : '';
  const [showAddTour, setShowAddTour] = useState(false);
  const [showAddRental, setShowAddRental] = useState(false);
  const [lodgingDraft, setLodgingDraft] = useState<LodgingDraft>(createInitialLodgingState());
  const [tourDraft, setTourDraft] = useState<TourDraft>(createInitialActivityState(trip?.startDate ?? null));
  const [rentalDraft, setRentalDraft] = useState<CarRentalDraft>(createInitialCarRentalDraft());
  const [editingFlightId, setEditingFlightId] = useState<string | null>(null);
  const [editingFlightDraft, setEditingFlightDraft] = useState<FlightEditDraft | null>(null);
  const [showFlightEditor, setShowFlightEditor] = useState(false);
  const [returnToOverviewViewAfterItemEdit, setReturnToOverviewViewAfterItemEdit] = useState(false);
  const [flightEditorAnchor, setFlightEditorAnchor] = useState(0);
  const [editingLodgingId, setEditingLodgingId] = useState<string | null>(null);
  const [editingTourId, setEditingTourId] = useState<string | null>(null);
  const [editingRentalId, setEditingRentalId] = useState<string | null>(null);
  const [scrollY, setScrollY] = useState(0);
  const [flightRowOffsets, setFlightRowOffsets] = useState<Record<string, number>>({});
  const editDepLocationRef = useRef<any>(null);
  const editArrLocationRef = useRef<any>(null);
  const editLayoverLocationRef = useRef<any>(null);
  const scrollRef = useRef<any>(null);
  const [dayCards, setDayCards] = useState<DayCard[]>([]);
  const [visibleMapDate, setVisibleMapDate] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  // One scrollable list of every day's plan, in place of the day cards (the 'Whole trip' pill).
  const [wholeTripView, setWholeTripView] = useState(false);
  const [confirmGenerate, setConfirmGenerate] = useState(false);
  const [pictureDay, setPictureDay] = useState<string | null>(null);
  const [dayImages, setDayImages] = useState<Record<string, string>>({});
  // Which place each day's picture was last asked for, so re-renders don't ask again.
  const requestedDayImagesRef = useRef(new Map<string, string>());
  const [blogDayImages, setBlogDayImages] = useState<Record<string, string>>({});
  const [dayWeather, setDayWeather] = useState<Record<string, OverviewWeather>>({});
  const weatherRequestKeyRef = useRef<string>('');

  const formatFriendlyDate = (dateStr?: string | null, timeStr?: string | null): string | null =>
    require('../utils/overviewBuilder').formatFriendlyDate(dateStr, timeStr);

  const resetDrafts = () => {
    if (!trip) return;
    setDescriptionDraft(trip.description ?? '');
    setNotesDraft(trip.notes ?? '');
    if (trip.startDate || trip.endDate) {
      setDateDraft({
        mode: 'range',
        startDate: trip.startDate ?? '',
        endDate: trip.endDate ?? '',
        startMonth: '',
        startYear: '',
        durationDays: '',
      });
      return;
    }
    setDateDraft({
      mode: 'month',
      startDate: '',
      endDate: '',
      startMonth: trip.startMonth ? String(trip.startMonth) : '',
      startYear: trip.startYear ? String(trip.startYear) : '',
      durationDays: trip.durationDays ? String(trip.durationDays) : '',
    });
  };

  useEffect(() => {
    if (!trip) return;
    resetDrafts();
  }, [trip]);

  useEffect(() => {
    if (!editSignal) return;
    setIsEditing(true);
  }, [editSignal]);

  useEffect(() => {
    setSelectedDay(null);
    setIsEditingDayItems(false);
  }, [trip?.id]);

  useEffect(() => {
    setIsEditingDayItems(false);
  }, [selectedDay]);

  // Dragging an activity from its day onto another day's button.
  const [moveNotice, setMoveNotice] = useState<ActivityMoveNotice | null>(null);
  const [dropBarAtBottom, setDropBarAtBottom] = useState(false);
  const movingActivityRef = useRef(false);
  const shownDayRef = useRef('');
  shownDayRef.current = `${trip?.id}:${selectedDay}`;
  useEffect(() => { setMoveNotice(null); }, [selectedDay, trip?.id]);
  const moveActivity = async (id: string, date: string, isUndo = false) => {
    const activity = tours.find((tour) => tour.id === id);
    if (readOnly || movingActivityRef.current || !activity || (!isUndo && activity.date === date)) return;
    const shownDay = shownDayRef.current;
    movingActivityRef.current = true;
    setMoveNotice(null);
    const result = await moveActivityToDay({ backendUrl, jsonHeaders, activityId: id, date });
    movingActivityRef.current = false;
    if (result.ok) onTourDataChanged();
    if (shownDayRef.current !== shownDay) return;
    setMoveNotice(result.ok
      ? { text: `Moved ${activity.name || 'activity'} to ${formatDateLong(date)}.`, undo: isUndo ? undefined : { id, date: activity.date } }
      : { text: result.error! });
  };
  const { drag: dayDrop, draggingId: draggingActivityId } = useDropDrag((id, date) => void moveActivity(id, date));

  useEffect(() => {
    if (!selectedDay) {
      setDetailModal(null);
    }
  }, [selectedDay]);


  // The trip whose itinerary is on screen, so a failed load for another trip never shows this one.
  const itineraryTripRef = useRef<string | null>(null);
  useEffect(() => {
    let current = true;
    const showingTrip = () => { itineraryTripRef.current = trip?.id ?? null; };
    const loadItinerary = async () => {
      if (cachedItinerary !== undefined && itineraryReload === 0) {
        showingTrip();
        setItineraryDetails((cachedItinerary?.details ?? []) as ItineraryDetail[]);
        setItineraryId(cachedItinerary?.id ?? null);
        setItineraryPlanMarkdown(cachedItinerary?.planMarkdown ?? null);
        setItineraryLoading(false);
        return;
      }
      if (!trip?.id) {
        showingTrip();
        setItineraryDetails([]);
        setItineraryId(null);
        setItineraryPlanMarkdown(null);
        return;
      }
      setItineraryLoading(true);
      try {
        const res = await fetch(`${backendUrl}/api/itineraries`, { headers, isCurrent: () => current,
          onUnavailable: () => { if (current) { setItineraryDetails([]); setItineraryId(null); setItineraryPlanMarkdown(null); } },
          onCached: raw => {
            if (!current || !Array.isArray(raw)) return;
            const latest = raw.filter(record => record.tripId === trip?.id).sort((a, b) =>
              new Date(b.updatedAt ?? b.createdAt ?? 0).getTime() - new Date(a.updatedAt ?? a.createdAt ?? 0).getTime())[0];
            if (latest) { setItineraryId(latest.id); setItineraryPlanMarkdown(latest.planMarkdown ?? null); }
          },
        });
        if (!current) return;
        if (!res.ok) {
          showingTrip();
          setItineraryDetails([]);
          setItineraryId(null);
          setItineraryPlanMarkdown(null);
          return;
        }
        const data = await res.json();
        if (!current) return;
        const records = (Array.isArray(data) ? data : []).filter((i) => i.tripId === trip.id);
        if (!records.length) {
          showingTrip();
          setItineraryDetails([]);
          setItineraryId(null);
          setItineraryPlanMarkdown(null);
          return;
        }
        // Use the most-recently-updated record per trip, falling back to createdAt
        // when the server doesn't surface updatedAt yet. Per
        // docs/implementation-plan-itinerary-collab.md §B2.
        const recordTs = (r: any) =>
          new Date((r?.updatedAt ?? r?.createdAt) ?? 0).getTime();
        const latest = [...records].sort((a, b) => recordTs(b) - recordTs(a))[0];
        setItineraryId(latest.id ?? null);
        setItineraryPlanMarkdown(typeof latest.planMarkdown === 'string' && latest.planMarkdown.trim() ? latest.planMarkdown : null);
        const detailsRes = await fetch(`${backendUrl}/api/itineraries/${latest.id}/details`, { headers, isCurrent: () => current,
          onUnavailable: () => { if (current) setItineraryDetails([]); },
          onCached: raw => { if (current && Array.isArray(raw)) { showingTrip(); setItineraryDetails(raw); } },
        });
        if (!current) return;
        showingTrip();
        if (!detailsRes.ok) {
          setItineraryDetails([]);
          return;
        }
        const details = await detailsRes.json();
        if (!current) return;
        setItineraryDetails(Array.isArray(details) ? details : []);
      } catch {
        // Keep a saved itinerary for this trip on network/cancellation errors; denied responses clear it above.
        // Never leave the previous trip's itinerary under this one.
        if (current && itineraryTripRef.current !== trip.id) {
          showingTrip();
          setItineraryDetails([]);
          setItineraryId(null);
          setItineraryPlanMarkdown(null);
        }
      } finally {
        if (current) setItineraryLoading(false);
      }
    };
    loadItinerary();
    return () => { current = false; };
  }, [backendUrl, cachedItinerary, headers, trip?.id, itineraryReload]);

  useEffect(() => {
    if ((cachedItinerary !== undefined && itineraryReload === 0) || !onItineraryCacheChange || !trip?.id) return;
    onItineraryCacheChange(trip.id, {
      id: itineraryId,
      planMarkdown: itineraryPlanMarkdown,
      details: itineraryDetails,
    });
  }, [
    itineraryDetails,
    itineraryId,
    itineraryPlanMarkdown,
    cachedItinerary,
    onItineraryCacheChange,
    trip?.id,
    itineraryReload,
  ]);

  const sortedItineraryDetails = useMemo(
    () =>
      [...itineraryDetails].sort((a, b) => {
        const dayA = Number(a.day) || 0;
        const dayB = Number(b.day) || 0;
        if (dayA !== dayB) return dayA - dayB;
        const timeA = (a.time ?? '').toString();
        const timeB = (b.time ?? '').toString();
        if (timeA && timeB) return timeA.localeCompare(timeB);
        if (timeA) return -1;
        if (timeB) return 1;
        return 0;
      }),
    [itineraryDetails]
  );

  // P2 (docs/implementation_plans/itinerary-narrative-depth-and-validation.md): deterministic,
  // client-computed "what to book now" list — no LLM involved, derived from data already loaded
  // and validated elsewhere on this tab.
  const bookingPriorities = useMemo(
    () => buildBookingPriorities({ flights, lodgings, activities: tours, carRentals }),
    [flights, lodgings, tours, carRentals]
  );
  const tourLinks = useGetYourGuideTourLinks({
    backendUrl,
    headers,
    tripId: trip?.id,
    enabled: !readOnly,
    refreshKey: tours.map((tour) => `${tour.id}:${tour.name}:${tour.status}`).join('|'),
  });

  const refreshItineraryDetails = async () => {
    if (!itineraryId) return;
    const detailsRes = await fetch(`${backendUrl}/api/itineraries/${itineraryId}/details`, { headers });
    if (!detailsRes.ok) return;
    const details = await detailsRes.json();
    setItineraryDetails(Array.isArray(details) ? details : []);
  };

  const saveItineraryDetail = async () => {
    if (!itineraryId) return;
    if (!detailDraft.activity.trim()) {
      Alert.alert('Activity is required.');
      return;
    }
    const payload = {
      day: detailDraft.day,
      time: detailDraft.time || null,
      activity: detailDraft.activity,
      cost: detailDraft.cost ? Number(detailDraft.cost) : null,
    };
    if (editingDetailId) {
      const res = await fetch(`${backendUrl}/api/itineraries/details/${editingDetailId}`, {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify(payload),
      });
      if (!res.ok) return;
    } else {
      const res = await fetch(`${backendUrl}/api/itineraries/${itineraryId}/details`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify(payload),
      });
      if (!res.ok) return;
    }
    setEditingDetailId(null);
    setDetailDraft({ day: '1', time: '', activity: '', cost: '' });
    refreshItineraryDetails();
  };

  // ---------------------------------------------------------------
  // Phase 3: itinerary item kinds + reactions wired into Day Details.
  // The Day Details "Notes & Checklists" section uses these helpers
  // to add place / note / checklist / custom-activity rows, toggle
  // checklist children, and apply up/down votes.
  // ---------------------------------------------------------------
  const ensureItineraryRecordForTrip = useCallback(
    async (defaultDay: number): Promise<string | null> => {
      if (itineraryId) return itineraryId;
      if (!trip?.id) return null;
      const days = computeTripDays(trip.startDate ?? null, trip.endDate ?? null) ?? Math.max(trip.durationDays ?? 1, defaultDay ?? 1);
      const res = await fetch(`${backendUrl}/api/itineraries`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          tripId: trip.id,
          destination: trip.destination ?? trip.name ?? 'Trip',
          days: Math.max(1, days),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        Alert.alert(data.error || 'Could not create itinerary record');
        return null;
      }
      const created = (await res.json()) as { id?: string };
      const newId = created.id ?? null;
      if (newId) setItineraryId(newId);
      return newId;
    },
    [backendUrl, itineraryId, jsonHeaders, trip?.id, trip?.destination, trip?.name, trip?.startDate, trip?.endDate, trip?.durationDays]
  );

  const postNewDetail = useCallback(
    async (defaultDay: number, payload: Record<string, unknown>): Promise<boolean> => {
      const targetItineraryId = await ensureItineraryRecordForTrip(defaultDay);
      if (!targetItineraryId) return false;
      const res = await fetch(`${backendUrl}/api/itineraries/${targetItineraryId}/details`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        Alert.alert(data.error || 'Could not add item');
        return false;
      }
      const detailsRes = await fetch(`${backendUrl}/api/itineraries/${targetItineraryId}/details`, { headers });
      if (detailsRes.ok) {
        const details = await detailsRes.json();
        setItineraryDetails(Array.isArray(details) ? details : []);
      }
      return true;
    },
    [backendUrl, ensureItineraryRecordForTrip, headers, jsonHeaders]
  );

  const closeAllAddDialogs = useCallback(() => {
    setActiveAddDialog(null);
    setAddPopoverOpen(false);
  }, []);

  const getDateForDayIndex = useCallback(
    (dayIndex?: number | null): string | null => {
      const normalizedDay = Math.max(1, Math.round(Number(dayIndex ?? 1) || 1));
      const cardDate = dayCards[normalizedDay - 1]?.date;
      if (cardDate && /^\d{4}-\d{2}-\d{2}$/.test(cardDate)) return cardDate;
      if (trip?.startDate && /^\d{4}-\d{2}-\d{2}$/.test(trip.startDate)) {
        const start = new Date(`${trip.startDate}T00:00:00.000Z`);
        if (!Number.isNaN(start.getTime())) {
          start.setUTCDate(start.getUTCDate() + normalizedDay - 1);
          return start.toISOString().slice(0, 10);
        }
      }
      return trip?.startDate ?? null;
    },
    [dayCards, trip?.startDate]
  );

  const openCustomActivityDialog = useCallback(
    (date?: string | null) => {
      setEditingTourId(null);
      setTourDraft(createInitialActivityState(date));
      setShowAddTour(true);
    },
    []
  );

  const handlePopoverSelect = useCallback((kind: AddItemKind) => {
    if (kind === 'activity') {
      setAddPopoverOpen(false);
      setActiveAddDialog(null);
      openCustomActivityDialog(addPopoverDate ?? getDateForDayIndex(addPopoverDay));
      return;
    }
    setActiveAddDialog(kind);
    setAddPopoverOpen(false);
  }, [addPopoverDay, addPopoverDate, getDateForDayIndex, openCustomActivityDialog]);

  const availableOptionalActivities = optionalActivitiesForDay(tours, lodgings, addPopoverDate ?? getDateForDayIndex(addPopoverDay), trip ?? {});
  // The "Add activity" menu offers the day's optional activities first, then template suggestions for the city the
  // day's lodging puts the traveler in, and never more than this many in all.
  const popoverDate = addPopoverDate ?? getDateForDayIndex(addPopoverDay);
  const popoverToken = (headers.Authorization ?? '').replace(/^Bearer\s+/i, '');
  const [popoverSuggestions, setPopoverSuggestions] = useState<ActivitySuggestion[]>([]);
  const [popoverMedia, setPopoverMedia] = useState<Record<string, ActivityMedia>>({});
  useEffect(() => {
    if (!addPopoverOpen || readOnly || !trip?.id || !popoverDate || !popoverToken) {
      setPopoverSuggestions([]);
      setPopoverMedia({});
      return undefined;
    }
    let cancelled = false;
    fetchActivitySuggestions({ backendUrl, activeTripId: trip.id, token: popoverToken, date: popoverDate }).then((found) => {
      if (cancelled) return;
      setPopoverSuggestions(found.suggestions);
      setPopoverMedia(found.activityMedia);
    });
    return () => { cancelled = true; };
  }, [addPopoverOpen, readOnly, trip?.id, popoverDate, popoverToken, backendUrl]);
  const popoverOptionalOptions: AddItemActivityOption[] = availableOptionalActivities.slice(0, MAX_POPOVER_ACTIVITIES).map((activity) => ({
    id: activity.id,
    name: activity.name,
    description: popoverMedia[activity.id]?.description || String(activity.notes ?? '').split('\n')[0].trim() || undefined,
    image: popoverMedia[activity.id]?.image ?? null,
  }));
  const popoverSuggestedOptions: AddItemActivityOption[] = popoverSuggestions
    .slice(0, Math.max(0, MAX_POPOVER_ACTIVITIES - popoverOptionalOptions.length))
    .map((suggestion) => ({ id: suggestion.key, name: suggestion.name, description: suggestion.description || undefined, image: suggestion.image }));
  // A suggestion goes through the normal editor, filled in for this day, so the traveler confirms it before it is saved.
  const selectSuggestedActivity = (key: string) => {
    const suggestion = popoverSuggestions.find((item) => item.key === key);
    if (!suggestion || readOnly) return;
    const draft: TourDraft = {
      ...createInitialActivityState(popoverDate),
      date: popoverDate ?? '',
      status: suggestion.bookAhead ? 'Needs Booking' : 'Proposed',
      activityType: ACTIVITY_TYPES.includes(suggestion.activityType as any) ? (suggestion.activityType as TourDraft['activityType']) : 'Tour',
      name: suggestion.name,
      startLocation: suggestion.startLocation,
      startTime: suggestion.startTime,
      duration: suggestion.duration,
      notes: suggestion.details || suggestion.description,
      travelerIds: overviewTravelerIds,
      paidBy: defaultPayerId ? [defaultPayerId] : [],
    };
    setAddPopoverOpen(false);
    setActiveAddDialog(null);
    setEditingTourId(null);
    setTourDraft(draft);
    setShowAddTour(true);
  };
  const scheduleOptionalActivity = async (id: string) => {
    if (readOnly || schedulingOptionalActivity) return;
    const date = addPopoverDate ?? getDateForDayIndex(addPopoverDay);
    if (!date || !availableOptionalActivities.some((activity) => activity.id === id)) return;
    setSchedulingOptionalActivity(true);
    try {
      const response = await fetch(`${backendUrl}/api/activities/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ date }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || 'Unable to schedule this activity.');
      }
      setAddPopoverOpen(false);
      onTourDataChanged();
    } catch (error) {
      Alert.alert(error instanceof Error ? error.message : 'Unable to schedule this activity.');
    } finally { setSchedulingOptionalActivity(false); }
  };

  const handleAddNote = useCallback(
    async (input: NoteSubmit) => {
      const ok = await postNewDetail(input.day, {
        day: input.day,
        activity: input.title,
        kind: 'note',
        noteBody: input.body,
      });
      if (ok) closeAllAddDialogs();
    },
    [postNewDetail, closeAllAddDialogs]
  );

  const handleAddChecklist = useCallback(
    async (input: ChecklistSubmit) => {
      const ok = await postNewDetail(input.day, {
        day: input.day,
        activity: input.title,
        kind: 'checklist',
        checklistItems: input.items,
      });
      if (ok) closeAllAddDialogs();
    },
    [postNewDetail, closeAllAddDialogs]
  );

  // Optimistic checklist child toggle.
  const updateLocalChecklistItem = useCallback(
    (detailId: string, itemId: string, patch: Partial<ChecklistChildRecord>) => {
      setItineraryDetails((prev) =>
        prev.map((d) =>
          d.id === detailId
            ? {
                ...d,
                checklistItems: (d.checklistItems ?? []).map((c) =>
                  c.id === itemId ? { ...c, ...patch } : c
                ),
              }
            : d
        )
      );
    },
    []
  );

  const toggleChecklistItem = useCallback(
    async (detailId: string, item: ChecklistChildRecord) => {
      // PATCH /checklist-items/:id 403s when itinerary_item_kinds is disabled — skip the request
      // entirely rather than let a routine checkbox tap surface the global permission-denied modal.
      if (!featureItineraryItemKinds) return;
      const nextChecked = !item.checkedBy;
      const previous = { checkedBy: item.checkedBy ?? null, checkedAt: item.checkedAt ?? null };
      updateLocalChecklistItem(detailId, item.id, {
        checkedBy: nextChecked ? 'me' : null,
        checkedAt: nextChecked ? new Date().toISOString() : null,
      });
      try {
        const res = await fetch(`${backendUrl}/api/itineraries/checklist-items/${item.id}`, {
          method: 'PATCH',
          headers: jsonHeaders,
          body: JSON.stringify({ checked: nextChecked }),
        });
        if (!res.ok) throw new Error('Toggle failed');
        const updated = (await res.json()) as ChecklistChildRecord;
        updateLocalChecklistItem(detailId, item.id, {
          checkedBy: updated.checkedBy ?? null,
          checkedAt: updated.checkedAt ?? null,
        });
      } catch {
        updateLocalChecklistItem(detailId, item.id, previous);
      }
    },
    [backendUrl, jsonHeaders, updateLocalChecklistItem, featureItineraryItemKinds]
  );

  // Reaction handlers — local optimistic, drive the ReactionBar component.
  const updateLocalReactionSummary = useCallback(
    (detailId: string, summary: ReactionSummary) => {
      setItineraryDetails((prev) =>
        prev.map((d) => (d.id === detailId ? { ...d, reactions: summary } : d))
      );
    },
    []
  );

  const castReactionForDetail = useCallback(
    async (detailId: string, value: ReactionValue): Promise<ReactionSummary> => {
      const res = await fetch(`${backendUrl}/api/itineraries/details/${detailId}/reactions`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ value }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `Reaction failed (${res.status})`);
      }
      const summary = (await res.json()) as ReactionSummary;
      updateLocalReactionSummary(detailId, summary);
      return summary;
    },
    [backendUrl, jsonHeaders, updateLocalReactionSummary]
  );

  const clearReactionForDetail = useCallback(
    async (detailId: string): Promise<ReactionSummary> => {
      const res = await fetch(`${backendUrl}/api/itineraries/details/${detailId}/reactions`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `Reaction clear failed (${res.status})`);
      }
      const summary = (await res.json()) as ReactionSummary;
      updateLocalReactionSummary(detailId, summary);
      return summary;
    },
    [backendUrl, headers, updateLocalReactionSummary]
  );

  const emptyReactionSummary: ReactionSummary = useMemo(
    () => ({ score: 0, upCount: 0, downCount: 0, userValue: null }),
    []
  );

  const deleteDetail = useCallback(
    async (detailId: string) => {
      const res = await fetch(`${backendUrl}/api/itineraries/details/${detailId}`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok && res.status !== 204) {
        const data = await res.json().catch(() => ({}));
        Alert.alert((data as any)?.error || 'Could not delete item');
        return;
      }
      setItineraryDetails((prev) => prev.filter((d) => d.id !== detailId));
    },
    [backendUrl, headers]
  );

  const formatMemberName = (member: GroupMemberOption) => formatUserDisplayName(member);
  
  const groupMembers: GroupMemberOption[] = useMemo(
    () => attendees.map((a) => ({ ...a })),
    [attendees]
  );
  // Everyone on the trip, shown as a row of colored initials under the trip name.
  const travelerAvatars = useMemo(
    () => attendees
      .filter((a) => a.status !== 'removed' && !a.removedAt)
      .map((a) => ({ id: String(a.userId || a.id), name: formatUserDisplayName(a as GroupMemberOption) })),
    [attendees]
  );

  const memberNames = useMemo(() => {
    return buildMemberDisplayLookup(groupMembers);
  }, [groupMembers]);

  const travelerNames = useMemo(() => {
    return buildMemberDisplayLookup(groupMembers);
  }, [groupMembers]);

  const buildPassengerName = (ids: string[]) =>
    ids.map((id) => memberNames.get(id) ?? memberNames.get(String(id).toLowerCase())).filter(Boolean).join(', ');

  const userMembers = useMemo(
    () => groupMembers.filter((m) => !m.guestName && m.status !== 'removed'),
    [groupMembers]
  );

  const payerName = (id: string) => memberNames.get(id) ?? memberNames.get(String(id).toLowerCase()) ?? 'Unknown';
  const travelerName = (id: string) => travelerNames.get(id) ?? travelerNames.get(String(id).toLowerCase()) ?? payerName(id);

  const overviewTravelerIds = useMemo(
    () => groupMembers.map((m) => m.id).filter(Boolean),
    [groupMembers]
  );

  const buildOverviewLodgingDraft = useCallback(
    () =>
      createLodgingDraftForTrip({
        tripStartDate: trip?.startDate,
        existingLodgings: lodgings,
        defaultPayerId,
        defaultTravelerIds: overviewTravelerIds,
      }),
    [trip?.startDate, lodgings, defaultPayerId, overviewTravelerIds]
  );

  const parseLayoverDuration = (value: string | null | undefined): { hours: string; minutes: string } => {
    const safe = value ?? '';
    const hoursMatch = safe.match(/(\d+)\s*h/i);
    const minutesMatch = safe.match(/(\d+)\s*m/i);
    const hours = hoursMatch ? hoursMatch[1] : '';
    const minutes = minutesMatch ? minutesMatch[1] : '';
    return { hours, minutes };
  };

  const getLocationInputValue = (
    rawValue: string,
    _activeTarget: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover' | null,
    _currentTarget: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover' | null
  ): string => {
    return rawValue;
  };

  const showAirportDropdown = (
    _target: 'dep' | 'arr' | 'modal-dep' | 'modal-arr' | 'modal-layover',
    _node: any,
    _query: string
  ) => undefined;

  const isUnscheduled = Boolean(trip?.durationDays && !trip?.startDate && !trip?.endDate && !trip?.startMonth && !trip?.startYear);
  const displayStartDate = trip?.startDate ?? null;
  const displayEndDate = trip?.endDate ?? null;
  const eventDateBounds = useMemo(() => {
    const parseDateUtc = (value?: string | null): Date | null => {
      const text = String(value ?? '').trim();
      if (!text) return null;
      const iso = normalizeDateString(text);
      if (!iso) return null;
      const parts = iso.split('-').map((v) => Number(v));
      if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
      return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    };

    const dates = [
      ...flights.map((f) => f.departure_date),
      ...flights.map((f) => f.arrival_date),
      ...lodgings.map((l) => l.checkInDate),
      ...lodgings.map((l) => l.checkOutDate),
      ...tours.map((t) => t.date),
      ...carRentals.map((r) => r.pickupDate),
      ...carRentals.map((r) => r.dropoffDate),
    ]
      .map((value) => parseDateUtc(value))
      .filter(Boolean) as Date[];

    if (!dates.length) return null;
    const min = new Date(Math.min(...dates.map((d) => d.getTime()))).toISOString().slice(0, 10);
    const max = new Date(Math.max(...dates.map((d) => d.getTime()))).toISOString().slice(0, 10);
    return { startDate: min, endDate: max };
  }, [flights, lodgings, tours, carRentals]);

  // Trips created via the wizard's "Flexible Timeline" mode (month + duration,
  // no exact dates) never get a startDate/endDate — synthesize a range from
  // startMonth/startYear/durationDays so the day-by-day view doesn't collapse
  // to a single fallback "today" entry.
  const monthDurationDates = useMemo(() => {
    const month = trip?.startMonth ?? null;
    const year = trip?.startYear ?? null;
    const days = trip?.durationDays ?? null;
    if (!month || !year || !days) return null;
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = computeEndDateFromDuration(startDate, days);
    return endDate ? { startDate, endDate } : null;
  }, [trip?.startMonth, trip?.startYear, trip?.durationDays]);

  const overviewStartDate = displayStartDate ?? monthDurationDates?.startDate ?? eventDateBounds?.startDate ?? null;
  const overviewEndDate = displayEndDate ?? monthDurationDates?.endDate ?? eventDateBounds?.endDate ?? null;
  const monthLabel = useMemo(
    () => formatMonthYear(trip?.startMonth ?? null, trip?.startYear ?? null),
    [trip?.startMonth, trip?.startYear]
  );

  const tripLength = useMemo(() => {
    if (trip?.startDate || trip?.endDate) {
      return computeTripDays(overviewStartDate ?? null, overviewEndDate ?? null);
    }
    return trip?.durationDays ?? null;
  }, [trip, overviewStartDate, overviewEndDate]);
  const currencyOptions = useMemo(
    () => ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'CNY', 'INR', 'MXN'],
    []
  );
  const currentCurrency = trip?.currency ?? 'USD';
  const pendingInvites = group?.invites ?? [];

  const rows = useMemo<OverviewRow[]>(
    () =>
      buildOverviewRows({
        tripStartDate: trip?.startDate ?? null,
        tripMonthLabel: monthLabel,
        itineraryDetails,
        flights,
        lodgings,
        tours,
        rentals: carRentals,
      }),
    [trip?.startDate, monthLabel, itineraryDetails, flights, lodgings, tours, carRentals]
  );

  const allDates = useMemo(() => {
    const parseDateUtc = (value?: string | null): Date | null => {
      if (!value) return null;
      // Postgres sends a trip date with a midnight UTC time on it; read in local time, that is the day before.
      const parts = String(value).replace(/^(\d{4}-\d{2}-\d{2})T.*$/, '$1').split('-').map((v) => Number(v));
      if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
        const d = new Date(value);
        return Number.isNaN(d.valueOf()) ? null : new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
      }
      return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    };
    if (isUnscheduled) return Array.from({ length: trip!.durationDays! }, (_, index) => `unscheduled-${index + 1}`);
    const dates: string[] = [];
    const start = overviewStartDate;
    const end = overviewEndDate;
    if (start && end) {
      const s = parseDateUtc(start);
      const e = parseDateUtc(end);
      if (s && e) {
        for (let d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
          dates.push(d.toISOString().slice(0, 10));
        }
      }
    } else if (flights.length || lodgings.length || tours.length || carRentals.length) {
      const all = [
        ...flights.map((f) => f.departure_date),
        ...flights.map((f) => f.arrival_date),
        ...lodgings.map((l) => l.checkInDate),
        ...lodgings.map((l) => l.checkOutDate),
        ...tours.map((t) => t.date),
        ...carRentals.map((r) => r.pickupDate),
        ...carRentals.map((r) => r.dropoffDate),
      ]
        .filter(Boolean)
        .map((d) => parseDateUtc(d as string))
        .filter(Boolean)
        .map((d) => (d as Date).getTime());
      if (all.length) {
        const min = new Date(Math.min(...all));
        const max = new Date(Math.max(...all));
        for (let d = new Date(min); d <= max; d.setUTCDate(d.getUTCDate() + 1)) {
          dates.push(d.toISOString().slice(0, 10));
        }
      }
    }
    if (!dates.length) {
      dates.push(new Date().toISOString().slice(0, 10));
    }
    return Array.from(new Set(dates));
  }, [overviewStartDate, overviewEndDate, flights, lodgings, tours, carRentals, isUnscheduled, trip?.durationDays]);

  useEffect(() => {
    const buildDayCards = () => {
      const cards: DayCard[] = allDates.map((date, idx) => {
        const items: string[] = [];
        const flightsForDay = flights.filter((f) => flightMatchesDay(f, date));
        flightsForDay.forEach((f) =>
          items.push(`Transfer ${f.departure_location || f.departure_airport_code || 'DEP'} -> ${f.arrival_location || f.arrival_airport_code || 'ARR'} dep ${formatClockTime(f.departure_time) || '?'} arr ${formatClockTime(f.arrival_time) || '?'}`)
        );
        const lodgingsForDay = lodgings.filter((l) => lodgingCoversDay(l, date));
        lodgingsForDay.forEach((l) => items.push(`Lodging at ${l.name} (${l.checkInDate} - ${l.checkOutDate})`));
        const toursForDay = tours.filter((t) => tourMatchesDay(t, date));
        toursForDay.forEach((t) => items.push(`Activity: ${t.name} at ${formatClockTime(t.startTime) || 'time TBD'}`));
        const rentalsForDay = carRentals.filter((r) => rentalMatchesDay(r, date));
        rentalsForDay.forEach((r) => items.push(`Rental car (${r.vendor || 'vendor'}) ${r.pickupDate} -> ${r.dropoffDate}`));
        const label = `Day ${idx + 1}`;
        if (!items.length) items.push('Free Day');
        const location =
          buildDayWeatherLocation(
            {
              flights: flightsForDay,
              lodgings: lodgingsForDay,
              tours: toursForDay,
              rentals: rentalsForDay,
            },
            tripLocationLabel || trip?.destination || null
          ) || null;
        return { date, label, items, location };
      });
      setDayCards(cards);
      setSelectedDay((prev) => (prev && cards.some((card) => card.date === prev) ? prev : null));
    };
    buildDayCards();
  }, [allDates, flights, lodgings, tours, carRentals, tripLocationLabel, trip?.destination]);

  useEffect(() => {
    requestedDayImagesRef.current.clear();
    setDayImages({});
    setBlogDayImages({});
  }, [trip?.id]);

  // A traveler-selected blog cover is the canonical image for that day in the
  // overview. The blog endpoint also returns a fallback cover for days with
  // media, so only honor explicitly selected covers here; otherwise the
  // overview's existing generated destination image remains the fallback.
  useEffect(() => {
    let active = true;

    const getPhotoCoverUrl = (day: any): string | null => {
      if (!day?.coverIsExplicit || !day?.coverItemId) return null;
      const coverId = String(day.coverItemId);
      const items = Array.isArray(day.items) ? day.items : [];
      const media = items.flatMap((item: any) => (
        item?.kindKey === 'core.gallery' && Array.isArray(item.assets) ? item.assets : [item]
      ));
      const cover = media.find((item: any) => String(item?.id ?? '') === coverId || String(item?.assetId ?? '') === coverId);
      if (!cover || (cover.mediaKind !== 'photo' && cover.kindKey !== 'media.photo')) return null;
      const url = cover.primaryUrl || cover.thumbnailUrl;
      return typeof url === 'string' && url.trim() ? url : null;
    };

    const fetchBlogCovers = async () => {
      if (!trip?.id) {
        setBlogDayImages({});
        return;
      }

      const next: Record<string, string> = {};
      let cursor: string | null = null;
      const seenCursors = new Set<string>();

      try {
        do {
          const params = new URLSearchParams({ limit: '100' });
          if (cursor) params.set('cursor', cursor);
          const response = await fetch(`${backendUrl}/api/trips/${trip.id}/blog?${params.toString()}`, { headers });
          if (!response.ok) return;
          const data = await response.json().catch(() => ({}));
          const days = Array.isArray(data?.days) ? data.days : [];
          days.forEach((day: any) => {
            const url = getPhotoCoverUrl(day);
            if (url && day.localDate) next[String(day.localDate)] = url;
          });
          const lastDate = days.length ? String(days[days.length - 1]?.localDate ?? '') : '';
          if (days.length < 100 || !lastDate || seenCursors.has(lastDate)) break;
          seenCursors.add(lastDate);
          cursor = lastDate;
        } while (active);

        if (active) setBlogDayImages(next);
      } catch {
        // The blog is optional for overview rendering; keep generated images.
      }
    };

    fetchBlogCovers().catch(() => undefined);
    return () => {
      active = false;
    };
  }, [backendUrl, headers, trip?.id, allDates]);

  // Lets App.tsx command "jump to Day 1" (e.g. when an AI itinerary finishes generating)
  // without lifting selectedDay state up. Mirrors the editSignal nonce-prop pattern.
  // dayCards is built asynchronously above, so the request is "armed" on signal change
  // and applied once dayCards actually has data, rather than racing it.
  const lastGoToDay1Signal = useRef(goToDay1Signal);
  const [pendingGoToDay1, setPendingGoToDay1] = useState(false);
  useEffect(() => {
    if (goToDay1Signal !== undefined && goToDay1Signal !== lastGoToDay1Signal.current) {
      lastGoToDay1Signal.current = goToDay1Signal;
      setPendingGoToDay1(true);
    }
  }, [goToDay1Signal]);
  useEffect(() => {
    if (pendingGoToDay1 && dayCards.length) {
      setSelectedDay(dayCards[0].date);
      setPendingGoToDay1(false);
    }
  }, [pendingGoToDay1, dayCards]);

  // During the trip the Itinerary opens on today instead of the overview, once per trip, so the
  // traveler is not hunting for the date. It waits until the day cards match the trip's own date
  // range, so a previous trip's cards cannot be mistaken for this one's.
  const openedTodayForTrip = useRef<string | null>(null);
  useEffect(() => {
    if (!trip?.id) return;
    const focusKey = `${trip.id}:${trip.startDate ?? ''}:${trip.endDate ?? ''}:${localIsoDate()}`;
    if (openedTodayForTrip.current === focusKey) return;
    if (!trip.startDate || !trip.endDate) { openedTodayForTrip.current = focusKey; setSelectedDay(null); return; }
    if (!dayCards.length) return;
    const matchesRange = dayCards.length === allDates.length && dayCards.every((card, idx) => card.date === allDates[idx]);
    if (!matchesRange) return;
    openedTodayForTrip.current = focusKey;
    setSelectedDay(dayToOpen(dayCards.map((card) => card.date), localIsoDate()));
  }, [trip?.id, trip?.startDate, trip?.endDate, dayCards, allDates]);

  useEffect(() => {
    const cache = async () => {
      if (!trip?.id || !dayCards.length) return;
      const storage = await getAsyncStorage();
      if (!storage) return;
      await storage.setItem(`overview.cache.${trip.id}`, JSON.stringify(dayCards));
    };
    cache().catch(() => undefined);
  }, [dayCards, trip?.id]);

  useEffect(() => {
    const loadCache = async () => {
      if (!trip?.id) return;
      if (dayCards.length) return;
      try {
        const storage = await getAsyncStorage();
        if (!storage) return;
        const raw = await storage.getItem(`overview.cache.${trip.id}`);
        if (raw) {
          const parsed = JSON.parse(raw) as DayCard[];
          if (Array.isArray(parsed) && parsed.length) {
            const cachedDates = parsed.map((card) => String(card?.date ?? '')).filter(Boolean);
            const computedDates = allDates.map((date) => String(date ?? '')).filter(Boolean);
            const cacheMatchesComputedRange =
              cachedDates.length === computedDates.length &&
              cachedDates.every((date, idx) => date === computedDates[idx]);
            if (!cacheMatchesComputedRange) return;
            setDayCards(parsed);
            setSelectedDay((prev) => (prev && parsed.some((card) => card.date === prev) ? prev : null));
          }
        }
      } catch {
        // ignore
      }
    };
    loadCache().catch(() => undefined);
  }, [trip?.id, dayCards.length, allDates]);

  useEffect(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const shouldFetchWeather = isWithinOverviewWeatherWindow(todayIso, overviewStartDate, overviewEndDate);
    if (isUnscheduled || !shouldFetchWeather || !dayCards.length) {
      weatherRequestKeyRef.current = '';
      setDayWeather({});
      return;
    }

    const days = dayCards
      .map((card) => ({
        date: card.date,
        location: String(card.location || tripLocationLabel || trip?.destination || '').trim(),
      }))
      .filter((entry) => entry.date && entry.location);

    if (!days.length) {
      weatherRequestKeyRef.current = '';
      setDayWeather({});
      return;
    }

    const requestKey = JSON.stringify(days);
    if (weatherRequestKeyRef.current === requestKey) {
      return;
    }

    let active = true;
    weatherRequestKeyRef.current = requestKey;
    fetch(`${backendUrl}/api/itinerary/weather/overview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        tripId: trip?.id ?? null,
        days,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        const next = Array.isArray(data?.weather)
          ? data.weather.reduce((acc: Record<string, OverviewWeather>, item: any) => {
              const date = String(item?.date ?? '').trim();
              if (!date) return acc;
              acc[date] = {
                date,
                icon: String(item?.icon ?? '🌤'),
                description: item?.description ? String(item.description) : null,
                temperatureHighC:
                  typeof item?.temperatureHighC === 'number' && Number.isFinite(item.temperatureHighC)
                    ? Math.round(item.temperatureHighC)
                    : null,
                resolvedLocation: item?.resolvedLocation ? String(item.resolvedLocation) : null,
              };
              return acc;
            }, {})
          : {};
        setDayWeather(next);
      })
      .catch(() => {
        if (active) {
          weatherRequestKeyRef.current = '';
          setDayWeather({});
        }
      });

    return () => {
      active = false;
    };
  }, [backendUrl, headers, dayCards, overviewStartDate, overviewEndDate, trip?.destination, trip?.id, tripLocationLabel, isUnscheduled]);

  useEffect(() => {
    const requested = requestedDayImagesRef.current;
    const fetchImages = async () => {
      if (!dayCards.length) return;
      const missingCards = dayCards.filter((card) => /^\d{4}-\d{2}-\d{2}$/.test(card.date) && !blogDayImages[card.date] && !dayImages[card.date]);
      if (!missingCards.length) return;
      const days = missingCards.map((card) => ({
        date: card.date,
        dayIndex: dayCards.findIndex((candidate) => candidate.date === card.date) + 1,
        location: card.location || tripLocationLabel || trip?.destination || 'travel',
      })).filter((day) => requested.get(day.date) !== `${trip?.id}|${day.dayIndex}|${day.location}`);
      if (!days.length) return;
      const keys = new Map(days.map((day) => [day.date, `${trip?.id}|${day.dayIndex}|${day.location}`]));
      keys.forEach((key, date) => requested.set(date, key));
      const isLatest = (date: string) => requested.get(date) === keys.get(date);
      const allowAnotherTry = () => keys.forEach((_key, date) => { if (isLatest(date)) requested.delete(date); });
      try {
        const res = await fetch(`${backendUrl}/api/itinerary/images/batch`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ days }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(data?.images)) { allowAnotherTry(); return; }
        const next: Record<string, string> = {};
        data.images.forEach((entry: any) => {
          if (entry?.date && entry?.url && keys.has(String(entry.date)) && isLatest(String(entry.date))) next[String(entry.date)] = String(entry.url);
        });
        if (Object.keys(next).length) setDayImages((prev) => ({ ...prev, ...next }));
      } catch {
        allowAnotherTry();
      }
    };
    fetchImages().catch(() => undefined);
  }, [backendUrl, headers, blogDayImages, dayCards, tripLocationLabel, trip?.destination, trip?.id]);

  const monthOptions = useMemo(
    () =>
      Array.from({ length: 12 }).map((_, idx) => ({
        label: new Date(2000, idx, 1).toLocaleString('default', { month: 'long' }),
        value: String(idx + 1).padStart(2, '0'),
      })),
    []
  );

  const yearOptions = useMemo(() => {
    const current = new Date().getFullYear();
    return Array.from({ length: 12 }).map((_, idx) => String(current - 1 + idx));
  }, []);

  const durationOptions = useMemo(() => Array.from({ length: 365 }).map((_, idx) => String(idx + 1)), []);

  const saveOverviewEdits = async () => {
    if (!trip?.id) return;
    setEditingDetailId(null);
    const { shouldSkipTripSave } = getOverviewSaveFlags(trip, descriptionDraft, dateDraft, pendingRemovalIds, notesDraft);
    if (shouldSkipTripSave) {
      setIsEditing(false);
      await refreshItineraryDetails();
      return;
    }
    const validationError = validateTripDates({
      mode: isUnscheduled && dateDraft.mode === 'month' && !dateDraft.startMonth && !dateDraft.startYear ? 'duration' : dateDraft.mode,
      startDate: dateDraft.startDate,
      endDate: dateDraft.endDate,
      startMonth: dateDraft.startMonth,
      startYear: dateDraft.startYear,
      durationDays: dateDraft.durationDays,
    });
    if (validationError) {
      Alert.alert(validationError);
      return;
    }
    const payload: any = {
      description: descriptionDraft,
      notes: notesDraft,
      dateMode: dateDraft.mode,
    };
    if (dateDraft.mode === 'range') {
      payload.startDate = dateDraft.startDate || null;
      payload.endDate = dateDraft.endDate || null;
    } else {
      payload.startMonth = Number(dateDraft.startMonth) || null;
      payload.startYear = Number(dateDraft.startYear) || null;
      payload.durationDays = Number(dateDraft.durationDays) || null;
    }
    const res = await fetch(`${backendUrl}/api/trips/${trip.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      Alert.alert(data.error || 'Unable to update trip');
      return;
    }
    if (pendingRemovalIds.length && trip?.id) {
      const removalGroupId = group?.id ?? trip.groupId;
      if (!removalGroupId) {
        Alert.alert('Unable to remove member: missing group id');
        return;
      }
      const removals = await Promise.all(pendingRemovalIds.map((memberId) => fetch(`${backendUrl}/api/groups/${removalGroupId}/members/${memberId}`, {
        method: 'DELETE',
        headers,
      })));
      const failedRemoval = removals.find((removeRes) => !removeRes.ok);
      if (failedRemoval) {
        const removeData = await failedRemoval.json().catch(() => ({}));
        Alert.alert(removeData.error || 'Unable to remove member');
        return;
      }
      setPendingRemovalIds([]);
      onRefreshGroups();
      onRefreshGroupMembers();
      onFlightDataChanged();
      onLodgingDataChanged();
      onTourDataChanged();
    }
    setIsEditing(false);
    await refreshItineraryDetails();
    onRefreshTrips();
  };

  const cancelOverviewEdits = () => {
    resetDrafts();
    setPendingRemovalIds([]);
    setShowAddTraveler(false);
    setTravelerDraft({ firstName: '', lastName: '', email: '' });
    setEditingDetailId(null);
    setReturnToOverviewViewAfterItemEdit(false);
    setIsEditing(false);
  };

  const removeTraveler = (memberId: string) => {
    if (!isEditing) return;
    setPendingRemovalIds((prev) => (prev.includes(memberId) ? prev.filter((id) => id !== memberId) : [...prev, memberId]));
  };

  const addTraveler = async () => {
    if (!trip?.id) return;
    const first = travelerDraft.firstName.trim();
    const last = travelerDraft.lastName.trim();
    const email = travelerDraft.email.trim();
    if (!first || !last) {
      Alert.alert('Enter first and last name');
      return;
    }
    const guestName = `${first} ${last}`.trim();
    const payload = email ? { email, firstName: first, lastName: last, guestName } : { guestName, firstName: first, lastName: last };
    const res = await fetch(`${backendUrl}/api/account/trips/${trip.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      Alert.alert(data.error || 'Unable to add member');
      return;
    }
    onRefreshGroupMembers();
    setTravelerDraft({ firstName: '', lastName: '', email: '' });
    setShowAddTraveler(false);
    onRefreshGroups();
  };

  const saveFlightDetails = async () => {
    if (!editingFlightId || !editingFlightDraft) return;
    if (!trip?.id) {
      Alert.alert('Select an active trip before editing a flight.');
      return;
    }
    if (!editingFlightDraft.passengerIds.length) {
      Alert.alert('Select at least one passenger');
      return;
    }
    const payload = buildFlightPayload(
      { ...editingFlightDraft, passengerName: buildPassengerName(editingFlightDraft.passengerIds) || editingFlightDraft.passengerName },
      trip.id,
      defaultPayerId
    );
    // Item tasks are attributed to the item's feature, wherever the form was opened.
    const saveTask = startItemSaveTask('transfers', editingFlightId !== 'new', trip.id);
    if (editingFlightId === 'new') {
      const res = await saveTask.request(`${backendUrl}/api/transfers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Unable to save flight');
        return;
      }
      closeFlightEditor();
      onRefreshFlights();
      onFlightDataChanged();
      return;
    }
    const res = await saveTask.request(`${backendUrl}/api/transfers/${editingFlightId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      Alert.alert(data.error || 'Unable to update flight');
      return;
    }
    closeFlightEditor();
    onFlightDataChanged();
  };

  const toFlightEditDraft = (flight: Flight): FlightEditDraft => {
    const base = createInitialFlightState();
    const draft: FlightEditDraft = {
      ...base,
      transferType: normalizeTransferType(flight.transfer_type || flight.transferType),
      passengerName: (flight as any).passenger_name || (flight as any).passengerName || base.passengerName,
      passengerIds: Array.isArray((flight as any).passenger_ids) ? (flight as any).passenger_ids : [],
      departureDate: normalizeDateString(flight.departure_date),
      arrivalDate: normalizeDateString((flight as any).arrival_date || (flight as any).arrivalDate || flight.departure_date),
      departureLocation: (flight as any).departure_location ?? '',
      departureAirportCode: flight.departure_airport_code ?? (flight as any).departureAirportCode ?? '',
      departureTime: flight.departure_time,
      arrivalLocation: (flight as any).arrival_location ?? '',
      arrivalAirportCode: flight.arrival_airport_code ?? (flight as any).arrivalAirportCode ?? '',
      layoverLocation: flight.layover_location ?? '',
      layoverLocationCode: flight.layover_location_code ?? '',
      layoverDuration: flight.layover_duration ?? '',
      arrivalTime: flight.arrival_time,
      cost: String((flight as any).cost ?? ''),
      carrier: flight.carrier,
      flightNumber: flight.flight_number,
      bookingReference: flight.booking_reference,
      paidBy: Array.isArray((flight as any).paidBy) ? (flight as any).paidBy : Array.isArray((flight as any).paid_by) ? (flight as any).paid_by : [],
    };
    if (!draft.passengerIds.length && groupMembers.length) {
      draft.passengerIds = [groupMembers[0].id];
    }
    if (!draft.paidBy.length && defaultPayerId) {
      draft.paidBy = [defaultPayerId];
    }
    if (draft.passengerIds.length) {
      draft.passengerName = buildPassengerName(draft.passengerIds) || draft.passengerName;
    }
    return draft;
  };

  const setEditingFlightPassengers = (ids: string[]) => {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    setEditingFlightDraft((prev) => (prev ? { ...prev, passengerIds: unique, passengerName: buildPassengerName(unique) } : prev));
  };

  const saveFlightEdit = saveFlightDetails;

  const saveLodging = async () => {
    if (!trip?.id) {
      Alert.alert('Select an active trip before saving lodging.');
      return;
    }
    const { payload, error } = buildLodgingPayload(lodgingDraft, trip.id, defaultPayerId);
    if (error || !payload) {
      Alert.alert(error || 'Unable to save lodging');
      return;
    }
    if (editingLodgingId) {
      const result = await saveLodgingApi(backendUrl, jsonHeaders, payload, editingLodgingId);
      if (!result.ok) {
        Alert.alert(result.error || 'Unable to save lodging');
        return;
      }
      closeLodgingModal();
      onLodgingDataChanged();
      return;
    }
    const result = await createLodgingForTrip({
      backendUrl,
      jsonHeaders,
      draft: lodgingDraft,
      activeTripId: trip.id,
      defaultPayerId,
    });
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to save lodging');
      return;
    }
    closeLodgingModal();
    onLodgingDataChanged();
  };

  const saveTour = async () => {
    if (editingTourId) {
      const { payload, error } = buildActivityPayload(tourDraft, defaultPayerId);
      if (error || !payload) {
        Alert.alert(error || 'Unable to save activity');
        return;
      }
      const res = await startItemSaveTask('activities', true, trip?.id).request(`${backendUrl}/api/activities/${editingTourId}`, {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({ ...payload, tripId: trip?.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Unable to save activity');
        return;
      }
      closeTourModal();
      onTourDataChanged();
      return;
    }
    const result = await createActivityForTrip({
      backendUrl,
      jsonHeaders,
      draft: tourDraft,
      activeTripId: trip?.id ?? null,
      defaultPayerId,
    });
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to save activity');
      return;
    }
    closeTourModal();
    onTourDataChanged();
  };

  const saveRental = async () => {
    if (editingRentalId) {
      const saved = await onUpdateCarRental?.(editingRentalId, rentalDraft);
      if (saved === false) return;
      closeRentalModal();
      return;
    }
    const result = buildCarRentalFromDraft(rentalDraft, defaultPayerId);
    if (!result.rental || result.error) {
      Alert.alert(result.error || 'Unable to save rental car');
      return;
    }
    onAddCarRental(result.rental);
    closeRentalModal();
  };

  const closeFlightEditor = () => {
    setShowFlightEditor(false);
    setEditingFlightId(null);
    setEditingFlightDraft(null);
    setFlightEditorAnchor(0);
    if (returnToOverviewViewAfterItemEdit) {
      setReturnToOverviewViewAfterItemEdit(false);
      setIsEditing(false);
    }
  };

  const closeLodgingModal = () => {
    setShowAddLodging(false);
    setEditingLodgingId(null);
    setLodgingDraft(buildOverviewLodgingDraft());
    if (returnToOverviewViewAfterItemEdit) {
      setReturnToOverviewViewAfterItemEdit(false);
      setIsEditing(false);
    }
  };

  const closeTourModal = () => {
    setShowAddTour(false);
    setEditingTourId(null);
    setTourDraft(createInitialActivityState(trip?.startDate ?? null));
    if (returnToOverviewViewAfterItemEdit) {
      setReturnToOverviewViewAfterItemEdit(false);
      setIsEditing(false);
    }
  };

  const closeRentalModal = () => {
    setShowAddRental(false);
    setEditingRentalId(null);
    setRentalDraft(createInitialCarRentalDraft());
  };

  useEffect(() => {
    if (!isEditing) {
      closeFlightEditor();
      closeLodgingModal();
      closeTourModal();
      closeRentalModal();
      setReturnToOverviewViewAfterItemEdit(false);
      setPendingRemovalIds([]);
    }
  }, [isEditing]);

  const openFlightEditor = (flight: Flight) => {
    if (!isEditing) {
      setSelectedFlight(flight);
      return;
    }
    setReturnToOverviewViewAfterItemEdit(false);
    setSelectedFlight(null);
    setEditingFlightId(flight.id);
    setEditingFlightDraft(toFlightEditDraft(flight));
    const anchor = flightRowOffsets[flight.id];
    if (typeof anchor === 'number') {
      setFlightEditorAnchor(anchor);
      scrollRef.current?.scrollTo({ y: Math.max(anchor - 60, 0), animated: true });
    } else {
      setFlightEditorAnchor(scrollY + 80);
      scrollRef.current?.scrollTo({ y: Math.max(scrollY - 40, 0), animated: true });
    }
    setShowFlightEditor(true);
  };

  const openFlightAdd = () => {
    if (!isEditing) return;
    setReturnToOverviewViewAfterItemEdit(false);
    setSelectedFlight(null);
    setEditingFlightId('new');
    const tripForFlights = trip
      ? ({
          ...trip,
          groupName: (group as any)?.name ?? (trip as any).groupName ?? 'Group',
        } as any)
      : undefined;
    const draft = createFlightDraftForTrip(tripForFlights, defaultPayerId);
    if (groupMembers.length) {
      draft.passengerIds = groupMembers.map((m) => m.id);
      draft.passengerName = buildPassengerName(draft.passengerIds) || draft.passengerName;
    }
    setEditingFlightDraft(draft);
    setFlightEditorAnchor(scrollY + 80);
    setShowFlightEditor(true);
  };

  const openLodgingEditor = (lodging: Lodging) => {
    if (!isEditing) {
      if (featureStandardizedItemDialogs) setSelectedLodging(lodging);
      else openLodgingDetails(lodging);
      return;
    }
    setReturnToOverviewViewAfterItemEdit(false);
    setEditingLodgingId(lodging.id);
    setLodgingDraft(toLodgingDraft(lodging, { normalize: normalizeDateString, defaultPayerId }));
    setShowAddLodging(true);
  };

  const openAddLodging = () => {
    if (!isEditing) return;
    setReturnToOverviewViewAfterItemEdit(false);
    setEditingLodgingId(null);
    setLodgingDraft(buildOverviewLodgingDraft());
    setShowAddLodging(true);
  };

  const openAddTour = () => {
    if (!isEditing) return;
    setReturnToOverviewViewAfterItemEdit(false);
    setEditingTourId(null);
    setTourDraft(createInitialActivityState(trip?.startDate ?? null));
    setShowAddTour(true);
  };

  const openAddRental = () => {
    if (!isEditing) return;
    setEditingRentalId(null);
    setRentalDraft(createInitialCarRentalDraft());
    setShowAddRental(true);
  };

  const openTourEditor = (tour: Tour) => {
    if (!isEditing) {
      setSelectedTour(tour);
      return;
    }
    setReturnToOverviewViewAfterItemEdit(false);
    setEditingTourId(tour.id);
    setTourDraft(buildTourDraftFromRow({ ...tour, paidBy: (tour as any).paidBy ?? [] } as any));
    setShowAddTour(true);
  };

  const editFlightFromDetails = (flight: Flight) => {
    if (readOnly) return;
    setSelectedFlight(null);
    setReturnToOverviewViewAfterItemEdit(true);
    setEditingFlightId(flight.id);
    setEditingFlightDraft(toFlightEditDraft(flight));
    setShowFlightEditor(true);
  };

  const editLodgingFromDetails = (lodging: Lodging) => {
    if (readOnly) return;
    setSelectedLodging(null);
    setReturnToOverviewViewAfterItemEdit(true);
    setEditingLodgingId(lodging.id);
    setLodgingDraft(toLodgingDraft(lodging, { normalize: normalizeDateString, defaultPayerId }));
    setShowAddLodging(true);
  };

  const editActivityFromDetails = (tour: Tour) => {
    if (readOnly) return;
    setSelectedTour(null);
    setReturnToOverviewViewAfterItemEdit(true);
    setEditingTourId(tour.id);
    setTourDraft(buildTourDraftFromRow({ ...tour, paidBy: (tour as any).paidBy ?? [] } as any));
    setShowAddTour(true);
  };

  // Day-details "+ Add X" buttons — same add flow/fields as each type's own dedicated
  // page, just pre-seeded with the day currently being viewed and reachable without
  // switching into the overview's "edit everything" (isEditing) mode.
  const addFlightForDay = (dateIso: string, transferType: FlightEditDraft['transferType'] = 'Flight') => {
    if (readOnly) return;
    setSelectedFlight(null);
    setReturnToOverviewViewAfterItemEdit(true);
    setEditingFlightId('new');
    const tripForFlights = trip
      ? ({
          ...trip,
          groupName: (group as any)?.name ?? (trip as any).groupName ?? 'Group',
        } as any)
      : undefined;
    const draft = createFlightDraftForTrip(tripForFlights, defaultPayerId);
    if (groupMembers.length) {
      draft.passengerIds = groupMembers.map((m) => m.id);
      draft.passengerName = buildPassengerName(draft.passengerIds) || draft.passengerName;
    }
    draft.transferType = transferType;
    draft.departureDate = dateIso.startsWith('unscheduled-') ? '' : dateIso;
    draft.arrivalDate = dateIso.startsWith('unscheduled-') ? '' : dateIso;
    setEditingFlightDraft(draft);
    setShowFlightEditor(true);
  };

  const addLodgingForDay = (dateIso: string) => {
    if (readOnly) return;
    setSelectedLodging(null);
    setReturnToOverviewViewAfterItemEdit(true);
    setEditingLodgingId(null);
    const draft = buildOverviewLodgingDraft();
    dateIso = dateIso.startsWith('unscheduled-') ? '' : dateIso;
    draft.checkInDate = dateIso;
    draft.checkOutDate = addDaysToIso(dateIso, 1) || dateIso;
    setLodgingDraft(draft);
    setShowAddLodging(true);
  };

  // "Add activity" opens the form straight away. The menu only appears when it has something besides "Add a new activity"
  // to offer for the day: an optional activity already on the trip, or a template suggestion for the day's city.
  const addTourForDay = (dateIso: string) => {
    if (readOnly) return;
    setSelectedTour(null);
    setReturnToOverviewViewAfterItemEdit(true);
    const date = dateIso.startsWith('unscheduled-') ? null : dateIso;
    setAddPopoverDay(Math.max(1, dayCards.findIndex((day) => day.date === dateIso) + 1));
    setAddPopoverDate(date);
    const openForm = () => { setActiveAddDialog(null); setAddPopoverOpen(false); openCustomActivityDialog(date); };
    if (optionalActivitiesForDay(tours, lodgings, date, trip ?? {}).length) { setAddPopoverOpen(true); return; }
    const token = (headers.Authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!date || !trip?.id || !token) { openForm(); return; }
    // Suggestions come from the server; do not make the traveler wait long for them.
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), SUGGESTION_WAIT_MS));
    Promise.race([fetchActivitySuggestions({ backendUrl, activeTripId: trip.id, token, date }), timeout])
      .then((found) => { if (found && found.suggestions.length) setAddPopoverOpen(true); else openForm(); }, openForm);
  };

  // Reuse the day's add flows and selected date, falling back to today during the trip
  // or its first day when no day is selected.
  useEffect(() => {
    if (!autoOpenAdd) return;
    if (readOnly) { onAutoOpenAddHandled?.(); return; }
    if (!trip) return;
    const today = localTodayIso();
    const inTrip = overviewStartDate && overviewEndDate && today >= overviewStartDate && today <= overviewEndDate;
    const dateIso = selectedDay ?? (inTrip ? today : (overviewStartDate ?? today));
    onAutoOpenAddHandled?.();
    if (autoOpenAdd === 'flight') addFlightForDay(dateIso);
    else if (autoOpenAdd === 'lodging') addLodgingForDay(dateIso);
    else if (autoOpenAdd === 'transfer') addFlightForDay(dateIso, 'Public Transit');
    else if (autoOpenAdd === 'rental') addRentalForDay(dateIso);
    else if (autoOpenAdd === 'person') { setSelectedDay(null); setShowAddTraveler(true); }
    else if (autoOpenAdd === 'note' || autoOpenAdd === 'checklist') {
      if (!featureItineraryItemKinds) return;
      setAddPopoverDay(Math.max(1, dayCards.findIndex((day) => day.date === dateIso) + 1));
      setAddPopoverDate(dateIso.startsWith('unscheduled-') ? null : dateIso);
      setActiveAddDialog(autoOpenAdd);
    }
    else addTourForDay(dateIso);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenAdd, readOnly, trip?.id, overviewStartDate, overviewEndDate]);

  const addRentalForDay = (dateIso: string) => {
    if (readOnly) return;
    setEditingRentalId(null);
    const draft = createInitialCarRentalDraft();
    dateIso = dateIso.startsWith('unscheduled-') ? '' : dateIso;
    draft.pickupDate = dateIso;
    draft.dropoffDate = dateIso;
    setRentalDraft(draft);
    setShowAddRental(true);
  };

  const deleteItemFromDetails = () => {
    if (!itemToDelete) return;
    const { kind, id, name } = itemToDelete;
    // Close every dialog immediately on confirm so the UI never appears to hang
    // waiting on the network — the delete itself runs in the background below.
    setItemToDelete(null);
    setSelectedFlight(null);
    setSelectedLodging(null);
    setSelectedTour(null);
    setDetailModal(null);
    (async () => {
      try {
        const path = kind === 'flight' ? `/api/transfers/${id}` : kind === 'lodging' ? `/api/lodgings/${id}` : `/api/activities/${id}`;
        const res = await fetch(`${backendUrl}${path}`, { method: 'DELETE', headers });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Unable to delete ${name || kind}`);
        if (kind === 'flight') onFlightDataChanged();
        if (kind === 'lodging') onLodgingDataChanged();
        if (kind === 'activity') onTourDataChanged();
      } catch (err: any) {
        Alert.alert(err?.message || `Unable to delete ${name || kind}`);
      }
    })();
  };

  const openRentalEditor = (rental: CarRental) => {
    if (!isEditing) {
      return;
    }
    setEditingRentalId(rental.id);
    setRentalDraft(buildRentalDraftFromRow(rental));
    setShowAddRental(true);
  };

  const openDetailLink = (url?: string | null) => {
    const trimmed = String(url ?? '').trim();
    if (!/^https?:\/\//i.test(trimmed)) return;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(trimmed, '_blank', 'noopener,noreferrer');
    } else {
      Linking.openURL(trimmed).catch((err) => Alert.alert('Could not open link', err?.message ?? String(err)));
    }
  };


  const renderDetailModal = (title: string, items: DetailItem[], onClose: () => void) => (
    <View style={styles.modalOverlay}>
      <View style={styles.confirmModal}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {items.map((item) => {
          const handler = item.onPress ?? (item.linkUrl ? () => openDetailLink(item.linkUrl) : undefined);
          const content = handler ? (
            <TouchableOpacity onPress={handler}>
              <Text style={styles.linkText ?? styles.buttonText}>{item.value}</Text>
            </TouchableOpacity>
          ) : (
            <Text style={[styles.bodyText, themeStyle('tabs_overview_2', {  }, (theme ?? _styleTheme))]}>{item.value}</Text>
          );
          return (
            <View key={item.label} style={[styles.row, themeStyle('tabs_overview_3', {  }, (theme ?? _styleTheme))]}>
              <Text style={styles.headerText}>{item.label}:</Text>
              <View style={themeStyle('tabs_overview_4', {  }, (theme ?? _styleTheme))}>{content}</View>
            </View>
          );
        })}
        <TouchableOpacity style={styles.button} onPress={onClose}>
          <Text style={styles.buttonText}>Close</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderDetailSectionsModal = (modal: DetailModalState) => {
    if (featureStandardizedItemDialogs && modal.kind && modal.item) {
      const rows = modal.sections.flatMap((section) => section.items);
      const itemName = modal.kind === 'flight'
        ? `${(modal.item as Flight).departure_airport_code || 'Departure'} → ${(modal.item as Flight).arrival_airport_code || 'Arrival'}`
        : String((modal.item as Lodging | Tour).name || modal.title);
      const status = String((modal.item as Flight | Lodging | Tour).status || '') || undefined;
      return (
        <TripItemDetailsDialog
          visible
          kind={modal.kind}
          calendarEvent={modal.kind === 'flight' ? uiTransferCalendarEvent(modal.item as Flight)
            : modal.kind === 'activity' ? activityCalendarEvent(modal.item as Tour)
            : lodgingCalendarEvent({ ...(modal.item as Lodging), check_in_date: (modal.item as Lodging).checkInDate, check_out_date: (modal.item as Lodging).checkOutDate })}
          title={itemName}
          subtitle={modal.sections.find((section) => section.subtitle)?.subtitle}
          status={status}
          rows={rows.map((item) => ({
            label: item.label,
            value: item.value,
            onPress: item.onPress ?? (item.linkUrl ? () => openDetailLink(item.linkUrl) : undefined),
          }))}
          styles={styles}
          theme={theme}
          readOnly={readOnly}
          onClose={() => setDetailModal(null)}
          onEdit={() => {
            if (modal.kind === 'flight') editFlightFromDetails(modal.item as Flight);
            if (modal.kind === 'lodging') editLodgingFromDetails(modal.item as Lodging);
            if (modal.kind === 'activity') editActivityFromDetails(modal.item as Tour);
            setDetailModal(null);
          }}
          onDelete={() => setItemToDelete({ kind: modal.kind!, id: modal.item!.id, name: itemName })}
          testID={`${modal.kind}-overview-details`}
        />
      );
    }

    return (
      <View style={styles.modalOverlay}>
        <View style={[styles.confirmModal, styles.detailModal]}>
          <ScrollView scrollPolicy="dialog" style={styles.detailModalScroll}>
            <Text style={styles.sectionTitle}>{modal.title}</Text>
            {modal.sections.map((section, idx) => (
              <View key={`${section.title ?? 'section'}-${idx}`} style={styles.detailSection}>
                <AddToCalendarButton event={section.calendarEvent ?? null} styles={styles} />
                {section.title ? <Text style={styles.headerText}>{section.title}</Text> : null}
                {section.subtitle ? <Text style={styles.helperText}>{section.subtitle}</Text> : null}
                {section.items.map((item) => {
                  const handler = item.onPress ?? (item.linkUrl ? () => openDetailLink(item.linkUrl) : undefined);
                  const content = handler ? (
                    <TouchableOpacity onPress={handler}>
                      <Text style={styles.linkText ?? styles.buttonText}>{item.value}</Text>
                    </TouchableOpacity>
                  ) : (
                    <Text style={[styles.bodyText, themeStyle('tabs_overview_5', {  }, (theme ?? _styleTheme))]}>{item.value}</Text>
                  );
                  return (
                    <View key={`${section.title ?? 'section'}-${item.label}`} style={[styles.row, themeStyle('tabs_overview_6', {  }, (theme ?? _styleTheme))]}>
                      <Text style={styles.headerText}>{item.label}:</Text>
                      <View style={themeStyle('tabs_overview_7', {  }, (theme ?? _styleTheme))}>{content}</View>
                    </View>
                  );
                })}
              </View>
            ))}
          </ScrollView>
          <TouchableOpacity style={styles.button} onPress={() => setDetailModal(null)}>
            <Text style={styles.buttonText}>Close</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const renderSelectedItemDialogs = () => (
    <>
      {selectedFlight ? React.createElement(isFlightTransfer(selectedFlight) ? FlightDetailsDialog : GroundTransferDetailsDialog, {
        flight: selectedFlight, backendUrl, headers, styles, theme, readOnly, mapApp, lodgings, activities: tours,
        onClose: () => setSelectedFlight(null),
        onEdit: () => editFlightFromDetails(selectedFlight),
        onDelete: () => setItemToDelete({ kind: 'flight', id: selectedFlight.id, name: selectedFlight.booking_reference || 'this transfer' }),
        testID: 'flight-overview-details',
      }) : null}
      {selectedLodging ? (
        <TripItemDetailsDialog
          visible
          kind="lodging"
          calendarEvent={lodgingCalendarEvent({ ...selectedLodging, check_in_date: selectedLodging.checkInDate, check_out_date: selectedLodging.checkOutDate })}
          title={selectedLodging.name}
          status={String(selectedLodging.status || '') || undefined}
          rows={[
            { label: 'Check-in', value: formatFriendlyDate(selectedLodging.checkInDate) || selectedLodging.checkInDate },
            { label: 'Check-out', value: formatFriendlyDate(selectedLodging.checkOutDate) || selectedLodging.checkOutDate },
            { label: 'Rooms', value: selectedLodging.rooms || '-' },
            { label: 'Refund by', value: selectedLodging.refundBy || '-' },
            { label: 'Total cost', value: selectedLodging.totalCost ? formatMoney(Number(selectedLodging.totalCost), selectedLodging.currency ?? 'USD') : '-' },
            { label: 'Address', value: selectedLodging.address || '-', onPress: selectedLodging.address ? () => onOpenAddress(selectedLodging.address) : undefined },
          ]}
          styles={styles}
          theme={theme}
          readOnly={readOnly}
          onClose={() => setSelectedLodging(null)}
          onEdit={() => editLodgingFromDetails(selectedLodging)}
          onDelete={() => setItemToDelete({ kind: 'lodging', id: selectedLodging.id, name: selectedLodging.name })}
          testID="lodging-overview-details"
        />
      ) : null}
      {selectedTour ? (
        <TripItemDetailsDialog
          visible
          kind="activity"
          calendarEvent={activityCalendarEvent(selectedTour)}
          title={selectedTour.name}
          status={String(selectedTour.status || '') || undefined}
          rows={formatTourDetails(selectedTour, onOpenAddress).map((item) => ({
            label: item.label,
            value: item.value,
            onPress: item.onPress ?? (item.linkUrl ? () => openDetailLink(item.linkUrl) : undefined),
          }))}
          styles={styles}
          theme={theme}
          readOnly={readOnly}
          onClose={() => setSelectedTour(null)}
          onEdit={() => editActivityFromDetails(selectedTour)}
          onDelete={() => setItemToDelete({ kind: 'activity', id: selectedTour.id, name: selectedTour.name })}
          testID="activity-overview-details"
        />
      ) : null}
      {itemToDelete ? (
        <ConfirmDialog
          visible
          title={`Delete ${itemToDelete.kind}`}
          message={`Delete ${itemToDelete.name}? This cannot be undone.`}
          confirmLabel="Delete"
          onConfirm={() => void deleteItemFromDetails()}
          onCancel={() => setItemToDelete(null)}
          styles={styles}
        />
      ) : null}
    </>
  );

  const startLabel = formatFriendlyDate(overviewStartDate);
  const endLabel = formatFriendlyDate(overviewEndDate);
  const dateRange = startLabel || endLabel ? `${startLabel ?? 'Start'} - ${endLabel ?? 'End'}` : null;
  const dayColStyle = themeStyle('tabs_overview_8', {  }, (theme ?? _styleTheme));
  const dateColStyle = themeStyle('tabs_overview_9', {  }, (theme ?? _styleTheme));
  const normalizedAttendees = useMemo(() => dedupeAttendees(attendees), [attendees]);
  const attendeeLabel = (member: OverviewTabProps['attendees'][number]) => formatAttendeeLabel(member);
  const attendeeTestId = (member: OverviewTabProps['attendees'][number]) => {
    const email = member.email?.trim() || member.userEmail?.trim() || '';
    const safeEmail = email ? email.replace(/[^a-z0-9]+/gi, '-').toLowerCase() : 'no-email';
    return `attendee-chip-${safeEmail}`;
  };

  const formatShortDayLabel = (dateStr: string): string => {
    if (dateStr.startsWith('unscheduled-')) return '';
    const parts = dateStr.split('-').map((v) => Number(v));
    const date = parts.length === 3 ? new Date(parts[0], parts[1] - 1, parts[2]) : new Date(dateStr);
    if (Number.isNaN(date.valueOf())) return dateStr;
    const weekday = date.toLocaleDateString('en-US', { weekday: 'short' });
    const weekdayLabel = weekday.endsWith('.') ? weekday : `${weekday}.`;
    const month = date.toLocaleDateString('en-US', { month: 'short' });
    const monthLabel = month.endsWith('.') ? month : `${month}.`;
    return `${weekdayLabel} ${monthLabel} ${date.getDate()}`;
  };

  const formatLongDayLabel = (dateStr: string): string => {
    if (dateStr.startsWith('unscheduled-')) return '';
    const parts = dateStr.split('-').map((v) => Number(v));
    const date = parts.length === 3 ? new Date(parts[0], parts[1] - 1, parts[2]) : new Date(dateStr);
    if (Number.isNaN(date.valueOf())) return dateStr;
    const weekday = date.toLocaleDateString('en-US', { weekday: 'long' });
    const month = date.toLocaleDateString('en-US', { month: 'short' });
    const monthLabel = month.endsWith('.') ? month : `${month}.`;
    return `${weekday} ${monthLabel} ${date.getDate()}`;
  };

  const formatDayCardLabel = (card: DayCard): string => card.date.startsWith('unscheduled-') ? card.label : `${card.label} - ${formatLongDayLabel(card.date)}`;

  const allMemberIds = useMemo(() => groupMembers.map((m) => m.id), [groupMembers]);

  const dayDataByDate = useMemo(
    () =>
      buildDayEventsMap<Flight, Lodging, Tour, CarRental, ItineraryDetail>({
        dayCards,
        flights,
        lodgings,
        tours,
        rentals: carRentals,
        details: sortedItineraryDetails,
      }),
    [dayCards, flights, lodgings, tours, carRentals, sortedItineraryDetails],
  );

  const formatTravelerNames = (ids: string[]) =>
    ids
      .map((id) => memberNames.get(id) ?? memberNames.get(String(id).toLowerCase()))
      .filter(Boolean)
      .join(', ');

  const handlePrintItinerary = () => {
    if (!trip) return;
    const printed = openPrintableItinerary({
      trip,
      travelers: normalizedAttendees,
      locationLabel: tripLocationLabel,
      planMarkdown: itineraryPlanMarkdown,
      unscheduled: tours.filter((tour) => !String(tour.date ?? '').trim()),
      days: dayCards.map((card, idx) => {
        const info = dayDataByDate.get(card.date);
        return {
          date: card.date,
          dayNumber: idx + 1,
          details: info?.details ?? [],
          flights: info?.flights ?? [],
          lodgings: info?.lodgings ?? [],
          tours: info?.tours ?? [],
          rentals: info?.rentals ?? [],
        };
      }),
    });
    if (!printed && Platform.OS !== 'web') {
      Alert.alert('Printable itinerary', 'Open the Overview in a web browser to print the itinerary.');
    } else if (!printed) {
      Alert.alert('Printable itinerary', 'Allow pop-ups for WanderBunnies, then try again.');
    }
  };

  // Full street addresses (e.g. "6-chome-10-7 Ueno, Taito City, Tokyo 110-0005, Japan",
  // as saved from a Google Places lookup) are too long for the day card header — keep
  // just the city segment. Addresses without a comma (an airport code, a bare city name)
  // are returned unchanged.
  const shortenLocationToCity = (location: string): string => {
    const trimmed = (location || '').trim();
    if (!trimmed) return trimmed;
    const parts = trimmed.split(',').map((part) => part.trim()).filter(Boolean);
    return parts.length > 1 ? parts[1] : trimmed;
  };

  // Day card titles are the day's plan (buildDaySummary). Travel logistics go in a short subtitle
  // instead of a title prefix: repeating the hotel name, or an all-caps airport name, on every
  // day made titles long and hard to scan on phones.
  const buildDaySubtitle = (
    info: { flights: Flight[]; lodgings: Lodging[] } | undefined,
    date: string,
  ): { text: string; iconName?: IconName } | null => {
    if (!info) return null;
    const flight = info.flights[0];
    if (flight) {
      const { iconName, from, to } = describeTransferRoute(flight);
      if (from && to) return { text: `${from} → ${to}`, iconName };
    }
    const day = normalizeDateString(date ?? '');
    const checkIn = info.lodgings.find((lodging) => normalizeDateString(lodging.checkInDate) === day);
    if (checkIn?.name) return { text: `Check in: ${checkIn.name}`, iconName: 'lodging' };
    return null;
  };

  const buildDaySummary = (info?: { flights: Flight[]; lodgings: Lodging[]; tours: Tour[]; rentals: CarRental[]; details: ItineraryDetail[] }) => {
    if (!info) return itineraryLoading ? 'Loading itinerary…' : 'Free day';
    const activityDetails = info.details.filter((d) => !d.kind || d.kind === 'activity');
    if (activityDetails.length) return activityDetails[0].activity;
    if (info.tours.length) return info.tours[0].name || 'Activity day';
    if (info.flights.length) return 'Travel day';
    if (info.lodgings.length) return `Stay at ${info.lodgings[0].name || 'lodging'}`;
    if (info.rentals.length) return 'Drive day';
    if (itineraryLoading) return 'Loading itinerary…';
    return 'Free day';
  };

  const buildDayNarrative = (
    info: { details: ItineraryDetail[]; flights: Flight[]; tours: Tour[]; lodgings: Lodging[]; rentals: CarRental[] } | undefined,
    date?: string,
  ) => {
    if (!info) return [itineraryLoading ? 'Loading itinerary…' : 'No itinerary details yet.'];
    const activityDetails = info.details.filter((d) => !d.kind || d.kind === 'activity');
    if (activityDetails.length) {
      return activityDetails.map((d) => (d.time ? `${formatClockTime(d.time)} · ${d.activity}` : d.activity));
    }
    if (info.lodgings.length) {
      const day = normalizeDateString(date ?? '');
      return info.lodgings
        .filter((lodging) => normalizeDateString(lodging.checkInDate) === day)
        .map((lodging) => `Check-in at ${lodging.name}.`);
    }
    if (info.rentals.length) {
      return info.rentals.map((r) => `Pick up rental car from ${r.pickupLocation || r.vendor}.`);
    }
    if (info.tours.length || info.flights.length) return [];
    return [itineraryLoading ? 'Loading itinerary…' : 'No itinerary details yet.'];
  };

  // Shared by the Edit layout's Travelers section and the Add traveler button on the normal view.
  const renderAddTravelerForm = () => (
          <View style={styles.addTravelerForm}>
            <View style={[styles.row, themeStyle('tabs_overview_75', {  }, (theme ?? _styleTheme))]}>
              <TextInput
                style={[styles.input, themeStyle('tabs_overview_76', {  }, (theme ?? _styleTheme))]}
                placeholder="First name"
                autoComplete="given-name"
                textContentType="givenName"
                value={travelerDraft.firstName}
                onChangeText={(text) => setTravelerDraft((prev) => ({ ...prev, firstName: text }))}
              />
              <TextInput
                style={[styles.input, themeStyle('tabs_overview_77', {  }, (theme ?? _styleTheme))]}
                placeholder="Last name"
                autoComplete="family-name"
                textContentType="familyName"
                value={travelerDraft.lastName}
                onChangeText={(text) => setTravelerDraft((prev) => ({ ...prev, lastName: text }))}
              />
            </View>
            <TextInput
              style={styles.input}
              placeholder="Email (optional)"
              autoCapitalize="none"
              autoComplete="email"
              textContentType="emailAddress"
              keyboardType="email-address"
              value={travelerDraft.email}
              onChangeText={(text) => setTravelerDraft((prev) => ({ ...prev, email: text }))}
            />
            <View style={[styles.row, themeStyle('tabs_overview_78', {  }, (theme ?? _styleTheme))]}>
              <TouchableOpacity
                style={[styles.button, styles.smallButton, styles.dangerButton]}
                onPress={() => setShowAddTraveler(false)}
              >
                <Text style={styles.dangerButtonText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.button, styles.smallButton]} onPress={addTraveler}>
                <Text style={styles.buttonText}>Save Traveler</Text>
              </TouchableOpacity>
            </View>
          </View>
  );

  // One line per thing happening on a day, for the whole-trip list, earliest first.
  const buildWholeTripLines = (date: string, info?: { flights: Flight[]; lodgings: Lodging[]; tours: Tour[]; rentals: CarRental[]; details: ItineraryDetail[] }): string[] =>
    info ? buildDayPlanLines(date, { ...info, flights: info.flights as any }, (time) => formatClockTime(time)) : [];

  const OverviewTransferEditor = editingFlightDraft && !isFlightTransfer(editingFlightDraft) ? GroundTransferEditingForm : FlightEditingForm;
  const renderOverviewFlightEditor = () => (
    <OverviewTransferEditor
      activities={tours}
      backendUrl={backendUrl}
      headers={headers}
      mapApp={mapApp}
      lodgings={lodgings}
      visible={!readOnly && Boolean(editingFlightDraft && editingFlightId)}
      flightId={editingFlightId}
      flight={editingFlightDraft}
      groupMembers={groupMembers}
      userMembers={userMembers}
      styles={styles}
      theme={theme}
      formatMemberName={formatMemberName}
      payerName={payerName}
      getLocationInputValue={getLocationInputValue}
      showAirportDropdown={showAirportDropdown}
      parseLayoverDuration={parseLayoverDuration}
      onAirportEnter={() => undefined}
      setFlight={setEditingFlightDraft}
      setPassengerIds={setEditingFlightPassengers}
      modalDepLocationRef={editDepLocationRef}
      modalArrLocationRef={editArrLocationRef}
      modalLayoverLocationRef={editLayoverLocationRef}
      onClose={closeFlightEditor}
      onSave={saveFlightDetails}
    />
  );

  const renderOverviewLodgingEditor = () => (
    <LodgingDialog
      visible={!readOnly && Boolean(showAddLodging)}
      styles={styles}
      title={editingLodgingId ? 'Lodging Details' : 'Add Lodging'}
      draft={lodgingDraft}
      setDraft={setLodgingDraft}
      groupMembers={groupMembers}
      formatMemberName={formatMemberName}
      defaultPayerId={defaultPayerId}
      payerName={payerName}
      theme={theme}
      onSave={saveLodging}
      onCancel={closeLodgingModal}
    />
  );

  // P0 (docs/implementation_plans/itinerary-narrative-depth-and-validation.md): the AI generation
  // pipeline's render stage already produces a fuller markdown write-up (destination narratives,
  // day-by-day prose, "why this fits your group" explanations) than the structured
  // flights/lodgings/activities/details the rest of this tab surfaces. Previously that markdown
  // was generated and then discarded; now it's persisted as `itinerary.planMarkdown` and shown
  // here, collapsed by default so it doesn't compete with the structured views.
  const renderItineraryPlanNotes = () => {
    if (!itineraryPlanMarkdown) return null;
    return (
      <View style={[styles.card, responsiveCardStyle]} testID="overview-plan-notes-card">
        <TouchableOpacity
          testID="overview-plan-notes-toggle"
          style={[styles.row, themeStyle('tabs_overview_10', {  }, (theme ?? _styleTheme))]}
          onPress={() => setShowItineraryPlanNotes((prev) => !prev)}
        >
          <Text style={styles.sectionTitle}>Trip Guide</Text>
          <Text style={styles.helperText}>{showItineraryPlanNotes ? 'Hide' : 'Show'}</Text>
        </TouchableOpacity>
        {showItineraryPlanNotes ? (
          <View testID="overview-plan-notes-body">
            {renderRichTextBlocks(itineraryPlanMarkdown, {
              base: styles.bodyText,
              bold: styles.headerText,
              italic: styles.helperText,
              link: styles.linkText ?? styles.buttonText,
              listItem: styles.helperText,
              heading2: styles.sectionTitle,
              heading3: styles.headerText,
            })}
          </View>
        ) : (
          <Text style={styles.helperText}>AI-written trip write-up, including destination background and day-by-day notes.</Text>
        )}
      </View>
    );
  };

  const renderTripNotes = () => (!isEditing && !trip?.notes ? null : (
    <View style={themeStyle('tabs_overview_11', {  }, (theme ?? _styleTheme))} testID="overview-trip-notes">
      <Text style={styles.headerText}>Notes</Text>
      {isEditing ? (
        <TextInput
          testID="overview-trip-notes-input"
          style={[styles.input, themeStyle('tabs_overview_12', {  }, (theme ?? _styleTheme))]}
          multiline
          placeholder="Add general notes for this trip"
          value={notesDraft}
          onChangeText={setNotesDraft}
        />
      ) : trip?.notes ? (
        <View>
          {renderRichTextBlocks(trip.notes, {
            base: styles.bodyText,
            bold: styles.headerText,
            italic: styles.helperText,
            link: styles.linkText ?? styles.buttonText,
            listItem: styles.helperText,
            heading2: styles.sectionTitle,
            heading3: styles.headerText,
          })}
        </View>
      ) : (
        <Text style={styles.helperText}>No notes yet.</Text>
      )}
    </View>
  ));

  const refreshAllTripData = useCallback(async () => {
    setItineraryReload((count) => count + 1);
    await Promise.all([
      Promise.resolve(onRefreshTrips()),
      Promise.resolve(onFlightDataChanged()),
      Promise.resolve(onLodgingDataChanged()),
      Promise.resolve(onTourDataChanged()),
      Promise.resolve(onCarRentalDataChanged?.()),
    ]);
  }, [onRefreshTrips, onFlightDataChanged, onLodgingDataChanged, onTourDataChanged, onCarRentalDataChanged]);

  const assistantToolActions = !readOnly && trip?.id ? [
    { id: 'itinerary-assistant-access', label: 'AI assistants with access', onSelect: () => setAssistantTool({ kind: 'access', tripId: trip.id, scope: assistantScope }) },
    { id: 'itinerary-ask-about-trip', label: 'Ask about this trip', onSelect: () => setAssistantTool({ kind: 'assistant', tripId: trip.id, scope: assistantScope }) },
    ...(featureItineraryDrafts ? [{ id: 'itinerary-daily-trip-review', label: 'Daily trip review', onSelect: () => setAssistantTool({ kind: 'daily', tripId: trip.id, scope: assistantScope }) }] : []),
  ] : [];
  const renderAssistantToolsMenu = () => assistantToolActions.length ? <ActionDropdown testID="itinerary-tools-menu" accessibilityLabel="Itinerary menu" styles={styles} actions={[
    ...assistantToolActions,
    ...(featureItineraryDrafts && onOpenDraftHistory ? [{ id: 'overview-itinerary-drafts', label: 'Itinerary drafts', onSelect: onOpenDraftHistory }] : []),
  ]} /> : null;
  const renderDraftsPanel = (compact = false) => trip?.id && featureItineraryDrafts ? renderDrafts(trip, compact) : null;

  const renderDrafts = (trip: Trip, compact: boolean) => (
    <>
    {!compact ? ([
      { filter: { kind: 'trip' as const }, heading: 'Suggested trip changes' },
      { filter: { kind: 'day' as const, dayNumber: null, includeUnscheduled: true }, heading: 'Ideas without a day' },
    ].map(({ filter, heading }) => (
      <InlineDraftProposals
        key={heading}
        backendUrl={backendUrl}
        headers={headers}
        tripId={trip.id}
        tripCurrency={trip.currency}
        currentUserId={currentUserId}
        readOnly={readOnly}
        filter={filter}
        heading={heading}
        onTripChanged={() => {
          void refreshAllTripData();
        }}
      />
    ))) : null}
    <ItineraryDraftsPanel
      backendUrl={backendUrl}
      headers={headers}
      tripId={trip.id}
      currentUserId={currentUserId}
      readOnly={readOnly}
      compact={compact}
      openLink={localDraftLink ?? openDraftLink}
      onOpenLinkHandled={() => { if (localDraftLink) setLocalDraftLink(null); else onOpenDraftLinkHandled?.(); }}
      onTripChanged={() => {
        void refreshAllTripData();
      }}
    />
    </>
  );

  const renderDocumentImporter = () => trip?.id ? (
    <ItineraryDocumentImport
      backendUrl={backendUrl}
      headers={headers}
      tripId={trip.id}
      userTier={userTier}
      featureEnabled={featureItineraryDocumentImport}
      accessGranted={documentImportAllowed}
      styles={styles}
      theme={theme}
      readOnly={readOnly}
      expanded={documentImportOpen}
      onExpandedChange={setDocumentImportOpen}
      hideTrigger
      onImported={async () => {
        await refreshAllTripData();
      }}
    />
  ) : null;

  const showDocumentImport = canShowItineraryDocumentImport({
    featureEnabled: featureItineraryDocumentImport,
    accessGranted: documentImportAllowed,
    userTier,
    platform: Platform.OS,
    readOnly,
  });

  const renderDocumentImportButton = () => showDocumentImport ? (
    <TouchableOpacity
      testID="overview-import-itinerary"
      style={[styles.button, styles.smallButton]}
      onPress={() => setDocumentImportOpen((open) => !open)}
    >
      <Text style={styles.buttonText}>{documentImportOpen ? 'Close Import' : 'Import Itinerary'}</Text>
    </TouchableOpacity>
  ) : null;

  const bookingPriorityUrgencyLabel: Record<BookingPriorityUrgency, string> = {
    overdue: 'Past due',
    soon: 'Book soon',
    upcoming: 'Upcoming',
    unscheduled: 'No date yet',
  };
  const bookingPriorityKindLabel: Record<BookingPriorityItem['kind'], string> = {
    flight: 'Flight',
    lodging: 'Lodging',
    activity: 'Activity',
    carRental: 'Car rental',
  };
  const bookingPriorityUrgencyStyle: Record<BookingPriorityUrgency, any> = {
    overdue: styles.dangerButtonText ?? styles.helperText,
    soon: styles.headerText,
    upcoming: styles.helperText,
    unscheduled: styles.helperText,
  };

  const renderBookingPriorities = () => {
    if (!bookingPriorities.length) return null;
    return (
      <View style={[styles.card, responsiveCardStyle]} testID="overview-booking-priorities-card">
        <Text style={styles.sectionTitle}>What to book now</Text>
        {bookingPriorities.slice(0, 6).map((item) => (
          <View key={`${item.kind}-${item.id}`} style={[styles.row, themeStyle('tabs_overview_13', {  }, (theme ?? _styleTheme))]} testID={`overview-booking-priority-${item.kind}-${item.id}`}>
            <View style={themeStyle('tabs_overview_108', {  }, (theme ?? _styleTheme))}>
              <Text style={styles.bodyText}>
                {bookingPriorityKindLabel[item.kind]}: {item.label}
                {item.date ? ` (${item.date})` : ''}
              </Text>
              {item.kind === 'activity' && tourLinks[item.id] ? (
                <GetYourGuideTourLink backendUrl={backendUrl} link={tourLinks[item.id]} activityName={item.label} hideDisclosure testID={`overview-booking-getyourguide-${item.id}`} theme={theme} />
              ) : null}
            </View>
            <Text style={bookingPriorityUrgencyStyle[item.urgency]}>
              {bookingPriorityUrgencyLabel[item.urgency]}
              {item.urgency === 'overdue' && item.daysUntil !== null ? ` · ${Math.abs(item.daysUntil)}d ago` : ''}
              {item.urgency === 'soon' && item.daysUntil !== null ? ` · ${item.daysUntil}d` : ''}
            </Text>
          </View>
        ))}
        {bookingPriorities.slice(0, 6).some((item) => item.kind === 'activity' && tourLinks[item.id]) ? <GetYourGuideDisclosure theme={theme} /> : null}
      </View>
    );
  };

  const itineraryDays = dayCards.map((card) => ({ date: card.date, label: formatShortDayLabel(card.date) }));
  // Days of an undated trip have no date to move an activity to.
  const canMoveActivities = !readOnly && !isUnscheduled && dayCards.length > 1;
  const renderDayBar = (activeDate: string | null) => (
    <ItineraryDayBar
      days={itineraryDays}
      activeDate={activeDate}
      wholeTrip={wholeTripView}
      onOverview={() => { setWholeTripView(false); setSelectedDay(null); }}
      onWholeTrip={() => { setWholeTripView(true); setSelectedDay(null); }}
      onSelectDay={setSelectedDay}
      drag={canMoveActivities ? dayDrop : null}
      // Swipe scrolling stays; a desktop-style scrollbar under the day tabs does not belong on a phone.
      showScrollbar={!isPhoneLayout}
      styles={styles}
      theme={theme ?? _styleTheme}
    />
  );

  const renderContent = () => {
    if (!trip) {
      return (
        <View style={[styles.card, responsiveCardStyle]}>
          <Text style={styles.sectionTitle}>Overview</Text>
          <Text style={styles.helperText}>Select a trip to view its overview.</Text>
        </View>
      );
    }

    if (!isEditing) {
      const activeDayInfo = selectedDay ? dayDataByDate.get(selectedDay) : null;
      const activeDayCard = selectedDay ? dayCards.find((card) => card.date === selectedDay) : null;
      const activeDayIndex =
        activeDayInfo?.index ?? (activeDayCard ? dayCards.findIndex((card) => card.date === activeDayCard.date) + 1 : null);
      const nextDayCard = activeDayIndex && activeDayIndex < dayCards.length ? dayCards[activeDayIndex] : null;

      const renderHeroCard = (card: DayCard, title: string, showAction: boolean, onPress?: () => void, testID?: string, subtitle?: { text: string; iconName?: IconName } | null) => {
        const img = blogDayImages[card.date] ?? dayImages[card.date];
        const weather = dayWeather[card.date];
        const weatherLabel =
          weather && weather.temperatureHighC != null
            ? `${weather.icon} ${formatTemperatureFromCelsius(weather.temperatureHighC, normalizeTemperatureUnit(temperatureUnit))}`
            : null;
        return (
          <TouchableOpacity
            testID={testID}
            style={[
              styles.dayHeroCard,
              themeStyle('tabs_overview_16', { dayHeroHeight: dayHeroHeight }, (theme ?? _styleTheme)),
            ]}
            onPress={onPress ?? (!readOnly && !isUnscheduled ? () => setPictureDay(card.date) : undefined)}
            disabled={!onPress && (readOnly || isUnscheduled)}
          >
            {img ? (
              <Image style={dayHeroImageStyle} source={getImageSource(img)} resizeMode="cover" />
            ) : featureCoverPhotoFallbackV2 ? (
              <DestinationPlaceholderCard title={card.location || title} style={styles.dayHeroImageFallback} testID={`${testID || 'day-hero'}-placeholder`} showLabel={false} />
            ) : (
              <View style={styles.dayHeroImageFallback} testID={`${testID || 'day-hero'}-fallback-legacy`} />
            )}
            <View style={styles.dayHeroOverlay} />
            <View style={styles.dayHeroBadge}>
              <Text style={styles.dayHeroBadgeText}>{formatDayCardLabel(card)}</Text>
            </View>
            {weatherLabel ? (
              <View
                style={themeStyle('tabs_overview_17', {  }, (theme ?? _styleTheme))}
                testID={`${testID || 'day-hero'}-weather`}
              >
                <IconText style={themeStyle('tabs_overview_18', {  }, (theme ?? _styleTheme))}>{weatherLabel}</IconText>
              </View>
            ) : null}
            <View style={styles.dayHeroTextWrap}>
              <Text
                style={[
                  styles.dayHeroTitle,
                  isPhoneLayout ? themeStyle('tabs_overview_19', {  }, (theme ?? _styleTheme)) : isTabletLayout ? themeStyle('tabs_overview_20', {  }, (theme ?? _styleTheme)) : null,
                ]}
                numberOfLines={isPhoneLayout ? 4 : 3}
                ellipsizeMode="tail"
              >
                {title}
              </Text>
              {subtitle ? (
                <View style={themeStyle('dayHeroSubtitleRow', {}, theme)}>
                {subtitle.iconName ? <Icon name={subtitle.iconName} size={16} color={theme.colors.onAccent} /> : null}
                <Text
                  testID={`${testID || 'day-hero'}-subtitle`}
                  style={[styles.dayHeroAction, themeStyle('tabs_overview_102', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme)), themeStyle('dayHeroSubtitleText', {}, theme)]}
                  numberOfLines={1}
                >
                  {subtitle.text}
                </Text>
                </View>
              ) : null}
              {showAction ? (
                <Text style={[styles.dayHeroAction, isPhoneLayout ? themeStyle('tabs_overview_21', {  }, (theme ?? _styleTheme)) : null]}>View details</Text>
              ) : null}
            </View>
            {!showAction && !readOnly && !isUnscheduled ? (
              <View pointerEvents="none" style={styles.homeHeroChangeTripBadge}>
                <Text style={styles.homeHeroChangeTripText}>Click to Change Picture</Text>
              </View>
            ) : null}
          </TouchableOpacity>
        );
      };

      if (selectedDay && activeDayCard && activeDayInfo) {
        const heroTitle = buildDaySummary(activeDayInfo);
        const heroSubtitle = buildDaySubtitle(activeDayInfo, activeDayCard.date);
        const narrativeLines = buildDayNarrative(activeDayInfo, activeDayCard.date);
        const flightsForDay = activeDayInfo.flights;
        // Same order the day map letters its pins in: an explicit saved position first, then start time.
        const toursForDay = orderDayActivities(activeDayInfo.tours);
        const locationDetails = (activeDayInfo.details ?? []).filter((detail) => detail.kind !== 'note' && detail.kind !== 'checklist');
        const noteDetails = (activeDayInfo.details ?? []).filter((detail) => detail.kind === 'note' || detail.kind === 'checklist');
        const renderDayDetail = (d: ItineraryDetail) => {
          const isActivity = !d.kind || d.kind === 'activity';
          return (
            <View key={d.id} testID={`day-details-item-${d.id}`} style={[styles.dayInfoRow, isPhoneLayout ? themeStyle('tabs_overview_99', {  }, (theme ?? _styleTheme)) : themeStyle('tabs_overview_35', {  }, (theme ?? _styleTheme))]}>
              <View style={isPhoneLayout ? themeStyle('tabs_overview_100', {  }, (theme ?? _styleTheme)) : themeStyle('tabs_overview_36', {  }, (theme ?? _styleTheme))}>
                {d.kind === 'place' ? (
                  <View>
                    <IconText style={styles.dayInfoRoute}>{`📍 ${d.activity}`}</IconText>
                    {d.noteBody ? (
                      <Text style={[styles.helperText, themeStyle('tabs_overview_37', {  }, (theme ?? _styleTheme))]}>{d.noteBody}</Text>
                    ) : null}
                  </View>
                ) : d.kind === 'note' ? (
                  <View>
                    <IconText style={styles.dayInfoRoute}>{`📝 ${d.activity}`}</IconText>
                    {d.noteBody ? (
                      <Text style={[styles.helperText, themeStyle('tabs_overview_38', {  }, (theme ?? _styleTheme))]}>{d.noteBody}</Text>
                    ) : null}
                  </View>
                ) : d.kind === 'checklist' ? (
                  <View style={themeStyle('tabs_overview_39', {  }, (theme ?? _styleTheme))}>
                    <IconText style={[styles.dayInfoRoute, themeStyle('tabs_overview_40', {  }, (theme ?? _styleTheme))]}>{`📋 ${d.activity}`}</IconText>
                    {(d.checklistItems ?? []).map((it) => {
                      const checked = !!it.checkedBy;
                      return (
                        <TouchableOpacity
                          key={it.id}
                          testID={`overview-checklist-toggle-${it.id}`}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked, disabled: !featureItineraryItemKinds }}
                          disabled={!featureItineraryItemKinds}
                          onPress={() => toggleChecklistItem(d.id, it)}
                          style={[
                            themeStyle('tabs_overview_41', {  }, (theme ?? _styleTheme)),
                            !featureItineraryItemKinds && themeStyle('tabs_overview_42', {  }, (theme ?? _styleTheme)),
                          ]}
                        >
                          <View
                            style={[
                              styles.checklistCheckbox,
                              checked && styles.checklistCheckboxChecked,
                            ]}
                          >
                            {checked ? <IconText style={styles.checklistCheckboxMark}>✓</IconText> : null}
                          </View>
                          <Text
                            style={[
                              styles.helperText,
                              themeStyle('tabs_overview_107', {  }, (theme ?? _styleTheme)),
                              checked && themeStyle('tabs_overview_43', { theme: theme }, (theme ?? _styleTheme)),
                            ]}
                          >
                            {it.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ) : (
                  <Text style={styles.dayInfoRoute}>{d.activity}</Text>
                )}
              </View>
              <View testID={`day-details-item-actions-${d.id}`} style={themeStyle('tabs_overview_101', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme))}>
                {d.time && !isUnscheduled ? <AddToCalendarButton event={makeCalendarEvent({ id: `itinerary-${d.id}`, title: d.activity, date: activeDayCard.date, time: d.time })} styles={styles} compact /> : null}
                {isActivity ? (
                  <View style={themeStyle('tabs_overview_44', {  }, (theme ?? _styleTheme))}>
                    <ReactionBar
                      detailId={d.id}
                      summary={d.reactions ?? emptyReactionSummary}
                      canReact={featureItineraryReactions}
                      onCast={castReactionForDetail}
                      onClear={clearReactionForDetail}
                      theme={theme}
                    />
                  </View>
                ) : null}
                {isEditingDayItems ? (
                  <TouchableOpacity
                    testID={`day-details-delete-${d.id}`}
                    accessibilityRole="button"
                    accessibilityLabel="Delete item"
                    onPress={() => deleteDetail(d.id)}
                    style={styles.detailDeleteButton}
                    hitSlop={themeStyle('tabs_overview_45', {  }, (theme ?? _styleTheme))}
                  >
                    <IconText style={styles.detailDeleteButtonText}>×</IconText>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          );
        };
        const lodgingsForDay = activeDayInfo.lodgings;
        const rentalsForDay = activeDayInfo.rentals;

        const dayMapPoints = selectPlanningDayPoints({
          date: activeDayCard.date,
          flights: flightsForDay.map(f => ({ ...f, departureDate: f.departure_date, arrivalDate: f.arrival_date, departureLocation: f.departure_location, arrivalLocation: f.arrival_location, departureAirportCode: f.departure_airport_code, arrivalAirportCode: f.arrival_airport_code })),
          lodgings: lodgingsForDay.map(l => ({ ...l, check_in_date: l.checkInDate, check_out_date: l.checkOutDate })),
          activities: toursForDay.map(t => ({ ...t, cost: Number(t.cost) || 0 })), carRentals: rentalsForDay,
        });
        const dayLodgingAnchor = (() => {
          const lodging = dayMapPoints.find(p => p.kind === 'lodging' && typeof p.lat === 'number' && typeof p.lng === 'number');
          return lodging ? { lat: lodging.lat as number, lng: lodging.lng as number } : null;
        })();
        const nearbyAnchor = dayMapPoints.find(p => p.kind === 'lodging' && typeof p.lat === 'number' && typeof p.lng === 'number')
          ?? dayMapPoints.find(p => typeof p.lat === 'number' && typeof p.lng === 'number');

        const flightParticipantKeys = flightsForDay.map((f) => {
          const ids = Array.isArray(f.passenger_ids) && f.passenger_ids.length ? f.passenger_ids : [];
          return ids.slice().sort().join('|');
        });
        const showFlightNames = new Set(flightParticipantKeys).size > 1;

        const tourParticipantKeys = toursForDay.map((t) => {
          const ids = Array.isArray(t.paidBy) && t.paidBy.length ? t.paidBy : allMemberIds;
          return ids.slice().sort().join('|');
        });
        const showTourNames = new Set(tourParticipantKeys).size > 1;

        const lodgingParticipantKeys = lodgingsForDay.map((l) => {
          const ids = Array.isArray(l.paidBy) && l.paidBy.length ? l.paidBy : allMemberIds;
          return ids.slice().sort().join('|');
        });
        const showLodgingNames = new Set(lodgingParticipantKeys).size > 1;

        return (
          <View style={[styles.card, responsiveCardStyle, themeStyle('tabs_overview_22', {  }, (theme ?? _styleTheme))]}>
            <TouchableOpacity testID="day-details-back" style={styles.dayDetailsBackButton} onPress={() => setSelectedDay(null)}>
              <IconText style={styles.dayDetailsBackText}>← Back</IconText>
            </TouchableOpacity>
            {draggingActivityId ? <DayDropBar drag={dayDrop} days={itineraryDays} currentDate={activeDayCard.date} atBottom={dropBarAtBottom} styles={styles} theme={theme ?? _styleTheme} /> : null}
            <ScrollView
              ref={scrollRef}
              style={themeStyle('tabs_overview_23', {  }, (theme ?? _styleTheme))}
              contentContainerStyle={themeStyle('tabs_overview_24', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme))}
              onScroll={(e: any) => { const y = e?.nativeEvent?.contentOffset?.y; if (typeof y === 'number') setScrollY(y); }}
              scrollEventThrottle={16}
            >
              <Text style={styles.sectionTitle}>My itinerary</Text>
              {renderAssistantToolsMenu()}
              <Text style={styles.flightTitle}>{trip.name}</Text>
              {renderDayBar(selectedDay)}
              {renderDraftsPanel(true)}
              {renderHeroCard(activeDayCard, heroTitle, false, undefined, 'day-details-hero', heroSubtitle)}
              {featureItineraryDrafts && trip?.id ? (
                <InlineDraftProposals
                  backendUrl={backendUrl}
                  headers={headers}
                  tripId={trip.id}
                  tripCurrency={trip.currency}
                  currentUserId={currentUserId}
                  readOnly={readOnly}
                  filter={{
                    kind: 'day',
                    dayNumber: activeDayIndex && activeDayIndex > 0 ? activeDayIndex : null,
                  }}
                  onTripChanged={() => {
                    void refreshAllTripData();
                  }}
                />
              ) : null}
              {dayMapPoints.length && !isUnscheduled ? (
                <TripDayMap key={activeDayCard.date} onOpenChange={open => setVisibleMapDate(open ? activeDayCard.date : null)} tripId={trip.id} dayDate={activeDayCard.date} points={dayMapPoints} backendUrl={backendUrl} requestHeaders={headers} testID="day-detail-map" />
              ) : null}
              {!readOnly && visibleMapDate === activeDayCard.date && dayMapPoints.length > 0 && <NearbyPlacesPanel tripId={trip.id} date={activeDayCard.date} backendUrl={backendUrl} headers={headers} destination={trip.destination}
                center={nearbyAnchor ? { lat: nearbyAnchor.lat!, lng: nearbyAnchor.lng! } : undefined} onAdded={onTourDataChanged} />}
              {!readOnly && !isUnscheduled && <TripsLikeThis tripId={trip.id} date={activeDayCard.date} backendUrl={backendUrl} headers={headers} onAdded={onTourDataChanged} />}

              {narrativeLines.length ? (
                <View style={styles.dayNarrativeBox}>
                  {narrativeLines.map((line, idx) => (
                    <Text key={`${activeDayCard.date}-narrative-${idx}`} style={styles.bodyText}>
                      {line}
                    </Text>
                  ))}
                </View>
              ) : null}

              {flightsForDay.length ? (
                <View style={styles.dayInfoCard}>
                  <Text style={styles.sectionTitle}>Your transfer</Text>
                  {flightsForDay.map((flight) => (
                    <TransferSummaryCard
                      key={flight.id}
                      flight={flight}
                      members={groupMembers}
                      showTravelers={showFlightNames}
                      theme={theme}
                      testID={`day-details-transfer-${flight.id}`}
                      containerTestID={`day-details-transfer-row-${flight.id}`}
                      onPress={() => setSelectedFlight(flight)}
                    />
                  ))}

                </View>
              ) : null}

              {rentalsForDay.length ? (
                <View style={styles.dayInfoCard}>
                  <Text style={styles.sectionTitle}>Rental car</Text>
                  {rentalsForDay.map((rental) => (
                    <CarRentalSummaryCard key={rental.id} rental={rental} theme={theme}
                      testID={`day-details-rental-${rental.id}`}
                      onPress={() => setDetailModal({ title: 'Rental Car Details', sections: [{
                        items: formatRentalDetails(rental), calendarEvent: rentalCalendarEvent(rental),
                      }] })} />
                  ))}
                  <TouchableOpacity
                    testID="day-details-rental-details"
                    style={styles.dayInfoButton}
                    onPress={() => {
                      const sections: DetailSection[] = rentalsForDay.map((rental, idx) => ({
                        title: rentalsForDay.length > 1 ? `Rental ${idx + 1}` : undefined,
                        items: formatRentalDetails(rental),
                        calendarEvent: rentalCalendarEvent(rental),
                      }));
                      setDetailModal({ title: 'Rental Car Details', sections });
                    }}
                  >
                    <Text style={styles.dayInfoButtonText}>See rental car details →</Text>
                  </TouchableOpacity>

                </View>
              ) : null}

              {moveNotice ? (
                <View style={themeStyle('activityMoveNotice', {}, theme ?? _styleTheme)}>
                  <Text testID="day-move-notice" accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.helperText}>{moveNotice.text}</Text>
                  {moveNotice.undo ? (
                    <TouchableOpacity testID="day-move-undo" accessibilityRole="button" accessibilityLabel="Undo the move" style={styles.dayInfoButton}
                      onPress={() => void moveActivity(moveNotice.undo!.id, moveNotice.undo!.date, true)}>
                      <Text style={styles.dayInfoButtonText}>Undo</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              ) : null}
              {toursForDay.length || locationDetails.length ? (
                <View style={styles.dayInfoCard} testID="day-details-locations-activities">
                  <View style={styles.sectionHeaderRow}>
                    <Text style={styles.sectionTitle}>Locations and Activities</Text>
                    {locationDetails.length > 0 && !readOnly ? <TouchableOpacity testID="day-details-edit-locations-button" style={styles.dayInfoButton} onPress={() => setIsEditingDayItems((prev) => !prev)}>
                      <Text style={styles.dayInfoButtonText}>{isEditingDayItems ? 'Save' : 'Edit'}</Text>
                    </TouchableOpacity> : null}
                  </View>
                  {locationDetails.map(renderDayDetail)}
                  <DayActivitiesOrdering
                    tripId={trip.id}
                    date={activeDayCard.date}
                    backendUrl={backendUrl}
                    headers={headers}
                    activities={toursForDay}
                    lodgingAnchor={dayLodgingAnchor}
                    readOnly={readOnly}
                    onChanged={onTourDataChanged ?? (() => undefined)}
                    dayDrag={canMoveActivities ? {
                      // The days appear in the half of the screen the finger did not start in.
                      start: (id, y) => { setDropBarAtBottom(y !== undefined && y < viewportHeight / 2); dayDrop.start(id); },
                      move: dayDrop.move,
                      end: dayDrop.end,
                    } : null}
                    styles={styles}
                    renderRow={(tour, controls) => {
                    const participants =
                      Array.isArray(tour.paidBy) && tour.paidBy.length
                        ? formatTravelerNames(tour.paidBy)
                        : formatTravelerNames(allMemberIds);
                    return (
                      <ActivitySummaryCard key={tour.id} activity={tour} styles={styles} theme={theme}
                        testID={`day-details-activity-${tour.id}`}
                        onOpenLocation={onOpenAddress}
                        photoTestID={`day-details-activity-photo-${tour.id}`}
                        bookingTestID={`day-details-getyourguide-${tour.id}`}
                        travelers={showTourNames ? participants : undefined}
                        controls={controls} backendUrl={backendUrl} headers={headers} destination={trip?.destination}
                        canEditPhoto={!readOnly}
                            onPress={() => {
                              if (featureStandardizedItemDialogs) {
                                setDetailModal({
                                  title: 'Activity Details',
                                  kind: 'activity',
                                  item: tour,
                                  sections: [
                                    {
                                      subtitle: showTourNames && participants ? `Travelers: ${participants}` : undefined,
                                      items: formatTourDetails(tour, onOpenAddress),
                                      calendarEvent: activityCalendarEvent(tour),
                                    },
                                  ],
                                });
                              } else {
                                setDetailModal({
                                  title: 'Activity Details',
                                  sections: [
                                    {
                                      subtitle: showTourNames && participants ? `Travelers: ${participants}` : undefined,
                                      items: formatTourDetails(tour, onOpenAddress),
                                      calendarEvent: activityCalendarEvent(tour),
                                    },
                                  ],
                                });
                              }
                            }} />
                    );
                    }}
                  />
                  {!readOnly && !useBottomAddMenu ? <TouchableOpacity
                    testID="day-details-add-activity-button"
                    accessibilityRole="button"
                    accessibilityLabel="Add activity to this day"
                    style={[styles.dayInfoButton, themeStyle('tabs_overview_28', {  }, (theme ?? _styleTheme))]}
                    onPress={() => addTourForDay(activeDayCard.date)}
                  >
                    <IconText style={styles.dayInfoButtonText}>+ Add activity</IconText>
                  </TouchableOpacity> : null}
                </View>
              ) : null}

              {lodgingsForDay.length ? (
                <View style={styles.dayInfoCard}>
                  <Text style={styles.sectionTitle}>Lodging</Text>
                  {lodgingsForDay.map((lodging) => {
                    const participants =
                      Array.isArray(lodging.paidBy) && lodging.paidBy.length
                        ? formatTravelerNames(lodging.paidBy)
                        : formatTravelerNames(allMemberIds);
                    return (
                      <TouchableOpacity
                        key={lodging.id}
                        testID={`day-details-lodging-${lodging.id}`}
                        style={styles.dayInfoRow}
                        onPress={() => openLodgingEditor(lodging)}
                      >
                        {lodging.imageUrl ? (
                          <Image
                            style={[lodgingImageStyle, themeStyle('tabs_overview_29', { lodgingThumbnailSize: lodgingThumbnailSize }, (theme ?? _styleTheme))]}
                            source={getImageSource(lodging.imageUrl)}
                            resizeMode="cover"
                          />
                        ) : (
                          <View
                            testID={`day-details-lodging-placeholder-${lodging.id}`}
                            style={[
                              styles.lodgingImageFallback,
                              themeStyle('tabs_overview_30', { lodgingThumbnailSize: lodgingThumbnailSize }, (theme ?? _styleTheme)),
                            ]}
                          >
                            <IconText style={themeStyle('tabs_overview_105', { lodgingThumbnailSize: lodgingThumbnailSize }, (theme ?? _styleTheme))}>🏨</IconText>
                          </View>
                        )}
                        <View style={styles.dayInfoText}>
                          <Text style={styles.dayInfoRoute}>{lodging.name}</Text>
                          <Text style={styles.helperText}>{formatStayRange(lodging.checkInDate, lodging.checkOutDate)}</Text>
                          {stayDayNote(lodging.checkInDate, lodging.checkOutDate, activeDayCard.date) ? (
                            <Text style={[styles.helperText, themeStyle('tabs_overview_106', { theme: theme }, (theme ?? _styleTheme))]}>
                              {stayDayNote(lodging.checkInDate, lodging.checkOutDate, activeDayCard.date)}
                            </Text>
                          ) : null}
                          {showLodgingNames && participants ? (
                            <Text style={styles.helperText}>Travelers: {participants}</Text>
                          ) : null}
                        </View>
                      </TouchableOpacity>
                    );
                  })}

                </View>
              ) : null}

              {noteDetails.length > 0 ? (
                <View style={styles.dayInfoCard} testID="day-details-itinerary-items">
                  <View style={[styles.sectionHeaderRow, themeStyle('tabs_overview_32', {}, (theme ?? _styleTheme))]}>
                    <Text style={[styles.sectionTitle, themeStyle('tabs_overview_33', {}, (theme ?? _styleTheme))]}>Notes and Checklists</Text>
                    {!readOnly ? <TouchableOpacity
                      testID={isEditingDayItems ? 'day-details-save-items-button' : 'day-details-edit-items-button'}
                      accessibilityRole="button" accessibilityLabel={isEditingDayItems ? 'Save section edits' : 'Edit section'}
                      style={styles.dayInfoButton} onPress={() => setIsEditingDayItems((prev) => !prev)}>
                      <Text style={styles.dayInfoButtonText}>{isEditingDayItems ? 'Save' : 'Edit'}</Text>
                    </TouchableOpacity> : null}
                  </View>
                  {noteDetails.map(renderDayDetail)}
                </View>
              ) : null}

              {!readOnly && !useBottomAddMenu ? (
                <View testID="day-details-add-actions" style={[themeStyle('tabs_overview_47', {}, (theme ?? _styleTheme)), themeStyle('tabs_overview_layout1', {  }, (theme ?? _styleTheme))]}>
                  <Text style={[styles.helperText, themeStyle('tabs_overview_layout4', {  }, (theme ?? _styleTheme))]}>Add to this day</Text>
                  <TouchableOpacity testID="day-details-add-flight-button" accessibilityRole="button" accessibilityLabel="Add flight to this day"
                    style={themeStyle('tabs_overview_103', {  }, (theme ?? _styleTheme))} onPress={() => addFlightForDay(activeDayCard.date)}>
                    <IconText style={styles.dayInfoButtonText} numberOfLines={1}>+ Add flight</IconText>
                  </TouchableOpacity>
                  <TouchableOpacity testID="day-details-add-transfer-button" accessibilityRole="button" accessibilityLabel="Add ground transfer to this day"
                    style={themeStyle('tabs_overview_103', {  }, (theme ?? _styleTheme))} onPress={() => addFlightForDay(activeDayCard.date, 'Public Transit')}>
                    <IconText style={styles.dayInfoButtonText} numberOfLines={1}>+ Add transfer</IconText>
                  </TouchableOpacity>
                  <TouchableOpacity testID="day-details-add-accommodation-button" accessibilityRole="button" accessibilityLabel="Add accommodation to this day"
                    style={themeStyle('tabs_overview_103', {  }, (theme ?? _styleTheme))} onPress={() => addLodgingForDay(activeDayCard.date)}>
                    <IconText style={styles.dayInfoButtonText} numberOfLines={1}>+ Add accommodation</IconText>
                  </TouchableOpacity>
                  <TouchableOpacity testID="day-details-add-rental-button" accessibilityRole="button" accessibilityLabel="Add rental car to this day"
                    style={themeStyle('tabs_overview_103', {  }, (theme ?? _styleTheme))} onPress={() => addRentalForDay(activeDayCard.date)}>
                    <IconText style={styles.dayInfoButtonText} numberOfLines={1}>+ Add rental car</IconText>
                  </TouchableOpacity>
                  {!toursForDay.length && !locationDetails.length ? <TouchableOpacity testID="day-details-add-activity-button" accessibilityRole="button"
                    accessibilityLabel="Add activity to this day" style={themeStyle('tabs_overview_103', {  }, (theme ?? _styleTheme))} onPress={() => addTourForDay(activeDayCard.date)}>
                    <IconText style={styles.dayInfoButtonText} numberOfLines={1}>+ Add activity</IconText>
                  </TouchableOpacity> : null}
                  {featureItineraryItemKinds ? <>
                    <TouchableOpacity testID="day-details-add-note-button" accessibilityRole="button" accessibilityLabel="Add note to this day"
                      style={themeStyle('tabs_overview_103', {  }, (theme ?? _styleTheme))} onPress={() => { setAddPopoverDay(activeDayInfo.index); setAddPopoverDate(activeDayCard.date); setActiveAddDialog('note'); }}>
                      <IconText style={styles.dayInfoButtonText} numberOfLines={1}>+ Add note</IconText>
                    </TouchableOpacity>
                    <TouchableOpacity testID="day-details-add-checklist-button" accessibilityRole="button" accessibilityLabel="Add checklist to this day"
                      style={themeStyle('tabs_overview_103', {  }, (theme ?? _styleTheme))} onPress={() => { setAddPopoverDay(activeDayInfo.index); setAddPopoverDate(activeDayCard.date); setActiveAddDialog('checklist'); }}>
                      <IconText style={styles.dayInfoButtonText} numberOfLines={1}>+ Add checklist</IconText>
                    </TouchableOpacity>
                  </> : null}
                </View>
              ) : null}

              {nextDayCard ? (
                <TouchableOpacity
                  testID="day-details-next"
                  style={styles.dayNextButton}
                  onPress={() => setSelectedDay(nextDayCard.date)}
                >
                  <Text style={styles.helperText}>Next day</Text>
                  <Text style={styles.headerText}>{`${nextDayCard.label} · ${formatShortDayLabel(nextDayCard.date)}`}</Text>
                </TouchableOpacity>
              ) : null}
            </ScrollView>
            {detailModal ? renderDetailSectionsModal(detailModal) : null}
            {/* Selected-item dialogs (TripItemDetailsDialog/ConfirmDialog) are rendered once,
                unconditionally, by the top-level return below — this branch must not render
                a second copy, or two identical dialog instances mount simultaneously. */}
          </View>
        );
      }

      return (
        <ScrollView
          ref={scrollRef}
          style={[styles.card, responsiveCardStyle, themeStyle('tabs_overview_48', {  }, (theme ?? _styleTheme))]}
          contentContainerStyle={[themeStyle('tabs_overview_49', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme)), scrollClearanceStyle(scrollClearance)]}
          onScroll={(e: any) => { const y = e?.nativeEvent?.contentOffset?.y; if (typeof y === 'number') setScrollY(y); }}
          scrollEventThrottle={16}
        >
          <View style={[styles.row, themeStyle('tabs_overview_layout2', {  }, (theme ?? _styleTheme))]}>
            <Text style={styles.sectionTitle}>Overview</Text>
            <View style={themeStyle('tabs_overview_layout3', {  }, (theme ?? _styleTheme))}>
              <CsvTransferControls entity="day-plan" backendUrl={backendUrl} headers={jsonHeaders} tripId={trip?.id} tripStart={trip?.startDate} tripEnd={trip?.endDate} rows={itineraryDetails} styles={styles} theme={theme} enabledImport={featureDayPlanCsvImport} enabledExport={featureDayPlanCsvExport} readOnly={readOnly} onImported={() => setItineraryReload((count) => count + 1)}
                renderActions={({ importCsv, exportCsv, canImportCsv, canExportCsv }) => <ActionDropdown testID="overview-actions-menu" styles={styles} actions={[
                  ...(!readOnly ? [{ id: 'overview-add-traveler', label: 'Add Traveler', onSelect: () => setShowAddTraveler(true) }] : []),
                  { id: 'overview-edit', label: 'Edit', onSelect: () => setIsEditing(true) },
                  ...(onOpenShareTrip ? [{ id: 'itinerary-share-trip-button', label: 'Share', onSelect: onOpenShareTrip }] : []),
                  ...(showDocumentImport ? [{ id: 'overview-import-itinerary', label: 'Import Itinerary', onSelect: () => setDocumentImportOpen(true) }] : []),
                  ...(canImportCsv ? [{ id: 'day-plan-import', label: 'Import Table', onSelect: importCsv }] : []),
                  ...(canExportCsv ? [{ id: 'day-plan-export', label: 'Export Table', onSelect: exportCsv }] : []),
                  ...(onGenerateAiItinerary && aiItineraryGenerationAllowed && !readOnly && !aiItineraryPending ? [{ id: 'overview-generate-itinerary', label: 'Generate itinerary', onSelect: () => setConfirmGenerate(true) }] : []),
                  ...assistantToolActions,
                  ...(featureItineraryDrafts && !readOnly && onOpenDraftHistory ? [{ id: 'overview-itinerary-drafts', label: 'Itinerary drafts', onSelect: onOpenDraftHistory }] : []),
                  { id: 'overview-print-itinerary', label: 'Print itinerary', onSelect: handlePrintItinerary },
                ]} />}
              />
            </View>
          </View>
          {renderDocumentImporter()}
          {renderDraftsPanel()}
          <Text style={styles.flightTitle}>{trip.name}</Text>
          {isUnscheduled ? <Text style={styles.helperText}>Dates not set · {trip.durationDays} day(s)</Text> : null}
          {travelerAvatars.length ? (
            <View style={themeStyle('tabs_overview_53', {  }, (theme ?? _styleTheme))} testID="overview-travelers">
              <AvatarStack people={travelerAvatars} size={26} max={6} testID="overview-traveler-avatars" />
              <Text style={styles.helperText}>
                {travelerAvatars.length} {travelerAvatars.length === 1 ? 'traveler' : 'travelers'} planning together
              </Text>
            </View>
          ) : null}
          {!readOnly && showAddTraveler ? renderAddTravelerForm() : null}

          {trip.description ? (
            <View>
              {renderRichTextBlocks(trip.description, {
                base: styles.bodyText,
                bold: styles.headerText,
                italic: styles.helperText,
                link: styles.linkText ?? styles.buttonText,
                listItem: styles.helperText,
              })}
            </View>
          ) : null}

          {renderTripNotes()}

          {renderBookingPriorities()}

          {renderItineraryPlanNotes()}

          {renderDayBar(null)}

          {wholeTripView ? (
            <View testID="overview-whole-trip" style={themeStyle('tabs_overview_54', {  }, (theme ?? _styleTheme))}>
              {dayCards.map((card, idx) => {
                const info = dayDataByDate.get(card.date);
                const lines = buildWholeTripLines(card.date, info);
                const mapPoints = info ? selectPlanningDayPoints({
                  date: card.date,
                  flights: info.flights.map((f) => ({ ...f, departureDate: f.departure_date, arrivalDate: f.arrival_date, departureLocation: f.departure_location, arrivalLocation: f.arrival_location, departureAirportCode: f.departure_airport_code, arrivalAirportCode: f.arrival_airport_code })),
                  lodgings: info.lodgings.map((l) => ({ ...l, check_in_date: l.checkInDate, check_out_date: l.checkOutDate })),
                  activities: info.tours.map((t) => ({ ...t, cost: Number(t.cost) || 0 })),
                  carRentals: info.rentals,
                }) : [];
                // Each day: its plan and its map. Costs and expenses are deliberately left out here.
                return (
                  <View key={card.date}>
                    <TouchableOpacity testID={`overview-whole-trip-day-${idx + 1}`} accessibilityRole="button" onPress={() => setSelectedDay(card.date)}>
                      <Text style={styles.headerText}>{formatDayCardLabel(card)}</Text>
                      {lines.length ? lines.map((line, lineIdx) => <Text key={lineIdx} style={styles.bodyText}>{line}</Text>) : <Text style={styles.helperText}>Nothing planned yet.</Text>}
                    </TouchableOpacity>
                    {mapPoints.length ? <TripDayMap tripId={trip.id} dayDate={card.date} points={mapPoints} backendUrl={backendUrl} requestHeaders={headers} testID={`overview-whole-trip-map-${idx + 1}`} /> : null}
                    <View style={styles.divider} />
                  </View>
                );
              })}
            </View>
          ) : null}

          <View style={wholeTripView ? undefined : themeStyle('tabs_overview_54', {  }, (theme ?? _styleTheme))}>
            {(wholeTripView ? [] : dayCards).map((card, idx) => {
              const info = dayDataByDate.get(card.date);
              const heroTitle = buildDaySummary(info);
              const heroSubtitle = buildDaySubtitle(info, card.date);
              return (
                <View key={card.date}>
                  {renderHeroCard(card, heroTitle, true, () => setSelectedDay(card.date), `overview-day-card-${idx + 1}`, heroSubtitle)}
                </View>
              );
            })}
          </View>
        </ScrollView>
      );
    }

    return (
      <ScrollView
        ref={scrollRef}
        style={[styles.card, responsiveCardStyle, themeStyle('tabs_overview_55', {  }, (theme ?? _styleTheme))]}
        contentContainerStyle={[themeStyle('tabs_overview_56', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme)), scrollClearanceStyle(scrollClearance)]}
          onScroll={(e: any) => { const y = e?.nativeEvent?.contentOffset?.y; if (typeof y === 'number') setScrollY(y); }}
        scrollEventThrottle={16}
      >
        <View style={[styles.row, isPhoneLayout ? themeStyle('tabs_overview_57', {  }, (theme ?? _styleTheme)) : null]}>
          <Text style={styles.sectionTitle}>Overview</Text>
          {isEditing ? (
            <View style={[styles.row, themeStyle('tabs_overview_58', {  }, (theme ?? _styleTheme)), isPhoneLayout ? themeStyle('tabs_overview_59', {  }, (theme ?? _styleTheme)) : null]}>
              <TouchableOpacity testID="overview-save-edits" style={[styles.button, styles.smallButton, savingOverviewEdits && styles.buttonDisabled]} disabled={savingOverviewEdits}
                onPress={() => { setSavingOverviewEdits(true); saveOverviewEdits().finally(() => setSavingOverviewEdits(false)); }}>
                <Text style={styles.buttonText}>{savingOverviewEdits ? 'Saving…' : 'Save'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, styles.smallButton, styles.dangerButton]}
                onPress={cancelOverviewEdits}
              >
                <Text style={styles.dangerButtonText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={[styles.row, themeStyle('tabs_overview_60', {  }, (theme ?? _styleTheme)), isPhoneLayout ? themeStyle('tabs_overview_61', {  }, (theme ?? _styleTheme)) : null]}>
              {renderDocumentImportButton()}
              {renderAssistantToolsMenu()}
              <TouchableOpacity style={[styles.button, styles.smallButton]} onPress={() => setIsEditing(true)}>
                <Text style={styles.buttonText}>Edit</Text>
              </TouchableOpacity>
              {onOpenShareTrip ? (
                <TouchableOpacity accessibilityRole="button" testID="itinerary-share-trip-button" style={[styles.button, styles.smallButton]} onPress={onOpenShareTrip}>
                  <Text style={styles.buttonText}>Share</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          )}
        </View>
        {renderDocumentImporter()}
        {renderDraftsPanel()}
        <Text style={styles.flightTitle}>{trip.name}</Text>
        {tripLocationLabel ? <Text style={styles.helperText}>Locations: {tripLocationLabel}</Text> : null}
        {tripAttractionsLabel ? <Text style={styles.helperText}>Must-see: {tripAttractionsLabel}</Text> : null}
        {dateRange ? <Text style={styles.helperText}>Dates: {dateRange}</Text> : null}
        {!dateRange && monthLabel && trip.durationDays ? (
          <Text style={styles.helperText}>
            Dates: {monthLabel} - {trip.durationDays} day(s)
          </Text>
        ) : null}
        {tripLength ? <Text style={styles.helperText}>Trip length: {tripLength} day(s)</Text> : null}

        {renderBookingPriorities()}

        {renderItineraryPlanNotes()}

        {isEditing ? (
          <>
            <View style={styles.divider} />
            <Text style={styles.headerText}>Currency</Text>
            <View style={[styles.input, styles.dropdown, themeStyle('tabs_overview_62', {  }, (theme ?? _styleTheme))]}>
              <TouchableOpacity style={styles.selectButtonRow} onPress={() => setShowCurrencyDropdown((prev) => !prev)}>
                <Text style={styles.cellText}>{currentCurrency}</Text>
                <IconText style={styles.selectCaret}>▾</IconText>
              </TouchableOpacity>
              {showCurrencyDropdown ? (
                <View style={styles.dropdownList}>
                  {currencyOptions.map((currency) => (
                    <TouchableOpacity
                      key={currency}
                      style={styles.dropdownOption}
                      onPress={() => {
                        setShowCurrencyDropdown(false);
                        if (trip?.id && currency !== currentCurrency) {
                          onUpdateCurrency?.(trip.id, currency);
                        }
                      }}
                    >
                      <Text style={styles.cellText}>{currency}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}
            </View>
          </>
        ) : null}

        {renderTripNotes()}

        <View style={[styles.row, themeStyle('tabs_overview_63', {  }, (theme ?? _styleTheme))]}>
          <Text style={styles.headerText}>Trip Dates</Text>
        </View>
        {isEditing ? (
          <View>
            <View style={styles.row}>
              <TouchableOpacity
                style={[styles.button, dateDraft.mode === 'range' && styles.toggleActive, styles.smallButton]}
                onPress={() => setDateDraft((prev) => ({ ...prev, mode: 'range' }))}
              >
                <Text style={styles.buttonText}>Start + End</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, dateDraft.mode === 'month' && styles.toggleActive, styles.smallButton]}
                onPress={() => setDateDraft((prev) => ({ ...prev, mode: 'month' }))}
              >
                <Text style={styles.buttonText}>Month + Days</Text>
              </TouchableOpacity>
            </View>
            {dateDraft.mode === 'range' ? (
              <>
                {/* Labeled Start / End fields: stacked full width on phones, side by side otherwise. */}
                <View testID="overview-trip-date-range" style={themeStyle('tabs_overview_97', { isPhoneLayout: isPhoneLayout }, (theme ?? _styleTheme))}>
                  <View style={tripDateCellStyle}>
                    <Text style={styles.helperText}>Start</Text>
                    <DateField
                      value={dateDraft.startDate}
                      onChange={(startDate) => setDateDraft((prev) => ({ ...prev, startDate }))}
                      styles={styles}
                      theme={theme}
                      testID="overview-trip-start-date"
                      accessibilityLabel="Start date"
                    />
                  </View>
                  <View style={tripDateCellStyle}>
                    <Text style={styles.helperText}>End</Text>
                    <DateField
                      value={dateDraft.endDate}
                      onChange={(endDate) => setDateDraft((prev) => ({ ...prev, endDate }))}
                      styles={styles}
                      theme={theme}
                      testID="overview-trip-end-date"
                      accessibilityLabel="End date"
                    />
                  </View>
                </View>
              </>
            ) : (
              <>
                {Platform.OS === 'web' ? (
                  <>
                    <View style={[styles.row, themeStyle('tabs_overview_68', {  }, (theme ?? _styleTheme))]}>
                      <select
                        aria-label="Trip start month"
                        value={dateDraft.startMonth}
                        onChange={(e) => setDateDraft((prev) => ({ ...prev, startMonth: e.target.value }))}
                        className="dateSelect"
                      >
                        <option value="">Select month</option>
                        {monthOptions.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Trip start year"
                        value={dateDraft.startYear}
                        onChange={(e) => setDateDraft((prev) => ({ ...prev, startYear: e.target.value }))}
                        className="dateSelect"
                      >
                        <option value="">Year</option>
                        {yearOptions.map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </View>
                    <select
                      aria-label="Trip duration in days"
                      value={dateDraft.durationDays}
                      onChange={(e) => setDateDraft((prev) => ({ ...prev, durationDays: e.target.value }))}
                      className="dateSelect durationSelect"
                    >
                      <option value="">Number of days</option>
                      {durationOptions.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </>
                ) : (
                  <>
                    <View style={styles.row}>
                      <TextInput
                        style={[styles.input, themeStyle('tabs_overview_69', {  }, (theme ?? _styleTheme))]}
                        placeholder="Month (1-12)"
                        keyboardType="numeric"
                        value={dateDraft.startMonth}
                        onChangeText={(text) => setDateDraft((prev) => ({ ...prev, startMonth: text }))}
                      />
                      <TextInput
                        style={[styles.input, themeStyle('tabs_overview_70', {  }, (theme ?? _styleTheme))]}
                        placeholder="Year (YYYY)"
                        keyboardType="numeric"
                        value={dateDraft.startYear}
                        onChangeText={(text) => setDateDraft((prev) => ({ ...prev, startYear: text }))}
                      />
                    </View>
                    <TextInput
                      style={[styles.input, themeStyle('tabs_overview_71', {  }, (theme ?? _styleTheme))]}
                      placeholder="Number of days"
                      keyboardType="numeric"
                      value={dateDraft.durationDays}
                      onChangeText={(text) => setDateDraft((prev) => ({ ...prev, durationDays: text }))}
                    />
                  </>
                )}
              </>
            )}
          </View>
        ) : null}

        <View style={[styles.row, themeStyle('tabs_overview_72', {  }, (theme ?? _styleTheme))]}>
          <Text style={styles.headerText}>Description</Text>
        </View>
        {!isEditing ? (
          trip.description ? (
            <View>
              {renderRichTextBlocks(trip.description, {
                base: styles.bodyText,
                bold: styles.headerText,
                italic: styles.helperText,
                link: styles.linkText ?? styles.buttonText,
                listItem: styles.helperText,
              })}
            </View>
          ) : (
            <Text style={styles.helperText}>No description yet.</Text>
          )
        ) : (
          <View>
            <TextInput
              style={[styles.input, themeStyle('tabs_overview_73', {  }, (theme ?? _styleTheme))]}
              multiline
              value={descriptionDraft}
              onChangeText={setDescriptionDraft}
            />
          </View>
        )}

        <View style={styles.divider} />

        <View style={styles.row}>
          <Text style={styles.headerText}>Travelers</Text>
          {!readOnly && (
            <TouchableOpacity
              testID="overview-add-traveler"
              style={[styles.button, styles.smallButton, themeStyle('tabs_overview_74', {  }, (theme ?? _styleTheme))]}
              onPress={() => setShowAddTraveler((prev) => !prev)}
            >
              <IconText style={styles.buttonText}>+ Add traveler</IconText>
            </TouchableOpacity>
          )}
        </View>
        {!readOnly && showAddTraveler ? renderAddTravelerForm() : null}
        <View style={styles.attendeeList}>
          {attendees.map((member) => (
            <View
              key={member.id}
              testID={attendeeTestId(member)}
              style={[
                styles.attendeeChip,
                pendingRemovalIds.includes(member.id) && styles.attendeeChipRemoving,
                member.status === 'pending' && styles.attendeeChipPending,
              ]}
            >
              <Text style={[styles.attendeeText, pendingRemovalIds.includes(member.id) && styles.attendeeTextRemoving]} numberOfLines={1} ellipsizeMode="tail">{attendeeLabel(member)}</Text>
              {isEditing ? (
                <TouchableOpacity
                  testID={`overview-remove-traveler-${member.id}`}
                  style={styles.attendeeRemoveButton}
                  onPress={() => removeTraveler(member.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`${pendingRemovalIds.includes(member.id) ? 'Keep' : 'Remove'} ${attendeeLabel(member)}`}
                  hitSlop={themeStyle('tabs_overview_79', {  }, (theme ?? _styleTheme))}
                >
                  {pendingRemovalIds.includes(member.id)
                    ? <Text style={styles.attendeeRemoveText}>Undo</Text>
                    : <IconText style={styles.attendeeRemoveText}>✕</IconText>}
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
        </View>
        {isEditing && pendingRemovalIds.length ? (
          <Text style={styles.attendeeRemovalNotice} accessibilityLiveRegion="polite" testID="overview-pending-removal-notice">
            {`${pendingRemovalIds.length} ${pendingRemovalIds.length === 1 ? 'traveler' : 'travelers'} will be removed from this trip when you tap Save.`}
          </Text>
        ) : null}
        {isEditing ? (
          <View style={themeStyle('tabs_overview_80', {  }, (theme ?? _styleTheme))}>
            <Text style={styles.headerText}>Pending Invites</Text>
            {pendingInvites.length ? (
              pendingInvites.map((invite) => (
                <Text key={invite.id} style={styles.bodyText}>
                  {invite.inviteeEmail} ({invite.status || 'Pending'})
                </Text>
              ))
            ) : (
              <Text style={styles.helperText}>No pending invites.</Text>
            )}
          </View>
        ) : null}

        <View style={styles.divider} />

        <View style={[styles.row, themeStyle('tabs_overview_81', {  }, (theme ?? _styleTheme))]}>
          <Text style={styles.headerText}>Transfers</Text>
          {isEditing && (
            <TouchableOpacity
              style={[styles.button, styles.smallButton, themeStyle('tabs_overview_82', {  }, (theme ?? _styleTheme))]}
              onPress={() => openFlightAdd()}
            >
              <IconText style={styles.buttonText}>+ Add Transfer</IconText>
            </TouchableOpacity>
          )}
        </View>
        <View style={themeStyle('tabs_overview_83', {  }, (theme ?? _styleTheme))}>
          {rows
            .filter((r) => r.type === 'flight')
            .map((row, idx) => {
              const flight = row.meta as Flight;
              const isEditingFlight = showFlightEditor && editingFlightId === flight.id;
              if (isEditingFlight) {
                return (
                  <View
                    key={flight.id}
                    style={styles.flightEditorWrap}
                    onLayout={(e: LayoutChangeEvent) => {
                      // No-op; this is just here to satisfy TS
                    }}
                  >
                    {renderOverviewFlightEditor()}
                  </View>
                );
              }
              return (
                <TouchableOpacity
                  key={flight.id}
                  style={styles.flightRow}
                  onPress={() => openFlightEditor(flight)}
                  onLayout={(e: LayoutChangeEvent) => {
                    // Native can deliver a final layout callback with a null
                    // nativeEvent while the overview switches into edit mode
                    // and replaces the row tree. Ignore that callback rather
                    // than crashing the root error boundary.
                    const y = e?.nativeEvent?.layout?.y;
                    if (typeof y !== 'number' || !Number.isFinite(y)) return;
                    setFlightRowOffsets((prev) => ({ ...prev, [flight.id]: y }));
                  }}
                >
                  <Text style={styles.flightTitle}>
                    {flight.departure_airport_code} → {flight.arrival_airport_code}
                  </Text>
                  <Text style={styles.helperText}>
                    {formatFriendlyDate(flight.departure_date, flight.departure_time)}
                  </Text>
                  <Text style={styles.helperText}>Status: {normalizeItineraryStatus((flight as any).status, LEGACY_ITINERARY_STATUS)}</Text>
                  <Text style={styles.helperText}>{buildPassengerName((flight as any).passenger_ids ?? [])}</Text>
                </TouchableOpacity>
              );
            })}
        </View>

        <View style={styles.divider} />

        <View style={styles.row}>
          <Text style={styles.headerText}>Lodging</Text>
          {isEditing && (
            <TouchableOpacity
              style={[styles.button, styles.smallButton, themeStyle('tabs_overview_84', {  }, (theme ?? _styleTheme))]}
              onPress={() => openAddLodging()}
            >
              <IconText style={styles.buttonText}>+ Add Lodging</IconText>
            </TouchableOpacity>
          )}
        </View>
        <View style={themeStyle('tabs_overview_85', {  }, (theme ?? _styleTheme))}>
          {rows
            .filter((r) => r.type === 'lodging')
            .map((row) => {
              const lodging = row.meta as Lodging;
              const isEditingThis = showAddLodging && editingLodgingId === lodging.id;
              if (isEditingThis) {
                return (
                  <View key={lodging.id}>
                    <LodgingDialog
                      visible
                      styles={styles}
                      title={editingLodgingId ? 'Lodging Details' : 'Add Lodging'}
                      draft={lodgingDraft}
                      setDraft={setLodgingDraft}
                      groupMembers={groupMembers}
                      formatMemberName={formatMemberName}
                      defaultPayerId={defaultPayerId}
                      payerName={payerName}
                      theme={theme}
                      onSave={saveLodging}
                      onCancel={closeLodgingModal}
                    />
                  </View>
                );
              }
              return (
                <TouchableOpacity key={lodging.id} style={styles.flightRow} onPress={() => openLodgingEditor(lodging)}>
                  <Text style={styles.flightTitle}>{lodging.name}</Text>
                  <Text style={styles.helperText}>
                    {formatFriendlyDate(lodging.checkInDate)} – {formatFriendlyDate(lodging.checkOutDate)}
                  </Text>
                  <Text style={styles.helperText}>Status: {normalizeItineraryStatus(lodging.status, LEGACY_ITINERARY_STATUS)}</Text>
                </TouchableOpacity>
              );
            })}
        </View>

        <View style={styles.divider} />

        <View style={styles.row}>
          <Text style={styles.headerText}>Activities</Text>
          {isEditing && (
            <TouchableOpacity style={[styles.button, styles.smallButton, themeStyle('tabs_overview_86', {  }, (theme ?? _styleTheme))]} onPress={openAddTour}>
              <IconText style={styles.buttonText}>+ Add Activity</IconText>
            </TouchableOpacity>
          )}
        </View>
        <View style={themeStyle('tabs_overview_87', {  }, (theme ?? _styleTheme))}>
          {rows
            .filter((r) => r.type === 'tour')
            .map((row) => {
              const tour = row.meta as Tour;
              return (
                <View key={tour.id} style={styles.flightRow}>
                  <TouchableOpacity onPress={() => openTourEditor(tour)}>
                    <Text style={styles.flightTitle}>{tour.name}</Text>
                    <Text style={styles.helperText}>
                      {formatFriendlyDate(tour.date, tour.startTime)} @ {tour.startLocation}
                    </Text>
                    <Text style={styles.helperText}>Status: {normalizeItineraryStatus(tour.status, LEGACY_ITINERARY_STATUS)}</Text>
                  </TouchableOpacity>
                  <GetYourGuideCta
                    backendUrl={backendUrl}
                    headers={headers}
                    activity={tour}
                    destination={trip?.destination}
                    theme={theme}
                    testID={`overview-getyourguide-${tour.id}`}
                  />
                </View>
              );
            })}
        </View>

        <View style={styles.divider} />

        <View style={styles.row}>
          <Text style={styles.headerText}>Car Rentals</Text>
          {isEditing && (
            <TouchableOpacity style={[styles.button, styles.smallButton, themeStyle('tabs_overview_88', {  }, (theme ?? _styleTheme))]} onPress={openAddRental}>
              <IconText style={styles.buttonText}>+ Add Rental</IconText>
            </TouchableOpacity>
          )}
        </View>
        <View style={themeStyle('tabs_overview_89', {  }, (theme ?? _styleTheme))}>
          {rows
            .filter((r) => r.type === 'rental')
            .map((row) => {
              const rental = row.meta as CarRental;
              return (
                <TouchableOpacity key={rental.id} style={styles.flightRow} onPress={() => openRentalEditor(rental)}>
                  <Text style={styles.flightTitle}>{rental.vendor}</Text>
                  <Text style={styles.helperText}>
                    {rental.pickupLocation} {formatFriendlyDate(rental.pickupDate)} – {rental.dropoffLocation}{' '}
                    {formatFriendlyDate(rental.dropoffDate)}
                  </Text>
                  <Text style={styles.helperText}>Status: {normalizeItineraryStatus((rental as any).status, LEGACY_ITINERARY_STATUS)}</Text>
                </TouchableOpacity>
              );
            })}
        </View>
      </ScrollView>
    );
  };

  return (
    <View style={themeStyle('tabs_overview_90', {  }, (theme ?? _styleTheme))}>
      {trip?.id && !readOnly && assistantTool?.tripId === trip.id && assistantTool.scope === assistantScope ? <TripAssistantToolsDialog
        tool={assistantTool.kind}
        trip={trip}
        backendUrl={backendUrl}
        headers={headers}
        styles={styles}
        onClose={() => setAssistantTool(null)}
        onOpenDraft={draftId => { setAssistantTool(null); setLocalDraftLink({ tripId: trip.id, draftId, revision: null }); }}
      /> : null}

      {trip && aiItineraryPending ? (
        <View
          style={[styles.card, themeStyle('tabs_overview_91', {  }, (theme ?? _styleTheme))]}
          testID="ai-itinerary-pending-banner"
        >
          <View style={themeStyle('tabs_overview_92', {  }, (theme ?? _styleTheme))}>
            <ActivityIndicator size="small" color={themeStyle('tabs_overview_96', {  }, (theme ?? _styleTheme))} testID="ai-itinerary-pending-spinner" />
            <Text style={styles.sectionTitle}>AI Itinerary In Progress</Text>
          </View>
          <Text style={styles.helperText} testID="ai-itinerary-stage-label">
            {aiItineraryStageLabel || 'Starting up…'}
            {formatEtaSeconds(aiItineraryEtaSeconds) ? ` — about ${formatEtaSeconds(aiItineraryEtaSeconds)} left` : ''}
          </Text>
          <Text style={styles.helperText}>
            {aiItineraryStageDetail || 'Your AI trip plan is being generated and will appear here automatically.'}
          </Text>
          {onCancelAiItinerary ? (
            <TouchableOpacity
              style={[styles.button, styles.smallButton, styles.dangerButton]}
              onPress={() => onCancelAiItinerary(trip.id)}
              accessibilityRole="button"
              accessibilityLabel="Cancel itinerary generation"
              testID="ai-itinerary-cancel-button"
            >
              <Text style={styles.dangerButtonText}>Cancel</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
      {trip && !aiItineraryPending && aiItineraryFailedMessage ? (
        <View style={[styles.card, themeStyle('tabs_overview_93', {  }, (theme ?? _styleTheme))]}>
          <Text
            style={[styles.helperText, themeStyle('tabs_overview_94', { theme: theme }, (theme ?? _styleTheme))]}
          >
            AI itinerary generation failed: {aiItineraryFailedMessage}
          </Text>
          <View style={themeStyle('tabs_overview_95', {  }, (theme ?? _styleTheme))}>
            {aiItineraryGenerationAllowed ? (
              <TouchableOpacity
                style={[styles.button, styles.smallButton]}
                disabled={retryingAiItineraryTripId === trip.id}
                onPress={() => {
                  setRetryingAiItineraryTripId(trip.id);
                  onRetryAiItinerary?.(trip.id);
                }}
                testID="ai-itinerary-retry-button"
              >
                <Text style={styles.buttonText}>
                  {retryingAiItineraryTripId === trip.id ? 'Retrying…' : 'Retry'}
                </Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={[styles.button, styles.smallButton, styles.dangerButton]}
              onPress={() => onDismissAiItineraryError?.(trip.id)}
              testID="ai-itinerary-dismiss-button"
            >
              <Text style={styles.dangerButtonText}>Dismiss</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
      {renderContent()}
      <ConfirmDialog
        visible={confirmGenerate}
        title="Generate itinerary"
        message="This suggests activities, stays and transfers for the trip and adds them as Proposed. Everything already planned stays as it is. It counts toward your monthly generations."
        confirmLabel="Generate"
        onConfirm={() => {
          setConfirmGenerate(false);
          if (trip) onGenerateAiItinerary?.(trip.id);
        }}
        onCancel={() => setConfirmGenerate(false)}
        styles={styles}
        testID="overview-generate-itinerary-confirm"
      />
      {!isEditing && showFlightEditor ? renderOverviewFlightEditor() : null}
      {!isEditing && showAddLodging ? renderOverviewLodgingEditor() : null}

      {showAddTour ? (
        <ActivityEditForm
          lodgings={lodgings}
          draft={tourDraft}
          onChange={setTourDraft}
          onSave={saveTour}
          onCancel={closeTourModal}
          isNew={!editingTourId}
          members={groupMembers}
          styles={styles}
          theme={theme}
          footer={editingTourId && tourLinks[editingTourId] && canBookTour(tourDraft.status)
            ? <GetYourGuideTourLink backendUrl={backendUrl} link={tourLinks[editingTourId]} activityName={tourDraft.name} testID="activity-edit-getyourguide" theme={theme} />
            : null}
        />
      ) : null}

      {showAddRental ? (
        <CarRentalEditForm
          draft={rentalDraft}
          onChange={setRentalDraft}
          onSave={saveRental}
          onCancel={closeRentalModal}
          isNew={!editingRentalId}
          members={groupMembers}
          styles={styles}
          theme={theme}
        />
      ) : null}

      {trip?.id && pictureDay && !readOnly ? <BannerPicturePicker visible backendUrl={backendUrl} headers={headers} tripId={trip.id} dayDate={pictureDay} styles={styles} onClose={() => setPictureDay(null)} onSaved={(url) => setBlogDayImages((previous) => ({ ...previous, [pictureDay]: url }))} /> : null}
      {addPopoverOpen ? (
        <AddItemPopover
          visible
          onSelect={handlePopoverSelect}
          mode="activities"
          optionalActivities={popoverOptionalOptions}
          onSelectOptionalActivity={scheduleOptionalActivity}
          suggestedActivities={popoverSuggestedOptions}
          onSelectSuggestedActivity={selectSuggestedActivity}
          busy={schedulingOptionalActivity}
          onClose={() => setAddPopoverOpen(false)}
          theme={theme}
          hiddenKinds={featureItineraryItemKinds ? undefined : ['note', 'checklist']}
        />
      ) : null}
      {activeAddDialog === 'note' ? (
        <NoteInputDialog
          visible
          defaultDay={addPopoverDay ?? 1}
          onSubmit={handleAddNote}
          onCancel={closeAllAddDialogs}
          theme={theme}
        />
      ) : null}
      {activeAddDialog === 'checklist' ? (
        <ChecklistInputDialog
          visible
          defaultDay={addPopoverDay ?? 1}
          onSubmit={handleAddChecklist}
          onCancel={closeAllAddDialogs}
          theme={theme}
        />
      ) : null}
      {featureStandardizedItemDialogs || selectedFlight ? renderSelectedItemDialogs() : null}
    </View>
  );
};

/** Memoized: App.tsx re-renders on many unrelated state changes (polls, presence, chat). */
export const OverviewTab = React.memo(OverviewTabView);

export default OverviewTab;



