import { screenFetch as fetch } from '../../cache/screenFetch';
import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../../theme/theme';
import { useAppTheme as useStyleTheme } from '../../theme/ThemeContext';
import React, { useCallback, useEffect, useState } from 'react';
import { Image, Text, TextInput, TouchableOpacity, View } from 'react-native';

/**
 * Admin → Reports (docs/social-feed-and-stories-plan.md, step 1): what people reported, grouped by
 * the reported comment, post, photo or person, most-reported first. Reports never hide anything by
 * themselves; an admin decides here. Every decision needs a reason and goes to the audit log.
 */

type TargetKind = 'comment' | 'item' | 'asset' | 'story' | 'user';
type Action = 'hide' | 'restore' | 'remove' | 'dismiss';
type QueueState = 'open' | 'actioned' | 'dismissed';

export type ReportQueueEntry = {
  targetKind: TargetKind;
  targetId: string;
  tripId: string | null;
  targetUserId: string | null;
  targetUserName: string | null;
  targetUserPostingSuspended: boolean;
  reportCount: number;
  reasons: Record<string, number>;
  details: string[];
  firstReportedAt: string;
  lastReportedAt: string;
  resolution: string | null;
  actions: Action[];
  preview: { text: string | null; imageUrl: string | null; moreImageUrls?: string[]; status: 'visible' | 'hidden' | 'removed' | 'missing' };
};

const KIND_LABEL: Record<TargetKind, string> = { comment: 'Comment', item: 'Post', asset: 'Photo or video', story: 'Story', user: 'Person' };
const ACTION_LABEL: Record<Action, string> = { hide: 'Hide', restore: 'Restore', remove: 'Remove', dismiss: 'Dismiss' };
const STATUS_LABEL: Record<ReportQueueEntry['preview']['status'], string> = {
  visible: 'Still showing', hidden: 'Hidden', removed: 'Removed', missing: 'No longer exists',
};
const REASON_LABEL: Record<string, string> = { spam: 'spam', harassment: 'harassment', inappropriate: 'inappropriate', private_info: 'private info', other: 'other' };
const STATES: QueueState[] = ['open', 'actioned', 'dismissed'];
const STATE_LABEL: Record<QueueState, string> = { open: 'Open', actioned: 'Acted on', dismissed: 'Dismissed' };

const dateOnly = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '—');
const errorFrom = async (res: Response) =>
  ((await res.json().catch(() => ({}))) as { error?: string })?.error ?? `HTTP ${res.status}`;

export const reasonSummary = (reasons: Record<string, number>): string =>
  Object.entries(reasons)
    .sort(([, a], [, b]) => b - a)
    .map(([reason, count]) => `${count} ${REASON_LABEL[reason] ?? reason}`)
    .join(', ');

