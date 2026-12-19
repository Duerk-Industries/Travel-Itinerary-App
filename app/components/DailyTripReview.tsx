import React, { useEffect, useState } from 'react';
import { Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { TripReviewSchedule } from '../../server/src/types';
import { DraftApiError, fetchDailyReview, saveDailyReview, type DraftApi } from '../tabs/itineraryDrafts';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';

export default function DailyTripReview({ api, tripId, onOpenDraft }: { api: DraftApi; tripId: string; onOpenDraft: (id: string) => void }) {
  const theme = useAppTheme();
  const s = themeStyle('itineraryDraftsPanel', {}, theme);
  const [schedule, setSchedule] = useState<TripReviewSchedule | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [time, setTime] = useState('07:00');
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let active = true;
    setLoaded(false); setError(null); setSaved(false); setUnavailable(false);
    fetchDailyReview(api, tripId).then(({ schedule: value }) => {
      if (!active) return;
      setSchedule(value); setEnabled(value?.enabled ?? false);
      setTime(value?.time ?? '07:00'); setTimezone(value?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC');
      setLoaded(true);
    }).catch(e => { if (active) {
      if (e instanceof DraftApiError && e.status === 404) setUnavailable(true);
      else setError('Daily review settings could not load.');
    } });
    return () => { active = false; };
  }, [api, tripId]);
  const save = async () => {
    setBusy(true); setError(null); setSaved(false);
    try { const result = await saveDailyReview(api, tripId, { enabled, time, timezone }); setSchedule(result.schedule); setSaved(true); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save daily review.'); }
    finally { setBusy(false); }
  };
  if (unavailable) return null;
  return <View style={s.banner} testID="daily-trip-review">
    <Text style={s.bannerTitle}>Daily trip review</Text>
    <Text style={s.muted}>Suggest activities for today and the next two days, or the start of an upcoming trip. Reviews use your AI allowance and appear as private drafts. Dated trips only.</Text>
    <View style={s.row}><Text style={s.muted}>Daily review enabled</Text><Switch accessibilityLabel="Daily review enabled" value={enabled} disabled={!loaded || busy} onValueChange={value => { setEnabled(value); setSaved(false); }} /></View>
    <Text style={s.muted}>Review time (24-hour) and trip timezone</Text>
    <TextInput style={s.reviewInput} accessibilityLabel="Daily review time" value={time} onChangeText={setTime} placeholder="07:00" autoCorrect={false} editable={loaded && !busy} />
    <TextInput style={s.reviewInput} accessibilityLabel="Daily review timezone" value={timezone} onChangeText={setTimezone} placeholder="Europe/Paris" autoCapitalize="none" autoCorrect={false} editable={loaded && !busy} />
    <TouchableOpacity accessibilityRole="button" disabled={!loaded || busy} onPress={() => void save()}><Text style={s.link}>{busy ? 'Saving…' : 'Save daily review'}</Text></TouchableOpacity>
    {saved ? <Text style={s.muted}>Daily review settings saved.</Text> : null}
    {schedule?.enabled ? <Text style={s.muted}>Next review: {new Date(schedule.nextRunAt).toLocaleString(undefined, { timeZone: schedule.timezone })} ({schedule.timezone})</Text> : null}
    {schedule?.lastError ? <Text style={s.error}>{schedule.lastError}</Text> : null}
    {schedule?.lastDraftId ? <TouchableOpacity accessibilityRole="button" onPress={() => onOpenDraft(schedule.lastDraftId!)}><Text style={s.link}>Open latest review</Text></TouchableOpacity> : null}
    {error ? <Text style={s.error}>{error}</Text> : null}
  </View>;
}
