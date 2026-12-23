import { ConnectedAppsSection } from './oauthConsent';
import { AssistantSetupSection } from './agentAccess';
import { areScreenReadsPaused } from '../cache/screenSession';
import { screenFetch as fetch } from '../cache/screenFetch';
import { themeStyle, getAppTheme } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { isCalendarApp } from '../utils/calendarEvents';
import React, { useEffect, useState } from 'react';
import BlogAiDraftSection from '../components/BlogAiDraftSection';
import { AccountPrivacySettings } from '../components/PrivacySettings';
import type { PrivacyController } from '../hooks/usePrivacyConsent';
import { Platform, Pressable, StyleSheet, Text, TouchableOpacity, View, useColorScheme, Linking } from 'react-native';
import { type MapApp, isMapApp } from '../utils/mapLinks';
import { type AppearancePreference, isAppearancePreference } from '../utils/appearancePreference';
import { type TemperatureUnit, normalizeTemperatureUnit } from '../utils/temperatureUnit';
import { isAgeVerificationRequiredBody } from '../utils/ageVerificationRequired';
import FamilyRelationships from './FamilyRelationships';
import AccountTraits from './AccountTraits';
import AccountProfileManagement from './AccountProfileManagement';
import BlogPublicDefaultToggle from '../components/BlogPublicDefaultToggle';
import BlockedPeopleSection from '../components/BlockedPeopleSection';
import AudienceListsSection from '../components/AudienceListsSection';
import BlogFollowsSection from '../components/BlogFollowsSection';
import SavedPlacesSection from '../components/SavedPlacesSection';
import PackingListTable from '../components/PackingListTable';
import PremiumSubscriptionPanel from '../components/PremiumSubscriptionPanel';
import { useBillingStatus } from '../hooks/useBillingStatus';
import { fetchBillingPlans, type PlanInfo } from '../utils/billing';

import { type Trait } from './traits';
import { isTimeFormat, type TimeFormat } from '../utils/timeFormat';

type Setter<T> = React.Dispatch<React.SetStateAction<T>>;

export interface AccountProfile {
  firstName: string;
  lastName: string;
  email: string;
  homeAddress: string;
  preferredAirport: string;
  mapPreference?: MapApp;
  calendarPreference?: 'google' | 'apple';
  appearancePreference: AppearancePreference;
  temperatureUnit: TemperatureUnit;
  timeFormat?: TimeFormat;
  entitlements?: {
    costTracking?: boolean;
    receiptScanning?: boolean;
  };
  tierKey?: string;
  /** The master `premium` feature flag; false hides every Premium surface. */
  premiumEnabled?: boolean;
  /** Which Premium parsing features this account can use now (server-decided). */
  parsingAccess?: Partial<Record<'pasteParsing' | 'documentImport' | 'fileUpload' | 'emailForwarding' | 'gmailImport' | 'autoAssign', boolean>>;
}

export interface FellowTraveler {
  id: string;
  firstName: string;
  lastName: string;
  email?: string | null;
  createdAt: string;
}

type Styles = ReturnType<typeof StyleSheet.create>;

type Headers = Record<string, string>;

interface FetchAccountProfileParams {
  backendUrl: string;
  token?: string | null;
  logout: () => void;
  setAccountProfile: Setter<AccountProfile>;
  setMapPreference?: (pref: MapApp) => void;
  setAppearancePreference?: (pref: AppearancePreference) => void;
  setUserName: Setter<string | null>;
  setUserEmail: Setter<string | null>;
}

export type FetchAccountProfileResult = {
  ok: boolean;
  entitlements?: AccountProfile['entitlements'];
  // The account has no date of birth yet; the session is still valid.
  ageVerificationRequired?: boolean;
};

