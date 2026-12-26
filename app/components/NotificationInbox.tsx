import { screenFetch as fetch } from '../cache/screenFetch';
import IconText from './IconText';
import { ThemedText as Text } from './ThemedText';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, TextInput, TouchableOpacity, View } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import Modal from './KeyboardAwareModal';
import type { Notification, NotificationPreferences, BlogPhotoFocus } from '../../server/src/types';
import { getSocket } from '../utils/socket';
import { registerForPushNotificationsAsync } from '../utils/pushNotifications';
import { useAccountScopeKey } from '../hooks/useAccountScopeKey';

const BLOG_ACTION_LABELS = { preview: 'Preview', view: 'View public blog', make_private: 'Make private' } as const;
type BlogAction = keyof typeof BLOG_ACTION_LABELS;
type InboxRow = Pick<Notification, 'id' | 'category' | 'title' | 'body' | 'createdAt' | 'readAt'> & { blogActions?: BlogAction[] };
const LABELS: Record<string, string> = { import_result: 'Imported bookings', cancellation_deadline: 'Cancellation deadlines', ai_finished: 'Itinerary ready', trip_digest: 'Daily summary', feed_digest: 'Daily summary of trips and people you follow', new_follower: 'New blog followers', person_posted: 'New posts from people you chose', activity_recap: 'Activity recap', blog_photos_added: 'New trip photos', blog_comment: 'Comments on your photos and posts', blog_visibility: 'Blog going public', itinerary_draft_shared: 'Itinerary drafts shared', itinerary_draft_applied: 'Itinerary drafts applied', itinerary_draft_revised: 'Itinerary draft revisions (in app only)' };
type Props = {
  backendUrl: string; token: string; openNotificationId?: string | null; onOpenHandled?: () => void; onOpen: (target: { tripId: string | null; page: 'ingest' | 'blog' | 'overview' | 'feed' | 'account-privacy' | 'public_blog'; publicPath?: string; activityId?: string; openChat?: boolean; draftId?: string | null; blogPhoto?: BlogPhotoFocus; blogPreview?: boolean; blogPrivacyChanged?: boolean }) => void;
};
function Inbox({ backendUrl, token, onOpen, openNotificationId, onOpenHandled }: Props) {
  const _styleTheme = useStyleTheme();
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<InboxRow[]>([]);
  const [count, setCount] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<NotificationPreferences[]>([]);
  const [digestEditing, setDigestEditing] = useState(false);
  const [digestTime, setDigestTime] = useState('08:00');
  const [digestTimezone, setDigestTimezone] = useState('UTC');
  const [timingCategory, setTimingCategory] = useState<string | null>(null);
  const [timezone, setTimezone] = useState('UTC');
  const [quietStart, setQuietStart] = useState('22:00');
  const [quietEnd, setQuietEnd] = useState('08:00');
  const [settings, setSettings] = useState(false);
  const [savingPreference, setSavingPreference] = useState(false);
  const epoch = useRef(0);
  const request = useRef(0);
  const preferenceRequest = useRef(0);
  const [loading, setLoading] = useState(false);
  const headers = { Authorization: `Bearer ${token}` };
  const busy = useRef(false);
  const load = useCallback(async (next?: string) => {
    const current = epoch.current;
    const id = ++request.current;
    setLoading(true);
    try {
      const response = await fetch(`${backendUrl}/api/notifications?limit=20${next ? `&cursor=${encodeURIComponent(next)}` : ''}`, { headers: { Authorization: `Bearer ${token}` } });
      if (response.status === 404) { if (current === epoch.current && id === request.current) { setEnabled(false); setRows([]); setError(null); } return; }
      if (!response.ok) throw new Error('Updates could not load. Please refresh.');
      const data = await response.json(); if (current !== epoch.current || id !== request.current) return;
      if (!Array.isArray(data.notifications) || !Number.isFinite(data.unreadCount)) throw new Error('Updates could not load. Please refresh.');
      setEnabled(true); setError(null); setCount(data.unreadCount); setCursor(data.nextCursor);
      setRows(previous => next ? [...new Map([...previous, ...data.notifications].map(row => [row.id, row])).values()] : data.notifications);
    } catch (error) { if (current === epoch.current && id === request.current) setError((error as Error).message); }
    finally { if (current === epoch.current && id === request.current) setLoading(false); }
  }, [backendUrl, token]);
  useEffect(() => {
    epoch.current += 1; setRows([]); setCount(0); setOpen(false); setPreferences([]); setEnabled(false); setSettings(false); setError(null);
    void load();
    let socket: ReturnType<typeof getSocket> | null = null;
    try { socket = getSocket(); } catch { /* The inbox also works without a socket. */ }
    const refresh = () => { void load(); };
    socket?.on('connect', refresh); socket?.on('notification:changed', refresh);
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { epoch.current += 1; socket?.off('connect', refresh); socket?.off('notification:changed', refresh); subscription.remove(); };
  }, [load]);
  const read = async (ids: string[] | 'all') => {
    const response = await fetch(`${backendUrl}/api/notifications/read`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(ids === 'all' ? { all: true } : { ids }) });
    if (!response.ok) throw new Error('Updates could not be marked read.');
  };
  const visit = async (row: Pick<InboxRow, 'id'>, blogAction?: BlogAction) => {
    const current = epoch.current;
    try {
      const actionQuery = blogAction ? `?action=${blogAction}` : '';
      const response = await fetch(`${backendUrl}/api/notifications/${encodeURIComponent(row.id)}/open${actionQuery}`, { headers });
      const target = await response.json(); if (!response.ok) throw new Error(target.error || 'This update is no longer available.');
      if (current !== epoch.current) return;
      if (blogAction === 'make_private') {
        if (!target.tripId) throw new Error('This trip is no longer available.');
        const privacy = await fetch(`${backendUrl}/api/trips/${encodeURIComponent(target.tripId)}/blog/publication/privacy`, {
          method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ optOut: true }),
        });
        if (!privacy.ok) throw new Error('Public viewing could not be turned off.');
        if (current !== epoch.current) return;
        target.blogPrivacyChanged = true;
      }
      await read([row.id]); if (current !== epoch.current) return;
      await load(); if (current !== epoch.current) return; setOpen(false); onOpen(target);
    } catch (error) { if (current === epoch.current) { setOpen(true); setError((error as Error).message); } }
  };
  useEffect(() => {
    const current = epoch.current;
    if (openNotificationId) { void visit({ id: openNotificationId }).finally(() => { if (current === epoch.current) onOpenHandled?.(); }); }
  }, [openNotificationId, token, backendUrl]);
  const showSettings = async () => {
    const current = epoch.current;
    const id = ++preferenceRequest.current;
    try {
      const response = await fetch(`${backendUrl}/api/notifications/preferences`, { headers });
      if (!response.ok) throw new Error('Notification settings could not load.');
      const data = await response.json(); if (current !== epoch.current || id !== preferenceRequest.current) return;
      setPreferences(data.preferences); setSettings(true);
    } catch (error) { if (current === epoch.current && id === preferenceRequest.current) setError((error as Error).message); }
  };
  const toggle = async (preference: NotificationPreferences, channel: 'inApp' | 'push' | 'email') => {
    if (busy.current) return; busy.current = true; setSavingPreference(true);
    preferenceRequest.current += 1;
    const current = epoch.current;
    try {
      if (channel === 'push' && !preference.push && Platform.OS !== 'web' && !(await registerForPushNotificationsAsync(token, { backendUrl, isCurrent: () => current === epoch.current }))) throw new Error('Mobile alerts are unavailable or permission was declined. Your inbox still works.');
      if (current !== epoch.current) return;
      const update = { category: preference.category, inApp: preference.inApp, push: preference.push, email: preference.email, quietTiming: preference.quietTiming, [channel]: !preference[channel] };
      const response = await fetch(`${backendUrl}/api/notifications/preferences`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ preferences: [update] }) });
      if (!response.ok) throw new Error('Settings could not be saved. Please try again.');
      if (current !== epoch.current) return;
      setPreferences(previous => previous.map(row => row.category === preference.category ? { ...row, ...update } : row));
    } catch (error) { if (current === epoch.current) setError((error as Error).message); }
    finally { busy.current = false; if (current === epoch.current) setSavingPreference(false); }
  };
  const saveTiming = async (preference: NotificationPreferences, clear = false) => {
    if (busy.current) return;
    preferenceRequest.current += 1;
    busy.current = true; setSavingPreference(true);
    const current = epoch.current;
    try {
      const quietTiming = clear ? null : { timezone, quietStart, quietEnd };
      const update = { category: preference.category, inApp: preference.inApp, push: preference.push, email: preference.email, quietTiming };
      const response = await fetch(`${backendUrl}/api/notifications/preferences`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ preferences: [update] }) });
      if (!response.ok) throw new Error('Use a timezone such as America/New_York and 24-hour times such as 22:00.');
      if (current !== epoch.current) return;
      setPreferences(previous => previous.map(row => row.category === preference.category ? { ...row, quietTiming } : row));
      setTimingCategory(null); setError(null);
    } catch (error) { if (current === epoch.current) setError((error as Error).message); }
    finally { busy.current = false; if (current === epoch.current) setSavingPreference(false); }
  };
  const saveDigest = async (preference: NotificationPreferences, clear = false) => {
    if (busy.current) return; busy.current = true; setSavingPreference(true);
    preferenceRequest.current += 1;
    const current = epoch.current;
    try {
      const digestTiming = clear ? null : { timezone: digestTimezone, time: digestTime };
      const response = await fetch(`${backendUrl}/api/notifications/preferences`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ preferences: [{ category: preference.category, inApp: preference.inApp, push: preference.push, email: preference.email, digestTiming }] }) });
      if (!response.ok) throw new Error('Use a timezone such as America/New_York and a 24-hour time such as 08:00.');
      if (current !== epoch.current) return;
      setPreferences(previous => previous.map(row => row.category === preference.category ? { ...row, digestTiming } : row));
      setDigestEditing(false); setError(null);
    } catch (error) { if (current === epoch.current) setError((error as Error).message); }
    finally { busy.current = false; if (current === epoch.current) setSavingPreference(false); }
  };
  if (!enabled && !error) return null;
  const buttonStyle = themeStyle('components_NotificationInbox_1', {  }, _styleTheme);
  return <>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Notifications, ${count} unread`} onPress={() => { setOpen(true); void load(); }} style={buttonStyle}><IconText>🔔{count ? ` ${count}` : ''}</IconText></TouchableOpacity>
    <Modal visible={open} transparent animationType="none" onRequestClose={() => setOpen(false)}>
      <View style={themeStyle('components_NotificationInbox_2', {  }, _styleTheme)}>
        <View accessibilityViewIsModal style={themeStyle('components_NotificationInbox_3', {  }, _styleTheme)}>
          <Text accessibilityRole="header" style={themeStyle('components_NotificationInbox_4', {  }, _styleTheme)}>Notifications</Text>
          <TouchableOpacity style={buttonStyle} accessibilityRole="button" onPress={() => setOpen(false)}><Text>Close notifications</Text></TouchableOpacity>
          {error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={themeStyle('settingsErrorText', {}, _styleTheme)}>{error}</Text>}
          <View style={themeStyle('components_NotificationInbox_5', {  }, _styleTheme)}>
            <TouchableOpacity style={buttonStyle} accessibilityRole="button" onPress={() => void load()}><Text>Refresh</Text></TouchableOpacity>
            <TouchableOpacity style={buttonStyle} accessibilityRole="button" onPress={() => {
              const current = epoch.current;
              void read('all').then(() => { if (current === epoch.current) return load(); }).catch(err => { if (current === epoch.current) setError((err as Error).message); });
            }}><Text>Mark all read</Text></TouchableOpacity>
            <TouchableOpacity style={buttonStyle} accessibilityRole="button" onPress={() => void showSettings()}><Text>Alert settings</Text></TouchableOpacity>
          </View>
          <ScrollView scrollPolicy="dialog">
            {settings ? <>
              <Text>Important updates and Daily summary have independent inbox, mobile alert, and email choices. Turning mobile alerts off never enables email.</Text>
              {preferences.map(preference => <View key={preference.category} style={themeStyle('components_NotificationInbox_6', {  }, _styleTheme)}>
                <Text style={themeStyle('components_NotificationInbox_7', {  }, _styleTheme)}>{LABELS[preference.category] || preference.category.replace(/_/g, ' ')}</Text>
                {(preference.category === 'trip_digest' || preference.category === 'feed_digest') && <>
                  <TouchableOpacity style={buttonStyle} accessibilityRole="button" onPress={() => {
                    setDigestTime(preference.digestTiming?.time || '08:00'); setDigestTimezone(preference.digestTiming?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'); setDigestEditing(true);
                  }}><Text>{preference.digestTiming ? 'Edit daily summary time' : 'Set daily summary time'}</Text></TouchableOpacity>
                  {digestEditing && <View>
                    <Text>Summaries cover a UTC calendar day and arrive at your next chosen local time. Clock-change gaps use the next valid time. Mobile alerts and email also respect quiet hours.</Text>
                    <TextInput accessibilityLabel="Daily summary timezone" value={digestTimezone} onChangeText={setDigestTimezone} placeholderTextColor={_styleTheme.colors.textMuted} style={themeStyle('components_NotificationInbox_8', {  }, _styleTheme)} />
                    <TextInput accessibilityLabel="Daily summary time, 24 hour time" value={digestTime} onChangeText={setDigestTime} placeholderTextColor={_styleTheme.colors.textMuted} style={themeStyle('components_NotificationInbox_9', {  }, _styleTheme)} />
                    <TouchableOpacity style={buttonStyle} accessibilityRole="button" disabled={savingPreference} onPress={() => void saveDigest(preference)}><Text>Save summary time</Text></TouchableOpacity>
                    <TouchableOpacity style={buttonStyle} accessibilityRole="button" disabled={savingPreference} onPress={() => void saveDigest(preference, true)}><Text>Use midnight UTC</Text></TouchableOpacity>
                  </View>}
                </>}
                <TouchableOpacity style={buttonStyle} accessibilityRole="button" onPress={() => {
                  setTimingCategory(preference.category); setTimezone(preference.quietTiming?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
                  setQuietStart(preference.quietTiming?.quietStart || '22:00'); setQuietEnd(preference.quietTiming?.quietEnd || '08:00');
                }}><Text>{preference.quietTiming ? 'Edit quiet hours' : 'Set quiet hours'}</Text></TouchableOpacity>
                {timingCategory === preference.category && <View>
                  <Text>Mobile alerts and email wait until quiet hours end. Updates still appear in your inbox.</Text>
                  <TextInput accessibilityLabel="Quiet hours timezone" value={timezone} onChangeText={setTimezone} placeholderTextColor={_styleTheme.colors.textMuted} style={themeStyle('components_NotificationInbox_10', {  }, _styleTheme)} />
                  <TextInput accessibilityLabel="Quiet hours start, 24 hour time" value={quietStart} onChangeText={setQuietStart} placeholderTextColor={_styleTheme.colors.textMuted} style={themeStyle('components_NotificationInbox_11', {  }, _styleTheme)} />
                  <TextInput accessibilityLabel="Quiet hours end, 24 hour time" value={quietEnd} onChangeText={setQuietEnd} placeholderTextColor={_styleTheme.colors.textMuted} style={themeStyle('components_NotificationInbox_12', {  }, _styleTheme)} />
                  <TouchableOpacity style={buttonStyle} accessibilityRole="button" disabled={savingPreference} onPress={() => void saveTiming(preference)}><Text>Save quiet hours</Text></TouchableOpacity>
                  <TouchableOpacity style={buttonStyle} accessibilityRole="button" disabled={savingPreference} onPress={() => void saveTiming(preference, true)}><Text>Turn quiet hours off</Text></TouchableOpacity>
                </View>}
                {(['inApp', 'push', 'email'] as const).map(channel => <TouchableOpacity key={channel} style={buttonStyle} disabled={savingPreference} accessibilityRole="checkbox" accessibilityState={{ checked: preference[channel], disabled: savingPreference }} accessibilityLabel={`${LABELS[preference.category] || preference.category} ${channel}`}
                  onPress={() => void toggle(preference, channel)}><IconText>{preference[channel] ? '☑' : '☐'} {channel === 'inApp' ? 'Inbox' : channel === 'push' ? 'Mobile alerts' : 'Email'}</IconText></TouchableOpacity>)}
              </View>)}
              <TouchableOpacity style={buttonStyle} accessibilityRole="button" onPress={() => setSettings(false)}><Text>Back to updates</Text></TouchableOpacity>
            </> : <>
              {loading && <Text accessibilityLiveRegion="polite">Loading updates…</Text>}
              {!loading && !error && !rows.length && <Text>You’re all caught up.</Text>}
              {rows.map(row => <View key={row.id} style={themeStyle('components_NotificationInbox_13', { buttonStyle }, _styleTheme)}>
                <TouchableOpacity accessibilityRole="button" onPress={() => void visit(row)}>
                  <Text style={themeStyle('components_NotificationInbox_14', { row }, _styleTheme)}>{row.readAt ? '' : 'Unread · '}{row.title}</Text><Text>{row.body}</Text><Text>{new Date(row.createdAt).toLocaleString()}</Text>
                </TouchableOpacity>
                {!!row.blogActions?.length && <View style={themeStyle('components_NotificationInbox_5', {}, _styleTheme)}>
                  {row.blogActions.map(action => <TouchableOpacity key={action} style={buttonStyle} accessibilityRole="button" onPress={() => void visit(row, action)}><Text>{BLOG_ACTION_LABELS[action]}</Text></TouchableOpacity>)}
                </View>}
              </View>)}
              {cursor && <TouchableOpacity style={[buttonStyle, loading && themeStyle('settingsControlDisabled', {}, _styleTheme)]} disabled={loading} accessibilityState={{ disabled: loading }} accessibilityRole="button" onPress={() => void load(cursor)}><Text>Older updates</Text></TouchableOpacity>}
            </>}
          </ScrollView>
        </View>
      </View>
    </Modal>
  </>;
}

export default function NotificationInbox(props: Props) {
  const key = useAccountScopeKey(props.backendUrl, props.token);
  return <Inbox key={key} {...props} />;
}
