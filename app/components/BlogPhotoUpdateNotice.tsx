import { screenFetch as fetch } from '../cache/screenFetch';
import React, { useEffect, useRef, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';

export default function BlogPhotoUpdateNotice({ backendUrl, headers, tripId, assetIds, onDismiss }: { backendUrl: string; headers: Record<string, string>; tripId: string; assetIds: string[]; onDismiss: () => void }) {
  const s = themeStyle('blogMainPicture', {}, useAppTheme());
  const [busy, setBusy] = useState(false), [result, setResult] = useState<string | null>(null), [error, setError] = useState(false);
  const pending = useRef(false), live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const send = async () => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(false);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${tripId}/blog/photo-updates`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ assetIds }) });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (live.current) setResult(data.notified ? 'Trip Followers will be notified, if their notification settings allow it.' : 'No Trip Followers can see these photos yet. Share them with followers before notifying them.');
    } catch { if (live.current) setError(true); }
    finally { pending.current = false; if (live.current) setBusy(false); }
  };
  return <View testID="blog-photo-update-notice" style={s.section}>
    <Text style={s.text}>{result || 'Photos added. Let your Trip Followers know there are new pictures?'}</Text>
    {!result ? <><Text style={s.text}>This goes to people you gave a follow code for this trip, and only announces photos shared with them. People who follow you, not the trip, can choose their own alerts for your public posts.</Text><TouchableOpacity accessibilityRole="button" disabled={busy} accessibilityState={{ busy, disabled: busy }} style={s.button} onPress={() => void send()}><Text style={s.text}>{busy ? 'Notifying…' : 'Notify Trip Followers'}</Text></TouchableOpacity></> : null}
    {error ? <Text accessibilityRole="alert" style={s.error}>Could not notify Trip Followers. Please try again.</Text> : null}
    <TouchableOpacity accessibilityRole="button" disabled={busy} style={s.button} onPress={onDismiss}><Text style={s.text}>{result ? 'Close' : 'Not now'}</Text></TouchableOpacity>
  </View>;
}
