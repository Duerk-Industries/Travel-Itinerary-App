import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import type { BlogPublicationStatus } from '../../server/src/blog/visibilityTypes';
import { themeStyle, type AppTheme } from '../theme/theme';

export function publicationStatusText(status: BlogPublicationStatus): string {
  switch (status.state) {
    case 'public': return 'Public';
    case 'own_opt_out': return 'Private: you turned off public viewing';
    case 'traveler_opt_out': return 'Private: a traveler turned off public viewing';
    case 'age_blocked': return 'Private: every traveler with an account must be 16 or older, with a date of birth on file';
    case 'no_start_date': return 'Private: this trip has no start date';
    case 'scheduled': return status.date
      ? 'Goes public ' + new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
        .format(new Date(status.date + 'T00:00:00Z'))
      : 'Private';
  }
}

export default function BlogPublicationStatusLine({ status, busy, onPreview, theme }: {
  status: BlogPublicationStatus; busy: boolean; onPreview: () => void; theme: AppTheme;
}) {
  return (
    <View testID="blog-publication-line" style={themeStyle('blogPublicationLine', {}, theme)}>
      <Text accessibilityLiveRegion="polite" style={themeStyle('blogPublicationText', {}, theme)}>
        {publicationStatusText(status)}
      </Text>
      {status.actions.includes('preview') ? (
        <TouchableOpacity testID="blog-publication-preview" accessibilityRole="button"
          accessibilityLabel="Preview" accessibilityState={{ disabled: busy }}
          disabled={busy} style={themeStyle('blogHeaderButton', { dimmed: busy }, theme)} onPress={onPreview}>
          <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>Preview</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}