export const fetchAccountProfile = async ({
  backendUrl,
  token,
  logout,
  setAccountProfile,
  setMapPreference,
  setAppearancePreference,
  setUserName,
  setUserEmail,
}: FetchAccountProfileParams): Promise<FetchAccountProfileResult> => {
  if (!token) return { ok: false };
  try {
    const res = await fetch(`${backendUrl}/api/account`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 403) {
      // A missing date of birth is answered with 403 too, but the session is fine: the
      // date-of-birth prompt handles it. Signing out here bounced users back to login.
      const body = await res.clone().json().catch(() => null);
      if (isAgeVerificationRequiredBody(body)) return { ok: false, ageVerificationRequired: true };
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      logout();
      return { ok: false };
    }
    if (!res.ok) return { ok: false };
    const data = await res.json();
    const fullName = `${data.firstName ?? ''} ${data.lastName ?? ''}`.trim() || data.email || 'Traveler';
    const mapPreference = isMapApp(data.mapPreference) ? data.mapPreference : undefined;
    const appearancePreference = isAppearancePreference(data.appearancePreference) ? data.appearancePreference : undefined;
    const temperatureUnit = normalizeTemperatureUnit(data.temperatureUnit);
    const preserveDraft = areScreenReadsPaused(backendUrl, token);
    if (!preserveDraft && mapPreference && setMapPreference) setMapPreference(mapPreference);
    if (!preserveDraft && appearancePreference && setAppearancePreference) setAppearancePreference(appearancePreference);
    setAccountProfile((prev) => ({
      firstName: data.firstName ?? '',
      lastName: data.lastName ?? '',
      email: data.email ?? '',
      homeAddress: data.homeAddress ?? '',
      preferredAirport: data.preferredAirport ?? '',
      mapPreference: mapPreference ?? prev.mapPreference ?? 'google',
      calendarPreference: isCalendarApp(data.calendarPreference) ? data.calendarPreference : 'google',
      appearancePreference: appearancePreference ?? prev.appearancePreference ?? 'auto',
      temperatureUnit,
      timeFormat: isTimeFormat(data.timeFormat) ? data.timeFormat : undefined,
      ...(preserveDraft ? { firstName: prev.firstName, lastName: prev.lastName, email: prev.email,
        homeAddress: prev.homeAddress, preferredAirport: prev.preferredAirport, mapPreference: prev.mapPreference,
        calendarPreference: prev.calendarPreference, appearancePreference: prev.appearancePreference,
        temperatureUnit: prev.temperatureUnit, timeFormat: prev.timeFormat } : {}),
      entitlements: data.entitlements ?? prev.entitlements,
      tierKey: data.tierKey ?? prev.tierKey,
      premiumEnabled: typeof data.premiumEnabled === 'boolean' ? data.premiumEnabled : prev.premiumEnabled,
      parsingAccess: data.parsingAccess ?? prev.parsingAccess,
    }));
    setUserName(fullName);
    setUserEmail(data.email ?? null);
    return { ok: true, entitlements: data.entitlements };
  } catch {
    return { ok: false };
  }
};

interface FetchFamilyRelationshipsParams {
  backendUrl: string;
  token?: string | null;
  setFamilyRelationships: Setter<any[]>;
  /** Required for background updates of the saved list. */
  isCurrent?: () => boolean;
}

export const fetchFamilyRelationships = async ({ backendUrl, token, setFamilyRelationships, isCurrent }: FetchFamilyRelationshipsParams) => {
  if (!token) return;
  try {
    const res = await fetch(`${backendUrl}/api/account/family`, { headers: { Authorization: `Bearer ${token}` }, isCurrent,
      onCached: raw => { if (Array.isArray(raw)) setFamilyRelationships(raw); },
      onUnavailable: () => setFamilyRelationships([]),
    });
    if (!res.ok) { if ([401, 402, 403, 404].includes(res.status)) setFamilyRelationships([]); return; }
    const data = await res.json();
    setFamilyRelationships(data);
  } catch {
    // ignore
  }
};

interface FetchFellowTravelersParams {
  backendUrl: string;
  token?: string | null;
  setFellowTravelers: Setter<FellowTraveler[]>;
  /** Required for background updates of the saved list. */
  isCurrent?: () => boolean;
}

export const fetchFellowTravelers = async ({ backendUrl, token, setFellowTravelers, isCurrent }: FetchFellowTravelersParams) => {
  if (!token) return;
  try {
    const res = await fetch(`${backendUrl}/api/account/fellow-travelers`, { headers: { Authorization: `Bearer ${token}` }, isCurrent,
      onCached: raw => { if (Array.isArray(raw)) setFellowTravelers(raw); },
      onUnavailable: () => setFellowTravelers([]),
    });
    if (!res.ok) { if ([401, 402, 403, 404].includes(res.status)) setFellowTravelers([]); return; }
    const data = await res.json();
    setFellowTravelers(data);
  } catch {
    // ignore
  }
};

