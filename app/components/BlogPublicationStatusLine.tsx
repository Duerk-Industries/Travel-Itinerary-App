import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import type { BlogPublicationAction, BlogPublicationStatus } from '../../server/src/blog/visibilityTypes';
import ActionDropdown from './ActionDropdown';
import { themeStyle, type AppTheme } from '../theme/theme';

const labels: Record<BlogPublicationAction, string> = {
  preview: 'Preview',
  make_public_now: 'Make public now',
  make_private: 'Make private',
  allow_public: 'Allow public viewing',
  view: 'View',
  copy_link: 'Copy link',
};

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

export default function BlogPublicationStatusLine({ status, compact, busy, onAction, styles, theme }: {
  status: BlogPublicationStatus; compact: boolean; busy: boolean; onAction: (action: BlogPublicationAction) => void;
  styles: Record<string, any>; theme: AppTheme;
}) {
  const visibleActions = compact ? status.actions.slice(0, 1) : status.actions;
  const menuActions = compact ? status.actions.slice(1) : [];
  return (
    <View testID="blog-publication-line" style={themeStyle('blogPublicationLine', {}, theme)}>
      <Text accessibilityLiveRegion="polite" style={themeStyle('blogPublicationText', {}, theme)}>
        {publicationStatusText(status)}
      </Text>
      <View style={themeStyle('blogPublicationActions', {}, theme)}>
        {visibleActions.map(action => (
          <TouchableOpacity key={action} testID={`blog-publication-${action}`} accessibilityRole="button"
            accessibilityLabel={labels[action]} accessibilityState={{ disabled: busy }}
            disabled={busy} style={themeStyle('blogHeaderButton', { dimmed: busy }, theme)} onPress={() => onAction(action)}>
            <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>{labels[action]}</Text>
          </TouchableOpacity>
        ))}
        {menuActions.length > 0 ? (
          <ActionDropdown testID="blog-publication-more" label="…" accessibilityLabel="More publishing actions" styles={styles}
            triggerStyle={themeStyle('blogHeaderButton', {}, theme)} triggerTextStyle={themeStyle('blogHeaderButtonText', {}, theme)}
            actions={menuActions.map(action => ({
              id: `blog-publication-${action}`, label: labels[action], disabled: busy, onSelect: () => onAction(action),
            }))} />
        ) : null}
      </View>
    </View>
  );
}
