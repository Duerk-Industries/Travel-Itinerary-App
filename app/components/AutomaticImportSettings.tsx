import { screenFetch as fetch } from '../cache/screenFetch';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { TouchableOpacity, View } from 'react-native';
import { ThemedText as Text } from './ThemedText';
import type { RecentAutoAssignment } from '../../server/src/ingestion/shared/repository';
import { useAccountScopeKey } from '../hooks/useAccountScopeKey';

type Props = {
  backendUrl: string; headers: Record<string, string>; onChanged?: () => void;
};
function AutomaticImportCard({ backendUrl, headers, onChanged }: Props) {
  const _styleTheme = useStyleTheme();
  const [setting, setSetting] = useState<{ available: boolean; enabled: boolean; choice: boolean | null } | null>(null);
  const [recent, setRecent] = useState<RecentAutoAssignment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const request = useRef(0);
  const busy = useRef(false), epoch = useRef(0);
  const auth = headers.Authorization ?? headers.authorization;
  const load = useCallback(async () => {
    const current = epoch.current;
    const id = ++request.current;
    setLoading(true);
    try {
      const [settings, items] = await Promise.all([
        fetch(`${backendUrl}/api/ingestion/settings`, { headers }),
        fetch(`${backendUrl}/api/ingestion/auto-added`, { headers }),
      ]);
      if (current !== epoch.current || id !== request.current) return;
      if (settings.status === 404 && items.status === 404) { setSetting(null); setRecent([]); setError(null); return; }
      if (!settings.ok || !items.ok) {
        if ([401, 403].includes(settings.status) || [401, 403].includes(items.status)) { setSetting(null); setRecent([]); }
        throw new Error('Automatic import settings could not load. Please try again.');
      }
      const [data, history] = await Promise.all([settings.json(), items.json()]);
      if (current !== epoch.current || id !== request.current) return;
      setSetting(data.autoAssign ?? null); setRecent(Array.isArray(history.items) ? history.items : []); setError(null);
    } catch { if (current === epoch.current && id === request.current) setError('Automatic import settings could not load. Please try again.'); }
    finally { if (current === epoch.current && id === request.current) setLoading(false); }
  }, [backendUrl, auth]);
  useEffect(() => {
    epoch.current += 1; setSetting(null); setRecent([]); setError(null); void load();
    return () => { epoch.current += 1; };
  }, [load]);
  const act = async (path: string, method: string, body?: unknown) => {
    if (busy.current) return;
    busy.current = true; setSaving(true);
    request.current += 1; // A read started before this mutation cannot restore its old state.
    const current = epoch.current;
    try {
      const response = await fetch(`${backendUrl}/api/ingestion/${path}`, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = response.status === 204 ? {} : await response.json();
      if (current !== epoch.current) return;
      if (!response.ok) throw new Error(data.error || 'The change could not be saved. Please try again.');
      setError(null); await load(); if (current === epoch.current) onChanged?.();
    } catch (error) { if (current === epoch.current) setError((error as Error).message); }
    finally { busy.current = false; if (current === epoch.current) setSaving(false); }
  };
  if (!loading && !error && !setting?.available && !recent.length) return null;
  const disabledStyle = themeStyle('settingsControlDisabled', {}, _styleTheme);
  return <View testID="automatic-import-settings" style={themeStyle('components_AutomaticImportSettings_1', {  }, _styleTheme)}>
    <Text accessibilityRole="header" style={themeStyle('settingsSectionTitle', {}, _styleTheme)}>Automatically added bookings</Text>
    <Text>When enabled, an uploaded booking with one strong trip match can be added for you. Uncertain bookings need your review. Forwarded email still needs review. Undo is available for seven days unless someone edits the booking or its finances.</Text>
    {setting?.available && <TouchableOpacity accessibilityRole="switch" accessibilityLabel="Automatically add matching bookings"
      disabled={saving || loading} accessibilityState={{ checked: setting.enabled, disabled: saving || loading, busy: saving }} style={[themeStyle('components_AutomaticImportSettings_2', {  }, _styleTheme), (saving || loading) && disabledStyle]}
      onPress={() => void act('settings', 'PUT', { autoAssign: !setting.enabled })}>
      <Text>Automatically add matching bookings: {setting.enabled ? 'On' : 'Off'}</Text>
    </TouchableOpacity>}
    {loading && <Text accessibilityLiveRegion="polite">Loading automatic import settings…</Text>}
    {error && <Text accessibilityRole="alert" style={themeStyle('settingsErrorText', {}, _styleTheme)}>{error}</Text>}
    <TouchableOpacity accessibilityRole="button" disabled={saving || loading} accessibilityState={{ disabled: saving || loading }} style={[themeStyle('components_AutomaticImportSettings_3', {  }, _styleTheme), (saving || loading) && disabledStyle]} onPress={() => void load()}><Text>Refresh automatically added bookings</Text></TouchableOpacity>
    {recent.map(row => <View key={row.item.id}>
      <Text>{row.item.providerVendor || row.item.itemType} · Added to {row.tripName || 'your trip'}</Text>
      <Text>{row.reasons.join(' · ')} · Undo until {new Date(row.undoExpiresAt).toLocaleString()}</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Undo ${row.item.providerVendor || row.item.itemType}`}
        disabled={saving || loading} accessibilityState={{ disabled: saving || loading, busy: saving }} style={[themeStyle('components_AutomaticImportSettings_4', {  }, _styleTheme), (saving || loading) && disabledStyle]} onPress={() => void act(`review-items/${encodeURIComponent(row.item.id)}/undo`, 'POST')}><Text>Undo</Text></TouchableOpacity>
    </View>)}
  </View>;
}

export default function AutomaticImportSettings(props: Props) {
  const key = useAccountScopeKey(props.backendUrl, props.headers.Authorization ?? props.headers.authorization);
  return <AutomaticImportCard key={key} {...props} />;
}
