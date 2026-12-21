import { screenFetch as fetch } from '../cache/screenFetch';
import { resolveComponentTheme as resolveStyleTheme, themeStyle, getAppTheme as getStyleTheme, type AppTheme } from '../theme/theme';

import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useEffect, useRef, useState } from 'react';
import { useAccountScopeKey } from '../hooks/useAccountScopeKey';
import { Alert, Linking, Pressable, Share, StyleSheet, Switch, Text, View, Platform } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import Modal from './KeyboardAwareModal';
import type { PrivacyController } from '../hooks/usePrivacyConsent';
import type { PrivacyChoice } from '../utils/privacyConsent';


const styles = (_theme: import('../theme/theme').AppTheme) => themeStyle('components_PrivacySettings_9', { StyleSheet: StyleSheet }, _theme);

const paletteFor = (theme: AppTheme) => ({
  card: themeStyle('components_PrivacySettings_1', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
  dialog: themeStyle('components_PrivacySettings_2', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
  title: themeStyle('components_PrivacySettings_3', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
  label: themeStyle('components_PrivacySettings_4', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
  text: themeStyle('components_PrivacySettings_5', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
  button: themeStyle('components_PrivacySettings_6', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
  buttonText: themeStyle('components_PrivacySettings_7', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
  error: themeStyle('components_PrivacySettings_8', { theme: theme }, (theme ?? getStyleTheme('light', 'light'))),
});

const ChoiceSwitch = ({ label, detail, value, disabled, onChange, theme: _providedTheme }: {
  label: string; detail: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void; theme: AppTheme;
}) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const palette = paletteFor(theme);
  const offTrack = theme.mode === 'dark' ? themeStyle('components_PrivacySettings_10', {  }, (theme ?? _styleTheme)) : themeStyle('components_PrivacySettings_11', {  }, (theme ?? _styleTheme));
  return (
    <View style={styles((theme ?? _styleTheme)).row}>
      <View style={styles((theme ?? _styleTheme)).rowText}><Text style={[styles((theme ?? _styleTheme)).text, palette.label]}>{label}</Text><Text style={[styles((theme ?? _styleTheme)).text, palette.text]}>{detail}</Text></View>
      <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange}
        trackColor={{ false: offTrack, true: theme.colors.link }}
        thumbColor={theme.mode === 'dark' ? theme.colors.text : themeStyle('components_PrivacySettings_12', {  }, (theme ?? _styleTheme))}
        ios_backgroundColor={offTrack} />
    </View>
  );
};

/** Self-service "Delete my analytics data" (analytics Phase 4). Resolves with the erasure job. */
export const deleteAnalyticsData = async (backendUrl: string, token: string): Promise<{ id: string; status: string }> => {
  const response = await fetch(`${backendUrl}/api/account/analytics-data`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error('Could not delete analytics data');
  return response.json();
};

const saveSafely = async (privacy: PrivacyController, choice: PrivacyChoice) => {
  try { await privacy.save(choice); }
  catch (error) { Alert.alert('Privacy settings', (error as Error).message); }
};

type PrivacyPromptProps = { privacy: PrivacyController; backendUrl: string; theme: AppTheme; token?: string | null };
const PrivacyPrompt = ({ privacy, backendUrl, theme: _providedTheme }: PrivacyPromptProps) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const [customize, setCustomize] = useState(false);
  const [product, setProduct] = useState(false);
  const [diagnostics, setDiagnostics] = useState(false);
  const status = privacy.status;
  if (!status) return null;
  const palette = paletteFor(theme);
  const productAvailable = status.productCollectionEnabled && !status.privacySignalActive;
  const diagnosticsAvailable = status.diagnosticsCollectionEnabled;
  const choice = (grant: boolean): PrivacyChoice => ({
    ...(productAvailable && !status.productConsentCurrent ? { productAnalytics: grant } : {}),
    ...(diagnosticsAvailable && !status.diagnosticsConsentCurrent ? { optionalDiagnostics: grant } : {}),
  });
  return (
    <Modal visible={privacy.showPrompt} transparent animationType="fade" onRequestClose={() => undefined}>
      <View style={styles((theme ?? _styleTheme)).overlay}><View testID="privacy-choice-panel" style={[styles((theme ?? _styleTheme)).dialog, palette.dialog]}>
        <ScrollView scrollPolicy="dialog" contentContainerStyle={styles((theme ?? _styleTheme)).dialogContent}>
        <Text style={[styles((theme ?? _styleTheme)).title, palette.title]}>Your privacy choices</Text>
        <Text style={[styles((theme ?? _styleTheme)).text, palette.text]}>You can use WanderBunnies without optional analytics or detailed diagnostics. Choose separately below, and change either choice in Account at any time.</Text>
        {status.privacySignalActive ? <Text style={[styles((theme ?? _styleTheme)).text, palette.text]}>Your browser privacy signal keeps product analytics off.</Text> : null}
        {customize ? <>
          {productAvailable && !status.productConsentCurrent ? <ChoiceSwitch label="Product analytics" detail="Help us understand feature use and trip planning." value={product} disabled={privacy.saving} onChange={setProduct} theme={theme} /> : null}
          {diagnosticsAvailable && !status.diagnosticsConsentCurrent ? <ChoiceSwitch label="Detailed diagnostics" detail="Send app crash and performance details to help us fix problems." value={diagnostics} disabled={privacy.saving} onChange={setDiagnostics} theme={theme} /> : null}
        </> : null}
        <View style={styles((theme ?? _styleTheme)).buttonRow}>
          <Pressable testID="privacy-choice-accept" accessibilityRole="button" disabled={privacy.saving} style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => { void saveSafely(privacy, choice(true)); }}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Accept</Text></Pressable>
          <Pressable testID="privacy-choice-reject" accessibilityRole="button" disabled={privacy.saving} style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => { void saveSafely(privacy, choice(false)); }}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Reject</Text></Pressable>
          {customize ?
            <Pressable accessibilityRole="button" disabled={privacy.saving} style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => { void saveSafely(privacy, { ...(productAvailable && !status.productConsentCurrent ? { productAnalytics: product } : {}), ...(diagnosticsAvailable && !status.diagnosticsConsentCurrent ? { optionalDiagnostics: diagnostics } : {}) }); }}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Save choices</Text></Pressable>
            : <Pressable accessibilityRole="button" style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => setCustomize(true)}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Customize</Text></Pressable>}
        </View>
        {privacy.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={palette.error}>{privacy.error}</Text> : null}
        <Pressable accessibilityRole="link" onPress={() => { void Linking.openURL(`${backendUrl}/privacy.html`); }}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Read the privacy notice</Text></Pressable>
        </ScrollView>
      </View></View>
    </Modal>
  );
};

export const PrivacyChoiceDialog = (props: PrivacyPromptProps) => {
  const key = useAccountScopeKey(props.backendUrl, props.token);
  return <PrivacyPrompt key={key} {...props} />;
};

type AccountPrivacyProps = {
  privacy: PrivacyController; backendUrl: string; token: string | null; theme: AppTheme;
};
const AccountPrivacyCard = ({ privacy, backendUrl, token, theme: _providedTheme }: AccountPrivacyProps) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const status = privacy.status;
  const palette = paletteFor(theme);
  const [confirmingErase, setConfirmingErase] = useState(false);
  const [erasing, setErasing] = useState(false);
  const [eraseMessage, setEraseMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const live = useRef(false);
  const exportPending = useRef(false);
  const erasePending = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const open = (path: string) => { void Linking.openURL(`${backendUrl}${path}`); };
  const eraseAnalytics = async () => {
    if (!token || erasePending.current) return;
    erasePending.current = true;
    setErasing(true);
    setEraseMessage(null);
    try {
      const result = await deleteAnalyticsData(backendUrl, token);
      if (!live.current) return;
      setEraseMessage(result.status === 'completed'
        ? 'Your analytics and diagnostics data has been deleted.'
        : 'Deletion has started and will finish automatically. Check back later.');
    } catch {
      if (!live.current) return;
      setEraseMessage('Could not delete analytics data. Try again or contact support@wander-bunnies.com.');
    } finally {
      erasePending.current = false;
      if (live.current) { setErasing(false); setConfirmingErase(false); }
    }
  };
  const exportData = async () => {
    if (!token || exportPending.current) return;
    exportPending.current = true;
    setExporting(true);
    setExportMessage(null);
    try {
      const response = await fetch(`${backendUrl}/api/account/export`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error('Could not export account data');
      const content = JSON.stringify(await response.json(), null, 2);
      if (!live.current) return;
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'wanderbunnies-account-export.json';
        link.click();
        URL.revokeObjectURL(url);
        setExportMessage('Your account data export has been downloaded.');
      } else {
        await Share.share({ message: content, title: 'WanderBunnies account export' });
        if (!live.current) return;
        setExportMessage('Your account data export is ready.');
      }
    } catch (error) {
      if (!live.current) return;
      const message = (error as Error).message || 'Could not export account data';
      setExportMessage(message);
      Alert.alert('Export', message);
    } finally {
      exportPending.current = false;
      if (live.current) setExporting(false);
    }
  };
  return <View testID="privacy-settings-card" style={[styles((theme ?? _styleTheme)).card, palette.card]}>
    <Text style={[styles((theme ?? _styleTheme)).title, palette.title]}>Privacy</Text>
    <Text style={[styles((theme ?? _styleTheme)).text, palette.text]}>Necessary account, security, quota and billing records support the service. Optional choices do not affect trip features or price.</Text>
    {privacy.loading && !status ? <Text style={[styles((theme ?? _styleTheme)).text, palette.text]}>Loading privacy settings…</Text> : null}
    {privacy.error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={palette.error}>{privacy.error}</Text> : null}
    <ChoiceSwitch label="Product analytics" detail={status?.privacySignalActive ? 'Blocked on this browser by your privacy signal.' : status?.productCollectionEnabled ? 'Feature and trip-use measurement.' : 'Collection is currently disabled. Your preference will apply when collection is available.'}
      value={status?.productAnalytics === true}
      disabled={!status || privacy.saving || (status.privacySignalActive && status.productAnalytics !== true)}
      onChange={(value) => { void saveSafely(privacy, { productAnalytics: value }); }} theme={theme} />
    <ChoiceSwitch label="Detailed diagnostics" detail={status?.diagnosticsCollectionEnabled ? 'App crash and performance details.' : 'Collection is currently disabled.'}
      value={status?.optionalDiagnostics === true}
      disabled={!status || privacy.saving || (!status.diagnosticsCollectionEnabled && status.optionalDiagnostics !== true)}
      onChange={(value) => { void saveSafely(privacy, { optionalDiagnostics: value }); }} theme={theme} />
    <View style={styles((theme ?? _styleTheme)).buttonRow}>
      <Pressable testID="privacy-notice-button" accessibilityRole="link" style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => open('/privacy.html')}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Privacy notice</Text></Pressable>
      <Pressable accessibilityRole="link" style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => open('/cookies.html')}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Cookie notice</Text></Pressable>
      <Pressable accessibilityRole="link" style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => open('/privacy-choices.html')}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Your choices</Text></Pressable>
      <Pressable accessibilityRole="button" testID="privacy-export-data" disabled={!token || exporting} style={[styles((theme ?? _styleTheme)).button, palette.button, (!token || exporting) && styles((theme ?? _styleTheme)).disabled]} onPress={() => { void exportData(); }}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>{exporting ? 'Exporting…' : 'Export account data'}</Text></Pressable>
      <Pressable accessibilityRole="button" testID="privacy-delete-analytics" disabled={!token || erasing} style={[styles((theme ?? _styleTheme)).button, palette.button, (!token || erasing) && styles((theme ?? _styleTheme)).disabled]} onPress={() => { setEraseMessage(null); setConfirmingErase(true); }}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Delete analytics data</Text></Pressable>
      <Pressable accessibilityRole="link" style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => open('/delete-account.html')}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Delete account</Text></Pressable>
    </View>
    {confirmingErase ? <View style={[styles((theme ?? _styleTheme)).card, palette.card]} testID="privacy-delete-analytics-confirm">
      <Text style={[styles((theme ?? _styleTheme)).text, palette.text]}>This deletes analytics and detailed-diagnostics data linked to your account. Your trips, account and choices stay as they are. To stop future collection, turn the switches above off.</Text>
      <View style={styles((theme ?? _styleTheme)).buttonRow}>
        <Pressable accessibilityRole="button" testID="privacy-delete-analytics-confirm-button" disabled={erasing} style={[styles((theme ?? _styleTheme)).button, palette.button, erasing && styles((theme ?? _styleTheme)).disabled]} onPress={() => { void eraseAnalytics(); }}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>{erasing ? 'Deleting…' : 'Delete'}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={erasing} style={[styles((theme ?? _styleTheme)).button, palette.button]} onPress={() => setConfirmingErase(false)}><Text style={[styles((theme ?? _styleTheme)).buttonText, palette.buttonText]}>Cancel</Text></Pressable>
      </View>
    </View> : null}
    {exportMessage ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles((theme ?? _styleTheme)).text, palette.text]} testID="privacy-export-result">{exportMessage}</Text> : null}
    {eraseMessage ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles((theme ?? _styleTheme)).text, palette.text]} testID="privacy-delete-analytics-result">{eraseMessage}</Text> : null}
  </View>;
};

export const AccountPrivacySettings = (props: AccountPrivacyProps) => {
  const key = useAccountScopeKey(props.backendUrl, props.token);
  return <AccountPrivacyCard key={key} {...props} />;
};
