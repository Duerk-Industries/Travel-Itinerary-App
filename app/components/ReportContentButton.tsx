import { resolveComponentTheme as resolveStyleTheme, themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// A small "Report" link for posts and photos written by someone else (docs/social-feed-and-stories-plan.md,
// step 1). Tapping it shows the reasons; picking one sends the report, which goes to the admin
// review queue. Reports never hide anything by themselves.
import React, { useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { REPORT_REASONS, type ReportReason } from '../tabs/safety';

type Props = {
  label?: string;
  onReport: (reason: ReportReason) => Promise<void>;
  // Default to the theme's colours when the caller does not pass its own.
  textColor?: string;
  mutedColor?: string;
  borderColor?: string;
  theme?: any;
  testID?: string;
};

const ReportContentButton: React.FC<Props> = ({ label = 'Report', onReport, textColor: textProp, mutedColor: mutedProp, borderColor: borderProp, theme: _providedTheme, testID }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const colors = (theme ?? _styleTheme)?.colors;
  const textColor = textProp ?? colors?.text;
  const mutedColor = mutedProp ?? colors?.textMuted;
  const borderColor = borderProp ?? colors?.border;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const send = async (reason: ReportReason) => {
    setBusy(true);
    setError('');
    try {
      await onReport(reason);
      setSent(true);
      setOpen(false);
    } catch (err: any) {
      setError(err?.message || 'Unable to send your report');
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <View style={themeStyle('components_ReportContentButton_1', {  }, (theme ?? _styleTheme))}>
        <Text testID={testID ? `${testID}-sent` : undefined} style={themeStyle('components_ReportContentButton_2', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
          Thanks. We'll review it.
        </Text>
      </View>
    );
  }

  return (
    <View testID={testID} style={themeStyle('components_ReportContentButton_1', {  }, (theme ?? _styleTheme))}>
      {open ? (
        <View style={themeStyle('components_ReportContentButton_3', {  }, (theme ?? _styleTheme))}>
          <Text style={themeStyle('components_ReportContentButton_2', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Why?</Text>
          {REPORT_REASONS.map((reason) => (
            <TouchableOpacity
              key={reason.value}
              testID={testID ? `${testID}-${reason.value}` : undefined}
              accessibilityRole="button"
              disabled={busy}
              onPress={() => { void send(reason.value); }}
              style={themeStyle('components_ReportContentButton_4', { borderColor: borderColor }, (theme ?? _styleTheme))}
            >
              <Text style={themeStyle('components_ReportContentButton_5', { textColor: textColor }, (theme ?? _styleTheme))}>{reason.label}</Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity testID={testID ? `${testID}-cancel` : undefined} accessibilityRole="button" onPress={() => setOpen(false)}>
            <Text style={themeStyle('components_ReportContentButton_2', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Cancel</Text>
          </TouchableOpacity>
          {busy ? <ActivityIndicator size="small" color={mutedColor} /> : null}
        </View>
      ) : (
        <TouchableOpacity testID={testID ? `${testID}-open` : undefined} accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={() => setOpen(true)}>
          <Text style={themeStyle('components_ReportContentButton_2', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{label}</Text>
        </TouchableOpacity>
      )}
      {error ? <Text style={themeStyle('components_ReportContentButton_6', {  }, (theme ?? _styleTheme))}>{error}</Text> : null}
    </View>
  );
};

export default ReportContentButton;