interface AccountTabProps {
  backendUrl: string;
  /** Shows a Log out button on the main Account page (phones, where the header has none). */
  onLogout?: () => void;
  /** Opens the admin area from the Account page (phones, where the header has no Admin button). */
  onOpenAdmin?: () => void;
  privacy?: PrivacyController;
  userToken: string | null;
  activePage: string;
  onNavigate?: (page: AccountPage) => void;
  accountProfile: AccountProfile;
  plaidEnabled?: boolean;
  aiItineraryGenerationEnabled?: boolean;
  /** Master Premium switch; when false the subscription panel is not shown. */
  premiumEnabled?: boolean;
  setAccountProfile: Setter<AccountProfile>;
  familyRelationships: any[];
  setFamilyRelationships: Setter<any[]>;
  fellowTravelers: FellowTraveler[];
  setFellowTravelers: Setter<FellowTraveler[]>;
  showRelationshipDropdown: boolean;
  setShowRelationshipDropdown: Setter<boolean>;
  setUserToken: Setter<string | null>;
  setUserName: Setter<string | null>;
  setUserEmail: Setter<string | null>;
  mapApp: MapApp;
  onChangeMapApp: (pref: MapApp) => void;
  appearancePreference: AppearancePreference;
  onChangeAppearancePreference: (pref: AppearancePreference) => void;
  saveSession: (token: string, name: string, page?: string, email?: string | null) => void | Promise<void>;
  headers: Headers;
  jsonHeaders: Headers;
  airportOptions: string[];
  onSearchAirports: (q: string) => Promise<void> | void;
  logout: () => void;
  styles: Styles;
  traits: Trait[];
  setTraits: React.Dispatch<React.SetStateAction<Trait[]>>;
  selectedTraitNames: Set<string>;
  setSelectedTraitNames: React.Dispatch<React.SetStateAction<Set<string>>>;
  traitAge: string;
  setTraitAge: React.Dispatch<React.SetStateAction<string>>;
  traitGender: 'female' | 'male' | 'nonbinary' | 'prefer-not';
  setTraitGender: React.Dispatch<React.SetStateAction<'female' | 'male' | 'nonbinary' | 'prefer-not'>>;
  newTraitName: string;
  setNewTraitName: React.Dispatch<React.SetStateAction<string>>;
  fetchTraits: () => Promise<void>;
  fetchTraitProfile: () => Promise<void>;
}

export type AccountPage = 'account' | 'account-fellow-travelers' | 'account-packing-list' | 'account-travel-profile' | 'account-privacy' | 'account-preferences';

