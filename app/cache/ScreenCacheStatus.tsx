import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useScreenCache } from './ScreenCacheProvider';
import { themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';

export default function ScreenCacheStatus() {
  const cache = useScreenCache();
  const theme = useAppTheme();
  // Retry does nothing while an open form pauses reads; say so instead of silently ignoring the tap.
  const [blocked, setBlocked] = useState(false);
  useEffect(() => { if (!cache?.stale) setBlocked(false); }, [cache?.stale]);
  if (!cache?.stale) return null;
  return <View accessibilityLiveRegion="polite" testID="screen-cache-status" style={themeStyle('cache_ScreenCacheStatus_container', {}, theme)}>
    <Text style={themeStyle('cache_ScreenCacheStatus_text', {}, theme)}>
      {blocked ? 'Save or close the open form, then retry.' : 'Showing saved information. Some details could not be refreshed.'}
    </Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Retry refreshing saved information" testID="screen-cache-retry" onPress={() => setBlocked(!cache.refresh())}>
      <Text style={themeStyle('cache_ScreenCacheStatus_link', {}, theme)}>Retry</Text>
    </Pressable>
  </View>;
}
