import { useScreenReadPause } from '../cache/useScreenReadPause';
import { screenFetch as fetch } from '../cache/screenFetch';
import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';

import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { SharedScrollView as ScrollView } from '../components/SharedScrollView';

import DropdownOptionButton from '../components/DropdownOptionButton';
import ConfirmDialog from '../components/ConfirmDialog';
import DialogShell from '../components/DialogShell';
import IconText from '../components/IconText';
import DraftTextInput from '../components/DraftTextInput';
import OfflineDownloadSettings from '../components/OfflineDownloadSettings';
import PlaidLinkButton from '../components/PlaidLinkButton';
import { calendarAppOptions, isCalendarApp } from '../utils/calendarEvents';
import { type MapApp, isMapApp, mapAppOptions } from '../utils/mapLinks';
import { appearanceOptions, isAppearancePreference, type AppearancePreference } from '../utils/appearancePreference';
import { normalizeTemperatureUnit, type TemperatureUnit } from '../utils/temperatureUnit';
import { AccountProfile } from './account';
import { isTimeFormat, normalizeTimeFormat, timeFormatOptions } from '../utils/timeFormat';

type Setter<T> = React.Dispatch<React.SetStateAction<T>>;
type Styles = ReturnType<typeof StyleSheet.create>;
type Headers = Record<string, string>;
type AddressForm = {
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};

const emptyAddressForm = (): AddressForm => ({
  line1: '',
  line2: '',
  city: '',
  state: '',
  postalCode: '',
  country: '',
});

const fallbackAirportOptions = [
  'Atlanta (ATL)',
  'Boston (BOS)',
  'Chicago (ORD)',
  'Dallas-Fort Worth (DFW)',
  'Denver (DEN)',
  'Los Angeles (LAX)',
  'New York (JFK)',
  'Newark (EWR)',
  'San Francisco (SFO)',
  'Seattle (SEA)',
];

const parseStatePostal = (value: string): { state: string; postalCode: string } => {
  const trimmed = value.trim();
  if (!trimmed) return { state: '', postalCode: '' };
  const match = trimmed.match(/^(.*?)(?:\s+([A-Za-z0-9-]{3,12}))?$/);
  return {
    state: match?.[1]?.trim() ?? '',
    postalCode: match?.[2]?.trim() ?? '',
  };
};

const parseHomeAddress = (value: string | null | undefined): AddressForm => {
  const input = String(value ?? '').trim();
  if (!input) return emptyAddressForm();
  const parts = input.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 5) {
    const [line1 = '', line2 = '', city = '', statePostal = '', country = ''] = parts;
    const { state, postalCode } = parseStatePostal(statePostal);
    return { line1, line2, city, state, postalCode, country };
  }
  if (parts.length === 4) {
    const [line1 = '', city = '', statePostal = '', country = ''] = parts;
    const { state, postalCode } = parseStatePostal(statePostal);
    return { line1, line2: '', city, state, postalCode, country };
  }
  if (parts.length === 3) {
    const [line1 = '', city = '', statePostal = ''] = parts;
    const { state, postalCode } = parseStatePostal(statePostal);
    return { line1, line2: '', city, state, postalCode, country: '' };
  }
  if (parts.length === 2) {
    const [line1 = '', city = ''] = parts;
    return { line1, line2: '', city, state: '', postalCode: '', country: '' };
  }
  return { line1: parts[0] ?? '', line2: '', city: '', state: '', postalCode: '', country: '' };
};

const formatHomeAddress = (address: AddressForm): string =>
  [
    address.line1.trim(),
    address.line2.trim(),
    address.city.trim(),
    [address.state.trim(), address.postalCode.trim()].filter(Boolean).join(' ').trim(),
    address.country.trim(),
  ]
    .filter(Boolean)
    .join(', ');

const temperatureUnitOptions: Array<{ key: TemperatureUnit; label: string }> = [
  { key: 'fahrenheit', label: 'Fahrenheit' },
  { key: 'celsius', label: 'Celsius' },
];

interface AccountProfileManagementProps {
  theme: AppTheme;
  backendUrl: string;
  userToken: string | null;
  activePage: string;
  accountProfile: AccountProfile;
  plaidEnabled?: boolean;
  setAccountProfile: Setter<AccountProfile>;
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
}

