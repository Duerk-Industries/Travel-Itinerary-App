import type { BlogPhotoFocus } from '../server/src/types';
import { areScreenReadsPaused, subscribeScreenReadResume } from './cache/screenSession';
import { consumeReturnTo, initialConsentLink, initialAgentPageLink, initialDraftReviewLink, parsePublicBlogPath, parsePublicProfilePath, takePublicPageReturnPath, type AgentPageLink, type ConsentLink, type DraftReviewLink } from './utils/appRoutes';
import { OAuthConsentTab } from './tabs/oauthConsent';
import { ShareRequestReview, TripAssistantAccess } from './tabs/agentAccess';
import ScreenCacheStatus from './cache/ScreenCacheStatus';
import { screenFetch as fetch } from './cache/screenFetch';
import { ScreenCacheProvider } from './cache/ScreenCacheProvider';
import { clearScreenCache } from './cache/screenCache';
import { amountInTripCurrency, formatMoney } from '../packages/domain/src/money';
import IconText from './components/IconText';
import Icon from './components/Icon';
import { getStandaloneTheme, applyDocumentLayout, buildStyles, rootErrorStyles, themeStyle, getAppTheme, hitSlop } from './theme/theme';



import { useAppTheme as useStyleTheme, ThemeProvider } from './theme/ThemeContext';
import CostReportExpenses from './components/CostReportExpenses';
import KeyboardViewport from './components/KeyboardViewport';
import { isFlightTransfer } from './utils/transferCategory';
import { shadowStyle } from './utils/shadowStyle';
import { CalendarPreferenceContext } from './contexts/CalendarPreferenceContext';

import type { ImportTripDraft } from '../server/src/types';
import PendingExpenseRecovery from './components/PendingExpenseRecovery';
import { OfflineSaveButton, OfflineSavePanel, useSaveTripOffline } from './components/SaveTripOffline';
import PendingExpenseLogoutDialog from './components/PendingExpenseLogoutDialog';
/**
 * Main client app for Shared Trip Planner.
 *
 * This single-file implementation manages:
 * - Auth/session bootstrap and persistence
 * - Fetching and editing flights, lodgings, tours, traits, itineraries, groups, trips
 * - Cost sharing logic (per-user totals) and rendering the sectioned UI
 * - Web/mobile specific inputs (date/time pickers) and file parsing helpers
 *
 * State is grouped near the top; data fetchers and helpers are defined next;
 * then UI sections render conditionally based on the active page.
 */
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Image, Linking, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View, useColorScheme } from 'react-native';
import { SharedScrollView as ScrollView } from './components/SharedScrollView';
import { SafeAreaView as NativeSafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import Constants from 'expo-constants';
import { getNetworkStateAsync } from 'expo-network';
import { allowAutomaticDownload, getConnectionCost, readWifiOnlyPreference } from './utils/offlineDownloadPolicy';
import * as ExpoLinking from 'expo-linking';
import {
  adminScreenBySection,
  adminSectionByScreen,
  aiOpsScreenBySection,
  linking,
  navigationRef,
  type AdminSectionRoute,
  type AiOpsSectionRoute,
  type RootStackParamList,
} from './navigationConfig';
import { formatDateLong } from './utils/formatDateLong';
import { createIdempotencyKey } from './utils/idempotencyKey';
import { buildExistingTripAiRequest } from './utils/aiItineraryRequest';
import { normalizeDateString } from './utils/normalizeDateString';
import { defaultTemperatureUnitForRegion, normalizeTemperatureUnit, type TemperatureUnit } from './utils/temperatureUnit';
import { sanitizeCostInput } from './utils/sanitizeCost';
import { initializeAppCheck } from './utils/firebaseAppCheck';
import { useCsvControlsVisible } from './hooks/useCsvControlsVisible';
import { dedupeMembersByIdentity, formatMemberDisplayName } from './utils/memberDisplay';
import { FlightsTab, type Flight, fetchFlightsForTrip } from './tabs/transfers';
import { type Tour, ActivityTab, fetchActivitiesForTrip } from './tabs/activities';
import { type Trait } from './tabs/traits';
import { FollowTab, type FollowedTrip } from './tabs/follow';
import FollowingTab from './tabs/following';
import HomeTab from './tabs/HomeTab';
import AllTripsTab from './tabs/allTrips';
import DailyExpensesTab from './tabs/dailyExpenses';
import LedgerTab from './tabs/ledger';
const IngestionTab = lazy(() => import('./tabs/ingestion'));
import OverviewTab from './tabs/overview';
import CreateTripWizard from './tabs/createTripWizard';
import { buildAllExpenses, calculateAllTotals, type UnifiedExpense, computePayerTotals } from './utils/costs';
import { convertExpensesToCsv as convertExpensesToCsvRows, escapeCsvCell } from './utils/csv';
import { buildItineraryExpenseDescriptions } from './utils/expenseDescription';
import { rollUpTotals, validateCoveringRules } from './utils/coveredBy';
import ShareTripModal from './components/ShareTripModal';
import IncomingShareModal from './components/IncomingShareModal';
import InlineDraftProposals from './components/InlineDraftProposals';
import { clearOfflineBlogAccount } from './utils/blogOfflineQueue';
import AccountTab, { fetchAccountProfile, type AccountPage } from './tabs/account';
import { usePrivacyConsent } from './hooks/usePrivacyConsent';
import { PrivacyChoiceDialog } from './components/PrivacySettings';
import { CarRental, CarRentalDraft, buildCarRentalFromDraft, createInitialCarRentalDraft, fetchCarRentalsForTrip } from './tabs/carRentals';
import {
  DEFAULT_NEW_ITINERARY_STATUS,
  ITINERARY_STATUSES,
  LEGACY_ITINERARY_STATUS,
  normalizeItineraryStatus,
} from './utils/itineraryStatus';
import { Lodging, fetchLodgingsApi } from './tabs/lodging';
import { InvitePayload } from './utils/inviteCodes';
import { type MapApp, buildMapUrl, loadStoredMapPreference, persistMapPreference } from './utils/mapLinks';
import {
  type AppearancePreference,
  loadStoredAppearancePreference,
  persistAppearancePreference,
} from './utils/appearancePreference';
import BottomTabBar, { BOTTOM_TAB_BAR_HEIGHT, type AddOption, type AddOptionKey } from './components/BottomTabBar';

const ADD_OPTION_PAGE: Record<AddOptionKey, Page> = {
  expense: 'expenses',
  blog: 'blog',
  activity: 'overview',
  flight: 'overview',
  lodging: 'overview',
  import: 'ingest',
  transfer: 'overview',
  rental: 'overview',
  person: 'overview',
  note: 'overview',
  checklist: 'overview',
  share: 'overview',
};
import { FloatingInsetContext } from './contexts/FloatingInsetContext';
import { nextFirstSignInDialog } from './utils/firstSignInDialogs';
import HomeFeedTab, { openPublicPath } from './tabs/homeFeed';
import { FOLLOWED_TRIP_HIDDEN_PAGES, shouldAllowPageChange, shouldDisableTab } from './utils/wizardGuard';
import * as WebBrowser from 'expo-web-browser';
import {
  clearSessionAsync,
  type LoadedSession,
  loadAsyncItineraryByTripAsync,
  loadLastActiveTripId,
  loadSessionAsync,
  saveAsyncItineraryByTripAsync,
  saveLastActiveTripIdAsync,
  saveSessionAsync,
} from './utils/session';
import { clearStoredConversation } from './utils/assistantChatHistoryStorage';
import OfflineUnlockScreen from './components/OfflineUnlockScreen';
import NotificationInbox from './components/NotificationInbox';
import OfflineBanner from './components/OfflineBanner';
import { useConnectionState } from './hooks/useConnectionState';
import { usePendingExpenseSync } from './hooks/usePendingExpenseSync';
import {
  clearOfflineTripCache,
  isOfflineAccessValid,
  isTripActiveToday,
  loadOfflineTripCache,
  saveOfflineTripSnapshot,
  touchOfflineTripSnapshot,
  startOfflineAccessPeriod,
  type OfflineTripCache,
  type OfflineTripSnapshot,
  type OfflineItinerarySnapshot,
} from './utils/offlineTripCache';
import { downloadOfflineTripSnapshot } from './utils/downloadOfflineTripSnapshot';
import { requestOfflineUnlock } from './utils/offlineAccess';

import LodgingDetailsDialog from './components/LodgingDetailsDialog';
import ConfirmDialog from './components/ConfirmDialog';
import PermissionDeniedModal from './components/PermissionDeniedModal';
import PendingInvitesModal from './components/PendingInvitesModal';
import PremiumTrialWelcomeDialog from './components/PremiumTrialWelcomeDialog';
import AgeVerificationDialog, { fetchAgeVerificationStatus, verifyAgeWithAppleIfAvailable } from './components/AgeVerificationDialog';
import { subscribeAgeVerificationRequired } from './utils/ageVerificationRequired';
import { markLoginStarted, markTripReady, useScreenReadyMark } from './utils/readinessMarks';
import { configureAnalytics, startItemSaveTask, taskFailure, track, useTrackView } from './utils/analytics/track';
import { analyticsViewForPage } from './utils/analytics/features';
import KeyboardAwareModal from './components/KeyboardAwareModal';
import ItineraryDraftsPanel from './components/ItineraryDraftsPanel';
import ActionDropdown, { type DropdownAction } from './components/ActionDropdown';
import PremiumPlanComparisonDialog from './components/PremiumPlanComparisonDialog';
import { arePremiumTrialsEnabled } from './config/premiumTrials';
import DropdownOptionButton from './components/DropdownOptionButton';
import CarRentalsPanel from './components/CarRentalsPanel';
import AuthForm from './components/AuthForm';
import ResetPasswordForm from './components/ResetPasswordForm';
import { newPasswordProblem } from './utils/passwordPolicy';
import { completeGmailConnection, isGmailApprovalFailure, parseGmailApproval, parseResetToken, type GmailApproval } from './utils/returnLinks';
import { passOnGooglePhotosReturn } from './utils/googlePhotos';
import { clearSignInBinding, currentSignInVerifier, startSignInBinding } from './utils/signInBinding';
import PasswordField from './components/PasswordField';
import LandingPage from './components/LandingPage';
import { toWebStyle } from './utils/webStyle';
import { resolveBackendUrl as resolveConfiguredBackendUrl } from './utils/backendUrl';
import { buildWebOAuthRedirectUrl } from './utils/oauthRedirect';
import { installPermissionDeniedInterceptor } from './utils/permissionDeniedInterceptor';
import { installBusyServerRetry } from './utils/busyServerRetry';

// Installed once at module load so every fetch in the app — regardless of
// which tab/hook issues it — surfaces a permission-denied modal on a 403.
// Requests the hosting turned away are sent again first, so nothing above it sees them.
installBusyServerRetry();
installPermissionDeniedInterceptor();
import { type AsyncItineraryTracker, useAsyncItineraryPolling } from './hooks/useAsyncItineraryPolling';
import { useTripsData } from './hooks/useTripsData';
import { useStableCallback } from './hooks/useStableCallback';
import { useTripMembers } from './hooks/useTripMembers';
import { useLayoutBreakpoints } from './hooks/useLayoutBreakpoints';
import { useRetryableMutation } from './hooks/useRetryableMutation';
import RetryableErrorBanner from './components/RetryableErrorBanner';
import PackingListTable from './components/PackingListTable';
import { requestJson } from './utils/apiClient';
import { useGroupInvites } from './hooks/useGroupInvites';
import { useFollowedTrips } from './hooks/useFollowedTrips';
import { useAuthFlowState } from './hooks/useAuthFlowState';
import { useAccountProfile } from './hooks/useAccountProfile';
import { useSelectedFollowedTripDetails } from './hooks/useSelectedFollowedTripDetails';
import { useCreateTripWizard } from './hooks/useCreateTripWizard';
import { PresenceProvider } from './contexts/PresenceContext';
import { ChatProvider } from './contexts/ChatContext';
import { useAuthSession } from './hooks/useAuthSession';
import { useTraits } from './hooks/useTraits';
import { useAccountSidecars } from './hooks/useAccountSidecars';
import { useAuthForm } from './hooks/useAuthForm';
import type { GroupInvite, PendingTripShareInvite } from './types/invites';
import type { GroupMemberOption, Trip } from './types/trips';

import LodgingTab from './tabs/LodgingTab';
import TripBlogTab from './tabs/tripBlog';
import ActivityRecapDialog, { type ActivityRecapTarget } from './components/ActivityRecapDialog';
import PublicTripBlogPage from './components/PublicTripBlogPage';
import PublicProfilePage from './components/PublicProfilePage';
const AdminTab = lazy(() => import('./tabs/AdminTab'));
import PresenceAvatarsContainer from './components/PresenceAvatarsContainer';
import LazyTabFallback from './components/LazyTabFallback';
import ChatOverlay from './components/ChatOverlay';
import AssistantChat from './components/AssistantChat';
import HorizontalTableScroll from './components/HorizontalTableScroll';
import CostReportTable from './components/CostReportTable';
import { connectSocket, disconnectSocket } from './utils/socket';
import { registerForPushNotificationsAsync } from './utils/pushNotifications';
import { configureEveningTripReminderHandler, ensureEveningTripReminder } from './utils/tripReminderNotifications';
import { horizontalTableLayout } from './utils/horizontalTableLayout';
import { fixedTableColumn } from './utils/tableColumns';
import { exportCsv } from './utils/csvExport';
import type { PresenceUser } from '../packages/messaging/src/types';
import { isTimeFormat, setTimeFormatPreference } from './utils/timeFormat';
import { PAGE_FAB_CLEARANCE, PageScrollClearanceContext } from './contexts/PageScrollClearanceContext';

const WEB_DOCUMENT_TITLE = 'WanderBunnies | Group trips without the chaos';

WebBrowser.maybeCompleteAuthSession();
passOnGooglePhotosReturn();

const TOP_BANNER_ICON = require('./assets/wanderbunnies-reference.png');
type SafeAreaViewCompatProps = React.ComponentProps<typeof View> & { edges?: Array<'top' | 'right' | 'bottom' | 'left'> };
const SafeAreaView = NativeSafeAreaView as unknown as React.ComponentType<SafeAreaViewCompatProps>;

// GroupInvite + PendingTripShareInvite now live in app/types/invites.ts so
// the useGroupInvites hook can consume them without a circular import.

interface Expense {
  id: string;
  tripId: string;
  groupId: string;
  userId: string;
  expenseDate: string;
  category: string;
  amount: number;
  currency: string;
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  exchangeRateDate?: string | null;
  payerIds: string[];
  forIds: string[];
  sourceType?: string | null;
  sourceId?: string | null;
  vendor?: string | null;
  notes?: string | null;
  createdAt: string;
}

const formatMemberName = (member: GroupMemberOption): string => {
  const base = formatMemberDisplayName(member);
  return member.status === 'pending' && !String(member.firstName ?? '').trim() && !String(member.lastName ?? '').trim()
    ? `${base} (pending)`
    : base;
};

type Page =
  | 'all-trips'
  | 'home'
  | 'feed'
  | 'overview'
  | 'blog'
  | 'flights'
  | 'ground-transfers'
  | 'lodging'
  | 'packing'
  | 'car'
  | 'tours'
  | 'expenses'
  | 'ledger'
  | 'ingest'
  | 'trips'
  | 'create-trip'
  | 'cost'
  | AccountPage
  | 'follow'
  | 'following'
  | 'admin';

const PHOTO_SHARE_TRIP_PAGES: ReadonlySet<Page> = new Set([
  'overview', 'blog', 'flights', 'ground-transfers', 'lodging', 'packing',
  'car', 'tours', 'expenses', 'ledger', 'cost',
]);

const RootStack = createNativeStackNavigator<RootStackParamList>();

const resolveBackendUrl = (): string =>
  resolveConfiguredBackendUrl({
    appConfigured: Constants.expoConfig?.extra?.backendUrl,
    envConfigured:
      (typeof process !== 'undefined' &&
        (process.env.EXPO_PUBLIC_BACKEND_URL ??
          process.env.BACKEND_URL ??
          process.env.WEB_URL ??
          process.env.API_BASE_URL ??
          process.env.REACT_APP_BACKEND_URL ??
          process.env.REACT_NATIVE_APP_BACKEND_URL)) ||
      '',
    nodeEnv: typeof process !== 'undefined' ? process.env.NODE_ENV : undefined,
    platformOs: Platform.OS,
    browserLocation: Platform.OS === 'web' && typeof window !== 'undefined' ? window.location : undefined,
  });

const resolveRefreshIntervalMs = (): number => {
  const raw = Constants.expoConfig?.extra?.refreshIntervalMs;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value <= 0) return 60000;
  return Math.floor(value);
};

const backendUrl = resolveBackendUrl();
const refreshIntervalMs = resolveRefreshIntervalMs();
const idleRefreshMultiplier = 5;

// Public trip blog reader (docs/trip-blog-social-prd.md, publicBlogRoutes.ts) — the vanity URL
// blogRepository.getPublicPath produces is always exactly `/{usernameSlug}/{tripSlug}` at the
// app's own root, so a bare two-segment path is enough to recognize it. This app has no
// pathname-based routing anywhere else (everything else is state-driven, always at `/`), so
// there's nothing else a two-segment path could collide with. Web only — a public link is a
// browser-shareable artifact, not something native deep-linking needs to solve today.
const idleThresholdMs = 2 * 60 * 1000;
const sessionKey = 'stp.session';
const sessionDurationMs = 12 * 60 * 60 * 1000;

const mapAuthErrorToMessage = (authError: string | null): string | null => {
  switch (authError) {
    case 'google_callback_failed':
      return 'Google sign-in could not be completed. Please try again.';
    case 'google_login_failed':
      return 'Google sign-in did not return a user account. Please try again.';
    case 'google_post_login_failed':
      return 'Google sign-in succeeded, but your account could not be finished on the server. Please try again.';
    default:
      return authError ? 'Sign-in failed. Please try again.' : null;
  }
};

// One-time values in the fragment are read at load and taken out of the address bar at once.
const _initialReturnLink: { resetToken: string | null; gmailApproval: GmailApproval | null; gmailFailed: boolean } = (() => {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return { resetToken: null, gmailApproval: null, gmailFailed: false };
  const href = window.location.href;
  const found = { resetToken: parseResetToken(href), gmailApproval: parseGmailApproval(href), gmailFailed: isGmailApprovalFailure(href) };
  try {
    if (found.resetToken) window.history.replaceState({}, '', '/');
    else if (found.gmailApproval || found.gmailFailed) window.history.replaceState({}, '', window.location.pathname);
  } catch { /* the address bar keeps the link; both values work only once */ }
  return found;
})();

// Capture auth params from the initial URL immediately, before React Navigation
// can process and strip them via history.replaceState during mount.
// Mutable so it can be consumed once and cleared.
let _capturedInitialAuthParams: {
  token: string | null;
  authCode: string | null;
  authError: string | null;
  requirePasswordSetup: boolean;
  isConfirm: boolean;
  isSecondaryConfirm: boolean;
  rawUrl: string;
} | null = (() => {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('token');
    const authCode = url.searchParams.get('auth_code');
    const authError = url.searchParams.get('auth_error');
    if (!token && !authCode && !authError) return null;
    return {
      token,
      authCode,
      authError,
      requirePasswordSetup: url.searchParams.get('require_password_setup') === '1',
      isConfirm: url.pathname.endsWith('/confirm'),
      isSecondaryConfirm: url.pathname.endsWith('/confirm-email'),
      rawUrl: window.location.href,
    };
  } catch {
    return null;
  }
})();

const extractFollowCodeFromUrl = (rawUrl: string): string | null => {
  try {
    const url = new URL(rawUrl);
    const followCode = url.searchParams.get('followCode');
    return followCode ? followCode.trim() : null;
  } catch {
    return null;
  }
};

let _capturedInitialFollowCode: string | null = (() => {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  return extractFollowCodeFromUrl(window.location.href);
})();

const extractTokenFromUrl = (rawUrl: string) => {
  try {
    const url = new URL(rawUrl);
    const token = url.searchParams.get('token');
    const authCode = url.searchParams.get('auth_code');
    const authError = url.searchParams.get('auth_error');
    const requirePasswordSetup = url.searchParams.get('require_password_setup') === '1';
    const isConfirm = url.pathname.endsWith('/confirm');
    const isSecondaryConfirm = url.pathname.endsWith('/confirm-email');
    if (token) {
      return { token, authCode: null, authError, url, source: 'query' as const, isConfirm, isSecondaryConfirm, requirePasswordSetup };
    }
    if (authCode) {
      return { token: null, authCode, authError, url, source: 'query' as const, isConfirm, isSecondaryConfirm, requirePasswordSetup };
    }
    if (authError) {
      return { token: null, authCode: null, authError, url, source: 'query' as const, isConfirm, isSecondaryConfirm, requirePasswordSetup };
    }
  } catch (e) {
    // ignore invalid URLs
  }
  return { token: null, authCode: null, authError: null, url: null, source: null, isConfirm: false, isSecondaryConfirm: false, requirePasswordSetup: false } as const;
};

const decodeBase64UrlUtf8 = (value: string): string | null => {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const BufferCtor = (globalThis as any).Buffer;
    if (typeof BufferCtor?.from === 'function') {
      return BufferCtor.from(padded, 'base64').toString('utf8');
    }
    if (typeof globalThis.atob !== 'function') return null;
    const binary = globalThis.atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const TextDecoderCtor = (globalThis as any).TextDecoder;
    if (typeof TextDecoderCtor === 'function') {
      return new TextDecoderCtor('utf-8').decode(bytes);
    }
    const escaped = Array.from(bytes, (byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
    return decodeURIComponent(escaped);
  } catch {
    return null;
  }
};

const decodeTokenClaims = (
  token: string
): { userId?: string; firstName?: string; lastName?: string; email?: string; provider?: string; role?: string } | null => {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const decoded = decodeBase64UrlUtf8(payload);
    return decoded ? JSON.parse(decoded) : null;
  } catch {
    return null;
  }
};

type AppShellProps = {
  initialAdminSection?: AdminSectionRoute;
  onOpenAdminSection?: (section: AdminSectionRoute) => void;
};

type PendingOfflineUnlock = {
  cache: OfflineTripCache;
  session: Exclude<LoadedSession, null>;
};

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Root app render failed', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <SafeAreaView style={rootErrorStyles(getStandaloneTheme()).container}>
        <Text style={rootErrorStyles(getStandaloneTheme()).title}>WanderBunnies could not start</Text>
        <Text style={rootErrorStyles(getStandaloneTheme()).message}>{this.state.error.message || String(this.state.error)}</Text>
      </SafeAreaView>
    );
  }
}