export const ReportsSection: React.FC<{ backendUrl: string; headers: Record<string, string>; theme: AppTheme }> = ({ backendUrl, headers, theme: _providedTheme }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const c = theme.colors;
  const [state, setState] = useState<QueueState>('open');
  const [entries, setEntries] = useState<ReportQueueEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [reason, setReason] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canAct = reason.trim().length >= 3;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${backendUrl}/api/admin/reports?state=${state}`, { headers });
      if (!res.ok) throw new Error(await errorFrom(res));
      const data = await res.json();
      setEntries(Array.isArray(data.entries) ? data.entries : []);
    } catch (err: any) {
      setError(err?.message || 'Unable to load reports');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, state]);

  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, request: () => Promise<Response>, done: string) => {
    if (!canAct) return;
    setBusyKey(key);
    setMessage(null);
    setError(null);
    try {
      const res = await request();
      if (!res.ok) throw new Error(await errorFrom(res));
      setMessage(done);
      await load();
    } catch (err: any) {
      setError(err?.message || 'That did not work');
    } finally {
      setBusyKey(null);
    }
  };

  const resolve = (entry: ReportQueueEntry, action: Action) => run(
    `${entry.targetKind}:${entry.targetId}:${action}`,
    () => fetch(`${backendUrl}/api/admin/reports/resolve`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetKind: entry.targetKind, targetId: entry.targetId, action, reason: reason.trim() }),
    }),
    `${ACTION_LABEL[action]}: done.`
  );

  const setSuspension = (entry: ReportQueueEntry, suspended: boolean) => run(
    `${entry.targetUserId}:suspend`,
    () => fetch(`${backendUrl}/api/admin/users/${encodeURIComponent(String(entry.targetUserId))}/posting-suspension`, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ suspended, reason: reason.trim() }),
    }),
    suspended ? 'Posting suspended.' : 'Posting restored.'
  );

  const actionButton = ({ key, label, danger = false, testID, onPress, busy }: { key: string; label: string; danger?: boolean; testID: string; onPress: () => void; busy: boolean }) => (
    <TouchableOpacity
      key={key}
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !canAct || busy }}
      disabled={!canAct || busy}
      onPress={onPress}
      style={themeStyle('components_admin_ReportsSection_14', { c: c, danger: danger, disabled: !canAct || busy }, (theme ?? _styleTheme))}
    >
      <Text style={themeStyle('components_admin_ReportsSection_15', { c: c, danger: danger }, (theme ?? _styleTheme))}>{busy ? 'Working…' : label}</Text>
    </TouchableOpacity>
  );

  return (
    <View testID="admin-reports" style={themeStyle('components_admin_ReportsSection_1', {  }, (theme ?? _styleTheme))}>
      <Text style={themeStyle('components_admin_ReportsSection_2', { c: c }, (theme ?? _styleTheme))}>Reports</Text>
      <Text style={themeStyle('components_admin_ReportsSection_3', { c: c }, (theme ?? _styleTheme))}>
        What people reported, most-reported first. Reports never hide anything by themselves. Hide and Restore can be undone;
        Remove deletes the post for everyone. Suspending posting stops someone posting, commenting or uploading, but they can still read.
      </Text>
      <View style={themeStyle('components_admin_ReportsSection_4', {  }, (theme ?? _styleTheme))}>
        {STATES.map((option) => (
          <TouchableOpacity
            key={option}
            testID={`admin-reports-state-${option}`}
            accessibilityRole="button"
            accessibilityState={{ selected: state === option }}
            onPress={() => setState(option)}
            style={themeStyle('components_admin_ReportsSection_5', { c: c, selected: state === option }, (theme ?? _styleTheme))}
          >
            <Text style={themeStyle('components_admin_ReportsSection_6', { c: c, selected: state === option }, (theme ?? _styleTheme))}>{STATE_LABEL[option]}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <TextInput
        testID="admin-reports-reason"
        accessibilityLabel="Reason for your decision"
        placeholder="Reason for your decision (required, audited)"
        placeholderTextColor={c.textMuted}
        value={reason}
        onChangeText={setReason}
        style={themeStyle('components_admin_ReportsSection_7', { c: c }, (theme ?? _styleTheme))}
      />
      {message ? <Text testID="admin-reports-message" style={themeStyle('components_admin_ReportsSection_16', { c: c }, (theme ?? _styleTheme))}>{message}</Text> : null}
      {error ? <Text testID="admin-reports-error" style={themeStyle('components_admin_ReportsSection_17', { c: c }, (theme ?? _styleTheme))}>{error}</Text> : null}
      {loading ? <Text style={themeStyle('components_admin_ReportsSection_3', { c: c }, (theme ?? _styleTheme))}>Loading…</Text> : null}
      {!loading && !entries.length && !error ? (
        <Text testID="admin-reports-empty" style={themeStyle('components_admin_ReportsSection_3', { c: c }, (theme ?? _styleTheme))}>
          {state === 'open' ? 'No open reports.' : 'Nothing here yet.'}
        </Text>
      ) : null}
      {entries.map((entry) => {
        const key = `${entry.targetKind}:${entry.targetId}`;
        return (
          <View key={key} testID={`admin-report-${entry.targetKind}-${entry.targetId}`} style={themeStyle('components_admin_ReportsSection_8', { c: c }, (theme ?? _styleTheme))}>
            <Text style={themeStyle('components_admin_ReportsSection_9', { c: c }, (theme ?? _styleTheme))}>
              {KIND_LABEL[entry.targetKind]} · {entry.reportCount} {entry.reportCount === 1 ? 'report' : 'reports'} ({reasonSummary(entry.reasons)})
            </Text>
            <Text style={themeStyle('components_admin_ReportsSection_10', { c: c }, (theme ?? _styleTheme))}>
              {entry.targetKind === 'user' ? 'Account' : 'By'}: {entry.targetUserName ?? 'Unknown'} · {STATUS_LABEL[entry.preview.status]}
              {' · '}Reported {dateOnly(entry.firstReportedAt)}{entry.lastReportedAt !== entry.firstReportedAt ? ` to ${dateOnly(entry.lastReportedAt)}` : ''}
              {entry.resolution ? ` · Decision: ${entry.resolution}` : ''}
            </Text>
            {entry.targetUserPostingSuspended ? (
              <Text style={themeStyle('components_admin_ReportsSection_18', { c: c }, (theme ?? _styleTheme))}>Posting suspended</Text>
            ) : null}
            {[entry.preview.imageUrl, ...(entry.preview.moreImageUrls ?? [])].filter((url): url is string => Boolean(url)).map((url) => (
              <Image
                key={url}
                source={{ uri: url }}
                accessibilityLabel="Reported photo"
                style={themeStyle('components_admin_ReportsSection_12', { c: c }, (theme ?? _styleTheme))}
              />
            ))}
            {entry.preview.text ? <Text style={themeStyle('components_admin_ReportsSection_11', { c: c }, (theme ?? _styleTheme))}>{entry.preview.text}</Text> : null}
            {entry.details.map((detail, index) => (
              <Text key={index} style={themeStyle('components_admin_ReportsSection_10', { c: c }, (theme ?? _styleTheme))}>“{detail}”</Text>
            ))}
            <View style={themeStyle('components_admin_ReportsSection_13', {  }, (theme ?? _styleTheme))}>
              {entry.actions
                .filter((action) => (action === 'restore' ? entry.preview.status === 'hidden' : action === 'hide' ? entry.preview.status === 'visible' : action === 'remove' ? entry.preview.status === 'visible' : state === 'open'))
                .map((action) => actionButton({
                  key: action,
                  testID: `admin-report-${action}-${entry.targetId}`,
                  label: ACTION_LABEL[action],
                  danger: action === 'hide' || action === 'remove',
                  busy: busyKey === `${key}:${action}`,
                  onPress: () => { void resolve(entry, action); },
                }))}
              {entry.targetUserId ? actionButton({
                key: 'suspend',
                testID: `admin-report-suspend-${entry.targetId}`,
                label: entry.targetUserPostingSuspended ? 'Restore posting' : 'Suspend posting',
                danger: !entry.targetUserPostingSuspended,
                busy: busyKey === `${entry.targetUserId}:suspend`,
                onPress: () => { void setSuspension(entry, !entry.targetUserPostingSuspended); },
              }) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
};

export default ReportsSection;