const AccountProfileManagement = ({
  theme: _providedTheme,
  backendUrl,
  userToken,
  activePage,
  accountProfile,
  plaidEnabled = false,
  setAccountProfile: applyAccountProfile,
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
}: AccountProfileManagementProps) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const { width, height } = useWindowDimensions();
  const { spacing } = theme;
  const isCompactDialog = width < 480 || height < 700;
  const [profileDirty, setProfileDirty] = useState(false);
  const setAccountProfile = useCallback<typeof applyAccountProfile>(value => {
    setProfileDirty(true); applyAccountProfile(value);
  }, [applyAccountProfile]);
  useScreenReadPause(profileDirty);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: '',
    newPassword: '',
    newPasswordConfirm: '',
  });
  const [disconnectAssistants, setDisconnectAssistants] = useState(true);
  const [showPasswordEditor, setShowPasswordEditor] = useState(false);
  const [signingOutDevices, setSigningOutDevices] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showAddressEditor, setShowAddressEditor] = useState(false);
  const [addressForm, setAddressForm] = useState<AddressForm>(() => parseHomeAddress(accountProfile.homeAddress));
  const [preferredAirportSuggestions, setPreferredAirportSuggestions] = useState<string[]>([]);
  const [showPreferredAirportSuggestions, setShowPreferredAirportSuggestions] = useState(false);
  const [airportLabels, setAirportLabels] = useState<Record<string, string>>({});
  const [multiEmailEnabled, setMultiEmailEnabled] = useState(false);
  const [emailManagerLoaded, setEmailManagerLoaded] = useState(false);
  const [accountEmails, setAccountEmails] = useState<Array<{ email: string; isPrimary: boolean; isVerified: boolean }>>([]);
  const [newEmail, setNewEmail] = useState('');
  const [emailActionBusy, setEmailActionBusy] = useState(false);

  const parsePreferredAirportCode = (value: string): string => {
    const input = String(value ?? '').trim();
    if (!input) return '';
    const codeMatch = input.match(/\(([A-Za-z0-9]{3,4})\)/);
    if (codeMatch?.[1]) return codeMatch[1].toUpperCase();
    if (/^[A-Za-z0-9]{3,4}$/.test(input)) return input.toUpperCase();
    return input;
  };

  const preferredAirportCode = parsePreferredAirportCode(accountProfile.preferredAirport ?? '');
  const airportLabelOptions = [...airportOptions, ...fallbackAirportOptions];
  const preferredAirportLabel = (airportLabelOptions.find((option) => parsePreferredAirportCode(option) === preferredAirportCode)
    ?? airportLabels[preferredAirportCode] ?? preferredAirportCode).replace(/\(([A-Za-z0-9]{3,4})\)/, (_match, code: string) => `(${code.toUpperCase()})`);

  useEffect(() => {
    setAirportLabels((previous) => {
      const next = { ...previous };
      for (const option of airportOptions) {
        const code = parsePreferredAirportCode(option);
        if (option !== code) next[code] = option.replace(/\(([A-Za-z0-9]{3,4})\)/, `(${code})`);
      }
      return next;
    });
  }, [airportOptions]);

  useEffect(() => {
    if (/^[A-Z0-9]{3,4}$/.test(preferredAirportCode)) void onSearchAirports(preferredAirportCode);
  }, [preferredAirportCode, onSearchAirports]);

  const buildAirportSuggestions = (query: string): string[] => {
    const trimmed = query.trim();
    const sourceOptions = airportOptions.length ? airportOptions : fallbackAirportOptions;
    if (!trimmed) return sourceOptions.slice(0, 10);
    const lower = trimmed.toLowerCase();
    return sourceOptions
      .filter((opt) => {
        const normalized = opt.toLowerCase();
        const code = parsePreferredAirportCode(opt).toLowerCase();
        return normalized.includes(lower) || code.startsWith(lower);
      })
      .slice(0, 10);
  };

  const handlePreferredAirportChange = (text: string) => {
    setAccountProfile((p) => ({ ...p, preferredAirport: text }));
    const next = buildAirportSuggestions(text);
    setPreferredAirportSuggestions(next);
    setShowPreferredAirportSuggestions(true);
  };

  useEffect(() => {
    if (!showPreferredAirportSuggestions) return;
    setPreferredAirportSuggestions(buildAirportSuggestions(accountProfile.preferredAirport ?? ''));
  }, [airportOptions, accountProfile.preferredAirport, showPreferredAirportSuggestions]);

  useEffect(() => {
    if (!showPreferredAirportSuggestions) return;
    const query = String(accountProfile.preferredAirport ?? '').trim();
    if (query.length < 2) return;
    const handle = setTimeout(() => {
      void onSearchAirports(query);
    }, 150);
    return () => clearTimeout(handle);
  }, [accountProfile.preferredAirport, onSearchAirports, showPreferredAirportSuggestions]);

  useEffect(() => {
    if (!showAddressEditor) {
      setAddressForm(parseHomeAddress(accountProfile.homeAddress));
    }
  }, [accountProfile.homeAddress, showAddressEditor]);

  const formattedHomeAddress = useMemo(() => formatHomeAddress(parseHomeAddress(accountProfile.homeAddress)), [accountProfile.homeAddress]);

  useEffect(() => {
    if (!userToken) return;
    let cancelled = false;
    const loadEmails = async () => {
      try {
        const res = await fetch(`${backendUrl}/api/account/emails`, { headers });
        if (cancelled) return;
        if (res.status === 404) {
          setMultiEmailEnabled(false);
          setEmailManagerLoaded(true);
          return;
        }
        if (!res.ok) {
          setEmailManagerLoaded(true);
          return;
        }
        const data = await res.json().catch(() => ({}));
        setAccountEmails(Array.isArray(data.emails) ? data.emails : []);
        setMultiEmailEnabled(true);
        setEmailManagerLoaded(true);
      } catch {
        if (!cancelled) setEmailManagerLoaded(true);
      }
    };
    loadEmails();
    return () => {
      cancelled = true;
    };
  }, [backendUrl, headers, userToken]);

  const localStyles = StyleSheet.create(themeStyle('tabs_AccountProfileManagement_1', {  }, (theme ?? _styleTheme)));

  const handleProfileUpdate = async () => {
    if (!userToken) return;
    setAccountMessage(null);
    const res = await fetch(`${backendUrl}/api/account/profile`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify(activePage === 'account-preferences' ? {
        mapPreference: accountProfile.mapPreference ?? mapApp,
        calendarPreference: accountProfile.calendarPreference ?? 'google',
        appearancePreference: accountProfile.appearancePreference ?? appearancePreference,
        temperatureUnit: accountProfile.temperatureUnit,
        // Left out until picked, so saving other preferences does not switch device-formatted times to 24-hour.
        timeFormat: accountProfile.timeFormat,
      } : { ...accountProfile, preferredAirport: parsePreferredAirportCode(accountProfile.preferredAirport), mapPreference: accountProfile.mapPreference ?? mapApp }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      Alert.alert(data.error || 'Unable to update profile');
      return;
    }
    const updatedUser = data.user ?? accountProfile;
    const nextMapPreference = isMapApp(updatedUser.mapPreference)
      ? updatedUser.mapPreference
      : accountProfile.mapPreference ?? mapApp;
    const nextAppearancePreference = isAppearancePreference(updatedUser.appearancePreference)
      ? updatedUser.appearancePreference
      : accountProfile.appearancePreference ?? appearancePreference;
    const nextTemperatureUnit = normalizeTemperatureUnit(updatedUser.temperatureUnit, accountProfile.temperatureUnit ?? 'fahrenheit');
    onChangeMapApp(nextMapPreference);
    onChangeAppearancePreference(nextAppearancePreference);
    const fullName = `${updatedUser.firstName ?? ''} ${updatedUser.lastName ?? ''}`.trim() || 'Traveler';
    if (data.token) {
      setUserToken(data.token);
      void saveSession(data.token, fullName, activePage, updatedUser.email ?? accountProfile.email);
    }
    setUserName(fullName);
    setUserEmail(updatedUser.email ?? null);
    setAccountProfile({
      firstName: updatedUser.firstName ?? '',
      lastName: updatedUser.lastName ?? '',
      email: updatedUser.email ?? '',
      homeAddress: updatedUser.homeAddress ?? '',
      preferredAirport: parsePreferredAirportCode(updatedUser.preferredAirport ?? ''),
      mapPreference: nextMapPreference,
      calendarPreference: isCalendarApp(updatedUser.calendarPreference) ? updatedUser.calendarPreference : accountProfile.calendarPreference ?? 'google',
      appearancePreference: nextAppearancePreference,
      temperatureUnit: nextTemperatureUnit,
      timeFormat: isTimeFormat(updatedUser.timeFormat) ? updatedUser.timeFormat : accountProfile.timeFormat,
    });
    setProfileDirty(false);
    setAccountMessage(activePage === 'account-preferences' ? 'Preferences updated' : 'Profile updated');
  };

  const handleAddressSave = async () => {
    const homeAddress = formatHomeAddress(addressForm);
    // Update the visible profile immediately, then persist the address independently of the
    // broader profile form. Previously “Save Address” only changed local state, so the next
    // account refresh replaced it with the old server value.
    setAccountProfile((prev) => ({ ...prev, homeAddress }));
    setShowAddressEditor(false);
    if (!userToken) return;

    try {
      const response = await fetch(`${backendUrl}/api/account/profile`, {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ homeAddress }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        Alert.alert(data.error || 'Unable to save home address');
        return;
      }
      const savedAddress = data.user?.homeAddress ?? homeAddress;
      setAccountProfile((prev) => ({ ...prev, homeAddress: savedAddress }));
      setProfileDirty(profileDirty);
      setAccountMessage('Address updated');
    } catch (error) {
      Alert.alert((error as Error)?.message || 'Unable to save home address');
    }
  };

  const handlePasswordChange = async () => {
    if (!userToken) return;
    if (passwordForm.newPassword !== passwordForm.newPasswordConfirm) {
      Alert.alert('New passwords do not match');
      return;
    }
    setAccountMessage(null);
    const res = await fetch(`${backendUrl}/api/account/password`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ ...passwordForm, disconnectAssistants }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      Alert.alert(data.error || 'Unable to update password');
      return;
    }
    // Changing the password ended every session, this one included: carry on with the new one.
    if (data.token) {
      setUserToken(data.token);
      void saveSession(data.token, `${accountProfile.firstName ?? ''} ${accountProfile.lastName ?? ''}`.trim() || 'Traveler', activePage, accountProfile.email);
    }
    setAccountMessage(data.token && data.assistantsDisconnected === null
      ? 'Password updated, but your AI assistants could not be disconnected. Disconnect them in Account → Preferences.'
      : data.assistantsDisconnected > 0
        ? `Password updated. Other devices were signed out and ${data.assistantsDisconnected} AI assistant connection${data.assistantsDisconnected === 1 ? ' was' : 's were'} removed.`
        : 'Password updated. Other devices were signed out.');
    setDisconnectAssistants(true);
    setPasswordForm({ currentPassword: '', newPassword: '', newPasswordConfirm: '' });
    setShowPasswordEditor(false);
  };

  const handleSignOutOtherDevices = async () => {
    if (!userToken || signingOutDevices) return;
    setSigningOutDevices(true);
    setAccountMessage(null);
    try {
      const res = await fetch(`${backendUrl}/api/account/sessions/revoke`, { method: 'POST', headers: jsonHeaders, body: '{}' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        Alert.alert(data.error || 'Other devices could not be signed out. Please try again.');
        return;
      }
      // Every session ended, this one included: carry on with the new one.
      setUserToken(data.token);
      void saveSession(data.token, `${accountProfile.firstName ?? ''} ${accountProfile.lastName ?? ''}`.trim() || 'Traveler', activePage, accountProfile.email);
      setAccountMessage('All other devices were signed out.');
    } catch {
      Alert.alert('Other devices could not be signed out. Please try again.');
    } finally {
      setSigningOutDevices(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!userToken || deletingAccount) return;
    setDeletingAccount(true);
    try {
      const res = await fetch(`${backendUrl}/api/account`, { method: 'DELETE', headers });
      const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Unable to delete account');
        return;
      }
      setShowDeleteConfirm(false);
      if (res.status === 202 || data.status === 'cleanup_pending') {
        Alert.alert(
          'Account deletion started',
          'Your account has been removed and remaining background data cleanup will finish automatically.'
        );
      }
      logout();
    } catch {
      Alert.alert('Unable to delete account. Please try again.');
    } finally {
      setDeletingAccount(false);
    }
  };

  const refreshAccountEmails = async () => {
    if (!userToken) return;
    const res = await fetch(`${backendUrl}/api/account/emails`, { headers });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    setAccountEmails(Array.isArray(data.emails) ? data.emails : []);
  };

  const handleAddEmail = async () => {
    const candidate = newEmail.trim().toLowerCase();
    if (!candidate) {
      Alert.alert('Enter an email address.');
      return;
    }
    try {
      setEmailActionBusy(true);
      const res = await fetch(`${backendUrl}/api/account/emails`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ email: candidate }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Unable to add email.');
        return;
      }
      setNewEmail('');
      await refreshAccountEmails();
      Alert.alert('Email added. Check your inbox for the verification link.');
    } catch (err) {
      Alert.alert((err as Error).message || 'Unable to add email.');
    } finally {
      setEmailActionBusy(false);
    }
  };

  const handleResendEmailVerification = async (email: string) => {
    try {
      setEmailActionBusy(true);
      const res = await fetch(`${backendUrl}/api/account/emails/${encodeURIComponent(email)}/resend-verification`, {
        method: 'POST',
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Unable to resend verification.');
        return;
      }
      Alert.alert('Verification email sent.');
    } catch (err) {
      Alert.alert((err as Error).message || 'Unable to resend verification.');
    } finally {
      setEmailActionBusy(false);
    }
  };

  const handleSetPrimaryEmail = async (email: string) => {
    try {
      setEmailActionBusy(true);
      const res = await fetch(`${backendUrl}/api/account/emails/primary`, {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ email }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Unable to set primary email.');
        return;
      }
      if (typeof data.token === 'string') {
        const fullName = `${accountProfile.firstName ?? ''} ${accountProfile.lastName ?? ''}`.trim() || 'Traveler';
        setUserToken(data.token);
        void saveSession(data.token, fullName, activePage, email);
      }
      setAccountProfile((prev) => ({ ...prev, email }));
      setUserEmail(email);
      if (Array.isArray(data.emails)) {
        setAccountEmails(data.emails);
      } else {
        await refreshAccountEmails();
      }
    } catch (err) {
      Alert.alert((err as Error).message || 'Unable to set primary email.');
    } finally {
      setEmailActionBusy(false);
    }
  };

  const handleDeleteSecondaryEmail = async (email: string) => {
    try {
      setEmailActionBusy(true);
      const res = await fetch(`${backendUrl}/api/account/emails/${encodeURIComponent(email)}`, {
        method: 'DELETE',
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        Alert.alert(data.error || 'Unable to delete email.');
        return;
      }
      if (Array.isArray(data.emails)) {
        setAccountEmails(data.emails);
      } else {
        await refreshAccountEmails();
      }
    } catch (err) {
      Alert.alert((err as Error).message || 'Unable to delete email.');
    } finally {
      setEmailActionBusy(false);
    }
  };

  if (activePage === 'account-preferences') return (
    <View style={[styles.card, styles.accountSection]} testID="account-preferences-settings">
      {accountMessage ? <Text accessibilityLiveRegion="polite" style={styles.bodyText}>{accountMessage}</Text> : null}
      <Text style={styles.modalLabel}>Preferred maps app</Text>
      <View style={[styles.row, themeStyle('tabs_AccountProfileManagement_2', {  }, (theme ?? _styleTheme))]}>
        {mapAppOptions.map((opt) => (
          <TouchableOpacity
            key={opt.key}
            accessibilityRole="button"
            accessibilityState={{ selected: mapApp === opt.key }}
            style={[
              styles.mapOptionButton,
              mapApp === opt.key && styles.mapOptionActive,
              themeStyle('tabs_AccountProfileManagement_3', {  }, (theme ?? _styleTheme)),
            ]}
            onPress={() => {
              setProfileDirty(true); onChangeMapApp(opt.key);
              setAccountProfile((p) => ({ ...p, mapPreference: opt.key }));
            }}
          >
            <Text style={[styles.mapOptionText, mapApp === opt.key && styles.mapOptionActiveText]}>{opt.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={styles.helperText}>
        Selected: {mapAppOptions.find((opt) => opt.key === mapApp)?.label ?? 'Google Maps'}
      </Text>
      <Text style={styles.modalLabel}>Preferred calendar app</Text>
      <View style={[styles.row, themeStyle('tabs_AccountProfileManagement_4', {  }, (theme ?? _styleTheme))]}>
        {calendarAppOptions.map((opt) => (
          <TouchableOpacity key={opt.key} accessibilityRole="button"
            accessibilityState={{ selected: (accountProfile.calendarPreference ?? 'google') === opt.key }}
            style={[styles.mapOptionButton, (accountProfile.calendarPreference ?? 'google') === opt.key && styles.mapOptionActive, themeStyle('tabs_AccountProfileManagement_5', {  }, (theme ?? _styleTheme))]}
            onPress={() => setAccountProfile((profile) => ({ ...profile, calendarPreference: opt.key }))}>
            <Text style={[styles.mapOptionText, (accountProfile.calendarPreference ?? 'google') === opt.key && styles.mapOptionActiveText]}>{opt.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={styles.helperText}>Save preferences to remember this choice. Apple Calendar downloads a calendar (.ics) file on the web and opens the phone's calendar editor in the installed app. Later trip changes won't sync to saved events.</Text>
      <Text style={styles.modalLabel}>Appearance</Text>
      <View style={[styles.row, themeStyle('tabs_AccountProfileManagement_6', {  }, (theme ?? _styleTheme))]}>
        {appearanceOptions.map((opt) => (
          <TouchableOpacity
            key={opt.key}
            accessibilityRole="button"
            accessibilityState={{ selected: appearancePreference === opt.key }}
            style={[
              styles.mapOptionButton,
              appearancePreference === opt.key && styles.mapOptionActive,
              themeStyle('tabs_AccountProfileManagement_7', {  }, (theme ?? _styleTheme)),
            ]}
            onPress={() => {
              setProfileDirty(true); onChangeAppearancePreference(opt.key);
              setAccountProfile((p) => ({ ...p, appearancePreference: opt.key }));
            }}
          >
            <Text style={[styles.mapOptionText, appearancePreference === opt.key && styles.mapOptionActiveText]}>{opt.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={styles.helperText}>
        Selected: {appearanceOptions.find((opt) => opt.key === appearancePreference)?.label ?? 'Auto'}
      </Text>
      <Text style={styles.modalLabel}>Temperature</Text>
      <View style={[styles.row, themeStyle('tabs_AccountProfileManagement_8', {  }, (theme ?? _styleTheme))]}>
        {temperatureUnitOptions.map((opt) => {
          const selected = normalizeTemperatureUnit(accountProfile.temperatureUnit) === opt.key;
          return (
            <TouchableOpacity
              key={opt.key}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              style={[
                styles.mapOptionButton,
                selected && styles.mapOptionActive,
                themeStyle('tabs_AccountProfileManagement_9', {  }, (theme ?? _styleTheme)),
              ]}
              onPress={() => {
                setAccountProfile((p) => ({ ...p, temperatureUnit: opt.key }));
              }}
            >
              <Text style={[styles.mapOptionText, selected && styles.mapOptionActiveText]}>{opt.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <Text style={styles.helperText}>
        Selected: {temperatureUnitOptions.find((opt) => opt.key === normalizeTemperatureUnit(accountProfile.temperatureUnit))?.label ?? 'Fahrenheit'}
      </Text>
      <Text style={styles.modalLabel}>Time format</Text>
      <View style={[styles.row, themeStyle('tabs_AccountProfileManagement_8', {  }, (theme ?? _styleTheme))]}>
        {timeFormatOptions.map((opt) => {
          const selected = normalizeTimeFormat(accountProfile.timeFormat) === opt.key;
          return (
            <TouchableOpacity
              key={opt.key}
              testID={`preferences-time-format-${opt.key}`}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              style={[
                styles.mapOptionButton,
                selected && styles.mapOptionActive,
                themeStyle('tabs_AccountProfileManagement_9', {  }, (theme ?? _styleTheme)),
              ]}
              onPress={() => {
                setAccountProfile((p) => ({ ...p, timeFormat: opt.key }));
              }}
            >
              <Text style={[styles.mapOptionText, selected && styles.mapOptionActiveText]}>{opt.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <Text style={styles.helperText}>
        Selected: {timeFormatOptions.find((opt) => opt.key === normalizeTimeFormat(accountProfile.timeFormat))?.label}
      </Text>
      <OfflineDownloadSettings styles={styles} />
      <TouchableOpacity style={styles.button} onPress={handleProfileUpdate} accessibilityRole="button">
        <Text style={styles.buttonText}>Save Preferences</Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <View style={[styles.card, styles.accountSection]}>
      <Text style={styles.sectionTitle}>Account</Text>
      <Text style={styles.helperText}>Update your profile, change your password, or remove your account.</Text>
      {accountMessage ? (
        <View style={styles.successCard} accessibilityLiveRegion="polite">
          <Text style={styles.bodyText}>{accountMessage}</Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <DraftTextInput style={[styles.input, themeStyle('tabs_AccountProfileManagement_10', {  }, (theme ?? _styleTheme))]} placeholder="First name" autoComplete="given-name" textContentType="givenName" value={accountProfile.firstName} onChangeText={(text: string) => setAccountProfile((p) => ({ ...p, firstName: text }))} commitOnBlur={false} />
        <DraftTextInput style={[styles.input, themeStyle('tabs_AccountProfileManagement_11', {  }, (theme ?? _styleTheme))]} placeholder="Last name" autoComplete="family-name" textContentType="familyName" value={accountProfile.lastName} onChangeText={(text: string) => setAccountProfile((p) => ({ ...p, lastName: text }))} commitOnBlur={false} />
      </View>
      <DraftTextInput style={styles.input} placeholder="Email" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" keyboardType="email-address" value={accountProfile.email} onChangeText={(text: string) => setAccountProfile((p) => ({ ...p, email: text }))} commitOnBlur={false} />
      <TouchableOpacity
        style={[styles.input, themeStyle('tabs_AccountProfileManagement_12', {  }, (theme ?? _styleTheme))]}
        onPress={() => setShowAddressEditor(true)}
      >
        <Text style={formattedHomeAddress ? styles.cellText : styles.placeholderText}>
          {formattedHomeAddress || 'Home address (optional)'}
        </Text>
      </TouchableOpacity>
      <View style={localStyles.airportFieldWrap}>
        <TextInput
          style={styles.input}
          placeholder="Preferred airport (optional)"
          value={showPreferredAirportSuggestions ? accountProfile.preferredAirport ?? '' : preferredAirportLabel}
          onFocus={() => {
            setPreferredAirportSuggestions(buildAirportSuggestions(accountProfile.preferredAirport ?? ''));
            setShowPreferredAirportSuggestions(true);
          }}
          onBlur={() => setTimeout(() => setShowPreferredAirportSuggestions(false), 120)}
          onChangeText={handlePreferredAirportChange}
          autoComplete="off"
          autoCorrect={false}
          textContentType="none"
        />
        {showPreferredAirportSuggestions ? (
          <View style={[styles.dropdownList, localStyles.airportSuggestionList]}>
            {preferredAirportSuggestions.length ? (
              preferredAirportSuggestions.map((opt, idx) => (
                <DropdownOptionButton
                  key={opt}
                  styles={styles}
                  style={[
                    localStyles.airportSuggestionOption,
                    idx === preferredAirportSuggestions.length - 1 && themeStyle('tabs_AccountProfileManagement_13', {  }, (theme ?? _styleTheme)),
                  ]}
                  onPress={() => {
                    setAccountProfile((p) => ({ ...p, preferredAirport: parsePreferredAirportCode(opt) }));
                    setShowPreferredAirportSuggestions(false);
                  }}
                >
                  <Text style={styles.cellText}>{opt}</Text>
                </DropdownOptionButton>
              ))
            ) : (
              <Text style={[styles.helperText, themeStyle('tabs_AccountProfileManagement_14', {  }, (theme ?? _styleTheme))]}>
                Type to search airports
              </Text>
            )}
          </View>
        ) : null}
      </View>
      <TouchableOpacity style={styles.button} accessibilityRole="button" onPress={handleProfileUpdate}>
        <Text style={styles.buttonText}>Save Profile</Text>
      </TouchableOpacity>
      {emailManagerLoaded && multiEmailEnabled ? (
        <>
          <View style={styles.divider} />
          <Text style={styles.modalLabel}>Account emails</Text>
          <Text style={styles.helperText}>Add verified emails, choose your primary sign-in email, and remove non-primary emails.</Text>
          {accountEmails.map((entry) => (
            <View key={entry.email} style={[styles.row, themeStyle('tabs_AccountProfileManagement_15', {  }, (theme ?? _styleTheme))]}>
              <View style={themeStyle('tabs_AccountProfileManagement_16', {  }, (theme ?? _styleTheme))}>
                <Text style={styles.cellText}>{entry.email}</Text>
                <Text style={styles.helperText}>
                  {entry.isPrimary ? 'Primary' : 'Secondary'} | {entry.isVerified ? 'Verified' : 'Pending verification'}
                </Text>
              </View>
              {!entry.isPrimary && entry.isVerified ? (
                <TouchableOpacity style={[styles.button, styles.smallButton]} disabled={emailActionBusy} onPress={() => handleSetPrimaryEmail(entry.email)}>
                  <Text style={styles.buttonText}>Make Primary</Text>
                </TouchableOpacity>
              ) : null}
              {!entry.isPrimary ? (
                <TouchableOpacity
                  style={[styles.button, styles.smallButton, styles.dangerButton]}
                  disabled={emailActionBusy}
                  onPress={() => handleDeleteSecondaryEmail(entry.email)}
                >
                  <Text style={styles.dangerButtonText}>Delete</Text>
                </TouchableOpacity>
              ) : null}
              {!entry.isVerified ? (
                <TouchableOpacity style={[styles.button, styles.smallButton]} disabled={emailActionBusy} onPress={() => handleResendEmailVerification(entry.email)}>
                  <Text style={styles.buttonText}>Resend Verify</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
          <View style={styles.row}>
            <DraftTextInput
              style={[styles.input, themeStyle('tabs_AccountProfileManagement_17', {  }, (theme ?? _styleTheme))]}
              placeholder="Add email"
              autoCapitalize="none"
              keyboardType="email-address"
              value={newEmail}
              onChangeText={setNewEmail}
              commitOnBlur={false}
            />
            <TouchableOpacity style={[styles.button, emailActionBusy && styles.buttonDisabled]} disabled={emailActionBusy} onPress={handleAddEmail}>
              <Text style={styles.buttonText}>Add</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : null}

      <View style={styles.divider} />
      {!showPasswordEditor ? (
        <TouchableOpacity style={styles.button} onPress={() => setShowPasswordEditor(true)}>
          <Text style={styles.buttonText}>Change Password</Text>
        </TouchableOpacity>
      ) : (
        <>
          <Text style={styles.modalLabel}>Change password</Text>
          <DraftTextInput style={styles.input} placeholder="Current password" secureTextEntry value={passwordForm.currentPassword} onChangeText={(text: string) => setPasswordForm(p => ({ ...p, currentPassword: text }))} commitOnBlur={false} />
          <DraftTextInput style={styles.input} placeholder="New password" secureTextEntry value={passwordForm.newPassword} onChangeText={(text: string) => setPasswordForm(p => ({ ...p, newPassword: text }))} commitOnBlur={false} />
          <DraftTextInput style={styles.input} placeholder="Confirm new password" secureTextEntry value={passwordForm.newPasswordConfirm} onChangeText={(text: string) => setPasswordForm(p => ({ ...p, newPasswordConfirm: text }))} commitOnBlur={false} />
          <Text style={styles.helperText}>Other devices will be signed out.</Text>
          <TouchableOpacity
            style={styles.row}
            onPress={() => setDisconnectAssistants((value) => !value)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: disconnectAssistants }}
            testID="password-disconnect-assistants"
          >
            <IconText>{disconnectAssistants ? '☑' : '☐'}</IconText>
            <Text style={styles.cellText}>Also disconnect my AI assistants</Text>
          </TouchableOpacity>
          <View style={styles.row}>
            <TouchableOpacity
              style={[styles.button, styles.dangerButton, themeStyle('tabs_AccountProfileManagement_18', {  }, (theme ?? _styleTheme))]}
              onPress={() => {
                setPasswordForm({ currentPassword: '', newPassword: '', newPasswordConfirm: '' });
                setShowPasswordEditor(false);
              }}
            >
              <Text style={styles.dangerButtonText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.button, themeStyle('tabs_AccountProfileManagement_19', {  }, (theme ?? _styleTheme))]} onPress={handlePasswordChange}>
              <Text style={styles.buttonText}>Update Password</Text>
            </TouchableOpacity>
          </View>
        </>
      )}

      <View style={styles.divider} />
      <Text style={styles.modalLabel}>Other devices</Text>
      <Text style={styles.helperText}>
        Lost a phone or used a shared computer? This signs you out everywhere except here. AI assistants stay connected; you can disconnect them in Preferences.
      </Text>
      <TouchableOpacity
        style={[styles.button, signingOutDevices && styles.buttonDisabled]}
        onPress={handleSignOutOtherDevices}
        disabled={signingOutDevices}
        accessibilityRole="button"
        testID="account-sign-out-other-devices"
      >
        <Text style={styles.buttonText}>{signingOutDevices ? 'Signing out...' : 'Sign out other devices'}</Text>
      </TouchableOpacity>

      {plaidEnabled ? (
        <>
          <View style={styles.divider} />
          <Text style={styles.modalLabel}>Financial Connections</Text>
          <Text style={styles.helperText}>
            Connect your bank or credit card accounts to securely import recent transactions as trip expenses.
          </Text>
          <PlaidLinkButton
            theme={theme}
            backendUrl={backendUrl}
            jsonHeaders={jsonHeaders}
            onSuccess={(itemId) => {
              void itemId;
              Alert.alert('Connected', 'Your bank account has been connected. Recent transactions will be available to import in the expenses tab.');
            }}
            style={themeStyle('tabs_AccountProfileManagement_20', { spacing: spacing }, (theme ?? _styleTheme))}
          />
        </>
      ) : null}

      <View style={styles.divider} />
      <TouchableOpacity
        style={[styles.button, styles.dangerButton]}
        accessibilityRole="button"
        onPress={() => setShowDeleteConfirm(true)}
      >
        <Text style={styles.dangerButtonText}>Delete Account</Text>
      </TouchableOpacity>
      <ConfirmDialog
        visible={showDeleteConfirm}
        title="Delete account?"
        message="This cannot be undone. All solo trips and data will be removed."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        busy={deletingAccount}
        busyLabel="Deleting..."
        onConfirm={handleDeleteAccount}
        onCancel={() => setShowDeleteConfirm(false)}
        styles={styles}
      />
      {showAddressEditor ? (
        <DialogShell
          visible={showAddressEditor}
          title="Home Address"
          styles={styles}
          onClose={() => setShowAddressEditor(false)}
          useNativeModal
          cardStyle={isCompactDialog ? themeStyle('tabs_AccountProfileManagement_21', {  }, (theme ?? _styleTheme)) : undefined}
        >
            <ScrollView scrollPolicy="dialog"
              testID="address-editor-scroll"
              style={themeStyle('tabs_AccountProfileManagement_22', { isCompactDialog: isCompactDialog }, (theme ?? _styleTheme))}
              contentContainerStyle={themeStyle('tabs_AccountProfileManagement_23', {  }, (theme ?? _styleTheme))}
            >
              <DraftTextInput
                style={styles.input}
                placeholder="Address line 1"
                value={addressForm.line1}
                onChangeText={(text: string) => setAddressForm((prev) => ({ ...prev, line1: text }))}
                commitOnBlur={false}
              />
              <DraftTextInput
                style={styles.input}
                placeholder="Address line 2"
                value={addressForm.line2}
                onChangeText={(text: string) => setAddressForm((prev) => ({ ...prev, line2: text }))}
                commitOnBlur={false}
              />
              <View style={styles.row}>
                <DraftTextInput
                  style={[styles.input, themeStyle('tabs_AccountProfileManagement_24', {  }, (theme ?? _styleTheme))]}
                  placeholder="City"
                  value={addressForm.city}
                  onChangeText={(text: string) => setAddressForm((prev) => ({ ...prev, city: text }))}
                  commitOnBlur={false}
                />
                <DraftTextInput
                  style={[styles.input, themeStyle('tabs_AccountProfileManagement_25', {  }, (theme ?? _styleTheme))]}
                  placeholder="State / Province"
                  value={addressForm.state}
                  onChangeText={(text: string) => setAddressForm((prev) => ({ ...prev, state: text }))}
                  commitOnBlur={false}
                />
              </View>
              <View style={styles.row}>
                <DraftTextInput
                  style={[styles.input, themeStyle('tabs_AccountProfileManagement_26', {  }, (theme ?? _styleTheme))]}
                  placeholder="Postal code"
                  value={addressForm.postalCode}
                  onChangeText={(text: string) => setAddressForm((prev) => ({ ...prev, postalCode: text }))}
                  commitOnBlur={false}
                />
                <DraftTextInput
                  style={[styles.input, themeStyle('tabs_AccountProfileManagement_27', {  }, (theme ?? _styleTheme))]}
                  placeholder="Country"
                  value={addressForm.country}
                  onChangeText={(text: string) => setAddressForm((prev) => ({ ...prev, country: text }))}
                  commitOnBlur={false}
                />
              </View>
            </ScrollView>
              <View style={styles.row}>
                <TouchableOpacity
                  style={[styles.button, styles.dangerButton, themeStyle('tabs_AccountProfileManagement_28', {  }, (theme ?? _styleTheme))]}
                  onPress={() => {
                    setAddressForm(parseHomeAddress(accountProfile.homeAddress));
                    setShowAddressEditor(false);
                  }}
                >
                  <Text style={styles.dangerButtonText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.button, themeStyle('tabs_AccountProfileManagement_29', {  }, (theme ?? _styleTheme))]}
                  onPress={handleAddressSave}
                >
                  <Text style={styles.buttonText}>Save Address</Text>
                </TouchableOpacity>
              </View>
        </DialogShell>
      ) : null}
    </View>
  );
};

export default AccountProfileManagement;
