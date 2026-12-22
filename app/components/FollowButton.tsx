// Follow / Following for a person's public trip blogs (docs/social-feed-and-stories-plan.md, step 3).
// Following starts at once, with no approval. Signed-out visitors get "Sign in to follow", which
// brings them back to this page after signing in.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { followPerson, unfollowPerson } from '../tabs/blogFollows';
import { rememberReturnTo } from '../utils/appRoutes';

type Props = {
  backendUrl: string;
  handle: string;
  displayName: string;
  following: boolean;
  isSelf?: boolean;
  /** The session token, or null when signed out. */
  token: string | null;
  testID?: string;
  onChange?: (following: boolean) => void;
};

const FollowButton: React.FC<Props> = ({ backendUrl, handle, displayName, following: initial, isSelf = false, token, testID, onChange }) => {
  const theme = useStyleTheme();
  const [following, setFollowing] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setFollowing(initial); }, [initial]);

  if (isSelf) return null;

  if (!token) {
    return (
      <Pressable testID={testID ? `${testID}-sign-in` : undefined} accessibilityRole="link" accessibilityLabel={`Sign in to follow ${displayName}`}
        onPress={() => {
          if (Platform.OS !== 'web' || typeof window === 'undefined') return;
          rememberReturnTo(`${window.location.pathname}${window.location.search}`);
          window.location.assign('/');
        }}
        style={themeStyle('components_FollowButton_1', { following: false }, theme)}>
        <Text style={themeStyle('components_FollowButton_2', { following: false }, theme)}>Sign in to follow</Text>
      </Pressable>
    );
  }

  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      if (following) await unfollowPerson(backendUrl, token, handle);
      else await followPerson(backendUrl, token, handle);
      setFollowing(!following);
      onChange?.(!following);
    } catch (err: any) {
      setError(err?.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <Pressable testID={testID} accessibilityRole="button" disabled={busy}
        accessibilityLabel={following ? `Unfollow ${displayName}` : `Follow ${displayName}`}
        accessibilityState={{ selected: following, disabled: busy }}
        onPress={() => { void toggle(); }}
        style={themeStyle('components_FollowButton_1', { following }, theme)}>
        {busy ? <ActivityIndicator size="small" color={following ? theme.colors.text : theme.colors.onPrimary} /> : (
          <Text style={themeStyle('components_FollowButton_2', { following }, theme)}>{following ? 'Following' : 'Follow'}</Text>
        )}
      </Pressable>
      {error ? <Text testID={testID ? `${testID}-error` : undefined} style={themeStyle('components_FollowButton_3', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default FollowButton;