const AccountTab: React.FC<AccountTabProps> = ({
  backendUrl,
  onLogout,
  onOpenAdmin,
  privacy,
  userToken,
  activePage,
  onNavigate = () => undefined,
  accountProfile,
  plaidEnabled = false,
  aiItineraryGenerationEnabled = true,
  premiumEnabled = true,
  setAccountProfile,
  familyRelationships,
  setFamilyRelationships,
  fellowTravelers,
  setFellowTravelers,
  showRelationshipDropdown,
  setShowRelationshipDropdown,
  setUserToken,
  setUserName,
  setUserEmail,
  mapApp,
  onChangeMapApp,
  appearancePreference,
  onChangeAppearancePreference,
  saveSession,
  headers,
  jsonHeaders,
  airportOptions,
  onSearchAirports,
  logout,
  styles,
  traits,
  setTraits,
  selectedTraitNames,
  setSelectedTraitNames,
  traitAge,
  setTraitAge,
  traitGender,
  setTraitGender,
  newTraitName,
  setNewTraitName,
  fetchTraits,
  fetchTraitProfile,
}) => {
  const _styleTheme = useStyleTheme();
  const colorScheme = useColorScheme();
  const theme = getAppTheme(appearancePreference, colorScheme);
  const [blockedVersion, setBlockedVersion] = useState(0);
  const [billingPlans, setBillingPlans] = useState<PlanInfo[]>([]);
  const {
    billingStatus,
    checkoutSuccessMessage,
    clearCheckoutSuccessMessage,
    refresh: refreshBillingStatus,
  } = useBillingStatus({ backendUrl, token: userToken });

  useEffect(() => {
    let cancelled = false;
    const loadBillingPlans = async () => {
      if (!userToken) {
        setBillingPlans([]);
        return;
      }
      const plans = await fetchBillingPlans(backendUrl, userToken);
      if (!cancelled) setBillingPlans(plans);
    };
    loadBillingPlans();
    return () => {
      cancelled = true;
    };
  }, [backendUrl, userToken]);

  // A restored session can still point at a page whose feature has been disabled.
  const page = activePage === 'account-travel-profile' && !aiItineraryGenerationEnabled ? 'account' : activePage;
  const isSubPage = page !== 'account';
  const subPageTitle = page === 'account-fellow-travelers'
    ? 'Fellow Travelers'
    : page === 'account-packing-list'
      ? 'Packing List'
      : page === 'account-privacy' ? 'Privacy' : page === 'account-preferences' ? 'Preferences' : 'Travel Profile';

  const renderPageHeader = (title: string, description: string) => (
    <View style={localStyles(_styleTheme).pageHeader}>
      <TouchableOpacity
        style={[styles.button, styles.smallButton]}
        onPress={() => onNavigate('account')}
        accessibilityRole="button"
        testID="account-subpage-back"
      >
        <Text style={styles.buttonText}>Back to Profile</Text>
      </TouchableOpacity>
      <Text style={[localStyles(_styleTheme).pageTitle, themeStyle('tabs_account_1', { theme: theme }, _styleTheme)]}>{title}</Text>
      <Text style={styles.helperText}>{description}</Text>
    </View>
  );

  const renderProfileLinks = () => (
    <View style={localStyles(_styleTheme).linksSection} testID="account-profile-links">
      <Text style={styles.sectionTitle}>Profile settings</Text>
      <Text style={styles.helperText}>Manage the details used for planning trips with your group.</Text>
      <View style={localStyles(_styleTheme).linkGrid}>
        <TouchableOpacity
          style={[localStyles(_styleTheme).linkCard, themeStyle('tabs_account_2', { theme: theme }, _styleTheme)]}
          onPress={() => onNavigate('account-preferences')}
          accessibilityRole="button"
          testID="account-link-preferences"
        >
          <Text style={[localStyles(_styleTheme).linkTitle, themeStyle('tabs_account_3', { theme: theme }, _styleTheme)]}>Preferences</Text>
          <Text style={[localStyles(_styleTheme).linkDescription, themeStyle('tabs_account_4', { theme: theme }, _styleTheme)]}>Choose apps, appearance, temperature units, and saved-trip updates.</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[localStyles(_styleTheme).linkCard, themeStyle('tabs_account_5', { theme: theme }, _styleTheme)]}
          onPress={() => onNavigate('account-fellow-travelers')}
          accessibilityRole="button"
          testID="account-link-fellow-travelers"
        >
          <Text style={[localStyles(_styleTheme).linkTitle, themeStyle('tabs_account_6', { theme: theme }, _styleTheme)]}>Fellow Travelers</Text>
          <Text style={[localStyles(_styleTheme).linkDescription, themeStyle('tabs_account_7', { theme: theme }, _styleTheme)]}>Manage saved travelers and family relationships.</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[localStyles(_styleTheme).linkCard, themeStyle('tabs_account_8', { theme: theme }, _styleTheme)]}
          onPress={() => onNavigate('account-packing-list')}
          accessibilityRole="button"
          testID="account-link-packing-list"
        >
          <Text style={[localStyles(_styleTheme).linkTitle, themeStyle('tabs_account_9', { theme: theme }, _styleTheme)]}>Packing List</Text>
          <Text style={[localStyles(_styleTheme).linkDescription, themeStyle('tabs_account_10', { theme: theme }, _styleTheme)]}>Edit the personal items added to your trips.</Text>
        </TouchableOpacity>
        {aiItineraryGenerationEnabled ? <TouchableOpacity
          style={[localStyles(_styleTheme).linkCard, themeStyle('tabs_account_11', { theme: theme }, _styleTheme)]}
          onPress={() => onNavigate('account-travel-profile')}
          accessibilityRole="button"
          testID="account-link-travel-profile"
        >
          <Text style={[localStyles(_styleTheme).linkTitle, themeStyle('tabs_account_12', { theme: theme }, _styleTheme)]}>Travel Profile</Text>
          <Text style={[localStyles(_styleTheme).linkDescription, themeStyle('tabs_account_13', { theme: theme }, _styleTheme)]}>Save your travel style and itinerary preferences.</Text>
        </TouchableOpacity> : null}
        <TouchableOpacity
          style={[localStyles(_styleTheme).linkCard, themeStyle('tabs_account_14', { theme: theme }, _styleTheme)]}
          onPress={() => onNavigate('account-privacy')}
          accessibilityRole="button"
          testID="account-link-privacy"
        >
          <Text style={[localStyles(_styleTheme).linkTitle, themeStyle('tabs_account_15', { theme: theme }, _styleTheme)]}>Privacy</Text>
          <Text style={[localStyles(_styleTheme).linkDescription, themeStyle('tabs_account_16', { theme: theme }, _styleTheme)]}>Manage analytics, diagnostics, and your privacy choices.</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <View>
      {isSubPage ? renderPageHeader(
        subPageTitle,
        page === 'account-fellow-travelers'
          ? 'Manage the people you travel with and their saved profiles.'
          : page === 'account-packing-list'
            ? 'Items saved here are included when you join a trip.'
            : page === 'account-preferences' ? 'Choose your maps, calendar, appearance, temperature, and saved-trip update preferences.'
            : page === 'account-privacy' ? 'Manage your privacy choices and optional data collection.'
            : 'Tell us how you like to travel so itinerary suggestions fit you better.'
      ) : null}
      {!isSubPage || page === 'account-preferences' ? <AccountProfileManagement
        theme={theme}
        backendUrl={backendUrl}
        userToken={userToken}
        activePage={activePage}
        accountProfile={accountProfile}
        plaidEnabled={plaidEnabled}
        setAccountProfile={setAccountProfile}
        setUserToken={setUserToken}
        setUserName={setUserName}
        setUserEmail={setUserEmail}
        mapApp={mapApp}
        onChangeMapApp={onChangeMapApp}
        appearancePreference={appearancePreference}
        onChangeAppearancePreference={onChangeAppearancePreference}
        saveSession={saveSession}
        headers={headers}
        jsonHeaders={jsonHeaders}
        airportOptions={airportOptions}
        onSearchAirports={onSearchAirports}
        logout={logout}
        styles={styles}
      /> : null}
      {page === 'account' ? <SavedPlacesSection backendUrl={backendUrl} headers={headers} styles={styles} cardStyle={styles.card} mapPreference={accountProfile.mapPreference} /> : null}
      {page === 'account-privacy' ? <View style={styles.card}><BlogPublicDefaultToggle backendUrl={backendUrl} headers={headers} styles={styles} theme={theme} /></View> : null}
      {page === 'account-privacy' ? <BlogFollowsSection backendUrl={backendUrl} headers={headers} styles={styles} theme={theme} cardStyle={styles.card} onBlocked={() => setBlockedVersion((version) => version + 1)} /> : null}
      {page === 'account-privacy' ? <AudienceListsSection backendUrl={backendUrl} headers={headers} styles={styles} theme={theme} cardStyle={styles.card} /> : null}
      {page === 'account-privacy' ? <View style={styles.card}><BlockedPeopleSection key={blockedVersion} backendUrl={backendUrl} headers={headers} styles={styles} theme={theme} /></View> : null}
      {page === 'account-preferences' ? <AssistantSetupSection backendUrl={backendUrl} headers={headers} styles={styles} /> : null}
      {page === 'account-preferences' ? <ConnectedAppsSection backendUrl={backendUrl} headers={headers} styles={styles} /> : null}
      {page === 'account-privacy' ? <BlogAiDraftSection backendUrl={backendUrl} headers={headers} styles={styles} /> : null}
      {page === 'account-privacy' && privacy ? <AccountPrivacySettings privacy={privacy} backendUrl={backendUrl} token={userToken} theme={theme} /> : null}
      {!isSubPage && premiumEnabled ? <PremiumSubscriptionPanel
        backendUrl={backendUrl}
        token={userToken}
        billingStatus={billingStatus}
        plans={billingPlans}
        onRefresh={refreshBillingStatus}
        checkoutSuccessMessage={checkoutSuccessMessage}
        onDismissCheckoutSuccess={clearCheckoutSuccessMessage}
        appearancePreference={appearancePreference}
        systemColorScheme={colorScheme}
      /> : null}
      {!isSubPage ? renderProfileLinks() : null}
      {!isSubPage && onOpenAdmin ? (
        <TouchableOpacity
          style={[styles.secondaryButton, themeStyle('tabs_account_24', {  }, _styleTheme)]}
          onPress={onOpenAdmin}
          accessibilityRole="button"
          testID="account-admin"
        >
          <Text style={styles.secondaryButtonText}>Admin</Text>
        </TouchableOpacity>
      ) : null}
      {!isSubPage && onLogout ? (
        <TouchableOpacity
          style={[styles.secondaryButton, themeStyle('tabs_account_24', {  }, _styleTheme)]}
          onPress={onLogout}
          accessibilityRole="button"
          testID="account-logout"
        >
          <Text style={styles.secondaryButtonText}>Sign out</Text>
        </TouchableOpacity>
      ) : null}
      {page === 'account-fellow-travelers' ? <FamilyRelationships
        backendUrl={backendUrl}
        userToken={userToken}
        headers={headers}
        jsonHeaders={jsonHeaders}
        familyRelationships={familyRelationships}
        setFamilyRelationships={setFamilyRelationships}
        fellowTravelers={fellowTravelers}
        setFellowTravelers={setFellowTravelers}
        showRelationshipDropdown={showRelationshipDropdown}
        setShowRelationshipDropdown={setShowRelationshipDropdown}
        styles={styles}
      /> : null}
      {page === 'account-packing-list' ? <PackingListTable
        backendUrl={backendUrl}
        headers={headers}
        theme={theme}
        variant="user"
        title="Personal packing list"
      /> : null}
      {page === 'account-travel-profile' ? <AccountTraits
        backendUrl={backendUrl}
        userToken={userToken}
        headers={headers}
        jsonHeaders={jsonHeaders}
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
        styles={styles}
      /> : null}
      <View style={[localStyles(_styleTheme).legalSection, themeStyle('tabs_account_17', { theme: theme }, _styleTheme)]}>
        <Text style={[localStyles(_styleTheme).legalTitle, themeStyle('tabs_account_18', { theme: theme }, _styleTheme)]}>Legal</Text>
        <View style={localStyles(_styleTheme).legalLinks}>
          <Pressable accessibilityRole="link" onPress={() => {
            const baseUrl = Platform.OS === 'web' ? window.location.origin : backendUrl.replace(/\/api$/, '');
            void Linking.openURL(`${baseUrl}/privacy.html`);
          }}>
            <Text style={[localStyles(_styleTheme).legalLink, themeStyle('tabs_account_19', { theme: theme }, _styleTheme)]}>Privacy Policy</Text>
          </Pressable>
          <Text style={themeStyle('tabs_account_20', { theme: theme }, _styleTheme)}> • </Text>
          <Pressable accessibilityRole="link" onPress={() => {
            const baseUrl = Platform.OS === 'web' ? window.location.origin : backendUrl.replace(/\/api$/, '');
            void Linking.openURL(`${baseUrl}/terms.html`);
          }}>
            <Text style={[localStyles(_styleTheme).legalLink, themeStyle('tabs_account_21', { theme: theme }, _styleTheme)]}>Terms of Service</Text>
          </Pressable>
        </View>
        <Text style={[localStyles(_styleTheme).copyright, themeStyle('tabs_account_22', { theme: theme }, _styleTheme)]}>&copy; 2026 WanderBunnies Travel</Text>
      </View>
    </View>
  );
};

const localStyles = (_theme: import('../theme/theme').AppTheme) => themeStyle('tabs_account_23', { StyleSheet: StyleSheet }, _theme);

export default AccountTab;
