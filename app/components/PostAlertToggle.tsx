// "Notify me about new posts" for one person I follow. Off until chosen; the server sends at most one
// alert per person per day.
import React, { useEffect, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import IconText from './IconText';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { setPostAlerts } from '../tabs/blogFollows';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  handle: string;
  displayName: string;
  value: boolean;
  testID?: string;
};

const PostAlertToggle: React.FC<Props> = ({ backendUrl, headers, handle, displayName, value, testID }) => {
  const theme = useStyleTheme();
  const [on, setOn] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setOn(value); }, [value]);

  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      setOn(await setPostAlerts(backendUrl, headers, handle, !on));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change this alert');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <TouchableOpacity testID={testID} accessibilityRole="checkbox" aria-checked={on} accessibilityState={{ checked: on, disabled: busy }} disabled={busy}
        accessibilityLabel={`Notify me about new posts from ${displayName}`} onPress={() => { void toggle(); }}>
        <IconText style={themeStyle('components_BlogFollowsSection_1', {}, theme)}>{on ? '☑' : '☐'} Notify me about new posts</IconText>
      </TouchableOpacity>
      {error ? <Text accessibilityRole="alert" style={themeStyle('components_BlogFollowsSection_5', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default PostAlertToggle;