const AppShell: React.FC<AppShellProps> = ({ initialAdminSection = 'overview', onOpenAdminSection }) => {
  const _styleTheme = useStyleTheme();
  const { viewportWidth, isNarrowLayout, isPhoneLayout } = useLayoutBreakpoints();
  const showCsvControls = useCsvControlsVisible();
  const systemColorScheme = useColorScheme();
  const isWebIOSSafari = useMemo(() => {
    if (Platform.OS !== 'web' || typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    const isIOS =
      /iP(hone|ad|od)/i.test(ua) ||
      ((navigator as any).platform === 'MacIntel' && Number((navigator as any).maxTouchPoints || 0) > 1);
    const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser/i.test(ua);
    return isIOS && isSafari;
  }, []);

  useEffect(() => {
    initializeAppCheck();
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.getElementById('static-app-description')?.remove();
    document.getElementById('static-landing-preview')?.remove();
    document.getElementById('static-app-noscript')?.remove();
    return applyDocumentLayout(document);
  }, []);

  // React DevTools (and a few dev-tooling libraries) emit `performance.mark`
  // on every component render in development. Browsers keep those entries
  // forever — Firefox in particular won't reclaim them, and after a long
  // session the User Timing buffer (and the React fibers each mark
  // references) can hold gigabytes. Periodically clear the buffer so the
  // tab can stay open all day without ballooning memory.
  useEffect(() => {
    if (typeof performance === 'undefined' || typeof performance.clearMarks !== 'function') {
      return;
    }
    const clearAll = () => {
      try {
        performance.clearMarks();
        performance.clearMeasures();
      } catch {
        // browsers without User Timing — nothing to clear
      }
    };
    const intervalId = setInterval(clearAll, 30_000);
    return () => clearInterval(intervalId);
  }, []);

  const iosSafariSafeAreaStyle = useMemo(
    () =>
      isWebIOSSafari
        ? (themeStyle('App_1', {  }, _styleTheme) as any)
        : null,
    [isWebIOSSafari, _styleTheme]
  );

  const iosSafariContentInsetStyle = useMemo(
    () =>
      isWebIOSSafari
        ? (themeStyle('App_2', {  }, _styleTheme) as any)
        : null,
    [isWebIOSSafari, _styleTheme]
  );

  const {
    userToken,
    userName,
    userEmail,
    userId,
    userRole,
    setUserToken,
    setUserName,
    setUserEmail,
    setUserId,
    setUserRole,
    applySession,
    clearSessionState,
  } = useAuthSession();
  const offlineOwner = useMemo(() => userId ? { userId, environment: backendUrl, legacyEmail: userEmail } : null, [userId, backendUrl, userEmail]);
  const [offlineSaveError, setOfflineSaveError] = useState<string | null>(null);
  const privacy = usePrivacyConsent(backendUrl, userToken);
  const [lastRefreshAt, setLastRefreshAt] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const offlineUnlockEpochRef = useRef(0);
  const offlineDownloadsRef = useRef<Record<string, Promise<OfflineTripSnapshot>>>({});
  const offlineSnapshotPrefetchRef = useRef<Record<string, number>>({});
  const refreshInFlightRef = useRef(false);
  // What the running refresh is for, and whether another page or trip was opened while it ran.
  const refreshingViewRef = useRef('');
  const refreshAgainRef = useRef(false);
  const latestRefreshRef = useRef<() => void>(() => undefined);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isAppIdle, setIsAppIdle] = useState(false);
  const [flights, setFlights] = useState<Flight[]>([]);
  const [externalFlightEditId, setExternalFlightEditId] = useState<string | null>(null);
  const [externalActivityEditId, setExternalActivityEditId] = useState<string | null>(null);
  const [externalLodgingEditId, setExternalLodgingEditId] = useState<string | null>(null);
  const [externalCarRentalEditId, setExternalCarRentalEditId] = useState<string | null>(null);
  const [pendingInviteModalOpen, setPendingInviteModalOpen] = useState(false);
  const [premiumTrialWelcomeVisible, setPremiumTrialWelcomeVisible] = useState(false);
  // True once the account profile request has answered (either way), so the tier is as known as it will get.
  const [accountProfileSettled, setAccountProfileSettled] = useState(false);
  const [premiumPlanComparisonVisible, setPremiumPlanComparisonVisible] = useState(false);
  const [ageVerificationRequired, setAgeVerificationRequired] = useState(false);
  const [ageVerifiedReloadKey, setAgeVerifiedReloadKey] = useState(0);
  const {
    deferFirstLoginRedirect,
    showResendConfirmation,
    resendConfirmationLoading,
    requirePasswordSetup,
    passwordSetupLoading,
    passwordSetupForm,
    isFirstLogin,
    emailConfirmationMessage,
    authErrorMessage,
    setDeferFirstLoginRedirect,
    setShowResendConfirmation,
    setResendConfirmationLoading,
    setRequirePasswordSetup,
    setPasswordSetupLoading,
    setPasswordSetupForm,
    setIsFirstLogin,
    setEmailConfirmationMessage,
    setAuthErrorMessage,
    completeInitialPasswordSetup: submitInitialPasswordSetup,
    resendConfirmationEmail: submitResendConfirmation,
    requestPasswordReset,
    passwordResetLoading,
  } = useAuthFlowState({ backendUrl, userToken });
  const [selectedFollowedTripId, setSelectedFollowedTripId] = useState<string | null>(null);
  const [importTripCreation, setImportTripCreation] = useState<{ auth: string; itemId: string; draft: ImportTripDraft } | null>(null);
  const [returnImportReview, setReturnImportReview] = useState<{ auth: string; itemId: string; tripId: string } | null>(null);
  const tripCreationAuthRef = useRef(userToken); tripCreationAuthRef.current = userToken;
  useEffect(() => { setImportTripCreation(null); setReturnImportReview(null); }, [userToken]);

  // selectedFollowedTripDetails is now owned by useSelectedFollowedTripDetails (declared below once selectedFollowedTrip is derived).
  const [groupName, setGroupName] = useState('');
  const [groupUserEmails, setGroupUserEmails] = useState('');
  const [groupGuestNames, setGroupGuestNames] = useState('');
  const [groupAddEmail, setGroupAddEmail] = useState<Record<string, string>>({});
  const [groupAddRelationship, setGroupAddRelationship] = useState<Record<string, string>>({});
  const [groupSort, setGroupSort] = useState<'created' | 'name'>('created');
  // newTripName + newTripGroupId are now owned by useCreateTripWizard (declared below after useTripsData).
  const [showTripGroupDropdown, setShowTripGroupDropdown] = useState(false);
  const [tripDropdownOpenId, setTripDropdownOpenId] = useState<string | null>(null);
  const [activeTripId, setActiveTripId] = useState<string | null>(null);
  // The trip list can fill activeTripId automatically before the traveler opens a trip.
  const [chosenOwnedTripId, setChosenOwnedTripId] = useState<string | null>(null);
  // A draft review link (/app/trips/{tripId}/drafts/{draftId}) opened directly or remembered across a
  // sign-in; it is opened on the trip overview once there is a session.
  const [pendingDraftLink, setPendingDraftLink] = useState<DraftReviewLink | null>(() =>
    Platform.OS === 'web' && typeof window !== 'undefined'
      ? initialDraftReviewLink(window.location.pathname, window.location.search)
      : null
  );
  const [openDraftLink, setOpenDraftLink] = useState<DraftReviewLink | null>(null);
  // An outside assistant's sign-in request (/oauth/consent?interaction=...), kept across a sign-in.
  const [pendingConsent, setPendingConsent] = useState<ConsentLink | null>(() =>
    Platform.OS === 'web' && typeof window !== 'undefined'
      ? initialConsentLink(window.location.pathname, window.location.search)
      : null
  );
  // A password reset link from an email, shown before anything else.
  const [resetToken, setResetToken] = useState<string | null>(_initialReturnLink.resetToken);
  // Gmail access the person just approved at Google; it is finished as whoever is signed in here.
  const [pendingGmailApproval, setPendingGmailApproval] = useState<GmailApproval | null>(_initialReturnLink.gmailApproval);
  // Assistant pages: an assistant's share request for the owner to review, and the owner's direct-apply settings.
  const [pendingAgentPage, setPendingAgentPage] = useState<AgentPageLink | null>(() =>
    Platform.OS === 'web' && typeof window !== 'undefined'
      ? initialAgentPageLink(window.location.pathname)
      : null
  );
  // Set when the traveler taps the evening trip reminder notification — tells TripBlogTab to open
  // the add-photos flow once it's mounted and ready. See tripReminderNotifications.ts.
  const [autoOpenAddPhotos, setAutoOpenAddPhotos] = useState(false);
  // The trip whose blog should open the Google Photos picker, from an assistant's /app/trips/{id}/photos link.
  const [googlePhotosTripId, setGooglePhotosTripId] = useState<string | null>(null);
  // One-shot requests from the phone Add menu, cleared by the tab once it opens the form.
  const [pendingExpenseAdd, setPendingExpenseAdd] = useState(false);
  const [pendingItineraryAdd, setPendingItineraryAdd] = useState<Exclude<AddOptionKey, 'expense' | 'blog' | 'import' | 'share'> | null>(null);
  const [autoOpenActivityCapture, setAutoOpenActivityCapture] = useState<{ date: string; tags: string[] } | null>(null);
  const [activityRecapTarget, setActivityRecapTarget] = useState<ActivityRecapTarget | null>(null);
  const [pendingActivityRecap, setPendingActivityRecap] = useState<{ tripId: string; activityId: string } | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [offlineItineraries, setOfflineItineraries] = useState<Record<string, OfflineItinerarySnapshot | null>>({});
  const [pendingOfflineUnlock, setPendingOfflineUnlock] = useState<PendingOfflineUnlock | null>(null);
  const [offlineUnlocking, setOfflineUnlocking] = useState(false);
  const [offlineUnlockMessage, setOfflineUnlockMessage] = useState<string | null>(null);
  const connection = useConnectionState();
  const offlineReadOnly = offlineMode || connection.status === 'offline';
  // userEmail / userId / userRole are owned by useAuthSession (declared above).
  const [blogPhotoFocus, setBlogPhotoFocus] = useState<(Omit<BlogPhotoFocus, 'assetId'> & { assetId: string | null }) | null>(null);
  const [blogPublicationRequest, setBlogPublicationRequest] = useState<{ tripId: string; preview: boolean } | null>(null);
  const [pendingNotificationId, setPendingNotificationId] = useState<string | null>(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
    const id = new URLSearchParams(window.location.search).get('notificationId');
    return id && /^[A-Za-z0-9_-]{8,100}$/.test(id) ? id : null;
  });
  const [chatNotificationRequest, setChatNotificationRequest] = useState<{ tripId: string; key: number } | null>(null);
  const [shareTripModalOpen, setShareTripModalOpen] = useState(false);
  const [draftHistoryOpen, setDraftHistoryOpen] = useState(false);
  const [draftHistoryRefreshSignal, setDraftHistoryRefreshSignal] = useState(0);
  const [overviewEditSignal, setOverviewEditSignal] = useState(0);
  const [goToDay1Signal, setGoToDay1Signal] = useState(0);
  const [lodgings, setLodgings] = useState<Lodging[]>([]);
  const [selectedLodging, setSelectedLodging] = useState<Lodging | null>(null);
  const [showLodgingDetails, setShowLodgingDetails] = useState(false);
  const [lodgingToDelete, setLodgingToDelete] = useState<Lodging | null>(null);
  const [tripToDelete, setTripToDelete] = useState<{ id: string; name: string; isLastTraveler: boolean } | null>(null);
  const [tripDeleteBusy, setTripDeleteBusy] = useState(false);
  const [tripDeleteError, setTripDeleteError] = useState<string | null>(null);

  const [tours, setTours] = useState<Tour[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [tripPayments, setTripPayments] = useState<Array<{
    id: string;
    tripId: string;
    payerId: string;
    receiverId: string;
    paymentDate: string;
    amountCents: number;
    currency?: string;
    notes?: string | null;
    createdAt?: string;
  }>>([]);
  const [carRentals, setCarRentals] = useState<CarRental[]>([]);
  const [carDraft, setCarDraft] = useState<CarRentalDraft>(createInitialCarRentalDraft());
  const {
    traits,
    newTraitName,
    selectedTraitNames,
    traitAge,
    traitGender,
    showGenderDropdown,
    setTraits,
    setNewTraitName,
    setSelectedTraitNames,
    setTraitAge,
    setTraitGender,
    setShowGenderDropdown,
    fetchTraits,
    fetchTraitProfile,
    clearTraitsState,
  } = useTraits({ backendUrl, userToken });
  const [activePage, setActivePage] = useState<Page>('home');
  // Consent-gated (Detailed Diagnostics) page-paint timing; see utils/readinessMarks.ts.
  useScreenReadyMark(activePage);
  // Optional product analytics: inert unless the server reports productAnalyticsAllowed.
  useEffect(() => {
    configureAnalytics({ backendUrl, token: userToken, enabled: privacy.status?.productAnalyticsAllowed === true });
  }, [userToken, privacy.status?.productAnalyticsAllowed]);
  const analyticsView = analyticsViewForPage(activePage, activeTripId);
  useTrackView(analyticsView.feature, analyticsView.tripId);
  const [pageHistory, setPageHistory] = useState<Page[]>([]);
  const [pageForwardHistory, setPageForwardHistory] = useState<Page[]>([]);
  const [flightAirportOptions, setFlightAirportOptions] = useState<string[]>([]);
  // traitAge / traitGender / showGenderDropdown are owned by useTraits (declared above).
  const {
    authMode,
    authForm,
    setAuthMode,
    setAuthForm,
  } = useAuthForm();
  const [showAuthForm, setShowAuthForm] = useState(false);
  const [appleOAuthEnabled, setAppleOAuthEnabled] = useState(false);
  const [featureGridEditing, setFeatureGridEditing] = useState(false);
  const [featureGridEditingClipboard, setFeatureGridEditingClipboard] = useState(false);
  const [featureStandardizedItemDialogs, setFeatureStandardizedItemDialogs] = useState(false);
  // UX-remediation kill switches (implementation-plan-ux-remediation.md). Default to `false`
  // here — same as every other flag above — until GET /api/auth/features resolves; the DB
  // seed in feature-flags.yaml defaults each to enabled:true, so this is a brief flash of the
  // legacy fallback on first load, not the steady-state behavior.
  const [featureTapToEditTables, setFeatureTapToEditTables] = useState(false);
  const [featureCoverPhotoFallbackV2, setFeatureCoverPhotoFallbackV2] = useState(false);
  const [featureQuickStartTripWizard, setFeatureQuickStartTripWizard] = useState(false);
  // Itinerary reactions / checklist-item ("kind") flags. Unlike the others above, these don't
  // gate an isolated UI panel — the reaction thumbs-up/down and checklist checkbox toggle are
  // both live, frequently-clicked controls whose write endpoints 403 when the flag is off. Before
  // these were wired in, disabling either flag meant every tap silently turned into a
  // "Permission Denied" popup (see permissionDeniedInterceptor.ts) instead of the control just
  // not doing anything. Default to `true` (not `false` like the others) so a slow first fetch
  // doesn't make reactions/checklist toggling look broken for the common case where the flag is
  // actually on — matches each flag's own fail-open default at the real API gate.
  const [featureHomeFeed, setFeatureHomeFeed] = useState(false);
  const [featureItineraryReactions, setFeatureItineraryReactions] = useState(true);
  const [featureItineraryItemKinds, setFeatureItineraryItemKinds] = useState(true);
  const [featureItineraryDocumentImport, setFeatureItineraryDocumentImport] = useState(false);
  const [featureExpenseImportPlaid, setFeatureExpenseImportPlaid] = useState(false);
  const [featureActivityLodgingCsvImport, setFeatureActivityLodgingCsvImport] = useState(false);
  const [featureActivityLodgingCsvExport, setFeatureActivityLodgingCsvExport] = useState(false);
  const [featureGroundTransferCsvImport, setFeatureGroundTransferCsvImport] = useState(false);
  const [featureGroundTransferCsvExport, setFeatureGroundTransferCsvExport] = useState(false);
  const [featureCarRentalCsvImport, setFeatureCarRentalCsvImport] = useState(false);
  const [featureCarRentalCsvExport, setFeatureCarRentalCsvExport] = useState(false);
  const [featureDayPlanCsvImport, setFeatureDayPlanCsvImport] = useState(false);
  const [featureDayPlanCsvExport, setFeatureDayPlanCsvExport] = useState(false);
  const [featureAiItineraryGeneration, setFeatureAiItineraryGeneration] = useState(false);
  const [featureActivityRecap, setFeatureActivityRecap] = useState(false);
  const [featureItineraryDrafts, setFeatureItineraryDrafts] = useState(false);
  // Master Premium switch. Defaults on so a slow first fetch does not hide Premium UI; the server enforces regardless.
  const [featurePremium, setFeaturePremium] = useState(true);
  const refreshFeaturesRef = useRef<(() => void) | null>(null);
  const featuresFetchedAtRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    const refreshFeatures = () => { featuresFetchedAtRef.current = Date.now(); return fetch(`${backendUrl}/api/auth/features`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setAppleOAuthEnabled(Boolean(data.appleOAuthEnabled));
          setFeatureGridEditing(Boolean(data.featureGridEditing));
          setFeatureGridEditingClipboard(Boolean(data.featureGridEditingClipboard));
          setFeatureStandardizedItemDialogs(Boolean(data.featureStandardizedItemDialogs));
          setFeatureTapToEditTables(Boolean(data.featureTapToEditTables));
          setFeatureCoverPhotoFallbackV2(Boolean(data.featureCoverPhotoFallbackV2));
          setFeatureQuickStartTripWizard(Boolean(data.featureQuickStartTripWizard));
          setFeatureHomeFeed(Boolean(data.featureHomeFeed));
          setFeatureItineraryReactions(Boolean(data.featureItineraryReactions));
          setFeatureItineraryItemKinds(Boolean(data.featureItineraryItemKinds));
          setFeatureItineraryDocumentImport(Boolean(data.featureItineraryDocumentImport));
          setFeatureExpenseImportPlaid(Boolean(data.featureExpenseImportPlaid));
          setFeatureActivityLodgingCsvImport(Boolean(data.featureActivityLodgingCsvImport));
          setFeatureActivityLodgingCsvExport(Boolean(data.featureActivityLodgingCsvExport));
          setFeatureGroundTransferCsvImport(Boolean(data.featureGroundTransferCsvImport));
          setFeatureGroundTransferCsvExport(Boolean(data.featureGroundTransferCsvExport));
          setFeatureCarRentalCsvImport(Boolean(data.featureCarRentalCsvImport));
          setFeatureCarRentalCsvExport(Boolean(data.featureCarRentalCsvExport));
          setFeatureDayPlanCsvImport(Boolean(data.featureDayPlanCsvImport));
          setFeatureDayPlanCsvExport(Boolean(data.featureDayPlanCsvExport));
          setFeatureActivityRecap(Boolean(data.featureActivityRecap));
          setFeatureItineraryDrafts(Boolean(data.featureItineraryDrafts));
          setFeatureAiItineraryGeneration(Boolean(data.featureAiItineraryGeneration));
          setFeaturePremium(data.featurePremium !== false);
        }
      })
      .catch(() => undefined); };
    const visible = () => AppState.currentState === 'active' &&
      !(typeof document !== 'undefined' && document.visibilityState === 'hidden');
    void refreshFeatures();
    refreshFeaturesRef.current = () => { void refreshFeatures(); };
    // Admin flag toggles reach the server cache within 60s, so polling faster only adds load;
    // skip polls while the app is backgrounded or the tab is hidden, and catch up on return.
    const timer = setInterval(() => { if (visible()) void refreshFeatures(); }, 60_000);
    const appState = AppState.addEventListener('change', (next: string) => {
      if (next === 'active' && Date.now() - featuresFetchedAtRef.current > 15_000) void refreshFeatures();
    });
    const onVisible = () => {
      if (visible() && Date.now() - featuresFetchedAtRef.current > 15_000) void refreshFeatures();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      appState?.remove?.();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      refreshFeaturesRef.current = null;
      cancelled = true;
    };
  }, [backendUrl]);
  // Moving between pages still picks up a recent admin toggle, but at most once every 15s.
  useEffect(() => {
    if (Date.now() - featuresFetchedAtRef.current > 15_000) refreshFeaturesRef.current?.();
  }, [activePage]);
  const {
    accountProfile,
    mapApp,
    appearancePreference,
    setAccountProfile,
    setMapApp,
    setAppearancePreference,
    updateMapPreference,
    updateAppearancePreference,
    clearAccountProfile,
  } = useAccountProfile();
  // Premium parsing (paste, document import, upload, forwarding, Gmail): the server says which of these this account can
  // use. Nothing shows until the profile has answered, and nothing shows at all while the master Premium flag is off.
  const premiumOn = featurePremium && accountProfile.premiumEnabled !== false;
  const parsingAccess = premiumOn ? accountProfile.parsingAccess : undefined;
  const canImportTravel = Boolean(parsingAccess?.fileUpload || parsingAccess?.emailForwarding || parsingAccess?.gmailImport);
  // Set while App renders, before any screen formats a time.
  setTimeFormatPreference(isTimeFormat(accountProfile.timeFormat) ? accountProfile.timeFormat : null);
  const costTrackingAllowed = accountProfile.entitlements?.costTracking === true;
  const receiptScanningAllowed = accountProfile.entitlements?.receiptScanning === true;
  const aiItineraryGenerationAllowed = featureAiItineraryGeneration && accountProfile.entitlements?.aiItineraryGeneration === true;
  const aiAssistantGuideAllowed = accountProfile.entitlements?.aiAssistantGuide === true;
  const aiAssistantActionsAllowed = accountProfile.entitlements?.aiAssistantActions === true;
  const logoutRef = useRef<() => void>(() => undefined);
  const handleUnauthorized = useCallback(() => logoutRef.current(), []);

  const {
    invites,
    invitesLoaded,
    pendingTripShareInvites,
    fetchInvites,
    fetchPendingTripShareInvites,
    acceptInvite: acceptInviteRequest,
    rejectInvite: rejectInviteRequest,
    acceptPendingTripShareInvite: acceptPendingTripShareInviteRequest,
    rejectPendingTripShareInvite: rejectPendingTripShareInviteRequest,
    clearInvites,
    setInvitesLoaded,
    setPendingTripShareInvites,
  } = useGroupInvites({ backendUrl, userToken });
  // First sign-in shows one dialog at a time: date of birth, then pending invites, then the Premium offer. The offer waits
  // for the account's tier to be known and is never made to an account that already pays or administers.
  const trialUpsellAllowed =
    nextFirstSignInDialog({
      ageVerificationRequired,
      invitesLoaded,
      hasPendingInvites: pendingInviteModalOpen,
      profileSettled: accountProfileSettled,
      tierKey: accountProfile.tierKey,
      userRole,
      premiumEnabled: featurePremium && accountProfile.premiumEnabled !== false,
    }) === 'premium';

  const {
    followedTrips,
    followInviteCode,
    followLoading,
    followError,
    followCodes,
    followCodeLoading,
    followCodeError,
    followCodePayloads,
    pendingFollowCode,
    setFollowedTrips,
    setFollowInviteCode,
    setFollowLoading,
    setFollowError,
    setFollowCodes,
    setFollowCodeLoading,
    setFollowCodeError,
    setFollowCodePayloads,
    setPendingFollowCode,
    fetchFollowedTrips,
    handleFollowTripByCode,
    clearFollowedTripsData,
  } = useFollowedTrips({ backendUrl, userToken, onUnauthorized: handleUnauthorized });

  const followedTripById = useMemo(
    () => new Map(followedTrips.map((trip) => [trip.tripId, trip] as const)),
    [followedTrips]
  );
  // True when the active trip is one the user only follows (read-only access), not a
  // group trip they're a member of. Derived from followedTripById (not just
  // selectedFollowedTripId) so it stays correct even if activeTripId is restored
  // directly from a saved session without going through the "Following" tab flow.
  const isFollowingMode = Boolean(
    selectedFollowedTripId || (activeTripId && followedTripById.has(activeTripId))
  );
  const selectedFollowedTrip = useMemo(
    () => (selectedFollowedTripId ? followedTripById.get(selectedFollowedTripId) ?? null : null),
    [followedTripById, selectedFollowedTripId]
  );

  const { selectedFollowedTripDetails, setSelectedFollowedTripDetails } = useSelectedFollowedTripDetails({
    backendUrl,
    selectedFollowedTrip,
    selectedFollowedTripId,
    userToken,
  });

  const {
    addMemberToGroup: addGroupMemberRequest,
    cancelInvite: cancelGroupInviteRequest,
    clearTripsData,
    createTrip: createTripRequest,
    fetchGroups,
    fetchGroupMembersForActiveTrip,
    fetchTrips,
    groupMembers,
    groups,
    removeMemberFromGroup: removeGroupMemberRequest,
    setGroupMembers,
    setGroups,
    setTrips,
    trips,
  } = useTripsData({
    activeTripId,
    backendUrl,
    groupSort,
    isFollowingMode,
    offlineMode: offlineReadOnly,
    onUnauthorized: handleUnauthorized,
    requirePasswordSetup,
    selectedFollowedTripDetails,
    setActiveTripId,
    userEmail,
    userToken,
  });

  const {
    newTripName,
    newTripGroupId,
    setNewTripName,
    setNewTripGroupId,
    submit: submitCreateTripWizard,
  } = useCreateTripWizard({ groups, createTrip: createTripRequest, userToken });

  const theme = useMemo(() => getAppTheme(appearancePreference, systemColorScheme), [appearancePreference, systemColorScheme]);
  const styles = useMemo(() => buildStyles(theme), [theme]);
  const {
    familyRelationships,
    fellowTravelers,
    setFamilyRelationships,
    setFellowTravelers,
    loadFamilyRelationships,
    loadFellowTravelers,
    clearAccountSidecars,
  } = useAccountSidecars({ backendUrl, userToken });
  const [coveredBy, setCoveredBy] = useState<Record<string, string>>({});
  const [showRelationshipDropdown, setShowRelationshipDropdown] = useState(false);
  const [asyncItineraryByTrip, setAsyncItineraryByTrip] = useState<Record<string, AsyncItineraryTracker>>({});

  // Restore any in-flight/just-finished AI itinerary jobs on login/refresh so the
  // "generating..." banner (and polling) survives a page reload instead of vanishing.
  useEffect(() => {
    if (!userEmail) return;
    let cancelled = false;
    void loadAsyncItineraryByTripAsync(userEmail).then((stored) => {
      if (cancelled) return;
      const entries = Object.entries(stored).filter(
        (entry): entry is [string, AsyncItineraryTracker] =>
          Boolean(entry[1]) && typeof entry[1] === 'object' && typeof (entry[1] as any).jobId === 'string' && typeof (entry[1] as any).status === 'string'
      );
      if (!entries.length) return;
      setAsyncItineraryByTrip((prev) => ({ ...Object.fromEntries(entries), ...prev }));
    });
    return () => {
      cancelled = true;
    };
  }, [userEmail]);

  useEffect(() => {
    if (!userEmail) return;
    void saveAsyncItineraryByTripAsync(asyncItineraryByTrip, userEmail);
  }, [asyncItineraryByTrip, userEmail]);

  const headers = useMemo<Record<string, string>>(
    () => (userToken ? { Authorization: `Bearer ${userToken}` } : ({} as Record<string, string>)),
    [userToken]
  );
  const jsonHeaders = useMemo<Record<string, string>>(
    () => ({ 'Content-Type': 'application/json', ...(userToken ? { Authorization: `Bearer ${userToken}` } : {}) }),
    [userToken]
  );

  // Expenses added without a connection are saved on this device (account-scoped) and sent when the
  // device is online with a valid session, even if the user has left the Expenses tab.
  const pendingExpenses = usePendingExpenseSync({
    userId,
    backendUrl,
    headers,
    canSync: Boolean(userToken) && !offlineMode && connection.status !== 'offline',
    onSynced: (expense, tripId) => {
      if (tripId !== activeTripId) return;
      setExpenses((prev) => [expense as unknown as Expense, ...prev.filter((e) => e.id !== (expense as { id?: string }).id)]);
    },
  });

  const activeTrip = useMemo(() => trips.find((t) => t.id === activeTripId) ?? null, [trips, activeTripId]);
  const groupById = useMemo(() => new Map(groups.map((group) => [group.id, group] as const)), [groups]);
  const activeGroup = useMemo(
    () => (activeTrip?.groupId ? groupById.get(activeTrip.groupId) ?? null : null),
    [activeTrip?.groupId, groupById]
  );
  const { userMembers, memberIds, currentUserMemberId, defaultPayerId } = useTripMembers(
    groupMembers,
    userEmail,
    activeTrip?.createdBy ?? activeGroup?.ownerId,
  );

  const flightsTotal = useMemo(
    () => flights.reduce((sum, f) => sum + (amountInTripCurrency({ ...f, amount: f.cost }, activeTrip?.currency ?? 'USD') ?? 0), 0),
    [flights, activeTrip?.currency]
  );

  const lodgingTotal = useMemo(
    () => lodgings.reduce((sum, l) => sum + (amountInTripCurrency({ ...l, amount: l.totalCost }, activeTrip?.currency ?? 'USD') ?? 0), 0),
    [lodgings, activeTrip?.currency]
  );

  const toursTotal = useMemo(() => tours.reduce((sum, t) => sum + (amountInTripCurrency({ ...t, amount: t.cost }, activeTrip?.currency ?? 'USD') ?? 0), 0), [tours, activeTrip?.currency]);
  const tourPayerTotals = useMemo(
    () => computePayerTotals(tours, (t) => amountInTripCurrency({ ...t, amount: t.cost }, activeTrip?.currency ?? 'USD') ?? 0, (t) => t.paidBy, memberIds, { fallbackOnEmpty: true }),
    [tours, memberIds, activeTrip?.currency]
  );

  const expenseCategories = useMemo(
    () => ['Breakfast', 'Lunch', 'Dinner', 'Other Food', 'Rides', 'Souvenirs', 'Other'],
    []
  );
  const expenseItems = useMemo(
    () => expenses.filter((e) => expenseCategories.includes(e.category)),
    [expenses, expenseCategories]
  );
  const getExpenseAmount = useCallback(
    (expense: Expense) => amountInTripCurrency(expense, activeTrip?.currency ?? 'USD') ?? 0,
    [activeTrip?.currency]
  );
  const expenseTotalsByCategory = useMemo(() => {
    const totals: Record<string, number> = {};
    expenseCategories.forEach((cat) => {
      totals[cat] = 0;
    });
    expenseItems.forEach((expense) => {
      totals[expense.category] = (totals[expense.category] ?? 0) + getExpenseAmount(expense);
    });
    return totals;
  }, [expenseItems, expenseCategories, getExpenseAmount]);
  const expensesTotal = useMemo(
    () => expenseCategories.reduce((sum, cat) => sum + (expenseTotalsByCategory[cat] ?? 0), 0),
    [expenseCategories, expenseTotalsByCategory]
  );
  const carRentalsTotal = useMemo(
    () => carRentals.reduce((sum, rental) => sum + (amountInTripCurrency({ ...rental, amount: rental.cost }, activeTrip?.currency ?? 'USD') ?? 0), 0),
    [carRentals, activeTrip?.currency]
  );

  // updateMapPreference + updateAppearancePreference are now provided by useAccountProfile.

  const offlineSave = useSaveTripOffline({ trip: isFollowingMode ? null : activeTrip, trips, groups, owner: offlineOwner, token: userToken, costTrackingAllowed, disabled: offlineReadOnly });
  // followedTripById + selectedFollowedTrip were moved above useTripsData so
  // that useSelectedFollowedTripDetails can run before useTripsData consumes
  // selectedFollowedTripDetails.
  const followedTripFallback = useMemo<Trip | null>(
    () =>
      selectedFollowedTrip
        ? {
            id: selectedFollowedTrip.tripId,
            groupId: '',
            groupName: '',
            name: selectedFollowedTrip.tripName,
            destination: selectedFollowedTrip.destination ?? selectedFollowedTrip.tripName,
            startDate: null,
            endDate: null,
            durationDays: null,
            createdAt: '',
          }
        : null,
    [selectedFollowedTrip]
  );
  const activeTripForHome = selectedFollowedTripDetails ?? followedTripFallback;

  const hydrateOfflineTripCache = useCallback((cache: OfflineTripCache, requestedTripId: string | null) => {
    setTrips(cache.trips as Trip[]);
    setGroups(cache.groups as any[]);
    const snapshot =
      (requestedTripId ? cache.snapshots[requestedTripId] : null) ??
      Object.values(cache.snapshots).sort((a, b) => b.savedAt - a.savedAt)[0] ??
      null;
    if (!snapshot) return;
    setActiveTripId(snapshot.tripId);
    setGroupMembers(snapshot.groupMembers as GroupMemberOption[]);
    setFlights(snapshot.flights as Flight[]);
    setLodgings(snapshot.lodgings as Lodging[]);
    setTours(snapshot.tours as Tour[]);
    setCarRentals(snapshot.carRentals as CarRental[]);
    setExpenses(snapshot.expenses as Expense[]);
    setTripPayments(snapshot.payments as any[]);
    setCoveredBy(snapshot.coveredBy);
    setOfflineItineraries((current) => ({ ...current, [snapshot.tripId]: snapshot.itinerary ?? null }));
  }, [setGroupMembers, setGroups, setTrips]);

  const unlockCachedTrips = useCallback(async () => {
    if (!pendingOfflineUnlock || offlineUnlocking) return;
    setOfflineUnlocking(true);
    setOfflineUnlockMessage(null);
    const epoch = offlineUnlockEpochRef.current;
    const result = await requestOfflineUnlock();
    if (epoch !== offlineUnlockEpochRef.current) return;
    setOfflineUnlocking(false);
    if (!result.ok) {
      setOfflineUnlockMessage(result.message);
      return;
    }
    const { session, cache } = pendingOfflineUnlock;
    const decoded = decodeTokenClaims(session.token);
    const restoredRole: 'user' | 'admin' =
      session.role === 'admin' || decoded?.role === 'admin' ? 'admin' : 'user';
    setOfflineMode(true);
    hydrateOfflineTripCache(cache, session.tripId ?? null);
    applySession({
      token: session.token,
      name: session.name,
      email: session.email ?? null,
      userId: (decoded as any)?.userId ?? null,
      role: restoredRole,
    });
    setActivePage('overview');
    setPageHistory([]);
    setPageForwardHistory([]);
    setPendingOfflineUnlock(null);
  }, [applySession, hydrateOfflineTripCache, offlineUnlocking, pendingOfflineUnlock]);

  useEffect(() => {
    if (Platform.OS === 'web' || !userToken || !offlineOwner || offlineReadOnly || !accountProfile.entitlements) return;
    const now = Date.now();
    const currentTripIds = trips
      .filter((trip) => trip.id === activeTripId || isTripActiveToday(trip))
      .map((trip) => trip.id);
    if (!currentTripIds.length) return;
    let cancelled = false;

    // The Wi-Fi-only setting pauses automatic refreshes without an error; the saved copy stays as is.
    void Promise.all([readWifiOnlyPreference(), getConnectionCost()]).then(([wifiOnly, cost]) => {
      if (cancelled || !allowAutomaticDownload(wifiOnly, cost)) return;
      return Promise.all(currentTripIds.map(async (tripId) => {
      // Avoid re-downloading the same current-trip snapshot more than once in
      // a five-minute refresh window when another piece of active data changes.
      const cacheKey = `${offlineOwner.userId}:${offlineOwner.environment}:${tripId}:${costTrackingAllowed}`;
      if ((offlineSnapshotPrefetchRef.current[cacheKey] ?? 0) > now - 5 * 60 * 1000) return;
      try {
        const trip = trips.find(candidate => candidate.id === tripId);
        if (!trip) return;
        let download = offlineDownloadsRef.current[cacheKey];
        if (!download) {
          download = loadOfflineTripCache(offlineOwner).then(cache => downloadOfflineTripSnapshot({ trip, backendUrl, token: userToken, costTrackingAllowed, useBundle: true, previous: cache?.snapshots[tripId] }));
          offlineDownloadsRef.current[cacheKey] = download;
          void download.finally(() => {
            if (offlineDownloadsRef.current[cacheKey] === download) delete offlineDownloadsRef.current[cacheKey];
          }).catch(() => undefined);
        }
        const snapshot = await download;
        if (cancelled) return;
        await saveOfflineTripSnapshot(offlineOwner, snapshot, { trips, groups });
        if (!cancelled) { offlineSnapshotPrefetchRef.current[cacheKey] = Date.now(); setOfflineSaveError(null); }
      } catch {
        delete offlineSnapshotPrefetchRef.current[cacheKey];
        if (!cancelled) setOfflineSaveError("Couldn't update the saved copy. Your previous saved copy is still available. Try again when connected.");
      }
      }));
    });

    return () => {
      cancelled = true;
    };
  }, [
    activeTripId,
    accountProfile.entitlements,
    backendUrl,
    costTrackingAllowed,
    groups,
    headers,
    offlineReadOnly,
    offlineOwner,
    trips,
    userEmail,
    userToken,
  ]);

  useEffect(() => {
    // Opening a trip online also counts as use, so eviction keeps what is actually read.
    if (offlineReadOnly || !offlineOwner || !activeTripId) return;
    void touchOfflineTripSnapshot(offlineOwner, activeTripId).catch(() => undefined);
  }, [activeTripId, offlineOwner, offlineReadOnly]);

  useEffect(() => {
    if (!offlineReadOnly || !userEmail || !activeTripId) return;
    let cancelled = false;
    void loadOfflineTripCache(offlineOwner).then((cache) => {
      if (!cancelled && cache && isOfflineAccessValid(cache)) {
        hydrateOfflineTripCache(cache, activeTripId);
        void touchOfflineTripSnapshot(offlineOwner, activeTripId).catch(() => undefined);
      }
    }).catch(() => { if (!cancelled) setOfflineSaveError("Couldn't read the saved copy. Connect to the internet and download again."); });
    return () => {
      cancelled = true;
    };
  }, [activeTripId, hydrateOfflineTripCache, offlineReadOnly, offlineOwner, userEmail]);

  useEffect(() => {
    if (offlineMode && connection.status === 'online') {
      setOfflineMode(false);
    }
  }, [connection.status, offlineMode]);

  const isTripWizardOpen = activePage === 'create-trip';
  const cacheItineraryForOfflineUse = useCallback((tripId: string, itinerary: OfflineItinerarySnapshot) => {
    setOfflineItineraries((current) => {
      if (JSON.stringify(current[tripId] ?? null) === JSON.stringify(itinerary)) return current;
      return { ...current, [tripId]: itinerary };
    });
  }, []);
  const requestPageChange = useCallback((page: Page, opts?: { skipHistory?: boolean }) => {
    if (!shouldAllowPageChange(activePage, page, { isFollowedTrip: isFollowingMode })) return;
    if (page === activePage) return;
    setPageForwardHistory([]);
    if (!opts?.skipHistory) {
      setPageHistory((prev) => {
        const next = [...prev, activePage];
        return next.slice(-25);
      });
    }
    setActivePage(page);
  }, [activePage, isFollowingMode]);

  // One-shot: when an AI itinerary job finishes, notify the user, jump them to that
  // trip's Overview on Day 1, and clear the tracker so this doesn't refire. Clearing
  // the tracker (rather than just flipping a "seen" flag) is what makes this safe to
  // run on every render — once handled, the entry is gone from asyncItineraryByTrip.
  useEffect(() => {
    const completedEntry = Object.entries(asyncItineraryByTrip).find(([, tracker]) => tracker.status === 'completed');
    if (!completedEntry) return;
    const [tripId] = completedEntry;
    const tripName = trips.find((t) => t.id === tripId)?.name ?? 'Your trip';
    Alert.alert('Itinerary Ready', `Your AI-generated itinerary for ${tripName} is ready!`);
    setActiveTripId(tripId);
    requestPageChange('overview');
    setGoToDay1Signal((prev) => prev + 1);
    setAsyncItineraryByTrip((prev) => {
      if (!prev[tripId]) return prev;
      const next = { ...prev };
      delete next[tripId];
      return next;
    });
  }, [asyncItineraryByTrip, trips, requestPageChange]);

  const handleSelectOwnedTrip = useCallback((tripId: string) => {
    setSelectedFollowedTripId(null);
    setChosenOwnedTripId(tripId);
    setActiveTripId(tripId);
  }, []);

  const handleSelectFollowedTrip = useCallback((tripId: string, page: Page = 'home') => {
    setActiveTripId(tripId);
    setSelectedFollowedTripId(tripId);
    requestPageChange(page);
  }, [requestPageChange]);

  const openAdminSection = useCallback((section: AdminSectionRoute = initialAdminSection) => {
    if (userRole !== 'admin') return;
    onOpenAdminSection?.(section);
  }, [initialAdminSection, onOpenAdminSection, userRole]);

  useEffect(() => {
    if (!navigationRef.isReady()) return;
    const routeName = navigationRef.getCurrentRoute()?.name;
    if (userRole !== 'admin' && routeName && routeName !== 'Main') {
      navigationRef.navigate('Main');
    }
  }, [userRole]);

  const openMaps = useCallback((address: string) => {
    const url = buildMapUrl(address, mapApp);
    if (!url) return;
    track('map_link_opened', { provider: mapApp, feature: analyticsView.feature ?? 'overview' }, { tripId: analyticsView.tripId });
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      // Linking.openURL rejects on native if no installed app handles the scheme;
      // surface the error to the user instead of crashing with an unhandled rejection.
      Linking.openURL(url).catch((err) => Alert.alert('Could not open map', err?.message ?? String(err)));
    }
  }, [mapApp, analyticsView.feature, analyticsView.tripId]);

  const openFlightInFlightsTab = useCallback((flightId: string) => {
    const transfer = flights.find(item => item.id === flightId);
    setActivePage(transfer && !isFlightTransfer(transfer) ? 'ground-transfers' : 'flights');
    setExternalFlightEditId(flightId);
  }, [flights]);

  const openItineraryExpenseEditor = useCallback((sourceType: string, sourceId: string) => {
    if (isFollowingMode || offlineReadOnly) return;
    switch (sourceType) {
      case 'flight':
        setExternalFlightEditId(sourceId);
        break;
      case 'activity':
        setExternalActivityEditId(sourceId);
        break;
      case 'lodging':
        setExternalLodgingEditId(sourceId);
        break;
      case 'car_rental':
        setExternalCarRentalEditId(sourceId);
        break;
      default:
        break;
    }
  }, [isFollowingMode, offlineReadOnly]);

  const saveCarRentalDraft = useCallback(async (rentalId?: string | null, draftOverride?: CarRentalDraft) => {
    if (isFollowingMode) return false;
    if (!activeTripId) {
      Alert.alert('Select an active trip before adding a car rental.');
      return false;
    }
    const result = buildCarRentalFromDraft(draftOverride ?? carDraft, defaultPayerId, memberIds);
    if (result.error || !result.rental) {
      Alert.alert(result.error || 'Unable to add car rental.');
      return false;
    }
    const payload = {
      ...result.rental,
      cost: Number(result.rental.cost) || 0,
    };
    const saveTask = startItemSaveTask('car_rentals', Boolean(rentalId), activeTripId);
    const res = await saveTask.request(rentalId ? `${backendUrl}/api/car-rentals/${rentalId}` : `${backendUrl}/api/car-rentals`, {
      method: rentalId ? 'PATCH' : 'POST',
      headers: jsonHeaders,
      body: JSON.stringify(rentalId ? payload : { ...payload, tripId: activeTripId }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      Alert.alert(data.error || `Unable to ${rentalId ? 'update' : 'add'} car rental.`);
      return false;
    }
    if (activeTripId && userToken && costTrackingAllowed) {
      const expRes = await fetch(`${backendUrl}/api/expenses?tripId=${activeTripId}`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      if (expRes.ok) {
        const expData = await expRes.json().catch(() => []);
        setExpenses(Array.isArray(expData) ? expData : []);
      }
    }
    if (activeTripId && userToken) {
      const cars = await fetchCarRentalsForTrip({ backendUrl, activeTripId, token: userToken });
      setCarRentals(cars);
    }
    setCarDraft(createInitialCarRentalDraft());
    return true;
  }, [activeTripId, carDraft, defaultPayerId, memberIds, backendUrl, jsonHeaders, userToken, isFollowingMode, costTrackingAllowed]);

  const addCarRental = useCallback(async () => {
    return saveCarRentalDraft(null);
  }, [saveCarRentalDraft]);

  const updateCarRental = useCallback(async (id: string, draft?: CarRentalDraft) => {
    return saveCarRentalDraft(id, draft);
  }, [saveCarRentalDraft]);

  const addCarRentalFromOverview = useCallback(async (rental: CarRental) => {
    if (isFollowingMode) return;
    if (!activeTripId) {
      Alert.alert('Select an active trip before adding a car rental.');
      return;
    }
    const res = await startItemSaveTask('car_rentals', false, activeTripId).request(`${backendUrl}/api/car-rentals`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        ...rental,
        tripId: activeTripId,
        status: normalizeItineraryStatus((rental as any).status, DEFAULT_NEW_ITINERARY_STATUS),
        cost: Number(rental.cost) || 0,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      Alert.alert(data.error || 'Unable to add car rental.');
      return;
    }
    if (activeTripId && userToken && costTrackingAllowed) {
      const expRes = await fetch(`${backendUrl}/api/expenses?tripId=${activeTripId}`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      if (expRes.ok) {
        const expData = await expRes.json().catch(() => []);
        setExpenses(Array.isArray(expData) ? expData : []);
      }
    }
    if (activeTripId && userToken) {
      const cars = await fetchCarRentalsForTrip({ backendUrl, activeTripId, token: userToken });
      setCarRentals(cars);
    }
  }, [activeTripId, backendUrl, jsonHeaders, userToken, isFollowingMode, costTrackingAllowed]);

  const removeCarRental = useCallback(async (id: string) => {
    if (isFollowingMode) return;
    const res = await fetch(`${backendUrl}/api/car-rentals/${id}`, { method: 'DELETE', headers: jsonHeaders });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      Alert.alert(data.error || 'Unable to delete car rental.');
      return;
    }
    if (activeTripId && userToken && costTrackingAllowed) {
      const expRes = await fetch(`${backendUrl}/api/expenses?tripId=${activeTripId}`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      if (expRes.ok) {
        const expData = await expRes.json().catch(() => []);
        setExpenses(Array.isArray(expData) ? expData : []);
      }
    }
    if (activeTripId && userToken) {
      const cars = await fetchCarRentalsForTrip({ backendUrl, activeTripId, token: userToken });
      setCarRentals(cars);
    }
  }, [backendUrl, jsonHeaders, activeTripId, userToken, isFollowingMode, costTrackingAllowed]);

  const rateOnCarRental = useCallback(async (id: string, stars: number) => {
    if (isFollowingMode) return;
    const res = await fetch(`${backendUrl}/api/car-rentals/${id}/rating`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ stars }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      Alert.alert(data.error || 'Unable to submit rating');
      return;
    }
    if (activeTripId && userToken) {
      const cars = await fetchCarRentalsForTrip({ backendUrl, activeTripId, token: userToken });
      setCarRentals(cars);
    }
  }, [backendUrl, jsonHeaders, activeTripId, userToken, isFollowingMode]);

  // Resolve a member id to a human-friendly name for payer chips.
  const memberNameById = useMemo(
    () => new Map(groupMembers.map((member) => [member.id, formatMemberName(member)] as const)),
    [groupMembers]
  );
  const payerName = useCallback((id: string): string => {
    return memberNameById.get(id) ?? 'Unknown';
  }, [memberNameById]);

  // Covered-by is naturally idempotent (PUT replaces the entire map), so it's
  // a safe candidate for retry-on-failure. Wrapped in useRetryableMutation so
  // transient network failures can be retried via the red banner instead of
  // an Alert.alert() that forces the user to re-open the ledger.
  const coveredByMutation = useRetryableMutation<
    { tripId: string; rules: Record<string, string> },
    void
  >(async ({ tripId, rules }) => {
    await requestJson<unknown>(`${backendUrl}/api/trips/${tripId}/covered-by`, {
      method: 'PUT',
      headers: jsonHeaders,
      body: rules,
    });
  });

  const saveCoveredBy = useCallback(async () => {
    if (!activeTrip?.id) {
      Alert.alert('An active trip is required.');
      return;
    }

    const validation = validateCoveringRules(coveredBy);
    if (!validation.ok) {
      Alert.alert(validation.error);
      return;
    }

    const result = await coveredByMutation.run({ tripId: activeTrip.id, rules: coveredBy });
    if (result !== null) {
      Alert.alert('Covering rules saved.');
    }
    // Failure surfaces through <RetryableErrorBanner> rendered in the ledger
    // branch below — no Alert.alert() so the user can retry in place.
  }, [activeTrip?.id, coveredBy, coveredByMutation]);

  const coveredTravelerIds = useMemo(() => new Set(Object.keys(coveredBy)), [coveredBy]);

  const reportableMembers = useMemo(
    () => groupMembers.filter(m => !coveredTravelerIds.has(m.id)),
    [groupMembers, coveredTravelerIds]
  );

  const reportableMemberIds = useMemo(
    () => reportableMembers.map(m => m.id),
    [reportableMembers]
  );

  const allMemberIds = useMemo(() => groupMembers.map(m => m.id), [groupMembers]);

  const itineraryExpenseDescriptions = useMemo(
    () => buildItineraryExpenseDescriptions({ flights, lodgings, tours, carRentals }),
    [flights, lodgings, tours, carRentals]
  );

  const allExpenses = useMemo(
    () => buildAllExpenses(flights, lodgings, tours, carRentals, expenses, activeTrip?.currency ?? 'USD', allMemberIds, defaultPayerId),
    [flights, lodgings, tours, carRentals, expenses, allMemberIds, activeTrip?.currency, defaultPayerId]
  );

  const { ledgerPaidTotals, ledgerUsedTotals, finalBalances } = useMemo(
    () => calculateAllTotals(allExpenses, allMemberIds, reportableMemberIds, coveredBy),
    [allExpenses, allMemberIds, reportableMemberIds, coveredBy]
  );

  const overallCost = useMemo(() => allExpenses.reduce((sum, e) => sum + e.amount, 0), [allExpenses]);
  const costReportRows = useMemo(() => {
    const categories = [...new Set(allExpenses.filter(e => e.amount !== 0).map(e => e.category))].sort();
    return categories.map(category => {
      const categoryExpenses = allExpenses.filter(e => e.category === category);
      const total = categoryExpenses.reduce((sum, e) => sum + e.amount, 0);
      const rawPaid = computePayerTotals(categoryExpenses, e => e.amount, e => e.payerIds, allMemberIds, { fallbackOnEmpty: true });
      const shares = rollUpTotals(rawPaid, coveredBy);
      return { label: category, total, shares };
    });
  }, [allExpenses, allMemberIds, coveredBy]);

  const convertCostReportToCsv = (
    reportRows: Array<{ label: string; total: number; shares: Record<string, number> }>,
    members: GroupMemberOption[],
    paidTotals: Record<string, number>,
    finalCost: number,
    getMemberName: (member: GroupMemberOption) => string
  ): string => {
    const header = ['Category', ...members.map(getMemberName), 'Total'].map(escapeCsvCell);
    const rows = reportRows.map(row => {
        const shares = members.map(m => row.shares[m.id]?.toFixed(2) ?? '0.00');
        return [row.label, ...shares, row.total.toFixed(2)].map(escapeCsvCell);
    });

    const overallRow = [
      'Overall',
      ...members.map((m) => paidTotals[m.id]?.toFixed(2) ?? '0.00'),
      finalCost.toFixed(2),
    ].map(escapeCsvCell);

    const allRows = [header, ...rows, overallRow];
    return allRows.map(row => row.join(',')).join('\n');
  };

  const allExpensesForCsv = useMemo(() => {
    return allExpenses;
  }, [allExpenses]);

  const convertExpensesToCsv = (expenseType: 'paid' | 'incurred'): string =>
    convertExpensesToCsvRows({
      expenses: allExpensesForCsv,
      members: reportableMembers,
      formatMemberName,
      coveredBy,
      expenseType,
    });

  const downloadCsv = (csvContent: string, fileName: string) => {
    return exportCsv(csvContent, fileName).then((result) => {
      if (result === 'unavailable' || result === 'failed') {
        Alert.alert('CSV export', 'Could not export the CSV from this device.');
      }
    });
  };

  const logout = useCallback(() => {
    if (userId) void clearScreenCache({ userId, environment: backendUrl }).catch(() => undefined);
    offlineUnlockEpochRef.current += 1;
    setOfflineUnlocking(false);
    setLodgings([]);
    setCarRentals([]);
    setGroupMembers([]);
    setCoveredBy({});
    if (userId) {
      void clearOfflineBlogAccount(userId);
      clearStoredConversation(userId);
    }
    if (userEmail) void saveAsyncItineraryByTripAsync({}, userEmail);
    setAsyncItineraryByTrip({});
    void clearOfflineTripCache(offlineOwner).catch(() => setOfflineSaveError("Couldn't remove the saved copy from this device."));
    offlineSnapshotPrefetchRef.current = {};
    offlineDownloadsRef.current = {};
    setOfflineItineraries({});
    setOfflineMode(false);
    setPendingOfflineUnlock(null);
    setOfflineUnlockMessage(null);
    clearSessionState();
    clearTripsData();
    setActiveTripId(null);
    setChosenOwnedTripId(null);
    setFlights([]);
    setTours([]);
    setExpenses([]);
    setTripPayments([]);
    clearInvites();
    clearFollowedTripsData();
    setSelectedFollowedTripId(null);
    setGroupAddEmail({});
    setGroupAddRelationship({});
    clearTraitsState();
    clearAccountProfile();
    setAccountProfileSettled(false);
    clearAccountSidecars();
    setRequirePasswordSetup(false);
    setPasswordSetupLoading(false);
    setPasswordSetupForm({ newPassword: '', newPasswordConfirm: '' });
    setAgeVerificationRequired(false);
    setPageForwardHistory([]);
    setActivePage('home');
    setPageHistory([]);
    setLastRefreshAt(null);
    setIsRefreshing(false);
    refreshInFlightRef.current = false;
    disconnectSocket();
    // PresenceProvider and ChatProvider reset their state automatically when
    // userToken or activeTripId becomes null after clearSession().
    void clearSessionAsync();
  }, [backendUrl, clearSessionState, clearTripsData, offlineOwner, userEmail, userId]);
  const [pendingLogoutBusy, setPendingLogoutBusy] = useState(false);
  const [pendingLogoutError, setPendingLogoutError] = useState<string | null>(null);
  const [pendingLogoutVisible, setPendingLogoutVisible] = useState(false);
  const requestLogout = useCallback(() => {
    if (pendingExpenses.entries.length || pendingExpenses.storageError) { setPendingLogoutError(pendingExpenses.storageError); setPendingLogoutVisible(true); }
    else logout();
  }, [pendingExpenses.entries.length, pendingExpenses.storageError, logout]);
  logoutRef.current = logout;

  // handleFollowTripByCode is now provided by useFollowedTrips.

  // Quick °F/°C switch from the trip blog: update right away, then save to the same account
  // setting that Account settings and the itinerary Overview use.
  const changeTemperatureUnit = useCallback(async (unit: TemperatureUnit) => {
    setAccountProfile((prev) => ({ ...prev, temperatureUnit: unit }));
    if (!userToken) return;
    try {
      await fetch(`${backendUrl}/api/account/profile`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ temperatureUnit: unit }),
      });
    } catch {
      // Keep the local choice; it'll be re-sent the next time the profile is saved.
    }
  }, [backendUrl, setAccountProfile, userToken]);

  const loadAccountProfile = useCallback(
    (token?: string) =>
      Promise.resolve(fetchAccountProfile({
        backendUrl,
        token: token ?? userToken,
        logout,
        setAccountProfile,
        setMapPreference: updateMapPreference,
        setAppearancePreference: updateAppearancePreference,
        setUserName,
        setUserEmail,
      })).finally(() => setAccountProfileSettled(true)),
    [backendUrl, logout, setAccountProfile, setUserEmail, setUserName, updateAppearancePreference, updateMapPreference, userToken]
  );

  // loadFamilyRelationships + loadFellowTravelers are now provided by useAccountSidecars.

  const buildLoginRedirectUrl = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return buildWebOAuthRedirectUrl({
        currentOrigin: window.location.origin,
        backendUrl,
      });
    }

    const scheme =
      Constants.expoConfig?.scheme ||
      (Constants as any)?.manifest2?.extra?.expoClient?.scheme ||
      undefined;
    return ExpoLinking.createURL('login', scheme ? { scheme } : undefined);
  };

  const loginWithGoogle = async () => {
    setAuthErrorMessage(null);
    const redirectUrl = buildLoginRedirectUrl();
    const challenge = await startSignInBinding().catch(() => null);
    if (!challenge) {
      setAuthErrorMessage('Sign-in could not be started in this browser. Please try again.');
      return;
    }
    const authUrl = `${backendUrl}/api/auth/google?redirect_uri=${encodeURIComponent(redirectUrl)}&challenge=${challenge}`;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.location.assign(authUrl);
      return;
    }
    try {
      const result = await WebBrowser.openAuthSessionAsync(authUrl, redirectUrl);
      if (result.type === 'success' && result.url) {
        const { authCode, authError } = extractTokenFromUrl(result.url);
        if (authCode) {
          await exchangeAuthCode(authCode);
          return;
        }
        if (authError) {
          setAuthErrorMessage(mapAuthErrorToMessage(authError));
          return;
        }
        setAuthErrorMessage('Google sign-in returned without login credentials. Please try again.');
      } else if (result.type !== 'cancel' && result.type !== 'dismiss') {
        setAuthErrorMessage('Google sign-in could not be completed. Please try again.');
      }
    } catch (err) {
      console.log('Auth session failed', err);
      setAuthErrorMessage((err as Error)?.message || 'Google sign-in could not be completed. Please try again.');
    }
  };

  const loginWithApple = async () => {
    setAuthErrorMessage(null);
    const redirectUrl = buildLoginRedirectUrl();
    const challenge = await startSignInBinding().catch(() => null);
    if (!challenge) {
      setAuthErrorMessage('Sign-in could not be started in this browser. Please try again.');
      return;
    }
    const authUrl = `${backendUrl}/api/auth/apple?redirect_uri=${encodeURIComponent(redirectUrl)}&challenge=${challenge}`;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.location.assign(authUrl);
      return;
    }
    try {
      const result = await WebBrowser.openAuthSessionAsync(authUrl, redirectUrl);
      if (result.type === 'success' && result.url) {
        const { authCode, authError } = extractTokenFromUrl(result.url);
        if (authCode) {
          await exchangeAuthCode(authCode);
          return;
        }
        if (authError) {
          setAuthErrorMessage(mapAuthErrorToMessage(authError));
          return;
        }
        setAuthErrorMessage('Apple sign-in returned without login credentials. Please try again.');
      } else if (result.type !== 'cancel' && result.type !== 'dismiss') {
        setAuthErrorMessage('Apple sign-in could not be completed. Please try again.');
      }
    } catch (err) {
      console.log('Auth session failed', err);
      setAuthErrorMessage((err as Error)?.message || 'Apple sign-in could not be completed. Please try again.');
    }
  };

  const handleAuthSuccess = useCallback(
    (token: string, firstLoginOverride?: boolean, options?: { requirePasswordSetup?: boolean }) => {
    offlineUnlockEpochRef.current += 1;
    offlineSnapshotPrefetchRef.current = {};
    offlineDownloadsRef.current = {};
    setOfflineUnlocking(false);
    markLoginStarted();
    const decoded = decodeTokenClaims(token);
    const name =
      `${decoded?.firstName ?? ''} ${decoded?.lastName ?? ''}`.trim() || decoded?.email || 'Traveler';
    const decodedRole: 'user' | 'admin' = decoded?.role === 'admin' ? 'admin' : 'user';
    const decodedUserId = (decoded as any)?.userId ?? null;
    applySession({
      token,
      name,
      email: decoded?.email ?? null,
      userId: decodedUserId,
      role: decodedRole,
    });
    setOfflineMode(false);
    setPendingOfflineUnlock(null);
    if (Platform.OS !== 'web') {
      void startOfflineAccessPeriod(decodedUserId ? { userId: decodedUserId, environment: backendUrl } : null).catch(() => setOfflineSaveError("Couldn't save trips on this device. Free up space and try again."));
    }
    setInvitesLoaded(false);
    connectSocket(token);
    setAccountProfile({
      firstName: decoded?.firstName ?? '',
      lastName: decoded?.lastName ?? '',
      email: decoded?.email ?? '',
      homeAddress: '',
      preferredAirport: '',
      appearancePreference: 'auto',
      temperatureUnit: defaultTemperatureUnitForRegion(),
    });
    const restoredTripId =
      loadLastActiveTripId(decoded?.email ?? null) ??
      activeTripId ??
      null;
    setActiveTripId(restoredTripId);
    const firstLogin = Boolean(firstLoginOverride);
    setIsFirstLogin(firstLogin);
    setPremiumTrialWelcomeVisible(firstLogin && arePremiumTrialsEnabled());
    const mustSetPassword = Boolean(options?.requirePasswordSetup);
    setRequirePasswordSetup(mustSetPassword);
    if (mustSetPassword) {
      setPasswordSetupForm({ newPassword: '', newPasswordConfirm: '' });
    }
    if (firstLogin) {
      setDeferFirstLoginRedirect(true);
      setActivePage('home');
    } else {
      setActivePage('overview');
    }
    setPageForwardHistory([]);
    setPageHistory([]);
    void saveSessionAsync(token, name, firstLogin ? 'home' : 'overview', decoded?.email, restoredTripId, [], decodedRole);
    },
    [activeTripId]
  );

  const dismissPremiumTrialWelcome = useCallback(() => {
    setPremiumTrialWelcomeVisible(false);
  }, []);

  const openPremiumPlansFromWelcome = useCallback(() => {
    setPremiumTrialWelcomeVisible(false);
    setPremiumPlanComparisonVisible(true);
  }, []);

  const dismissPremiumPlanComparison = useCallback(() => {
    setPremiumPlanComparisonVisible(false);
    setPremiumTrialWelcomeVisible(false);
    setDeferFirstLoginRedirect(false);
    setActivePage('account');
    if (userToken) {
      void saveSessionAsync(userToken, userName ?? 'Traveler', 'account', userEmail ?? undefined, activeTripId ?? null, pageHistory, userRole);
    }
  }, [activeTripId, pageHistory, setDeferFirstLoginRedirect, userEmail, userName, userRole, userToken]);

  const exchangeAuthCode = useCallback(
    async (authCode: string) => {
      const verifier = currentSignInVerifier();
      if (!verifier) throw new Error('This sign-in was not started here. Please sign in again.');
      const exchangeRes = await fetch(`${backendUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: authCode, verifier }),
      });
      const exchangeData = await exchangeRes.json().catch(() => ({}));
      if (!exchangeRes.ok || !exchangeData?.token) {
        throw new Error(exchangeData?.error || 'Sign-in could not be completed.');
      }
      clearSignInBinding();
      handleAuthSuccess(String(exchangeData.token), undefined, {
        requirePasswordSetup: Boolean(exchangeData.requirePasswordSetup),
      });
    },
    [handleAuthSuccess]
  );

  useEffect(() => {
    const handleDeepLink = (event: { url: string }) => {
      const emailedResetToken = parseResetToken(event.url);
      if (emailedResetToken) {
        setResetToken(emailedResetToken);
        return;
      }
      const { token, authCode, authError, isConfirm, isSecondaryConfirm } = extractTokenFromUrl(event.url);
      if (token && isConfirm) {
        confirmEmailToken(token, event.url);
        return;
      }
      if (token && isSecondaryConfirm) {
        confirmSecondaryEmailToken(token, event.url);
        return;
      }
      if (authCode) {
        void exchangeAuthCode(authCode).catch((error) => {
          setAuthErrorMessage((error as Error).message || 'Sign-in could not be completed.');
        });
        return;
      }
      if (authError) {
        const message = mapAuthErrorToMessage(authError);
        if (message) {
          setAuthErrorMessage(message);
        }
      }
    };

    const confirmEmailToken = async (token: string, rawUrl: string) => {
      try {
        const res = await fetch(`${backendUrl}/api/web-auth/confirm?token=${encodeURIComponent(token)}`);
        const data = await res.json().catch(() => ({}));
        const message = res.ok ? (data.message ?? 'Email confirmed. You can now sign in.') : (data.error ?? 'Email confirmation failed.');
        setEmailConfirmationMessage(message);
        Alert.alert(message);
      } catch {
        Alert.alert('Email confirmation failed.');
      } finally {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          const url = new URL(rawUrl);
          url.searchParams.delete('token');
          window.history.replaceState({}, '', url.toString());
        }
      }
    };

    const confirmSecondaryEmailToken = async (token: string, rawUrl: string) => {
      try {
        const res = await fetch(`${backendUrl}/api/web-auth/confirm-email?token=${encodeURIComponent(token)}`);
        const data = await res.json().catch(() => ({}));
        const message = res.ok ? (data.message ?? 'Email confirmed.') : (data.error ?? 'Email confirmation failed.');
        setEmailConfirmationMessage(message);
        Alert.alert(message);
      } catch {
        Alert.alert('Email confirmation failed.');
      } finally {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          const url = new URL(rawUrl);
          url.searchParams.delete('token');
          window.history.replaceState({}, '', url.toString());
        }
      }
    };

    const subscription =
      typeof Linking?.addEventListener === 'function'
        ? Linking.addEventListener('url', handleDeepLink)
        : null;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      // Use params captured at module load time (before React Navigation could strip them),
      // falling back to the current URL for deep links that arrive later.
      // Consume once so re-runs of this effect don't re-process the same params.
      const captured = _capturedInitialAuthParams;
      _capturedInitialAuthParams = null;
      const source = captured ?? extractTokenFromUrl(window.location.href);
      const token = 'token' in source ? source.token : null;
      const authCode = 'authCode' in source ? source.authCode : null;
      const authError = 'authError' in source ? source.authError : null;
      const isConfirm = source.isConfirm;
      const isSecondaryConfirm = source.isSecondaryConfirm;
      const rawUrl = captured?.rawUrl ?? window.location.href;
      if (token && isConfirm) {
        confirmEmailToken(token, rawUrl);
      } else if (token && isSecondaryConfirm) {
        confirmSecondaryEmailToken(token, rawUrl);
      } else if (authCode) {
        void (async () => {
          try {
            await exchangeAuthCode(authCode);
          } catch (error) {
            setAuthErrorMessage((error as Error).message || 'Sign-in could not be completed.');
          } finally {
            try {
              const cleanUrl = new URL(rawUrl);
              cleanUrl.searchParams.delete('auth_code');
              cleanUrl.searchParams.delete('require_password_setup');
              window.history.replaceState({}, '', cleanUrl.toString());
            } catch { /* ignore */ }
          }
        })();
      } else if (authError) {
        const message = mapAuthErrorToMessage(authError);
        if (message) {
          setAuthErrorMessage(message);
        }
        try {
          const cleanUrl = new URL(rawUrl);
          cleanUrl.searchParams.delete('auth_error');
          window.history.replaceState({}, '', cleanUrl.toString());
        } catch { /* ignore */ }
      }
    }
    return () => {
      subscription?.remove?.();
    };
  }, [exchangeAuthCode, handleAuthSuccess]);

  const completeInitialPasswordSetup = async () => {
    const result = await submitInitialPasswordSetup();
    if (!result.ok) {
      Alert.alert(result.error);
      return;
    }
    Alert.alert('Password set. You can now sign in with email/password too.');
  };

  const loginWithPassword = async () => {
    setAuthErrorMessage(null);
    try {
      const res = await fetch(`${backendUrl}/api/web-auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: authForm.email.trim(), password: authForm.password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = String(data.error ?? '');
        if (res.status === 403 && /confirm/i.test(message)) {
          setShowResendConfirmation(true);
        }
        setAuthErrorMessage(data.error || 'Sign-in failed');
        return;
      }
      setShowResendConfirmation(false);
      if (!data?.user || typeof data.token !== 'string') {
        setAuthErrorMessage(data.error || 'Sign-in failed');
        return;
      }
      handleAuthSuccess(data.token, Boolean(data.firstLogin));
    } catch (err) {
      const message = (err as Error).message || 'Sign-in failed';
      setAuthErrorMessage(`${message} (backend: ${backendUrl})`);
    }
  };

  const resendConfirmationEmail = async () => {
    const result = await submitResendConfirmation(authForm.email);
    if (!result.ok) {
      Alert.alert(result.error);
      return;
    }
    Alert.alert(result.message);
  };

  const forgotPassword = async () => {
    setAuthErrorMessage(null);
    const result = await requestPasswordReset(authForm.email);
    Alert.alert(result.ok ? result.message : result.error);
  };

  const register = async () => {
    setAuthErrorMessage(null);
    if (!authForm.firstName.trim() || !authForm.lastName.trim()) {
      Alert.alert('First name and last name are required');
      return;
    }
    if (!authForm.email.trim()) {
      Alert.alert('Email is required');
      return;
    }
    const passwordProblem = newPasswordProblem(authForm.password);
    if (passwordProblem) {
      Alert.alert(passwordProblem);
      return;
    }
    if (authForm.password !== authForm.passwordConfirm) {
      Alert.alert('Passwords do not match');
      return;
    }
    try {
      const res = await fetch(`${backendUrl}/api/web-auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firstName: authForm.firstName.trim(),
          lastName: authForm.lastName.trim(),
          email: authForm.email.trim(),
          password: authForm.password,
          passwordConfirm: authForm.passwordConfirm,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Registration failed');
        return;
      }
      if (data?.verificationRequired) {
        Alert.alert(data.message || 'Check your email to confirm your account.');
        setAuthMode('login');
        return;
      }
      if (!data?.user || typeof data.token !== 'string') {
        Alert.alert(data.error || 'Registration failed');
        return;
      }
      handleAuthSuccess(data.token, Boolean(data.firstLogin));
    } catch (err) {
      Alert.alert((err as Error).message || 'Registration failed');
    }
  };

  const tripReadScope = `${backendUrl}:${userToken}:${activeTripId}:${isFollowingMode}:${offlineReadOnly}:${costTrackingAllowed}:${activePage}`;
  const tripReadScopeRef = useRef(tripReadScope);
  tripReadScopeRef.current = tripReadScope;
  useEffect(() => {
    if (offlineReadOnly) return;
    setFlights([]); setLodgings([]); setTours([]); setCarRentals([]); setExpenses([]); setTripPayments([]);
  }, [backendUrl, userToken, activeTripId, isFollowingMode, offlineReadOnly]);

  // Fetch flights for the active trip; normalize paidBy casing.
  const fetchFlights = useCallback(async (token?: string) => {
    if (offlineReadOnly) return;
    const isCurrent = () => tripReadScopeRef.current === tripReadScope;
    const canApply = () => isCurrent() && !areScreenReadsPaused(backendUrl, token ?? userToken);
    if (!activeTripId || !(token ?? userToken)) { setFlights([]); return; }
    try {
      const data = await fetchFlightsForTrip({ backendUrl, activeTripId, token: token ?? userToken,
        onCached: items => { if (canApply()) setFlights(items); },
        onUnavailable: () => { if (isCurrent()) setFlights([]); }, isCurrent });
      if (canApply()) setFlights(data);
    } catch { /* Cached/current data remains visible on transient failure or cancellation. */ }
  }, [activeTripId, backendUrl, offlineReadOnly, userToken, tripReadScope]);

  // Fetch lodgings for the active trip; normalize nullable fields.
  const fetchLodgings = useCallback(async (token?: string) => {
    if (offlineReadOnly) return;
    const isCurrent = () => tripReadScopeRef.current === tripReadScope;
    const canApply = () => isCurrent() && !areScreenReadsPaused(backendUrl, token ?? userToken);
    if (!activeTripId || !(token ?? userToken)) { setLodgings([]); return; }
    try {
      const data = await fetchLodgingsApi(backendUrl, activeTripId, (token ?? userToken)!, {
        onCached: items => { if (canApply()) setLodgings(items); },
        onUnavailable: () => { if (isCurrent()) setLodgings([]); }, isCurrent });
      if (canApply()) setLodgings(data);
    } catch { /* Cached/current data remains visible on transient failure or cancellation. */ }
  }, [activeTripId, backendUrl, offlineReadOnly, userToken, tripReadScope]);

  // Fetch tours for the active trip; normalize string fields.
  const fetchTours = useCallback(async (token?: string) => {
    if (offlineReadOnly) return;
    const isCurrent = () => tripReadScopeRef.current === tripReadScope;
    const canApply = () => isCurrent() && !areScreenReadsPaused(backendUrl, token ?? userToken);
    if (!activeTripId || !(token ?? userToken)) { setTours([]); return; }
    try {
      const data = await fetchActivitiesForTrip({ backendUrl, activeTripId, token: token ?? userToken,
        onCached: items => { if (canApply()) setTours(items); },
        onUnavailable: () => { if (isCurrent()) setTours([]); }, isCurrent });
      if (canApply()) setTours(data);
    } catch { /* Cached/current data remains visible on transient failure or cancellation. */ }
  }, [activeTripId, backendUrl, offlineReadOnly, userToken, tripReadScope]);

  useEffect(() => {
    if (!pendingActivityRecap || pendingActivityRecap.tripId !== activeTripId) return;
    const activity = tours.find((tour) => tour.id === pendingActivityRecap.activityId);
    if (!activity) return;
    setActivityRecapTarget(activity);
    setPendingActivityRecap(null);
  }, [activeTripId, pendingActivityRecap, tours]);

  const saveActivityRecap = useCallback(async ({ rating, note, tags }: { rating: number | null; note: string; tags: string[] }) => {
    const activity = activityRecapTarget;
    if (!activity || !activeTripId) throw new Error('Choose an activity first.');
    if (rating != null) {
      const response = await fetch(`${backendUrl}/api/activities/${activity.id}/rating`, {
        method: 'POST', headers: jsonHeaders, body: JSON.stringify({ stars: rating }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to save your rating.');
    }
    if (note) {
      const escaped = note.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items`, {
        method: 'POST', headers: { ...jsonHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kindKey: 'core.text', dayDate: activity.date, body: `<p>${escaped}</p>`, tags, audience: 'travelers' }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to add the blog note.');
    }
    if (rating != null) await fetchTours();
  }, [activeTripId, activityRecapTarget, backendUrl, fetchTours, jsonHeaders]);

  const addActivityRecapMedia = useCallback(async ({ tags }: { tags: string[] }) => {
    const activity = activityRecapTarget;
    if (!activity) throw new Error('Choose an activity first.');
    setActivityRecapTarget(null);
    setAutoOpenActivityCapture({ date: activity.date, tags });
    setActivePage('blog');
  }, [activityRecapTarget]);

  const fetchCarRentals = useCallback(async (token?: string) => {
    if (offlineReadOnly) return;
    const isCurrent = () => tripReadScopeRef.current === tripReadScope;
    const canApply = () => isCurrent() && !areScreenReadsPaused(backendUrl, token ?? userToken);
    if (!activeTripId || !(token ?? userToken)) { setCarRentals([]); return; }
    try {
      const data = await fetchCarRentalsForTrip({ backendUrl, activeTripId, token: token ?? userToken,
        onCached: items => { if (canApply()) setCarRentals(items); },
        onUnavailable: () => { if (isCurrent()) setCarRentals([]); }, isCurrent });
      if (canApply()) setCarRentals(data);
    } catch { /* Cached/current data remains visible on transient failure or cancellation. */ }
  }, [activeTripId, backendUrl, offlineReadOnly, userToken, tripReadScope]);

  const fetchExpenses = useCallback(async (token?: string, options?: { costTrackingAllowed?: boolean }) => {
    if (offlineReadOnly) return;
    const authToken = token ?? userToken;
    const allowed = options?.costTrackingAllowed ?? costTrackingAllowed;
    const isCurrent = () => tripReadScopeRef.current === tripReadScope;
    const canApply = () => isCurrent() && !areScreenReadsPaused(backendUrl, token ?? userToken);
    if (!activeTripId || !authToken || isFollowingMode || !allowed) { setExpenses([]); return; }
    try {
      const response = await fetch(`${backendUrl}/api/expenses?tripId=${activeTripId}`, {
        headers: { Authorization: `Bearer ${authToken}` }, isCurrent,
        onCached: raw => { if (canApply() && Array.isArray(raw)) setExpenses(raw); },
        onUnavailable: () => { if (isCurrent()) setExpenses([]); },
      });
      if (!response.ok) { if (isCurrent()) setExpenses([]); return; }
      const data = await response.json();
      if (canApply()) setExpenses(Array.isArray(data) ? data : []);
    } catch { /* Keep current financial data on transient refresh failure. */ }
  }, [activeTripId, backendUrl, costTrackingAllowed, isFollowingMode, offlineReadOnly, userToken, tripReadScope]);

  const fetchTripPayments = useCallback(async (token?: string, options?: { costTrackingAllowed?: boolean }) => {
    if (offlineReadOnly) return;
    const authToken = token ?? userToken;
    const allowed = options?.costTrackingAllowed ?? costTrackingAllowed;
    const isCurrent = () => tripReadScopeRef.current === tripReadScope;
    const canApply = () => isCurrent() && !areScreenReadsPaused(backendUrl, token ?? userToken);
    if (!activeTripId || !authToken || isFollowingMode || !allowed) { setTripPayments([]); return; }
    try {
      const response = await fetch(`${backendUrl}/api/payments?tripId=${activeTripId}`, {
        headers: { Authorization: `Bearer ${authToken}` }, isCurrent,
        onCached: raw => { if (canApply() && Array.isArray(raw)) setTripPayments(raw); },
        onUnavailable: () => { if (isCurrent()) setTripPayments([]); },
      });
      if (!response.ok) { if (isCurrent()) setTripPayments([]); return; }
      const data = await response.json();
      if (canApply()) setTripPayments(Array.isArray(data) ? data : []);
    } catch { /* Keep current financial data on transient refresh failure. */ }
  }, [activeTripId, backendUrl, costTrackingAllowed, isFollowingMode, offlineReadOnly, userToken, tripReadScope]);

  const addTripPayment = useCallback(async (draft: {
    payerId: string;
    receiverId: string;
    paymentDate: string;
    amountCents: number;
  }) => {
    if (!activeTripId || !userToken) throw new Error('Not signed in');
    if (!costTrackingAllowed) throw new Error('Payment tracking is a premium feature');
    const res = await fetch(`${backendUrl}/api/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        tripId: activeTripId,
        payerId: draft.payerId,
        receiverId: draft.receiverId,
        paymentDate: draft.paymentDate,
        amountCents: draft.amountCents,
      }),
    });
    if (!res.ok) {
      let message = 'Failed to record payment';
      try {
        const body = await res.json();
        if (body?.error) message = body.error;
      } catch {
        // ignore json parse
      }
      throw new Error(message);
    }
    await fetchTripPayments();
  }, [activeTripId, backendUrl, userToken, costTrackingAllowed, fetchTripPayments]);

  const deleteTripPayment = useCallback(async (paymentId: string) => {
    if (!userToken) throw new Error('Not signed in');
    if (!costTrackingAllowed) throw new Error('Payment tracking is a premium feature');
    const res = await fetch(`${backendUrl}/api/payments/${paymentId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userToken}` },
    });
    if (!res.ok && res.status !== 204) {
      let message = 'Failed to delete payment';
      try {
        const body = await res.json();
        if (body?.error) message = body.error;
      } catch {
        // ignore json parse
      }
      throw new Error(message);
    }
    await fetchTripPayments();
  }, [backendUrl, userToken, costTrackingAllowed, fetchTripPayments]);

  // fetchInvites and fetchPendingTripShareInvites are now owned by useGroupInvites.

  // fetchFollowedTrips is now provided by useFollowedTrips.

  // The auto-select-first-group effect is now owned by useCreateTripWizard.

  // fetchTraits and fetchTraitProfile are now provided by useTraits.

  const fetchFlightAirports = useCallback(async (q: string) => {
    if (!userToken || !q.trim()) {
      setFlightAirportOptions([]);
      return;
    }
    try {
      const res = await fetch(`${backendUrl}/api/transfers/locations?q=${encodeURIComponent(q.trim())}`, {
        headers: { Authorization: `Bearer ${userToken}` },
        cache: 'no-store',
      });
      if (res.status === 304) {
        // Keep existing options when the browser serves a conditional-cache hit.
        return;
      }
      if (!res.ok) {
        setFlightAirportOptions([]);
        return;
      }
      const data = await res.json();
      setFlightAirportOptions(data);
    } catch {
      setFlightAirportOptions([]);
    }
  }, [backendUrl, userToken]);

  const acceptInvite = async (invite: GroupInvite) => {
    const result = await acceptInviteRequest(invite);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to accept invite');
      return;
    }
    if (result.nextTripId) {
      setActiveTripId(result.nextTripId);
    }
    if (isFirstLogin) {
      setDeferFirstLoginRedirect(false);
      setActivePage('account');
    } else {
      setActivePage('overview');
    }
    fetchGroups();
    fetchTrips();
  };

  const rejectInvite = async (invite: GroupInvite) => {
    const result = await rejectInviteRequest(invite);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to reject invite');
      return;
    }
    fetchGroups();
    fetchTrips();
  };

  const acceptPendingTripShareInvite = async (invite: PendingTripShareInvite) => {
    const result = await acceptPendingTripShareInviteRequest(invite);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to accept invite');
      return;
    }
    if (result.nextTripId) {
      setActiveTripId(result.nextTripId);
      // A follower is not in the trip's group, so group-only requests (its member list) are denied. Mark the trip as
      // followed now: waiting for the followed-trips refresh below leaves a moment where the app treats it as a member trip.
      setSelectedFollowedTripId(result.role === 'follower' ? result.nextTripId : null);
    }
    if (isFirstLogin) {
      setDeferFirstLoginRedirect(false);
      setActivePage('account');
    } else {
      setActivePage('overview');
    }
    fetchGroups();
    fetchTrips();
    fetchFollowedTrips();
  };

  const rejectPendingTripShareInvite = async (invite: PendingTripShareInvite) => {
    const result = await rejectPendingTripShareInviteRequest(invite);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to reject invite');
      return;
    }
    fetchGroups();
    fetchTrips();
    fetchFollowedTrips();
  };

  const acceptPendingFollowCode = async () => {
    if (!pendingFollowCode) return;
    const error = await handleFollowTripByCode(pendingFollowCode);
    if (error) {
      Alert.alert('Unable to Follow Trip', error);
      setPendingFollowCode(null);
    } else {
      setPendingFollowCode(null);
    }
  };

  const rejectPendingFollowCode = () => {
    setPendingFollowCode(null);
    setFollowInviteCode('');
    setFollowError('');
  };

  const refreshPageData = useCallback(async (tokenOverride?: string, pageOverride?: Page) => {
    const authToken = tokenOverride ?? userToken;
    if (!authToken || offlineReadOnly || requirePasswordSetup || areScreenReadsPaused(backendUrl, authToken)) return;
    const refreshPage = pageOverride ?? activePage;
    // Home and the trip list read nothing that belongs to one trip.
    const view = ['home', 'trips'].includes(refreshPage) ? refreshPage : `${refreshPage}:${activeTripId}`;
    if (refreshInFlightRef.current) {
      // Opening a page while another one loads must not leave it empty until the next timed refresh.
      refreshAgainRef.current = view !== refreshingViewRef.current;
      return;
    }
    refreshInFlightRef.current = true;
    refreshAgainRef.current = false;
    refreshingViewRef.current = view;
    setIsRefreshing(true);
    try {
      // Cached content can paint while the account/entitlement check runs. Reuse the
      // same promises below so a fast response does not cause a second HTTP request.
      const currentPage = pageOverride ?? activePage;
      const reads = new Map<string, Promise<void>>();
      const read = (name: string, action: () => Promise<void>) => {
        if (!reads.has(name)) reads.set(name, action());
        return reads.get(name)!;
      };
      const readFlights = () => read('flights', () => fetchFlights(authToken));
      const readLodgings = () => read('lodgings', () => fetchLodgings(authToken));
      const readTours = () => read('tours', () => fetchTours(authToken));
      const readCars = () => read('cars', () => fetchCarRentals(authToken));
      if (['overview', 'blog', 'expenses', 'ledger', 'cost', 'ground-transfers'].includes(currentPage)) {
        void Promise.all([readFlights(), readLodgings(), readTours(), readCars()]);
      } else if (currentPage === 'flights') void readFlights();
      else if (currentPage === 'lodging') void readLodgings();
      else if (currentPage === 'tours') void readTours();
      else if (currentPage === 'car') void readCars();
      const account = await loadAccountProfile(authToken);
      if (!account.ok) return;
      const currentCostTrackingAllowed = account.entitlements?.costTracking === true;
      switch (currentPage) {
        case 'home':
        case 'trips':
          await Promise.all([
            fetchInvites(authToken),
            fetchPendingTripShareInvites(authToken),
            fetchGroups(),
            fetchTrips(authToken),
            fetchFollowedTrips(authToken),
          ]);
          break;
        case 'overview':
          await Promise.all([
            fetchTrips(authToken),
            fetchGroups(),
            readFlights(),
            readLodgings(),
            readTours(),
            readCars(),
            fetchExpenses(authToken, { costTrackingAllowed: currentCostTrackingAllowed }),
            fetchTripPayments(authToken, { costTrackingAllowed: currentCostTrackingAllowed }),
            fetchFollowedTrips(authToken),
          ]);
          break;
        case 'flights':
        case 'ground-transfers':
          await Promise.all([readFlights(), ...(currentPage === 'ground-transfers' ? [readLodgings(), readTours()] : []), fetchExpenses(authToken, { costTrackingAllowed: currentCostTrackingAllowed })]);
          break;
        case 'lodging':
          await Promise.all([readLodgings(), fetchExpenses(authToken, { costTrackingAllowed: currentCostTrackingAllowed })]);
          break;
        case 'packing':
          await fetchTrips(authToken);
          break;
        case 'car':
          await Promise.all([readCars(), fetchExpenses(authToken, { costTrackingAllowed: currentCostTrackingAllowed })]);
          break;
        case 'tours':
          await readTours();
          break;
        case 'blog':
          // Trip blog's Phase 2 route map (TripDayMap, reused from overview.tsx's day-detail
          // view) needs every flight/lodging/activity/car-rental in the trip, not just one day's
          // — without its own case here it fell to `default` below, which never fetches any of
          // these, so the map silently had nothing to plot unless Overview happened to run first
          // in the same session and left the shared state populated.
          await Promise.all([
            readFlights(),
            readLodgings(),
            readTours(),
            readCars(),
          ]);
          break;
        case 'expenses':
        case 'ledger':
        case 'cost':
          // Totals come from buildAllExpenses, which folds in booking costs (flights, lodgings,
          // activities, car rentals) — fetch them here too, or a session that lands on these
          // pages first silently leaves every booking out of the ledger and cost report.
          await Promise.all([
            fetchTrips(authToken),
            readFlights(),
            readLodgings(),
            readTours(),
            readCars(),
            fetchExpenses(authToken, { costTrackingAllowed: currentCostTrackingAllowed }),
            fetchTripPayments(authToken, { costTrackingAllowed: currentCostTrackingAllowed }),
          ]);
          break;
        case 'ingest':
          await Promise.all([fetchTrips(authToken), fetchGroups()]);
          break;
        case 'account-preferences':
        case 'account-privacy':
          break;
        case 'account':
        case 'account-fellow-travelers':
        case 'account-packing-list':
        case 'account-travel-profile':
          await Promise.all([...(featureAiItineraryGeneration ? [fetchTraits(), fetchTraitProfile()] : []), loadFamilyRelationships(authToken), loadFellowTravelers(authToken)]);
          break;
        case 'follow':
          await Promise.all([fetchTrips(authToken), fetchFollowedTrips(authToken)]);
          break;
        case 'following':
          await fetchFollowedTrips(authToken);
          break;
        case 'create-trip':
          await Promise.all([fetchGroups(), fetchTrips(authToken)]);
          break;
        case 'admin':
          break;
        default:
          await Promise.all([
            fetchInvites(authToken),
            fetchPendingTripShareInvites(authToken),
            fetchGroups(),
            fetchTrips(authToken),
            fetchFollowedTrips(authToken),
          ]);
          break;
      }
    } finally {
      refreshInFlightRef.current = false;
      setIsRefreshing(false);
      setLastRefreshAt(Date.now());
      if (refreshAgainRef.current) {
        refreshAgainRef.current = false;
        latestRefreshRef.current();
      }
    }
  }, [
    userToken,
    activeTripId,
    backendUrl,
    loadAccountProfile,
    fetchFlights,
    fetchLodgings,
    fetchTours,
    fetchCarRentals,
    fetchExpenses,
    fetchTripPayments,
    offlineReadOnly,
    activePage,
    fetchInvites,
    fetchPendingTripShareInvites,
    fetchGroups,
    fetchTrips,
    fetchFollowedTrips,
    fetchTraits,
    fetchTraitProfile,
    loadFamilyRelationships,
    loadFellowTravelers,
    featureAiItineraryGeneration,
    requirePasswordSetup
  ]);
  latestRefreshRef.current = () => { void refreshPageData(); };

  useEffect(() => {
    if (!userToken) return;
    return subscribeScreenReadResume(backendUrl, userToken, () => { void refreshPageData(); });
  }, [backendUrl, userToken, refreshPageData]);

  useEffect(() => {
    if (userToken && !requirePasswordSetup) {
      refreshPageData();
    }
  }, [userToken, requirePasswordSetup, refreshPageData]);

  useEffect(() => {
    const clearIdleTimer = () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };

    const scheduleIdleTimer = () => {
      clearIdleTimer();
      idleTimerRef.current = setTimeout(() => {
        setIsAppIdle(true);
      }, idleThresholdMs);
    };

    const markActive = () => {
      setIsAppIdle(false);
      scheduleIdleTimer();
    };

    markActive();

    const appStateSubscription = AppState.addEventListener('change', (nextState: string) => {
      if (nextState === 'active') {
        markActive();
        return;
      }
      setIsAppIdle(true);
      clearIdleTimer();
    });

    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const onVisibilityChange = () => {
        if (document.hidden) {
          setIsAppIdle(true);
          clearIdleTimer();
          return;
        }
        markActive();
      };

      const activityEvents: Array<keyof WindowEventMap> = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'focus'];
      document.addEventListener('visibilitychange', onVisibilityChange);
      activityEvents.forEach((eventName) => window.addEventListener(eventName, markActive, { passive: true }));

      return () => {
        clearIdleTimer();
        appStateSubscription.remove();
        document.removeEventListener('visibilitychange', onVisibilityChange);
        activityEvents.forEach((eventName) => window.removeEventListener(eventName, markActive));
      };
    }

    return () => {
      clearIdleTimer();
      appStateSubscription.remove();
    };
  }, []);

  // Evening trip reminder (tripReminderNotifications.ts): register the foreground-display handler
  // and the tap listener once, native-only. A separate effect below is what actually (re)schedules
  // the notification — kept apart from the idle-timer AppState effect above so this stays
  // independently readable/testable.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let subscription: { remove: () => void } | null = null;
    let cancelled = false;
    (async () => {
      try {
        await configureEveningTripReminderHandler();
        const Notifications = await import('expo-notifications');
        if (cancelled) return;
        const last = await Notifications.getLastNotificationResponseAsync();
        const lastId = last?.notification.request.content.data?.notificationId;
        if (!cancelled && typeof lastId === 'string') { setPendingNotificationId(lastId); await Notifications.clearLastNotificationResponseAsync(); }
        subscription = Notifications.addNotificationResponseReceivedListener((response) => {
          const data = response.notification.request.content.data as { type?: string; tripId?: string; deepLink?: string | null; notificationId?: string } | undefined;
          if (data?.notificationId) { setPendingNotificationId(data.notificationId); return; }
          if (data?.type === 'evening_trip_reminder' && data.tripId) {
            setActiveTripId(data.tripId);
            setActivePage('blog');
            setAutoOpenAddPhotos(true);
            return;
          }
          // Server-delivered Expo notifications include their durable deep link in `data`.
          // Parse only this app-owned route; other links remain inert rather than becoming an
          // accidental navigation surface.
          const match = String(data?.deepLink ?? '').match(/^wanderbunnies:\/\/activity-recap\?([^#]+)$/i);
          if (!match) return;
          const params = new URLSearchParams(match[1]);
          const tripId = params.get('tripId');
          const activityId = params.get('activityId');
          if (!tripId || !activityId) return;
          setActiveTripId(tripId);
          setActivePage('tours');
          setPendingActivityRecap({ tripId, activityId });
        });
      } catch {
        // Best effort — see pushNotifications.ts's file-level note for the same rationale.
      }
    })();
    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web' || !userToken) return;
    void ensureEveningTripReminder(trips, activeTripId);
    const subscription = AppState.addEventListener('change', (nextState: string) => {
      if (nextState === 'active') void ensureEveningTripReminder(trips, activeTripId);
    });
    return () => subscription.remove();
  }, [trips, activeTripId, userToken]);

  // Socket.IO presence + chat UI state live in PresenceProvider / ChatProvider
  // (wrapped around the AppShell render tree), so AppShell itself does not
  // re-render on every presence heartbeat.

  useAsyncItineraryPolling({
    asyncItineraryByTrip,
    backendUrl,
    headers,
    refreshPageData,
    setAsyncItineraryByTrip,
    userToken,
  });

  useEffect(() => {
    if (!userToken) {
      setPendingInviteModalOpen(false);
      setInvitesLoaded(false);
      return;
    }
    setPendingInviteModalOpen(invites.length > 0 || pendingTripShareInvites.length > 0 || Boolean(pendingFollowCode));
  }, [invites, pendingFollowCode, pendingTripShareInvites.length, userToken]);

  useEffect(() => {
    if (!userToken || !deferFirstLoginRedirect) return;
    if (!invitesLoaded) return;
    if (pendingInviteModalOpen || invites.length || pendingTripShareInvites.length || pendingFollowCode) return;
    setDeferFirstLoginRedirect(false);
    setActivePage('account');
    void saveSessionAsync(userToken, userName ?? 'Traveler', 'account', userEmail ?? undefined, activeTripId ?? null, pageHistory, userRole);
  }, [
    activeTripId,
    deferFirstLoginRedirect,
    invites.length,
    invitesLoaded,
    pageHistory,
    pendingFollowCode,
    pendingInviteModalOpen,
    pendingTripShareInvites.length,
    userEmail,
    userName,
    userRole,
    userToken,
  ]);

  useEffect(() => {
    if (userToken && !offlineReadOnly) {
      connectSocket(userToken);
    }
  }, [offlineReadOnly, userToken]);

  // Someone sent here by an assistant must sign in first; show the sign-in form straight away.
  useEffect(() => {
    if (pendingConsent && !userToken) setShowAuthForm(true);
  }, [pendingConsent, userToken]);
  useEffect(() => {
    if (pendingAgentPage && !userToken) setShowAuthForm(true);
  }, [pendingAgentPage, userToken]);
  useEffect(() => {
    if (_initialReturnLink.gmailFailed) Alert.alert('Gmail was not connected.');
  }, []);
  useEffect(() => {
    if (!pendingGmailApproval) return;
    if (!userToken) {
      setShowAuthForm(true);
      return;
    }
    setPendingGmailApproval(null);
    void completeGmailConnection(backendUrl, userToken, pendingGmailApproval).then(({ message }) => {
      Alert.alert(message);
      setActivePage('ingest');
    });
  }, [pendingGmailApproval, userToken]);

  useEffect(() => {
    if (!userToken || !pendingDraftLink) return;
    setActiveTripId(pendingDraftLink.tripId);
    setActivePage('overview');
    setOpenDraftLink(pendingDraftLink);
    setPendingDraftLink(null);
    consumeReturnTo(); // forget the copy kept for the sign-in round trip
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.history?.replaceState) {
      // Leave the deep link so a reload does not reopen the review.
      window.history.replaceState(null, '', '/');
    }
  }, [pendingDraftLink, userToken]);

  useEffect(() => {
    if (!userToken || pendingAgentPage?.kind !== 'add-photos') return;
    setActiveTripId(pendingAgentPage.tripId);
    setActivePage('blog');
    setGooglePhotosTripId(pendingAgentPage.tripId);
    setPendingAgentPage(null);
    consumeReturnTo();
    window.history.replaceState(null, '', '/');
  }, [pendingAgentPage, userToken]);

  // Signed in after "Sign in to follow" on a public profile or trip blog: go back to that page.
  useEffect(() => {
    if (!userToken || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const path = takePublicPageReturnPath();
    if (path) window.location.assign(path);
  }, [userToken]);

  useEffect(
    // Any request the server refuses for a missing date of birth opens the prompt right away,
    // even if it lands before the status check below has answered.
    () => subscribeAgeVerificationRequired(() => setAgeVerificationRequired(true)),
    [],
  );

  useEffect(() => {
    // Accounts without a declared date of birth (including every Google/Apple
    // sign-up) must confirm 16+ before continuing; see AgeVerificationDialog.
    if (!userToken || requirePasswordSetup || offlineReadOnly) return;
    let cancelled = false;
    void (async () => {
      const status = await fetchAgeVerificationStatus(backendUrl, userToken);
      if (cancelled || !status) return;
      if (!status.required) {
        setAgeVerificationRequired(false);
        return;
      }
      // iOS 26+: let Apple confirm 16+ first; otherwise show the date-of-birth prompt.
      const verifiedByApple = await verifyAgeWithAppleIfAvailable(backendUrl, userToken, status.minimumAge);
      if (cancelled) return;
      setAgeVerificationRequired(!verifiedByApple);
      // Data requests made while the check ran were rejected under enforcement;
      // the prompt path reloads when ageVerificationRequired flips, this one must ask.
      if (verifiedByApple && status.enforced) setAgeVerifiedReloadKey((n) => n + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [userToken, requirePasswordSetup, offlineReadOnly]);

  useEffect(() => {
    if (userToken && !requirePasswordSetup && !ageVerificationRequired && !offlineReadOnly) {
      void fetchTrips().then((loaded) => markTripReady({ hasTrips: loaded.length > 0 }));
      fetchGroups();
      fetchInvites();
      fetchPendingTripShareInvites();
    }
  }, [userToken, requirePasswordSetup, ageVerificationRequired, ageVerifiedReloadKey, offlineReadOnly, fetchTrips, fetchGroups, fetchInvites, fetchPendingTripShareInvites]);

  useEffect(() => {
    if (userToken) return;
    let cancelled = false;
    void loadSessionAsync().then(async (session) => {
      if (cancelled || !session) return;
      if (Platform.OS !== 'web') {
        try {
          const network = await getNetworkStateAsync();
          const isOffline = network.isInternetReachable === false || network.isConnected === false;
          if (isOffline) {
            const cache = await loadOfflineTripCache(decodeTokenClaims(session.token)?.userId ? { userId: decodeTokenClaims(session.token)!.userId!, environment: backendUrl } : null);
            if (cancelled) return;
            if (isOfflineAccessValid(cache)) {
              setPendingOfflineUnlock({ cache: cache as OfflineTripCache, session });
              setOfflineUnlockMessage(null);
              return;
            }
            // No snapshot or a lapsed access period means an online sign-in is
            // required before cached trip information can be viewed again.
            void clearSessionAsync();
            setAuthErrorMessage(cache ? 'Offline access has expired. Connect to the internet and sign in again.' : 'Connect to the internet and sign in to download your trips again.');
            return;
          }
        } catch {
          // Treat an unavailable network-state probe as online. A normal API
          // request will still surface any actual connectivity problem.
        }
      }
      const decoded = decodeTokenClaims(session.token);
      const restoredRole: 'user' | 'admin' =
        session.role === 'admin' || decoded?.role === 'admin' ? 'admin' : 'user';
      applySession({
        token: session.token,
        name: session.name,
        email: session.email ?? null,
        userId: (decoded as any)?.userId ?? null,
        role: restoredRole,
      });
      const sessionHistory = Array.isArray(session.pageHistory)
        ? session.pageHistory.filter((p) => typeof p === 'string') as Page[]
        : [];
      setPageHistory(sessionHistory);
      const sessionForwardHistory = (Array.isArray((session as any).pageForwardHistory)
        ? (session as any).pageForwardHistory.filter((p: any) => typeof p === 'string')
        : []) as Page[];
      setPageForwardHistory(sessionForwardHistory);
      const tripId = session.tripId ?? null;
      if (tripId) {
        setActiveTripId(tripId);
        setActivePage('overview');
      } else {
        const sessionPage = session.page;
        if (
          sessionPage === 'home' ||
          sessionPage === 'overview' ||
          sessionPage === 'flights' ||
          sessionPage === 'ground-transfers' ||
          sessionPage === 'lodging' ||
          sessionPage === 'packing' ||
          sessionPage === 'trips' ||
          sessionPage === 'create-trip' ||
          sessionPage === 'tours' ||
          sessionPage === 'expenses' ||
          sessionPage === 'ledger' ||
          (sessionPage === 'ingest' && restoredRole === 'admin') ||
          sessionPage === 'cost' ||
          sessionPage === 'account' ||
          sessionPage === 'account-fellow-travelers' ||
          sessionPage === 'account-packing-list' ||
          sessionPage === 'account-travel-profile' ||
          sessionPage === 'account-privacy' ||
          sessionPage === 'account-preferences' ||
          sessionPage === 'follow' ||
          sessionPage === 'following'
        ) {
          setActivePage(sessionPage as Page);
        } else {
          setActivePage('home');
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userToken, applySession]);

  // useFollowedTrips owns localStorage persistence for follow codes/payloads and
  // pendingFollowCode. This effect only handles the URL-query-param capture
  // on first load (?followCode=...) which is App.tsx-specific bootstrap.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const initialFollowCode = _capturedInitialFollowCode ?? extractFollowCodeFromUrl(window.location.href);
    _capturedInitialFollowCode = null;
    if (initialFollowCode) {
      setPendingFollowCode(initialFollowCode);
      setFollowInviteCode(initialFollowCode);
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('followCode');
        window.history.replaceState({}, '', cleanUrl.toString());
      } catch {
        // ignore cleanup failures
      }
    }
  }, [setFollowInviteCode, setPendingFollowCode]);

  useEffect(() => {
    if (!selectedFollowedTripId) return;
    if (!followedTrips.some((trip) => trip.tripId === selectedFollowedTripId)) {
      setSelectedFollowedTripId(null);
    }
  }, [followedTrips, selectedFollowedTripId]);

  // The selectedFollowedTripDetails fetch effect is now owned by useSelectedFollowedTripDetails.

  useEffect(() => {
    if (!userToken || requirePasswordSetup) return;
    if (!Number.isFinite(refreshIntervalMs) || refreshIntervalMs <= 0) return;
    const effectiveRefreshIntervalMs = isAppIdle ? refreshIntervalMs * idleRefreshMultiplier : refreshIntervalMs;
    const now = Date.now();
    const last = lastRefreshAt ?? now;
    const delay = Math.max(0, effectiveRefreshIntervalMs - (now - last));
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = setTimeout(() => {
      refreshPageData();
    }, delay);
    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [activePage, activeTripId, isAppIdle, lastRefreshAt, userToken, requirePasswordSetup, refreshIntervalMs, refreshPageData]);

  useEffect(() => {
    if (!userToken || !activeTripId) {
      setCoveredBy({});
      return;
    }
    if (offlineReadOnly) return;
    let current = true;
    const fetchCoveredBy = async () => {
      try {
        const res = await fetch(`${backendUrl}/api/trips/${activeTripId}/covered-by`, { headers, isCurrent: () => current,
          onCached: raw => { if (current && raw && typeof raw === 'object' && !Array.isArray(raw)) setCoveredBy(raw as Record<string, string>); },
          onUnavailable: () => { if (current) setCoveredBy({}); },
        });
        if (!res.ok) { if (current && [401, 402, 403, 404].includes(res.status)) setCoveredBy({}); return; }
        const data = await res.json();
        if (current) setCoveredBy(data || {});
      } catch { /* Retain the last confirmed covering rules on transient failure. */ }
    };
    fetchCoveredBy();
    return () => { current = false; };
  }, [userToken, activeTripId, headers, offlineReadOnly]);

  const addMemberToGroup = async (groupId: string, type: 'user' | 'relationship') => {
    if (!userToken) return;
    const email = groupAddEmail[groupId] ?? '';
    const relationshipId = groupAddRelationship[groupId] ?? '';
    const inviteTask = { task: 'invite', feature: 'collaboration' } as const;
    track('task_started', inviteTask);

    if (type === 'user' && !email.trim()) {
      Alert.alert('Enter an email to add a user');
      track('task_failed', { ...inviteTask, failure: 'validation' });
      return;
    }
    if (type === 'relationship' && !relationshipId) {
      Alert.alert('Select a relationship');
      track('task_failed', { ...inviteTask, failure: 'validation' });
      return;
    }

    let payload: any = {};
    if (type === 'user') {
      const normalized = email.trim();
      const local = normalized.split('@')[0] ?? '';
      const parts = local.split(/[._-]+/).filter(Boolean);
      const derivedGuestName = parts.length >= 2 ? `${parts[0]} ${parts.slice(1).join(' ')}`.trim() : '';
      payload = { email: normalized, ...(derivedGuestName ? { guestName: derivedGuestName } : {}) };
    } else {
      const rel = familyRelationships.find((r) => r.id === relationshipId);
      if (!rel) {
        Alert.alert('Select a relationship');
        track('task_failed', { ...inviteTask, failure: 'validation' });
        return;
      }
      const relEmail = rel.relative?.email?.trim();
      const relName = `${rel.relative?.firstName ?? ''} ${rel.relative?.middleName ?? ''} ${rel.relative?.lastName ?? ''}`
        .replace(/\s+/g, ' ')
        .trim();
      payload = relEmail ? { email: relEmail } : { guestName: relName || 'Relationship' };
    }

    const result = await addGroupMemberRequest(groupId, payload);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to add member');
      track('task_failed', { ...inviteTask, failure: taskFailure(result.status) });
      return;
    }
    setGroupAddEmail((prev) => ({ ...prev, [groupId]: '' }));
    setGroupAddRelationship((prev) => ({ ...prev, [groupId]: '' }));
    fetchInvites();
  };

  const removeMemberFromGroup = async (groupId: string, memberId: string) => {
    const result = await removeGroupMemberRequest(groupId, memberId);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to remove member');
      return;
    }
  };

  const cancelInvite = async (inviteId: string) => {
    const result = await cancelGroupInviteRequest(inviteId);
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to cancel invite');
      return;
    }
  };

  const createTrip = async () => {
    const result = await submitCreateTripWizard();
    if (!result.ok) {
      Alert.alert(result.error || 'Unable to create trip');
    }
  };

  const onTripCreated = useCallback((tripId: string) => {
    if (tripCreationAuthRef.current !== userToken) return;
    const returnToImport = importTripCreation?.auth === userToken ? importTripCreation : null;
    setActiveTripId(tripId);
    fetchTrips();
    fetchGroups();
    fetchInvites();
    setPageForwardHistory([]);
    setPageHistory((prev) => prev.slice(-25));
    if (returnToImport) setReturnImportReview({ auth: returnToImport.auth, itemId: returnToImport.itemId, tripId });
    setImportTripCreation(null);
    setActivePage(returnToImport ? 'ingest' : 'overview');
  }, [fetchTrips, fetchGroups, fetchInvites, importTripCreation, userToken]);

  const onAiItineraryQueued = useCallback((tripId: string, jobId: string, request?: Record<string, unknown>) => {
    setAsyncItineraryByTrip((prev) => ({
      ...prev,
      [tripId]: {
        jobId,
        status: 'pending',
        request: request ?? prev[tripId]?.request ?? null,
        startedAt: Date.now(),
      },
    }));
  }, []);

  // Resubmits the AI itinerary generation request stored on a failed job. The stored
  // `request` is the same body createTripWizard originally sent to /api/itinerary/async,
  // so this is the only way to retry without recreating the trip (there's no separate
  // "regenerate" entry point elsewhere in the app).
  const retryAiItinerary = useCallback(
    async (tripId: string) => {
      const tracker = asyncItineraryByTrip[tripId];
      if (!tracker?.request) {
        Alert.alert('Unable to retry', 'The original itinerary request is no longer available. Please try creating a new AI itinerary.');
        return;
      }
      const idempotencyKey = createIdempotencyKey(`retry-${tripId}`);
      try {
        const res = await fetch(`${backendUrl}/api/itinerary/async`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey, ...headers },
          body: JSON.stringify({ ...tracker.request, idempotencyKey }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.jobId) {
          setAsyncItineraryByTrip((prev) => ({
            ...prev,
            [tripId]: { ...prev[tripId], status: 'failed', error: data?.error || `Retry failed (status ${res.status})` },
          }));
          return;
        }
        setAsyncItineraryByTrip((prev) => ({
          ...prev,
          [tripId]: {
            ...prev[tripId],
            jobId: String(data.jobId),
            status: 'pending',
            error: undefined,
            startedAt: Date.now(),
            stage: null,
            stageLabel: null,
            stageDetail: null,
            etaSeconds: null,
          },
        }));
      } catch (err) {
        setAsyncItineraryByTrip((prev) => ({
          ...prev,
          [tripId]: { ...prev[tripId], status: 'failed', error: (err as Error).message },
        }));
      }
    },
    [asyncItineraryByTrip, backendUrl, headers]
  );

  // Starts AI generation for a trip that already exists (the wizard only offers it at creation).
  // The job adds Proposed items next to what is already there and skips duplicates, so nothing the
  // group has planned is replaced. It reuses the trip's itinerary record when there is one.
  const generateAiItinerary = useCallback(
    async (tripId: string) => {
      const trip = trips.find((candidate) => candidate.id === tripId);
      const request = trip ? buildExistingTripAiRequest(trip as any, traits as any) : null;
      if (!trip || !request) {
        Alert.alert('Unable to generate', 'Add a destination and trip dates first, then try again.');
        return;
      }
      try {
        const listRes = await fetch(`${backendUrl}/api/itineraries`, { headers });
        const records = listRes.ok ? await listRes.json().catch(() => []) : [];
        let itineraryId: string | null = (Array.isArray(records) ? records : []).find((record: any) => record?.tripId === tripId)?.id ?? null;
        if (!itineraryId) {
          const createRes = await fetch(`${backendUrl}/api/itineraries`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({ tripId, destination: request.country, days: request.days, budget: request.budgetMax }),
          });
          const created = await createRes.json().catch(() => ({}));
          if (!createRes.ok || !created?.id) {
            Alert.alert('Unable to generate', created?.error || 'The itinerary could not be set up.');
            return;
          }
          itineraryId = String(created.id);
        }
        const body = { ...request, itineraryId };
        const idempotencyKey = createIdempotencyKey(`generate-${tripId}`);
        const res = await fetch(`${backendUrl}/api/itinerary/async`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey, ...headers },
          body: JSON.stringify({ ...body, idempotencyKey }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.jobId) {
          Alert.alert('Unable to generate', data?.error || `Generation could not be started (status ${res.status}).`);
          return;
        }
        onAiItineraryQueued(tripId, String(data.jobId), body);
      } catch (err) {
        Alert.alert('Unable to generate', (err as Error).message || 'Generation could not be started.');
      }
    },
    [trips, traits, backendUrl, headers, onAiItineraryQueued]
  );

  // Stops a generation in progress. The server drops whatever it had made and saves nothing, then the banner goes away.
  const cancelAiItinerary = useCallback(async (tripId: string) => {
    const tracker = asyncItineraryByTrip[tripId];
    if (!tracker || tracker.status !== 'pending') return;
    try {
      await fetch(`${backendUrl}/api/itinerary/async/${encodeURIComponent(tracker.jobId)}/cancel`, { method: 'POST', headers });
    } catch {
      // Offline: still stop waiting on it; the server job is dropped when it next reports.
    }
    setAsyncItineraryByTrip((prev) => {
      if (!(tripId in prev)) return prev;
      const next = { ...prev };
      delete next[tripId];
      return next;
    });
  }, [asyncItineraryByTrip, backendUrl, headers]);

  const dismissAiItineraryError = useCallback((tripId: string) => {
    setAsyncItineraryByTrip((prev) => {
      if (!(tripId in prev)) return prev;
      const next = { ...prev };
      delete next[tripId];
      return next;
    });
  }, []);

  // Resolves to null on success, or a user-facing message on failure. It never throws and never
  // raises an Alert: the confirm dialog stays open (as a native Modal) until this settles and shows
  // the message inline. Closing the Modal and then calling Alert.alert left iOS unresponsive, since
  // an Alert can't be presented while a Modal is still dismissing.
  const deleteTrip = async (tripId: string): Promise<string | null> => {
    if (!userToken) return 'You are signed out. Sign in again and retry.';
    // React Native's fetch has no default timeout, so on a weak connection the dialog would sit on
    // "Deleting…" indefinitely. Give up after 20s; the delete may still have reached the server, so
    // the trip list is refreshed either way.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);
    let res: Response;
    try {
      res = await fetch(`${backendUrl}/api/trips/${tripId}`, {
        method: 'DELETE',
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      if ((err as any)?.name === 'AbortError') {
        fetchTrips();
        return 'This is taking too long. The trip may or may not have been removed. Check your trip list, then try again if it is still there.';
      }
      return 'Could not reach the server. Check your connection and try again.';
    } finally {
      clearTimeout(timeoutId);
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return data?.error || 'Unable to delete trip';
    }
    // Drop any in-flight async itinerary tracker for this trip so its poller
    // doesn't keep hitting a trip the user no longer belongs to.
    setAsyncItineraryByTrip((prev) => {
      if (!(tripId in prev)) return prev;
      const next = { ...prev };
      delete next[tripId];
      return next;
    });
    // If the deleted trip was the one currently open, every effect keyed on
    // activeTripId (flights/lodgings/expenses/etc.) would otherwise keep
    // fetching against a trip the user no longer has access to and surface a
    // spurious "not authorized" permission-denied modal. Exit the trip first
    // and land on the trip list ("account") page instead; the All Trips page is itself a trip list, so
    // a delete made there stays put.
    if (activeTripId === tripId) {
      setActiveTripId(null);
      if (activePage !== 'all-trips') setActivePage('account');
    }
    fetchTrips();
    return null;
  };

  const runTripDelete = async () => {
    if (!tripToDelete || tripDeleteBusy) return;
    if (connection.status === 'offline') {
      setTripDeleteError("You're offline. Connect to the internet to delete or leave a trip, then try again.");
      return;
    }
    const tripId = tripToDelete.id;
    setTripDeleteBusy(true);
    setTripDeleteError(null);
    const error = await deleteTrip(tripId);
    setTripDeleteBusy(false);
    if (error) {
      setTripDeleteError(error);
      return;
    }
    setTripToDelete(null);
  };

  const dismissTripDelete = () => {
    if (tripDeleteBusy) return;
    setTripToDelete(null);
    setTripDeleteError(null);
  };

  // Opens the confirmation dialog immediately (no waiting on a network round
  // trip) so it always appears the instant the delete button is pressed.
  // Defaults to the stronger "permanent delete" warning since that's the
  // worse-case outcome of deleting as the trip's last traveler (see server
  // deleteTrip) — better to over-warn for a moment than under-warn. Once the
  // membership check resolves in the background, the copy is relaxed to
  // "leave trip" if other travelers are still on it.
  const confirmDeleteTrip = (trip: { id: string; name: string }) => {
    if (!userToken) return;
    setTripDeleteError(null);
    setTripDeleteBusy(false);
    setTripToDelete({ id: trip.id, name: trip.name, isLastTraveler: true });
    fetch(`${backendUrl}/api/account/trips/${trip.id}/members`, { headers })
      .then((res) => (res.ok ? res.json() : null))
      .then((members) => {
        if (!Array.isArray(members)) return;
        const realMembers = members.filter((m: any) => m?.userId);
        const isLastTraveler = realMembers.length <= 1;
        setTripToDelete((prev) => (prev && prev.id === trip.id ? { ...prev, isLastTraveler } : prev));
      })
      .catch(() => {
        // Best-effort check; keep showing the stronger "permanent delete" copy.
      });
  };

  // PATCH /api/trips/:id/group is naturally idempotent (replaces the trip's
  // group with a fixed value). Wrapping in useRetryableMutation so a
  // transient network failure surfaces through the red banner below instead
  // of an Alert.alert() — the user can retry without re-opening the dropdown.
  const tripGroupMutation = useRetryableMutation<
    { tripId: string; groupId: string },
    unknown
  >(async ({ tripId, groupId }) => {
    return requestJson<unknown>(`${backendUrl}/api/trips/${tripId}/group`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: { groupId },
    });
  });

  const changeTripGroup = async (tripId: string, groupId: string) => {
    if (!userToken) return;
    const result = await tripGroupMutation.run({ tripId, groupId });
    if (result === null) {
      // Failure is surfaced by <RetryableErrorBanner> in the top bar area —
      // no Alert.alert() so the user can retry in place.
      return;
    }
    setTripDropdownOpenId(null);
    fetchTrips();
  };

  // PATCH /api/trips/:id setting `currency` is naturally idempotent (replaces
  // the trip's currency with a fixed value), so a transient network failure
  // surfaces through the red banner and the user can retry without re-
  // selecting the new currency from the dropdown.
  const tripCurrencyMutation = useRetryableMutation<
    { tripId: string; currency: string },
    unknown
  >(async ({ tripId, currency }) => {
    return requestJson<unknown>(`${backendUrl}/api/trips/${tripId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: { currency },
    });
  });

  const updateTripCurrency = async (tripId: string, currency: string) => {
    if (!userToken) return;
    const result = await tripCurrencyMutation.run({ tripId, currency });
    if (result === null) return;
    fetchTrips();
    fetchExpenses();
  };
  // Stable props for the memoized OverviewTab, so unrelated App state changes skip its render.
  const updateTripCurrencyStable = useStableCallback(updateTripCurrency);
  const handleOverviewAutoOpenAddHandled = useCallback(() => setPendingItineraryAdd(null), []);
  const handleOpenDraftHistory = useCallback(() => setDraftHistoryOpen(true), []);
  const handleOverviewOpenDraftLinkHandled = useCallback(() => setOpenDraftLink(null), []);
  const refreshGroupMembersForOverview = useCallback(async () => {
    await fetchGroupMembersForActiveTrip();
  }, [fetchGroupMembersForActiveTrip]);

  const deleteGroupApi = async (groupId: string) => {
    if (!userToken) return;
    const res = await fetch(`${backendUrl}/api/groups/${groupId}`, { method: 'DELETE', headers });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      Alert.alert(data.error || 'Unable to delete group');
      return;
    }
    fetchGroups();
    fetchTrips();
  };

  const openLodgingDetails = useCallback((lodging: Lodging) => {
    setSelectedLodging(lodging);
    setShowLodgingDetails(true);
  }, []);
  // OverviewTab's Lodging is a narrower shape than the lodging tab's record.
  const openLodgingDetailsFromOverview = useCallback((lodging: unknown) => openLodgingDetails(lodging as Lodging), [openLodgingDetails]);

  const deleteLodging = async (lodgingId: string) => {
    if (!activeTripId) return;
    const res = await fetch(`${backendUrl}/api/lodgings/${lodgingId}`, {
        method: 'DELETE',
        headers,
    });
    if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        Alert.alert(data.error || 'Unable to delete lodging');
        return;
    }
    fetchLodgings();
  };

  const goBack = useCallback(() => {
    if (pageHistory.length === 0) return;
    const previousPage = pageHistory[pageHistory.length - 1];
    if (shouldAllowPageChange(activePage, previousPage, { isFollowedTrip: isFollowingMode })) {
      setPageForwardHistory((prev) => [activePage, ...prev].slice(0, 25));
      setPageHistory((prev) => prev.slice(0, -1));
      setActivePage(previousPage);
    }
  }, [pageHistory, activePage, isFollowingMode]);

  const closeTripWizard = useCallback(() => {
    setPageForwardHistory([]);
    setActivePage('home');
  }, []);

  const goForward = useCallback(() => {
    if (pageForwardHistory.length === 0) return;
    const nextPage = pageForwardHistory[0];
    if (shouldAllowPageChange(activePage, nextPage, { isFollowedTrip: isFollowingMode })) {
      setPageHistory((prev) => [...prev, activePage].slice(-25));
      setPageForwardHistory((prev) => prev.slice(1));
      setActivePage(nextPage);
    }
  }, [pageForwardHistory, activePage, isFollowingMode]);

  useEffect(() => {
    if (!userToken) return;
    void saveSessionAsync(userToken, userName ?? 'Traveler', activePage, userEmail, activeTripId, pageHistory, userRole);
  }, [userToken, userName, userEmail, activePage, activeTripId, pageHistory, userRole]);

  useEffect(() => {
    if (!userEmail) return;
    void saveLastActiveTripIdAsync(activeTripId, userEmail);
  }, [activeTripId, userEmail]);

  const disabledPages = useMemo(() => {
    const pages: Page[] = [
      'overview',
      'blog',
      'flights',
      'ground-transfers',
      'lodging',
      'packing',
      'car',
      'tours',
      'expenses',
      'ledger',
      'cost',
      'trips',
      'create-trip',
      'account',
      'follow',
      'following',
      'ingest',
    ];
    return new Set(pages.filter((page) => shouldDisableTab(activePage, page, { isFollowedTrip: isFollowingMode })));
  }, [activePage, isFollowingMode]);
  const hiddenPages = useMemo(() => {
    const hidden = new Set<string>(isFollowingMode ? FOLLOWED_TRIP_HIDDEN_PAGES : []);
    // Importing travel confirmations is Premium parsing: hidden unless the server says some import source is open to this account.
    if (!canImportTravel) hidden.add('ingest');
    return hidden;
  }, [isFollowingMode, canImportTravel]);
  const activeTripName = useMemo(
    () => activeTrip?.name?.replace(/\s/g, '_') ?? 'export',
    [activeTrip?.name]
  );
  const getActiveTrip = useCallback(
    () => activeTripForHome ?? activeTrip ?? undefined,
    [activeTrip, activeTripForHome]
  );
  // Profile, Admin (admins only) and Log out hang off the name in the top bar instead of being separate buttons.
  const userMenuActions = useMemo<DropdownAction[]>(() => [
    ...(featureItineraryDrafts && activeTripId && !isFollowingMode ? [{ id: 'topbar-itinerary-drafts', label: 'Itinerary drafts', onSelect: () => setDraftHistoryOpen(true) }] : []),
    { id: 'topbar-profile', label: 'Profile', onSelect: () => requestPageChange('account') },
    ...(userRole === 'admin' ? [{ id: 'topbar-admin', label: 'Admin', onSelect: () => openAdminSection('overview') }] : []),
    { id: 'topbar-logout', label: 'Sign out', onSelect: requestLogout },
  ], [featureItineraryDrafts, activeTripId, isFollowingMode, userRole, requestPageChange, openAdminSection, requestLogout]);
  const handleHomeNavigate = useCallback((page: string) => requestPageChange(page as Page), [requestPageChange]);
  const handleOpenShareTrip = useCallback(() => {
    const tripToShare = isFollowingMode ? null : activeTrip;
    if (!tripToShare?.id) return;
    setShareTripModalOpen(true);
  }, [activeTrip, isFollowingMode]);
  const handleFlightsDataChanged = useCallback(() => {
    fetchFlights();
    fetchExpenses();
  }, [fetchExpenses, fetchFlights]);
  const handleLodgingsDataChanged = useCallback(() => {
    fetchLodgings();
    fetchExpenses();
  }, [fetchExpenses, fetchLodgings]);

  const handleIngestionAssignmentApplied = useCallback(
    async ({ tripId }: { itemType: string; tripId: string }) => {
      if (!tripId || tripId !== activeTripId) return;
      await Promise.all([
        fetchFlights(),
        fetchLodgings(),
        fetchTours(),
        fetchCarRentals(),
        fetchExpenses(),
      ]);
    },
    [activeTripId, fetchCarRentals, fetchExpenses, fetchFlights, fetchLodgings, fetchTours]
  );
  const handleToursDataChanged = useCallback(() => {
    fetchTours();
    fetchExpenses();
  }, [fetchExpenses, fetchTours]);
  const handleExternalEditHandled = useCallback(() => setExternalFlightEditId(null), []);
  const handleExternalActivityEditHandled = useCallback(() => setExternalActivityEditId(null), []);
  const handleExternalLodgingEditHandled = useCallback(() => setExternalLodgingEditId(null), []);
  const handleExternalCarRentalEditHandled = useCallback(() => setExternalCarRentalEditId(null), []);
  // Resolves to an error message, or null once the trip is unfollowed.
  const unfollowTrip = useCallback(
    async (tripId: string): Promise<string | null> => {
      const res = await fetch(`${backendUrl}/api/trips/${tripId}/follow`, {
        method: 'DELETE',
        headers,
      });
      if (res.status === 401) {
        logout();
        return null;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return data.error || 'Unable to unfollow trip';
      }
      setFollowedTrips((prev) => prev.filter((trip) => trip.tripId !== tripId));
      setSelectedFollowedTripId((prev) => (prev === tripId ? null : prev));
      return null;
    },
    [backendUrl, headers, logout]
  );
  const handleUnfollowTrip = useCallback(
    async (tripId: string) => {
      const error = await unfollowTrip(tripId);
      if (error) Alert.alert(error);
    },
    [unfollowTrip]
  );

  const renderSharedPageScroll = (content: React.ReactNode) => (
    <ScrollView
      style={styles.pageScroll}
      contentContainerStyle={[styles.pageScrollContent, iosSafariContentInsetStyle, showBottomTabs && activeTripId ? styles.pageViewportInnerFabClearance : null]}
    >
      <View style={styles.pageScrollInner}>{content}</View>
    </ScrollView>
  );

  // A bounded page scrolls inside itself, so the room for the floating chat buttons goes at the end of its own
  // scroll area (through the context) rather than as empty space under the page.
  const renderBoundedPage = (content: React.ReactNode) => (
    <View style={[styles.pageViewport, Platform.OS === 'web' && !isPhoneLayout && userToken && activeTripId ? styles.pageViewportFabGutter : null]}>
      <View style={[styles.pageViewportInner, iosSafariContentInsetStyle]}>
        <PageScrollClearanceContext.Provider value={showBottomTabs && activeTripId ? PAGE_FAB_CLEARANCE : 0}>{content}</PageScrollClearanceContext.Provider>
      </View>
    </View>
  );

  // Phone navigation: Home · Itinerary · (+ Add) · Blog · Profile at the bottom of the screen.
  const showBottomTabs = Boolean(userToken) && isPhoneLayout && activePage !== 'create-trip';
  const safeAreaInsets = useSafeAreaInsets();
  const canAddToTrip = Boolean(activeTripId) && !isFollowingMode && !offlineReadOnly;
  const canImportConfirmations = userRole === 'admin' || accountProfile.tierKey === 'premium' || accountProfile.tierKey === 'pro';
  const bottomTabAddOptions: AddOption[] = canAddToTrip
    ? ([
        { key: 'expense', label: 'Expense', icon: 'expense' },
        { key: 'blog', label: 'Blog post', icon: 'blog' },
        { key: 'activity', label: 'Activity', icon: 'activity' },
        { key: 'flight', label: 'Flight', icon: 'flight' },
        { key: 'lodging', label: 'Lodging', icon: 'lodging' },
        { key: 'transfer', label: 'Ground transfer', icon: 'transfer' },
        { key: 'rental', label: 'Car rental', icon: 'car' },
        ...(activePage === 'overview'
          ? (featureItineraryItemKinds ? [
              { key: 'note', label: 'Note', icon: 'blog' },
              { key: 'checklist', label: 'Checklist', icon: 'packing' },
            ] : [])
          : [{ key: 'person', label: 'Person', icon: 'profile' }]),
        ...(canImportConfirmations ? [{ key: 'import', label: 'Import email', icon: 'import' }] : []),
        { key: 'share', label: 'Share', icon: 'share' },
      ] as AddOption[]).filter((option) => !hiddenPages.has(ADD_OPTION_PAGE[option.key]))
    : [];
  // Each option opens its add form directly: flights, lodging and activities use the
  // itinerary's add forms (the same ones as a day's "+ Add" chips).
  const handleChooseAdd = (key: AddOptionKey) => {
    if (key === 'share') { handleOpenShareTrip(); return; }
    if (key === 'expense') setPendingExpenseAdd(true);
    else if (key === 'blog') setAutoOpenAddPhotos(true);
    else if (key !== 'import') setPendingItineraryAdd(key);
    requestPageChange(ADD_OPTION_PAGE[key]);
  };

  const mainWorkspace = (
    <FloatingInsetContext.Provider value={showBottomTabs ? BOTTOM_TAB_BAR_HEIGHT + safeAreaInsets.bottom : 0}>
    <PresenceProvider activeTripId={activeTripId} userToken={userToken}>
      <ChatProvider activeTripId={activeTripId} userToken={userToken}>
    <KeyboardViewport testID="app-keyboard-viewport">
    {/* With the tab bar shown, the bar itself covers the home-indicator area, so the bottom edge is left to it. */}
    <SafeAreaView edges={showBottomTabs ? ['top', 'left', 'right'] : undefined} style={[styles.container, iosSafariSafeAreaStyle]}>
      <PendingExpenseLogoutDialog visible={pendingLogoutVisible} count={pendingExpenses.entries.length} busy={pendingLogoutBusy} error={pendingLogoutError}
        onCancel={() => setPendingLogoutVisible(false)}
        onSync={() => { setPendingLogoutVisible(false); pendingExpenses.syncNow(); }}
        onKeep={() => { setPendingLogoutVisible(false); logout(); }}
        onDiscard={async () => {
          setPendingLogoutBusy(true);
          const discarded = await pendingExpenses.discardAll();
          setPendingLogoutBusy(false);
          if (!discarded) { setPendingLogoutError("Couldn't remove the saved expenses. You're still signed in; try again or keep them on this device."); return; }
          setPendingLogoutVisible(false); logout();
        }} />
      <View style={[styles.topBar, isNarrowLayout && !showBottomTabs && styles.topBarStacked, showBottomTabs && styles.topBarPhone]}>
        <View style={[styles.topBarLeft, isNarrowLayout && !showBottomTabs && styles.topBarLeftNarrow, showBottomTabs && styles.topBarLeftPhone]}>
          {userToken && activePage !== 'home' && !showBottomTabs ? (
            <TouchableOpacity
              style={styles.homeButton}
              onPress={() => requestPageChange('home')}
              accessibilityLabel="Home"
              hitSlop={hitSlop.small}
            >
              <Text style={styles.homeButtonText}>⌂</Text>
            </TouchableOpacity>
          ) : null}
          {userToken && !showBottomTabs ? (
            <TouchableOpacity
              style={[styles.backButton, pageHistory.length === 0 && styles.buttonDisabled]}
              onPress={goBack}
              disabled={pageHistory.length === 0}
              accessibilityLabel="Back"
              hitSlop={hitSlop.small}
            >
              <Text style={styles.backButtonText}>{'<'}</Text>
            </TouchableOpacity>
          ) : null}
          {userToken && !showBottomTabs ? (
            <TouchableOpacity
              style={[styles.backButton, pageForwardHistory.length === 0 && styles.buttonDisabled]}
              onPress={goForward}
              disabled={pageForwardHistory.length === 0}
              accessibilityLabel="Forward"
              hitSlop={hitSlop.small}
            >
              <Text style={styles.backButtonText}>{'>'}</Text>
            </TouchableOpacity>
          ) : null}
          {showBottomTabs ? (
            <TouchableOpacity onPress={() => requestPageChange('home')} accessibilityRole="button" accessibilityLabel="Home" testID="topbar-logo-home" hitSlop={hitSlop.small}>
              <Image source={TOP_BANNER_ICON} style={styles.brandIcon} accessibilityLabel="WanderBunnies logo" />
            </TouchableOpacity>
          ) : (
            <Image source={TOP_BANNER_ICON} style={styles.brandIcon} accessibilityLabel="WanderBunnies logo" />
          )}
          <Text
            style={[styles.title, isPhoneLayout && styles.titleNarrow]}
            numberOfLines={showBottomTabs ? 1 : isPhoneLayout ? 2 : 1}
            ellipsizeMode="tail"
          >
            WanderBunnies
          </Text>
        </View>
        {userToken ? (
          <View style={[styles.topRightWrapper, isNarrowLayout && !showBottomTabs && styles.topRightWrapperNarrow, showBottomTabs && styles.topBarActionsPhone]}>
            <View style={[styles.topRight, isNarrowLayout && !showBottomTabs && styles.topRightNarrow, showBottomTabs && styles.topBarActionsPhone]}>
              {featureHomeFeed ? (
                <TouchableOpacity testID="topbar-feed" accessibilityRole="button" accessibilityLabel="Feed" aria-current={activePage === 'feed' ? 'page' : undefined}
                  onPress={() => { if (activePage !== 'feed') requestPageChange('feed'); }} style={themeStyle('App_topBarFeed', {}, _styleTheme)}>
                  <Icon name="feed" color={theme.colors.text} size={22} />
                  {isPhoneLayout ? null : <Text style={themeStyle('App_topBarFeedText', {}, _styleTheme)}>Feed</Text>}
                </TouchableOpacity>
              ) : null}
              <OfflineSaveButton controller={offlineSave} theme={theme} />
              {!offlineReadOnly && <NotificationInbox backendUrl={backendUrl} token={userToken} openNotificationId={pendingNotificationId} onOpenHandled={() => setPendingNotificationId(null)} onOpen={target => {
                if (target.page === 'public_blog') { if (target.publicPath) openPublicPath(target.publicPath); return; }
                if (target.tripId) { setActiveTripId(target.tripId); setSelectedFollowedTripId(followedTripById.has(target.tripId) ? target.tripId : null); }
                if (target.blogPhoto) setBlogPhotoFocus(target.blogPhoto);
                if (target.tripId && (target.blogPreview || target.blogPrivacyChanged)) {
                  setBlogPublicationRequest({ tripId: target.tripId, preview: target.blogPreview === true });
                }
                if (target.openChat && target.tripId) setChatNotificationRequest({ tripId: target.tripId, key: Date.now() });
                if (target.draftId && target.tripId) setOpenDraftLink({ tripId: target.tripId, draftId: target.draftId, revision: null });
                requestPageChange(target.page);
              }} />}

              {!isPhoneLayout ? (
                <View style={themeStyle('App_3', {  }, _styleTheme)}>
                  {activeTripId && (
                    <PresenceAvatarsContainer
                      currentUserId={userId ?? ''}
                      theme={theme}
                    />
                  )}
                  {showBottomTabs ? (
                    <TouchableOpacity
                      style={[styles.userNameButton, styles.smallButton, styles.topBarActionButton]}
                      onPress={() => requestPageChange('account')}
                    >
                      <Text style={styles.userNameButtonText}>{userName ?? 'Traveler'}</Text>
                    </TouchableOpacity>
                  ) : (
                    <ActionDropdown
                      testID="topbar-user-menu"
                      label={userName ?? 'Traveler'}
                      accessibilityLabel="Account menu"
                      triggerStyle={[styles.userNameButton, styles.smallButton, styles.topBarActionButton]}
                      styles={styles}
                      actions={userMenuActions}
                    />
                  )}
                </View>
              ) : showBottomTabs ? null : (
                // Phone layout drops the full name pill (and presence avatars) to
                // save top-bar width, but previously dropped the *only* way to
                // reach Account settings with it — 'account' is deliberately left
                // out of the Home tab list too (see regularUserHiddenHomePages),
                // so mobile users had no path to their profile at all. Keep a
                // compact icon-only entry point instead of removing it outright.
                <ActionDropdown
                  testID="topbar-user-menu"
                  label="👤"
                  accessibilityLabel="Account menu"
                  triggerStyle={[styles.userNameButton, styles.smallButton, styles.topBarActionButton]}
                  styles={styles}
                  actions={userMenuActions}
                />
              )}
              {/* With bottom tabs (phones), Profile, Admin and Log out live on the Profile tab instead. */}
            </View>
          </View>
        ) : null}
      </View>
      <ScreenCacheStatus />
      {userId && <PendingExpenseRecovery error={pendingExpenses.storageError} getRecoveryData={pendingExpenses.getRecoveryData} repairQueue={pendingExpenses.repairQueue} ownerId={userId} environment={backendUrl} />}
      <OfflineBanner
        status={connection.status}
        offlineReadOnly={offlineReadOnly}
        signedIn={Boolean(userToken) || offlineMode}
        canAddExpenses={Boolean(userId) && !offlineMode && !isFollowingMode}
      />
      {offlineSaveError && <Text accessibilityRole="alert">{offlineSaveError}</Text>}
      {resetToken ? (
        <ScrollView
          style={styles.signedOutScroll}
          contentContainerStyle={[styles.signedOutScrollContent, iosSafariContentInsetStyle]}
        >
          <ResetPasswordForm
            key={resetToken}
            backendUrl={backendUrl}
            token={resetToken}
            styles={styles}
            onDone={() => {
              setResetToken(null);
              setAuthMode('login');
              setShowAuthForm(true);
            }}
          />
        </ScrollView>
      ) : userToken && pendingConsent ? (
        <View style={styles.contentViewport}>
          <OAuthConsentTab
            backendUrl={backendUrl}
            headers={headers}
            interaction={pendingConsent.interaction}
            styles={styles}
            onCancel={() => {
              setPendingConsent(null);
              consumeReturnTo();
              if (Platform.OS === 'web' && typeof window !== 'undefined' && window.history?.replaceState) window.history.replaceState(null, '', '/');
            }}
          />
        </View>
      ) : userToken && pendingAgentPage && pendingAgentPage.kind !== 'add-photos' ? (
        <View style={styles.contentViewport}>
          {(() => {
            const close = () => {
              setPendingAgentPage(null);
              consumeReturnTo();
              if (Platform.OS === 'web' && typeof window !== 'undefined' && window.history?.replaceState) window.history.replaceState(null, '', '/');
            };
            return pendingAgentPage.kind === 'share-request' ? (
              <ShareRequestReview backendUrl={backendUrl} headers={headers} styles={styles} onClose={close} requestId={pendingAgentPage.requestId} />
            ) : (
              <TripAssistantAccess backendUrl={backendUrl} headers={headers} styles={styles} onClose={close} tripId={pendingAgentPage.tripId} />
            );
          })()}
        </View>
      ) : userToken ? (
        <View style={styles.contentViewport}>
          {activePage === 'home'
            ? renderBoundedPage(
                <HomeTab
                  readOnly={isFollowingMode || offlineReadOnly}
                  backendUrl={backendUrl}
                  headers={headers}
                  activeTripId={activeTripId}
                  trips={trips}
                  followedTrips={followedTrips}
                  userRole={userRole}
                  userTier={accountProfile.tierKey}
                  canImport={canImportTravel}
                  activeTripOverride={activeTripForHome}
                  styles={styles}
                  onSelectTrip={handleSelectOwnedTrip}
                  onSelectFollowedTrip={handleSelectFollowedTrip}
                  onNavigate={handleHomeNavigate}
                  onDeleteTrip={confirmDeleteTrip}
                  onShareTrip={activeTrip?.id && !isFollowingMode && !offlineReadOnly ? handleOpenShareTrip : undefined}
                  disabledPages={disabledPages}
                  hiddenPages={hiddenPages}
                  featureCoverPhotoFallbackV2={featureCoverPhotoFallbackV2}
                />
              )
            : null}

          {activePage === 'feed' && featureHomeFeed
            ? renderBoundedPage(
                <HomeFeedTab
                  activeTripId={activeTripId}
                  backendUrl={backendUrl}
                  headers={headers}
                  readOnly={offlineReadOnly}
                  onOpenTripDay={(tripId, dayDate) => {
                    setActiveTripId(tripId);
                    setSelectedFollowedTripId(followedTripById.has(tripId) ? tripId : null);
                    setBlogPhotoFocus({ tripId, dayDate, assetId: null });
                    requestPageChange('blog');
                  }}
                />
              )
            : null}

          {activePage === 'all-trips' ? renderBoundedPage(
            <AllTripsTab backendUrl={backendUrl} headers={headers} trips={trips} followedTrips={followedTrips}
              activeTripId={activeTripId} styles={styles}
              onSelectTrip={(id) => { handleSelectOwnedTrip(id); requestPageChange('home'); }}
              onSelectFollowedTrip={handleSelectFollowedTrip}
              onNavigate={handleHomeNavigate} onFollowTrip={handleFollowTripByCode} onDeleteTrip={confirmDeleteTrip} onUnfollowTrip={unfollowTrip} hiddenPages={hiddenPages}
              onBack={() => requestPageChange('home')} />
          ) : null}

          {activePage === 'blog'
            ? renderBoundedPage(
                <TripBlogTab
                  publicationRequest={blogPublicationRequest?.tripId === activeTripId ? blogPublicationRequest : null}
                  onPublicationRequestHandled={() => setBlogPublicationRequest(null)}
                  focusPhoto={blogPhotoFocus?.tripId === activeTripId ? blogPhotoFocus : null}
                  onPhotoFocusHandled={() => setBlogPhotoFocus(null)}
                  backendUrl={backendUrl}
                  headers={headers}
                  activeTripId={activeTripId}
                  trips={trips}
                  tripEndDate={(activeTripForHome ?? activeTrip)?.endDate ?? null}
                  styles={styles}
                  theme={theme}
                  readOnly={isFollowingMode || offlineReadOnly}
                  currentUserId={(userId ?? null) as any}
                  isTripOwnerOrAdmin={userRole === 'admin'}
                  flights={flights}
                  lodgings={lodgings}
                  tours={tours}
                  onPlaceRatingSaved={fetchTours}
                  carRentals={carRentals}
                  autoOpenAddPhotos={autoOpenAddPhotos}
                  onAutoOpenHandled={() => setAutoOpenAddPhotos(false)}
                  autoOpenGooglePhotos={googlePhotosTripId === activeTripId}
                  onAutoOpenGooglePhotosHandled={(opened) => { setGooglePhotosTripId(null); if (!opened) setAutoOpenAddPhotos(true); }}
                  autoOpenActivityCapture={autoOpenActivityCapture}
                  onAutoOpenActivityCaptureHandled={() => setAutoOpenActivityCapture(null)}
                  temperatureUnit={normalizeTemperatureUnit(accountProfile.temperatureUnit)}
                  onChangeTemperatureUnit={changeTemperatureUnit}
                />
              )
            : null}

          {activePage === 'tours'
            ? renderSharedPageScroll(
                <>
                {featureItineraryDrafts && !offlineReadOnly && (activeTripForHome ?? activeTrip)?.id ? (
                  <InlineDraftProposals
                    backendUrl={backendUrl}
                    headers={headers}
                    tripId={(activeTripForHome ?? activeTrip)!.id}
                    tripCurrency={(activeTripForHome ?? activeTrip)?.currency}
                    currentUserId={userId ?? null}
                    readOnly={isFollowingMode || offlineReadOnly}
                    filter={{ kind: 'day', dayNumber: null, includeUnscheduled: true }}
                    heading="Ideas without a day"
                    onTripChanged={handleToursDataChanged}
                  />
                ) : null}
                <ActivityTab
                  backendUrl={backendUrl}
                  userToken={userToken}
                  activeTripId={activeTripId}
                  tours={tours}
                  setTours={setTours}
                  defaultPayerId={defaultPayerId}
                  payerName={payerName}
                  formatMemberName={formatMemberName}
                  groupMembers={groupMembers}
                  jsonHeaders={jsonHeaders}
                  payerTotals={tourPayerTotals}
                  toursTotal={toursTotal}
                  tripCurrency={activeTrip?.currency ?? 'USD'}
                  styles={styles}
                  theme={theme}
                  fetchTours={fetchTours}
                  readOnly={isFollowingMode || offlineReadOnly}
                  lodgings={lodgings}
                  defaultActivityDate={activeTrip?.startDate ?? null}
                  tripEndDate={activeTrip?.endDate ?? null}
                  destination={activeTrip?.destination ?? null}
                  featureGridEditing={featureGridEditing}
                  featureGridEditingClipboard={featureGridEditingClipboard}
                  featureActivityLodgingCsvImport={featureActivityLodgingCsvImport}
                  featureActivityLodgingCsvExport={featureActivityLodgingCsvExport}
                  featureStandardizedItemDialogs={featureStandardizedItemDialogs}
                  externalEditTourId={externalActivityEditId}
                  onExternalEditHandled={handleExternalActivityEditHandled}
                  featureTapToEditTables={featureTapToEditTables}
                  featureActivityRecap={featureActivityRecap}
                  onOpenActivityRecap={setActivityRecapTarget}
                  onOpenMap={openMaps}
                  compactActivityCards={showBottomTabs}
                  showSuggestions
                />
                </>
              )
            : null}

          {activePage !== 'tours' && externalActivityEditId ? (
            <ActivityTab
              backendUrl={backendUrl}
              userToken={userToken}
              activeTripId={activeTripId}
              tours={tours}
              setTours={setTours}
              defaultPayerId={defaultPayerId}
              payerName={payerName}
              formatMemberName={formatMemberName}
              groupMembers={groupMembers}
              jsonHeaders={jsonHeaders}
              payerTotals={tourPayerTotals}
              toursTotal={toursTotal}
                  tripCurrency={activeTrip?.currency ?? 'USD'}
              styles={styles}
              theme={theme}
              fetchTours={fetchTours}
              externalEditTourId={externalActivityEditId}
              onExternalEditHandled={handleExternalActivityEditHandled}
              showList={false}
              lodgings={lodgings}
              readOnly={isFollowingMode || offlineReadOnly}
              featureActivityRecap={featureActivityRecap}
              onOpenActivityRecap={setActivityRecapTarget}
              onOpenMap={openMaps}
            />
          ) : null}

          {activePage === 'expenses'
            ? renderSharedPageScroll(
                <DailyExpensesTab
                  currentUserId={userId}
                  autoOpenAdd={pendingExpenseAdd}
                  onAutoOpenAddHandled={() => setPendingExpenseAdd(false)}
                  theme={theme}
                  backendUrl={backendUrl}
                  headers={headers}
                  jsonHeaders={jsonHeaders}
                  trip={activeTrip}
                  groupMembers={groupMembers}
                  expenses={expenses}
                  setExpenses={setExpenses}
                  defaultPayerId={defaultPayerId}
                  styles={styles}
                  itineraryExpenseDescriptions={itineraryExpenseDescriptions}
                  onEditItineraryItem={openItineraryExpenseEditor}
                  onOpenBalances={isFollowingMode ? undefined : () => requestPageChange('ledger')}
                  costTrackingAllowed={costTrackingAllowed}
                  receiptScanningAllowed={receiptScanningAllowed}
                  expenseImportAllowed={featureExpenseImportPlaid}
                  readOnly={isFollowingMode || offlineReadOnly}
                  allowOfflineAdd={!isFollowingMode && Boolean(userId) && !offlineMode}
                  pendingExpenses={{
                    entries: pendingExpenses.entries,
                    syncedNotice: pendingExpenses.syncedNotice,
                    queueExpense: pendingExpenses.queueExpense,
                    retryEntry: pendingExpenses.retryEntry,
                    replaceEntry: pendingExpenses.replaceEntry,
                    discardEntry: pendingExpenses.discardEntry,
                  }}
                />
              )
            : null}

          {activePage === 'ledger'
            ? renderSharedPageScroll(
                <LedgerTab
                  unresolvedConversions={allExpenses.filter(e => e.conversionStatus === 'unresolved').length}
                  trip={activeTripForHome ?? activeTrip}
                  groupMembers={groupMembers}
                  reportableMembers={reportableMembers}
                  paidTotals={ledgerPaidTotals}
                  usedTotals={ledgerUsedTotals}
                  styles={styles}
                  theme={theme}
                  onNavigate={requestPageChange}
                  downloadCsv={downloadCsv}
                  findActiveTrip={getActiveTrip}
                  coveredBy={coveredBy}
                  setCoveredBy={setCoveredBy}
                  formatMemberName={formatMemberName}
                  payerName={payerName}
                  saveCoveredBy={saveCoveredBy}
                  readOnly={isFollowingMode || offlineReadOnly}
                  payments={tripPayments}
                  currentUserMemberId={currentUserMemberId}
                  onAddPayment={addTripPayment}
                  onDeletePayment={deleteTripPayment}
                />
              )
            : null}

          {activePage === 'ledger' ? (
            <RetryableErrorBanner
              state={coveredByMutation.state}
              error={coveredByMutation.error}
              onRetry={coveredByMutation.retry}
              onDismiss={coveredByMutation.reset}
              actionLabel="Save covering rules"
            />
          ) : null}
          <RetryableErrorBanner
            state={tripGroupMutation.state}
            error={tripGroupMutation.error}
            onRetry={tripGroupMutation.retry}
            onDismiss={tripGroupMutation.reset}
            actionLabel="Move trip to group"
          />
          <RetryableErrorBanner
            state={tripCurrencyMutation.state}
            error={tripCurrencyMutation.error}
            onRetry={tripCurrencyMutation.retry}
            onDismiss={tripCurrencyMutation.reset}
            actionLabel="Update trip currency"
          />

          {activePage === 'ingest'
            ? renderSharedPageScroll(
                <Suspense fallback={<LazyTabFallback label="Loading ingestion…" testID="lazy-ingestion-fallback" />}>
                  <IngestionTab
                    backendUrl={backendUrl}
                    headers={headers}
                    styles={styles}
                    theme={theme}
                    onNavigate={handleHomeNavigate}
                    onAssignmentApplied={handleIngestionAssignmentApplied}
                    onCreateTripFromImport={(itemId, draft) => { if (!userToken) return; setImportTripCreation({ auth: userToken, itemId, draft }); requestPageChange('create-trip'); }}
                    initialReview={returnImportReview?.auth === userToken ? returnImportReview : null}
                    onInitialReviewHandled={() => setReturnImportReview(null)}
                    userRole={userRole}
                  />
                </Suspense>
              )
            : null}

          {activePage === 'cost' ? renderSharedPageScroll(
            <View style={[styles.card, styles.flightsSection]}>
              <View style={styles.sectionHeaderRow}>
                <Text style={styles.sectionTitle}>Cost Report</Text>
                <View style={[styles.row, styles.sectionActions]}>
                  {showCsvControls ? <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Download Cost Details"
                    testID="cost-details-download"
                    style={[styles.button, styles.smallButton]}
                    onPress={async () => {
                      await downloadCsv(convertExpensesToCsv('paid'), 'Who_Paid.csv');
                      await downloadCsv(convertExpensesToCsv('incurred'), 'Who_Spent_Money.csv');
                      track('report_exported', { report: 'cost_csv' }, { tripId: activeTripId });
                    }}
                  >
                    <Text style={styles.buttonText}>Download Cost Details</Text>
                  </TouchableOpacity> : null}
                </View>
              </View>
              <Text style={styles.helperText}>Combined totals by category and user.</Text>
              {allExpenses.some(e => e.conversionStatus === 'unresolved') ? <Text style={styles.helperText}>Totals incomplete: some currency conversions are unavailable.</Text> : null}
              <CostReportTable
                currency={activeTrip?.currency ?? 'USD'}
                rows={costReportRows}
                members={reportableMembers}
                overallShares={ledgerPaidTotals}
                overallCost={overallCost}
                styles={styles}
                formatMemberName={formatMemberName}
              />
              {!isFollowingMode ? (
                <View style={[styles.row, themeStyle('App_4', {  }, _styleTheme)]}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    testID="cost-settle-up"
                    style={[styles.button, styles.smallButton]}
                    onPress={() => requestPageChange('ledger')}
                  >
                    <Text style={styles.buttonText}>Settle Up</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              <CostReportExpenses
                expenses={allExpenses}
                members={groupMembers}
                styles={styles}
                readOnly={isFollowingMode || offlineReadOnly}
                onEditItineraryItem={openItineraryExpenseEditor}
              />
            </View>
          ) : null}

          {(activePage === 'account' || activePage === 'account-fellow-travelers' || activePage === 'account-packing-list' || activePage === 'account-travel-profile' || activePage === 'account-privacy' || activePage === 'account-preferences')
            ? renderSharedPageScroll(
                <AccountTab
                  backendUrl={backendUrl}
                  onLogout={showBottomTabs ? requestLogout : undefined}
                  onOpenAdmin={showBottomTabs && userRole === 'admin' ? () => openAdminSection('overview') : undefined}
                  premiumEnabled={premiumOn}
                  privacy={privacy}
                  userToken={userToken}
                  activePage={activePage}
                  onNavigate={(page) => requestPageChange(page)}
                  accountProfile={accountProfile}
                  plaidEnabled={featureExpenseImportPlaid}
                  aiItineraryGenerationEnabled={featureAiItineraryGeneration}
                  setAccountProfile={setAccountProfile}
                  familyRelationships={familyRelationships}
                  setFamilyRelationships={setFamilyRelationships}
                  fellowTravelers={fellowTravelers}
                  setFellowTravelers={setFellowTravelers}
                  showRelationshipDropdown={showRelationshipDropdown}
                  setShowRelationshipDropdown={setShowRelationshipDropdown}
                  setUserToken={setUserToken}
                  setUserName={setUserName}
                  setUserEmail={setUserEmail}
                  mapApp={mapApp}
                  onChangeMapApp={updateMapPreference}
                  appearancePreference={appearancePreference}
                  onChangeAppearancePreference={updateAppearancePreference}
                  saveSession={saveSessionAsync}
                  headers={headers}
                  jsonHeaders={jsonHeaders}
                  airportOptions={flightAirportOptions}
                  onSearchAirports={fetchFlightAirports}
                  logout={requestLogout}
                  styles={styles}
                  traits={traits}
                  setTraits={setTraits}
                  selectedTraitNames={selectedTraitNames}
                  setSelectedTraitNames={setSelectedTraitNames}
                  traitAge={traitAge}
                  setTraitAge={setTraitAge}
                  traitGender={traitGender}
                  setTraitGender={setTraitGender}
                  newTraitName={newTraitName}
                  setNewTraitName={setNewTraitName}
                  fetchTraits={fetchTraits}
                  fetchTraitProfile={fetchTraitProfile}
                />
              )
            : null}

      {activePage === 'lodging'
        ? renderBoundedPage(
            <LodgingTab
              backendUrl={backendUrl}
              jsonHeaders={jsonHeaders}
              requestHeaders={headers}
              trip={activeTripForHome ?? activeTrip}
              lodgings={lodgings}
              groupMembers={groupMembers}
              defaultPayerId={defaultPayerId}
              styles={styles}
              theme={theme}
              onRefreshLodgings={fetchLodgings}
              onOpenMap={openMaps}
              formatMemberName={formatMemberName}
              payerName={payerName}
              readOnly={isFollowingMode || offlineReadOnly}
              featureStandardizedItemDialogs={featureStandardizedItemDialogs}
              externalEditLodgingId={externalLodgingEditId}
              onExternalEditHandled={handleExternalLodgingEditHandled}
              featureTapToEditTables={featureTapToEditTables}
              featureActivityLodgingCsvImport={featureActivityLodgingCsvImport}
              featureActivityLodgingCsvExport={featureActivityLodgingCsvExport}
              headerBanner={
                featureItineraryDrafts && !offlineReadOnly && (activeTripForHome ?? activeTrip)?.id ? (
                  <InlineDraftProposals
                    backendUrl={backendUrl}
                    headers={headers}
                    tripId={(activeTripForHome ?? activeTrip)!.id}
                    tripCurrency={(activeTripForHome ?? activeTrip)?.currency}
                    currentUserId={userId ?? null}
                    readOnly={isFollowingMode || offlineReadOnly}
                    filter={{ kind: 'booking', bookingKind: 'lodging' }}
                    onTripChanged={handleLodgingsDataChanged}
                  />
                ) : null
              }
            />
          )
        : null}

      {activePage !== 'lodging' && externalLodgingEditId ? (
        <LodgingTab
          backendUrl={backendUrl}
          jsonHeaders={jsonHeaders}
          requestHeaders={headers}
          trip={activeTripForHome ?? activeTrip}
          lodgings={lodgings}
          groupMembers={groupMembers}
          defaultPayerId={defaultPayerId}
          styles={styles}
          theme={theme}
          onOpenMap={openMaps}
          formatMemberName={formatMemberName}
          payerName={payerName}
          externalEditLodgingId={externalLodgingEditId}
          onExternalEditHandled={handleExternalLodgingEditHandled}
          showList={false}
          readOnly={isFollowingMode || offlineReadOnly}
        />
      ) : null}

      {activePage === 'packing'
        ? renderSharedPageScroll(
            <PackingListTable
              backendUrl={backendUrl}
              headers={headers}
              theme={theme}
              tripId={(activeTripForHome ?? activeTrip)?.id ?? activeTripId}
              variant="trip"
              title={`${(activeTripForHome ?? activeTrip)?.name ?? 'Trip'} packing list`}
              allowPrint
              printTitle={`${(activeTripForHome ?? activeTrip)?.name ?? 'Trip'} packing list`}
            />
          )
        : null}

      {activePage === 'car' ? renderSharedPageScroll(
        <>
          {featureItineraryDrafts && !offlineReadOnly && (activeTripForHome ?? activeTrip)?.id ? (
            <InlineDraftProposals
              backendUrl={backendUrl}
              headers={headers}
              tripId={(activeTripForHome ?? activeTrip)!.id}
              tripCurrency={(activeTripForHome ?? activeTrip)?.currency}
              currentUserId={userId ?? null}
              readOnly={isFollowingMode || offlineReadOnly}
              filter={{ kind: 'booking', bookingKind: 'car_rental' }}
              onTripChanged={() => {
                void fetchCarRentals();
                void fetchExpenses();
              }}
            />
          ) : null}
          <CarRentalsPanel
            compactCards={showBottomTabs || Platform.OS !== 'web'}
            carRentals={carRentals}
            carDraft={carDraft}
            setCarDraft={setCarDraft}
            isFollowingMode={isFollowingMode}
            userMembers={groupMembers}
            styles={styles}
            theme={theme}
            externalEditCarRentalId={externalCarRentalEditId}
            onExternalEditHandled={handleExternalCarRentalEditHandled}
            payerName={payerName}
            formatMemberName={formatMemberName}
            onAddCarRental={addCarRental}
            onUpdateCarRental={updateCarRental}
            onRemoveCarRental={removeCarRental}
            onRateCarRental={rateOnCarRental}
            featureTapToEditTables={featureTapToEditTables}
            csvTransfer={{
              backendUrl,
              headers: jsonHeaders,
              tripId: activeTripId,
              tripStart: activeTrip?.startDate ?? null,
              tripEnd: activeTrip?.endDate ?? null,
              enabledImport: featureCarRentalCsvImport,
              enabledExport: featureCarRentalCsvExport,
              onImported: () => { void fetchCarRentals(); },
            }}
          />
        </>
      ) : null}
      {activePage !== 'car' && externalCarRentalEditId ? (
        <CarRentalsPanel
          carRentals={carRentals}
          carDraft={carDraft}
          setCarDraft={setCarDraft}
          isFollowingMode={isFollowingMode || offlineReadOnly}
          userMembers={groupMembers}
          styles={styles}
          theme={theme}
          payerName={payerName}
          formatMemberName={formatMemberName}
          onAddCarRental={addCarRental}
          onUpdateCarRental={updateCarRental}
          onRemoveCarRental={removeCarRental}
          onRateCarRental={rateOnCarRental}
          externalEditCarRentalId={externalCarRentalEditId}
          onExternalEditHandled={handleExternalCarRentalEditHandled}
          showList={false}
        />
      ) : null}

      {(activePage === 'flights' || activePage === 'ground-transfers')
        ? renderSharedPageScroll(
            <>
              {featureItineraryDrafts && !offlineReadOnly && (activeTripForHome ?? activeTrip)?.id ? (
                <InlineDraftProposals
                  backendUrl={backendUrl}
                  headers={headers}
                  tripId={(activeTripForHome ?? activeTrip)!.id}
                  tripCurrency={(activeTripForHome ?? activeTrip)?.currency}
                  currentUserId={userId ?? null}
                  readOnly={isFollowingMode || offlineReadOnly}
                  filter={{ kind: 'booking', bookingKind: 'transfer' }}
                  onTripChanged={handleFlightsDataChanged}
                />
              ) : null}
              <FlightsTab
                pasteParsingAllowed={parsingAccess?.pasteParsing === true}
                activities={tours}
                key={activePage}
                lodgings={lodgings}
                mapApp={mapApp}
                transferScope={activePage === 'ground-transfers' ? 'ground' : 'flights'}
                compactTransferCards={showBottomTabs || (activePage === 'ground-transfers' && Platform.OS !== 'web')}
                backendUrl={backendUrl}
                userToken={userToken}
                activeTripId={activeTripId}
                flights={flights}
                setFlights={setFlights}
                groupMembers={groupMembers}
                defaultPayerId={defaultPayerId}
                formatMemberName={formatMemberName}
                payerName={payerName}
                headers={headers}
                jsonHeaders={jsonHeaders}
                findActiveTrip={getActiveTrip}
                fetchGroupMembersForActiveTrip={async () => {
                  await fetchGroupMembersForActiveTrip();
                }}
                styles={styles}
                theme={theme}
                airportOptions={flightAirportOptions}
                onSearchAirports={fetchFlightAirports}
                externalEditFlightId={externalFlightEditId}
                onDataChanged={handleFlightsDataChanged}
                onExternalEditHandled={handleExternalEditHandled}
                showList={true}
                readOnly={isFollowingMode || offlineReadOnly}
                featureTapToEditTables={featureTapToEditTables}
                featureGroundTransferCsvImport={featureGroundTransferCsvImport}
                featureGroundTransferCsvExport={featureGroundTransferCsvExport}
              />
            </>
          )
        : null}
      {activePage !== 'flights' && activePage !== 'ground-transfers' && externalFlightEditId ? (
        <FlightsTab
          pasteParsingAllowed={parsingAccess?.pasteParsing === true}
          activities={tours}
          mapApp={mapApp}
          lodgings={lodgings}
          backendUrl={backendUrl}
          userToken={userToken}
          activeTripId={activeTripId}
          flights={flights}
          setFlights={setFlights}
          groupMembers={groupMembers}
          defaultPayerId={defaultPayerId}
          formatMemberName={formatMemberName}
          payerName={payerName}
          headers={headers}
          jsonHeaders={jsonHeaders}
          findActiveTrip={getActiveTrip}
          fetchGroupMembersForActiveTrip={async () => {
            await fetchGroupMembersForActiveTrip();
          }}
          styles={styles}
          theme={theme}
          airportOptions={flightAirportOptions}
          onSearchAirports={fetchFlightAirports}
          externalEditFlightId={externalFlightEditId}
          onDataChanged={handleFlightsDataChanged}
          onExternalEditHandled={handleExternalEditHandled}
          showList={false}
          readOnly={isFollowingMode || offlineReadOnly}
        />
      ) : null}
      {activePage === 'trips' ? renderSharedPageScroll(
            <View style={styles.card}>
              <View style={styles.row}>
                <Text style={styles.sectionTitle}>Trips</Text>
                <TouchableOpacity
                  style={[styles.button, styles.smallButton, themeStyle('App_5', {  }, _styleTheme)]}
                  onPress={() => requestPageChange('create-trip')}
                >
                  <Text style={styles.buttonText}>Open Wizard</Text>
                </TouchableOpacity>
              </View>
              {(() => {
                const inviteEmails = groups.flatMap((g) => (g.invites ?? []).map((inv) => inv.inviteeEmail));
                if (!inviteEmails.length) return null;
                return (
                  <View style={[styles.row, themeStyle('App_6', {  }, _styleTheme)]}>
                    <Text style={styles.helperText}>Pending invites:</Text>
                    {inviteEmails.map((email) => (
                      <View key={email} style={[styles.memberPill, themeStyle('App_7', {  }, _styleTheme)]}>
                        <Text style={[styles.cellText, themeStyle('App_8', {  }, _styleTheme)]} numberOfLines={1} ellipsizeMode="middle">{email}</Text>
                      </View>
                    ))}
                  </View>
                );
              })()}
              <View style={styles.addRow}>
                <TextInput
                  placeholder="Trip name"
                  style={[styles.input, styles.inlineInput]}
                  value={newTripName}
                  onChangeText={setNewTripName}
                />
                <View style={[styles.input, styles.inlineInput, styles.dropdown]}>
                  <TouchableOpacity onPress={() => setShowTripGroupDropdown((s) => !s)}>
                    <Text style={styles.cellText}>
                      {newTripGroupId
                        ? groupById.get(newTripGroupId)?.name ?? 'Select group'
                        : 'Select group'}
                    </Text>
                  </TouchableOpacity>
                  {showTripGroupDropdown && (
                    <View style={styles.dropdownList}>
                      {groups.map((g) => (
                        <DropdownOptionButton
                          key={g.id}
                          styles={styles}
                          onPress={() => {
                            setNewTripGroupId(g.id);
                            setShowTripGroupDropdown(false);
                          }}
                        >
                          <Text style={styles.cellText}>{g.name}</Text>
                        </DropdownOptionButton>
                      ))}
                    </View>
                  )}
                </View>
                <TouchableOpacity style={[styles.button, styles.smallButton]} onPress={createTrip}>
                  <Text style={styles.buttonText}>Create</Text>
                </TouchableOpacity>
              </View>
              <Text style={styles.helperText}>Choose a group to associate this trip.</Text>
              <View style={themeStyle('App_9', {  }, _styleTheme)}>
                {trips.map((trip) => (
                  <View key={trip.id} style={styles.groupRow}>
                    <View style={themeStyle('App_10', {  }, _styleTheme)}>
                      <Text style={styles.flightTitle}>{trip.name}</Text>
                      <Text style={styles.helperText}>Created: {formatDateLong(trip.createdAt)}</Text>
                      {(() => {
                        const group = groupById.get(trip.groupId);
                        const pending = group?.invites ?? [];
                        if (!pending.length) return null;
                        return (
                          <Text style={styles.helperText}>
                            Pending invites: {pending.map((p) => p.inviteeEmail).join(', ')}
                          </Text>
                        );
                      })()}
                    </View>
                    <View style={[styles.input, styles.inlineInput, styles.dropdown, themeStyle('App_11', {  }, _styleTheme)]}>
                      <TouchableOpacity onPress={() => setTripDropdownOpenId((prev) => (prev === trip.id ? null : trip.id))}>
                        <Text style={styles.cellText}>{trip.groupName}</Text>
                      </TouchableOpacity>
                      {tripDropdownOpenId === trip.id && (
                        <View style={styles.dropdownList}>
                          {groups.map((g) => (
                            <DropdownOptionButton
                              key={g.id}
                              styles={styles}
                              onPress={() => changeTripGroup(trip.id, g.id)}
                            >
                              <Text style={styles.cellText}>{g.name}</Text>
                            </DropdownOptionButton>
                          ))}
                        </View>
                      )}
                    </View>
                    <TouchableOpacity
                      style={[styles.button, styles.smallButton]}
                      onPress={() => {
                        handleSelectOwnedTrip(trip.id);
                        requestPageChange('overview');
                        setOverviewEditSignal((prev) => prev + 1);
                      }}
                    >
                      <Text style={styles.buttonText}>Edit</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.button, styles.dangerButton]}
                      onPress={() => confirmDeleteTrip(trip)}
                    >
                      <Text style={styles.dangerButtonText}>Delete</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {activePage === 'overview'
            ? renderBoundedPage(
              <View style={themeStyle('App_layout1', {  }, _styleTheme)}>
                <OverviewTab
                  useBottomAddMenu={showBottomTabs}
                  autoOpenAdd={pendingItineraryAdd}
                  onAutoOpenAddHandled={handleOverviewAutoOpenAddHandled}
                  featureDayPlanCsvImport={featureDayPlanCsvImport}
                  featureDayPlanCsvExport={featureDayPlanCsvExport}
                  onOpenShareTrip={activeTrip?.id && !isFollowingMode ? handleOpenShareTrip : undefined}
                  backendUrl={backendUrl}
                  headers={headers}
                  jsonHeaders={jsonHeaders}
                  trip={activeTripForHome ?? activeTrip}
                  group={activeGroup}
                  attendees={groupMembers}
                  flights={flights}
                  lodgings={lodgings}
                  tours={tours}
                  carRentals={carRentals}
                  defaultPayerId={defaultPayerId}
                  styles={styles}
                  mapApp={mapApp}
                  temperatureUnit={accountProfile.temperatureUnit}
                  aiItineraryPending={Boolean(activeTripId && asyncItineraryByTrip[activeTripId]?.status === 'pending')}
                  aiItineraryStageLabel={activeTripId ? asyncItineraryByTrip[activeTripId]?.stageLabel ?? null : null}
                  aiItineraryStageDetail={activeTripId ? asyncItineraryByTrip[activeTripId]?.stageDetail ?? null : null}
                  aiItineraryEtaSeconds={activeTripId ? asyncItineraryByTrip[activeTripId]?.etaSeconds ?? null : null}
                  aiItineraryFailedMessage={
                    activeTripId && asyncItineraryByTrip[activeTripId]?.status === 'failed'
                      ? asyncItineraryByTrip[activeTripId]?.error ?? 'generation failed'
                      : null
                  }
                  onRetryAiItinerary={retryAiItinerary}
                  onGenerateAiItinerary={featureAiItineraryGeneration ? generateAiItinerary : undefined}
                  onDismissAiItineraryError={dismissAiItineraryError}
                  onCancelAiItinerary={cancelAiItinerary}
                  aiItineraryGenerationAllowed={aiItineraryGenerationAllowed}
                  editSignal={overviewEditSignal}
                  goToDay1Signal={goToDay1Signal}
                  onUpdateCurrency={updateTripCurrencyStable}
                  onOpenAddress={openMaps}
                  onRefreshTrips={fetchTrips}
                  onRefreshGroups={fetchGroups}
                  onRefreshGroupMembers={refreshGroupMembersForOverview}
                  onFlightDataChanged={handleFlightsDataChanged}
                  onLodgingDataChanged={handleLodgingsDataChanged}
                  onTourDataChanged={handleToursDataChanged}
                  onCarRentalDataChanged={fetchCarRentals}
                  onAddCarRental={addCarRentalFromOverview}
                  onUpdateCarRental={updateCarRental}
                  openFlightInFlightsTab={openFlightInFlightsTab}
                  openLodgingDetails={openLodgingDetailsFromOverview}
                  theme={theme}
                  userTier={accountProfile.tierKey}
                  documentImportAllowed={parsingAccess?.documentImport === true}
                  readOnly={isFollowingMode || offlineReadOnly}
                  featureStandardizedItemDialogs={featureStandardizedItemDialogs}
                  featureCoverPhotoFallbackV2={featureCoverPhotoFallbackV2}
                  featureItineraryReactions={featureItineraryReactions}
                  featureItineraryItemKinds={featureItineraryItemKinds}
                  featureItineraryDocumentImport={featureItineraryDocumentImport}
                  featureItineraryDrafts={featureItineraryDrafts && !offlineReadOnly}
                  onOpenDraftHistory={!isFollowingMode ? handleOpenDraftHistory : undefined}
                  draftHistoryRefreshSignal={draftHistoryRefreshSignal}
                  currentUserId={userId ?? null}
                  openDraftLink={openDraftLink && openDraftLink.tripId === (activeTripForHome ?? activeTrip)?.id ? openDraftLink : null}
                  onOpenDraftLinkHandled={handleOverviewOpenDraftLinkHandled}
                  cachedItinerary={offlineReadOnly ? offlineItineraries[(activeTripForHome ?? activeTrip)?.id ?? activeTripId ?? ''] ?? null : undefined}
                  onItineraryCacheChange={cacheItineraryForOfflineUse}
                />
              </View>
              )
            : null}

          {activePage === 'follow'
            ? renderSharedPageScroll(
                <FollowTab
                  backendUrl={backendUrl}
                  userToken={userToken}
                  trips={trips}
                  headers={headers}
                  followInviteCode={followInviteCode}
                  setFollowInviteCode={setFollowInviteCode}
                  followLoading={followLoading}
                  setFollowLoading={setFollowLoading}
                  followError={followError}
                  setFollowError={setFollowError}
                  followedTrips={followedTrips}
                  setFollowedTrips={setFollowedTrips}
                  followCodes={followCodes}
                  setFollowCodes={setFollowCodes}
                  followCodeLoading={followCodeLoading}
                  setFollowCodeLoading={setFollowCodeLoading}
                  followCodeError={followCodeError}
                  setFollowCodeError={setFollowCodeError}
                  followCodePayloads={followCodePayloads}
                  setFollowCodePayloads={setFollowCodePayloads}
                  styles={styles}
                  logout={requestLogout}
                  onOpenFollowedTrip={(tripId) => handleSelectFollowedTrip(tripId, 'following')}
                />
              )
            : null}

          {activePage === 'following'
            ? renderSharedPageScroll(
                <FollowingTab
                  backendUrl={backendUrl}
                  headers={headers}
                  followedTrips={followedTrips}
                  styles={styles}
                  onRequireLogin={logout}
                  selectedTripId={selectedFollowedTripId}
                  onSelectTrip={(tripId) => {
                    if (tripId) handleSelectFollowedTrip(tripId, 'following');
                    else setSelectedFollowedTripId(null);
                  }}
                  onUnfollowTrip={handleUnfollowTrip}
                />
              )
            : null}

        </View>
      ) : pendingOfflineUnlock ? (
        <OfflineUnlockScreen
          name={pendingOfflineUnlock.session.name}
          isUnlocking={offlineUnlocking}
          message={offlineUnlockMessage}
          onUnlock={unlockCachedTrips}
          styles={styles}
        />
      ) : showAuthForm ? (
        <ScrollView
          style={styles.signedOutScroll}
          contentContainerStyle={[styles.signedOutScrollContent, iosSafariContentInsetStyle]}
        >
          <TouchableOpacity
            onPress={() => setShowAuthForm(false)}
            accessibilityRole="button"
            testID="auth-form-back-to-landing"
            style={themeStyle('App_12', {  }, _styleTheme)}
          >
            <IconText style={themeStyle('App_13', { theme: theme }, _styleTheme)}>
              {'← Back'}
            </IconText>
          </TouchableOpacity>
          <AuthForm
            authMode={authMode}
            setAuthMode={setAuthMode}
            authForm={authForm}
            setAuthForm={setAuthForm}
            showResendConfirmation={showResendConfirmation}
            setShowResendConfirmation={setShowResendConfirmation}
            resendConfirmationLoading={resendConfirmationLoading}
            resendConfirmationEmail={resendConfirmationEmail}
            requestPasswordReset={forgotPassword}
            passwordResetLoading={passwordResetLoading}
            authErrorMessage={authErrorMessage}
            loginWithPassword={loginWithPassword}
            register={register}
            loginWithGoogle={loginWithGoogle}
            loginWithApple={loginWithApple}
            appleOAuthEnabled={appleOAuthEnabled}
            backendUrl={backendUrl}
            styles={styles}
          />
        </ScrollView>
      ) : (
        <LandingPage
          theme={theme}
          logoSource={TOP_BANNER_ICON}
          backendUrl={backendUrl}
          onLogin={() => {
            setAuthMode('login');
            setShowAuthForm(true);
          }}
          onCreateAccount={() => {
            setAuthMode('register');
            setShowAuthForm(true);
          }}
          onLoginWithGoogle={loginWithGoogle}
          onLoginWithApple={loginWithApple}
          appleOAuthEnabled={appleOAuthEnabled}
        />
      )}
      {userToken && requirePasswordSetup ? (
        <View style={styles.wizardOverlay}>
          <View style={[styles.wizardModal, styles.pendingInviteModal]}>
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Set Your Password</Text>
              <Text style={styles.helperText}>
                This account doesn't have a password yet. Set one now to finish account setup.
              </Text>
              <PasswordField
                label="New password"
                styles={styles}
                testID="initial-password"
                style={styles.input}
                placeholder="New password"
                autoComplete="new-password"
                textContentType="newPassword"
                nativeID="new-password"
                value={passwordSetupForm.newPassword}
                onChangeText={(text: string) => setPasswordSetupForm((p) => ({ ...p, newPassword: text }))}
              />
              <PasswordField
                label="Confirm new password"
                styles={styles}
                testID="initial-password-confirm"
                style={styles.input}
                placeholder="Confirm new password"
                autoComplete="new-password"
                textContentType="newPassword"
                nativeID="new-password-confirm"
                value={passwordSetupForm.newPasswordConfirm}
                onChangeText={(text: string) => setPasswordSetupForm((p) => ({ ...p, newPasswordConfirm: text }))}
              />
              <TouchableOpacity
                style={[styles.button, passwordSetupLoading && styles.buttonDisabled]}
                onPress={completeInitialPasswordSetup}
                disabled={passwordSetupLoading}
              >
                <Text style={styles.buttonText}>{passwordSetupLoading ? 'Saving…' : 'Set Password'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}
      {userToken && !requirePasswordSetup && ageVerificationRequired ? (
        <AgeVerificationDialog
          visible
          styles={styles}
          theme={theme}
          backendUrl={backendUrl}
          token={userToken}
          onVerified={() => {
            setAgeVerificationRequired(false);
            // The profile request was refused before the date of birth was saved; load it now.
            void loadAccountProfile();
          }}
          onSignOut={requestLogout}
        />
      ) : null}
      {userToken && !requirePasswordSetup && ageVerificationRequired === false ? (
        <PrivacyChoiceDialog privacy={privacy} backendUrl={backendUrl} token={userToken} theme={theme} />
      ) : null}
      <PremiumTrialWelcomeDialog
        visible={Boolean(userToken && premiumTrialWelcomeVisible && trialUpsellAllowed && arePremiumTrialsEnabled())}
        styles={styles}
        onViewPlans={openPremiumPlansFromWelcome}
        onDismiss={dismissPremiumTrialWelcome}
      />
      <PremiumPlanComparisonDialog
        visible={Boolean(userToken && premiumPlanComparisonVisible && premiumOn && arePremiumTrialsEnabled())}
        backendUrl={backendUrl}
        token={userToken}
        styles={styles}
        onMaybeLater={dismissPremiumPlanComparison}
      />
      {userToken ? (
        <PendingInvitesModal
          visible={pendingInviteModalOpen && !ageVerificationRequired}
          onClose={() => setPendingInviteModalOpen(false)}
          invites={invites}
          pendingTripShareInvites={pendingTripShareInvites}
          pendingFollowCode={pendingFollowCode}
          acceptInvite={acceptInvite}
          rejectInvite={rejectInvite}
          acceptPendingTripShareInvite={acceptPendingTripShareInvite}
          rejectPendingTripShareInvite={rejectPendingTripShareInvite}
          acceptPendingFollowCode={acceptPendingFollowCode}
          rejectPendingFollowCode={rejectPendingFollowCode}
          styles={styles}
        />
      ) : null}
      {userToken ? (
        <ShareTripModal
          visible={shareTripModalOpen}
          backendUrl={backendUrl}
          headers={headers}
          trip={activeTrip}
          styles={styles}
          onClose={() => setShareTripModalOpen(false)}
        />
      ) : null}
      {userToken ? (
        <IncomingShareModal
          backendUrl={backendUrl}
          headers={headers}
          onImported={() => setActivePage('ingest')}
          trips={trips}
          activeTripId={
            !isFollowingMode && (PHOTO_SHARE_TRIP_PAGES.has(activePage) || activeTripId === chosenOwnedTripId)
              ? activeTripId : null
          }
          styles={styles}
          theme={theme}
        />
      ) : null}
      <ActivityRecapDialog
        visible={Boolean(activityRecapTarget)}
        activity={activityRecapTarget}
        styles={styles}
        theme={theme}
        onClose={() => setActivityRecapTarget(null)}
        onSave={saveActivityRecap}
        onAddMedia={addActivityRecapMedia}
      />
      {userToken && isTripWizardOpen ? (
        <View style={styles.wizardOverlay}>
          <View style={styles.wizardModal}>
            <CreateTripWizard
              initialDraft={importTripCreation?.auth === userToken ? importTripCreation.draft : null}
              backendUrl={backendUrl}
              userToken={userToken}
              headers={headers}
              traits={traits}
              airportOptions={flightAirportOptions}
              onSearchAirports={fetchFlightAirports}
              styles={styles}
              theme={theme}
              onCancel={() => { const backToImports = importTripCreation?.auth === userToken; setImportTripCreation(null); if (backToImports) { setPageForwardHistory([]); setActivePage('ingest'); } else closeTripWizard(); }}
              onTripCreated={onTripCreated}
              onAiItineraryQueued={onAiItineraryQueued}
              onUnauthorized={logout}
              onWizardCarRentals={setCarRentals}
              currentUserName={userName}
              currentUserEmail={userEmail}
              featureQuickStartTripWizard={featureQuickStartTripWizard}
              aiItineraryGenerationAllowed={aiItineraryGenerationAllowed}
            />
          </View>
        </View>
      ) : null}
      <PermissionDeniedModal styles={styles} />
      <KeyboardAwareModal visible={draftHistoryOpen && Boolean(activeTripId) && featureItineraryDrafts && !isFollowingMode} animationType="slide" onRequestClose={() => setDraftHistoryOpen(false)}>
        <ScrollView style={styles.card}>
          <Text style={styles.sectionTitle}>Itinerary drafts</Text>
          <TouchableOpacity accessibilityRole="button" testID="draft-history-close" style={[styles.button, styles.smallButton]} onPress={() => setDraftHistoryOpen(false)}><Text style={styles.buttonText}>Close</Text></TouchableOpacity>
          {draftHistoryOpen && activeTripId ? <ItineraryDraftsPanel key={activeTripId} backendUrl={backendUrl} headers={headers} tripId={activeTripId} currentUserId={userId ?? null} historyOnly onTripChanged={() => { setDraftHistoryRefreshSignal(value => value + 1); fetchTrips(); fetchFlights(); fetchLodgings(); fetchTours(); fetchCarRentals(); fetchExpenses(); }} /> : null}
        </ScrollView>
      </KeyboardAwareModal>
      {lodgingToDelete ? (
        <ConfirmDialog
          visible={true}
          title="Delete Lodging"
          message={`Are you sure you want to delete ${lodgingToDelete.name}? This cannot be undone.`}
          onConfirm={() => {
            deleteLodging(lodgingToDelete.id);
            setLodgingToDelete(null);
          }}
          onCancel={() => setLodgingToDelete(null)}
          styles={styles}
        />
      ) : null}
      {tripToDelete ? (
        <ConfirmDialog
          visible={true}
          title={tripToDelete.isLastTraveler ? 'Delete Trip Permanently' : 'Leave Trip'}
          message={
            tripToDelete.isLastTraveler
              ? `You're the last traveler on "${tripToDelete.name}". Deleting it will permanently remove the trip and everything in it — flights, lodging, activities, itineraries, expenses, and messages — for everyone. This cannot be undone.`
              : `Are you sure you want to leave "${tripToDelete.name}"? You'll be removed from this trip, but it will remain for the other travelers.`
          }
          confirmLabel={tripToDelete.isLastTraveler ? 'Delete Trip' : 'Leave Trip'}
          onConfirm={runTripDelete}
          onCancel={dismissTripDelete}
          busy={tripDeleteBusy}
          busyLabel={tripToDelete.isLastTraveler ? 'Deleting…' : 'Leaving…'}
          errorMessage={tripDeleteError}
          styles={styles}
          testID="trip-delete-confirm-dialog"
          useNativeModal
        />
      ) : null}
      {showLodgingDetails && selectedLodging ? (
        <LodgingDetailsDialog
          visible={showLodgingDetails}
          lodging={selectedLodging}
          attendees={groupMembers}
          backendUrl={backendUrl}
          requestHeaders={headers}
          styles={styles}
          theme={theme}
          readOnly={isFollowingMode || offlineReadOnly}
          payerName={payerName}
          travelerName={payerName}
          onClose={() => setShowLodgingDetails(false)}
          onEdit={() => {
            if (!selectedLodging) return;
            setShowLodgingDetails(false);
            // openLodgingEditor(selectedLodging);
          }}
          onDelete={() => {
            if (selectedLodging) {
              setLodgingToDelete(selectedLodging);
            }
          }}
          onOpenMap={openMaps}
        />
      ) : null}
      {showBottomTabs ? (
        <BottomTabBar
          theme={theme}
          activePage={activePage}
          leftTabs={[{ page: 'home', label: 'Home', icon: 'home' }, { page: 'overview', label: 'Itinerary', icon: 'itinerary' }]}
          rightTabs={[{ page: 'blog', label: 'Blog', icon: 'blog' }, { page: 'account', label: 'Profile', icon: 'profile' }]}
          addOptions={bottomTabAddOptions}
          addTitle={activePage === 'overview' ? 'Add to this day' : activeTrip?.name ? `Add to ${activeTrip.name}` : 'Add to trip'}
          onNavigate={(page) => requestPageChange(page as Page)}
          onChooseAdd={handleChooseAdd}
          bottomInset={safeAreaInsets.bottom}
        />
      ) : null}
      <ChatOverlay
        notificationRequest={chatNotificationRequest}
        userToken={userToken}
        activeTripId={activeTripId}
        userId={userId ?? null}
        userName={userName ?? null}
        theme={theme}
        dockedTop={showBottomTabs && activePage === 'blog' ? safeAreaInsets.top + 10 : null}
      />
      {/* Native has no on-device inference story yet (no WebGPU) -- this stays
          web-only until that's solved (Phase 4), rather than showing a FAB
          whose panel can only ever say "not available here" on native. */}
      {userToken && aiAssistantGuideAllowed && Platform.OS === 'web' ? (
        <AssistantChat
          theme={theme}
          userId={userId ?? null}
          actionsAllowed={aiAssistantActionsAllowed}
          activities={tours}
          dispatchContext={{ backendUrl, jsonHeaders, activeTripId, defaultPayerId }}
        />
      ) : null}
      <OfflineSavePanel controller={offlineSave} theme={theme} />
    </SafeAreaView>
    </KeyboardViewport>
      </ChatProvider>
    </PresenceProvider>
    </FloatingInsetContext.Provider>
  );

  const renderAdminScreen = (section: AdminSectionRoute) => (
    <Suspense fallback={<LazyTabFallback label="Loading admin…" testID="lazy-admin-fallback" />}>
      <AdminTab
        backendUrl={backendUrl}
        headers={headers}
        initialSection={section}
        onSectionChange={(nextSection) => {
          if (nextSection === 'user-detail') return;
          openAdminSection(nextSection as AdminSectionRoute);
        }}
      />
    </Suspense>
  );

  const renderAdminAiOpsScreen = (aiOpsSection: AiOpsSectionRoute) => (
    <Suspense fallback={<LazyTabFallback label="Loading admin…" testID="lazy-admin-fallback" />}>
      <AdminTab
        backendUrl={backendUrl}
        headers={headers}
        initialSection="ai-ops"
        initialAiOpsSection={aiOpsSection}
        onSectionChange={(nextSection) => {
          if (nextSection === 'user-detail') return;
          openAdminSection(nextSection as AdminSectionRoute);
        }}
        onAiOpsSectionChange={(nextSection) => {
          const screen = aiOpsScreenBySection[nextSection as AiOpsSectionRoute];
          if (screen && navigationRef.isReady()) {
            navigationRef.navigate(screen as any);
          }
        }}
      />
    </Suspense>
  );

  return (
    <ScreenCacheProvider userId={userId} environment={backendUrl} token={userToken}>
    <CalendarPreferenceContext.Provider value={accountProfile.calendarPreference ?? 'google'}>
    <ThemeProvider theme={theme}>
    <NavigationContainer
      ref={navigationRef}
      linking={linking}
      documentTitle={{
        enabled: Platform.OS === 'web',
        formatter: () => WEB_DOCUMENT_TITLE,
      }}
    >
      <RootStack.Navigator>
        <RootStack.Screen name="Main" options={{ headerShown: false }}>
          {() => mainWorkspace}
        </RootStack.Screen>
        <RootStack.Group
          screenOptions={{
            headerShown: true,
            headerBackTitle: 'Back',
          }}
        >
          <RootStack.Screen
            name="AdminOverview"
            options={{ title: 'Admin' }}
          >
            {() => renderAdminScreen('overview')}
          </RootStack.Screen>
          <RootStack.Screen
            name="AdminUsers"
            options={{ title: 'Admin Users' }}
          >
            {() => renderAdminScreen('users')}
          </RootStack.Screen>
          <RootStack.Screen
            name="AdminTiers"
            options={{ title: 'Admin Tiers' }}
          >
            {() => renderAdminScreen('tiers')}
          </RootStack.Screen>
          <RootStack.Screen
            name="AdminFeatures"
            options={{ title: 'Admin Features' }}
          >
            {() => renderAdminScreen('features')}
          </RootStack.Screen>
          <RootStack.Screen
            name="AdminUserData"
            options={{ title: 'Admin User Data' }}
          >
            {() => renderAdminScreen('user-data')}
          </RootStack.Screen>
          <RootStack.Screen
            name="AdminAuditLog"
            options={{ title: 'Admin Audit Log' }}
          >
            {() => renderAdminScreen('audit-log')}
          </RootStack.Screen>
          <RootStack.Screen
            name="AdminBilling"
            options={{ title: 'Admin Billing' }}
          >
            {() => renderAdminScreen('billing')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsOverview" options={{ title: 'AI Operations' }}>
            {() => renderAdminAiOpsScreen('overview')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsProviders" options={{ title: 'AI Providers' }}>
            {() => renderAdminAiOpsScreen('providers')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsExperiments" options={{ title: 'AI Experiments' }}>
            {() => renderAdminAiOpsScreen('experiments')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsRecommendations" options={{ title: 'AI Recommendations' }}>
            {() => renderAdminAiOpsScreen('recommendations')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsCaptures" options={{ title: 'AI Captures' }}>
            {() => renderAdminAiOpsScreen('captures')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsParserQuality" options={{ title: 'Parser Quality' }}>
            {() => renderAdminAiOpsScreen('parser-quality')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsShadowReplay" options={{ title: 'Shadow Replay' }}>
            {() => renderAdminAiOpsScreen('shadow-replay')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsExecutive" options={{ title: 'Executive Dashboard' }}>
            {() => renderAdminAiOpsScreen('executive')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsRuntimeSettings" options={{ title: 'AI Runtime Settings' }}>
            {() => renderAdminAiOpsScreen('runtime-settings')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsItineraryInstructions" options={{ title: 'Itinerary Instructions' }}>
            {() => renderAdminAiOpsScreen('itinerary-instructions')}
          </RootStack.Screen>
          <RootStack.Screen name="AdminAiOpsAiAuditLog" options={{ title: 'AI Audit Log' }}>
            {() => renderAdminAiOpsScreen('ai-audit-log')}
          </RootStack.Screen>
        </RootStack.Group>
      </RootStack.Navigator>
    </NavigationContainer>
    </ThemeProvider>
    </CalendarPreferenceContext.Provider>
    </ScreenCacheProvider>
  );
};

const App: React.FC = () => {
  const openAdminSection = useCallback((section: AdminSectionRoute) => {
    const screen = adminScreenBySection[section];
    if (screen && navigationRef.isReady()) {
      navigationRef.navigate(screen);
    }
  }, []);

  // Checked before anything session/auth-related mounts — a public blog reader needs none of it,
  // and must render the same way whether or not the visitor happens to have a session.
  const publicBlogParams = useMemo(
    () => (Platform.OS === 'web' && typeof window !== 'undefined' ? parsePublicBlogPath(window.location.pathname) : null),
    []
  );
  const publicProfileParams = useMemo(
    () => (Platform.OS === 'web' && typeof window !== 'undefined' ? parsePublicProfilePath(window.location.pathname) : null),
    []
  );

  if (publicBlogParams) {
    return (
      <RootErrorBoundary>
        <PublicTripBlogPage username={publicBlogParams.username} tripSlug={publicBlogParams.tripSlug} />
      </RootErrorBoundary>
    );
  }

  if (publicProfileParams) {
    return (
      <RootErrorBoundary>
        <PublicProfilePage handle={publicProfileParams.handle} />
      </RootErrorBoundary>
    );
  }

  return (
    <RootErrorBoundary>
      <AppShell
        initialAdminSection="overview"
        onOpenAdminSection={openAdminSection}
      />
    </RootErrorBoundary>
  );
};


export default App;
