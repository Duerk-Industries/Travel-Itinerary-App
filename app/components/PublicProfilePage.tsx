// A person's public profile at `/people/{handle}` (docs/social-feed-and-stories-plan.md, step 3): their
// name, a grid of their published trip blogs, and Follow. Rendered by App.tsx before anything
// session-related mounts, like PublicTripBlogPage; everyone sees the same grid, signed in or not,
// because it only shows what is already public. Web only.
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, Text, View } from 'react-native';
import Constants from 'expo-constants';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import { blockPerson, reportContent } from '../tabs/safety';
import ReportContentButton from './ReportContentButton';
import FollowButton from './FollowButton';
import PostAlertToggle from './PostAlertToggle';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { resolveBackendUrl } from '../utils/backendUrl';
import { loadSession } from '../utils/session';
import { formatDateLong } from '../utils/formatDateLong';
import { fetchPublicProfile, type PublicProfile } from '../tabs/blogFollows';

type Props = { handle: string; backendUrlOverride?: string };

const initialsOf = (name: string): string => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part.charAt(0).toUpperCase()).join('') || '?';

const ProfileSafety = ({ backendUrl, token, handle, onBlocked }: Props & { backendUrl: string; token: string; onBlocked: () => void }) => {
  const theme = useStyleTheme();
  const headers = { Authorization: 'Bearer ' + token };
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const block = async () => {
    setBusy(true);
    try {
      await blockPerson(backendUrl, headers, { handle });
      onBlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to block this person');
      setBusy(false);
    }
  };
  const text = themeStyle('components_PublicProfilePage_8', {}, theme);
  return (
    <View>
      <ReportContentButton testID="profile-report" label="Report this profile"
        onReport={(reason) => reportContent(backendUrl, headers, { targetKind: 'profile', targetId: handle, reason })} />
      {confirm ? (
        <>
          <Text style={text}>Blocking hides your posts from each other and removes follows. Shared trip plans stay visible. Anyone can still read public blogs while signed out.</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={block}><Text style={text}>Confirm block</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => setConfirm(false)}><Text style={text}>Cancel</Text></Pressable>
        </>
      ) : <Pressable accessibilityRole="button" onPress={() => setConfirm(true)}><Text style={text}>Block this person</Text></Pressable>}
      {error ? <Text accessibilityRole="alert" style={text}>{error}</Text> : null}
    </View>
  );
};

const PublicProfilePage: React.FC<Props> = ({ handle, backendUrlOverride }) => {
  const theme = useStyleTheme();
  const backendUrl = useMemo(() => backendUrlOverride ?? resolveBackendUrl({
    appConfigured: Constants.expoConfig?.extra?.backendUrl,
    envConfigured: (typeof process !== 'undefined' && (process.env.EXPO_PUBLIC_BACKEND_URL ?? process.env.BACKEND_URL)) || '',
    nodeEnv: typeof process !== 'undefined' ? process.env.NODE_ENV : undefined,
    platformOs: Platform.OS,
    browserLocation: Platform.OS === 'web' && typeof window !== 'undefined' ? window.location : undefined,
  }), [backendUrlOverride]);
  const token = useMemo(() => loadSession()?.token ?? null, []);
  const [state, setState] = useState<{ status: 'loading' } | { status: 'missing' } | { status: 'error'; message: string } | { status: 'ready'; profile: PublicProfile }>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    fetchPublicProfile(backendUrl, handle, token)
      .then((profile) => { if (!cancelled) setState(profile ? { status: 'ready', profile } : { status: 'missing' }); })
      .catch((err: any) => { if (!cancelled) setState({ status: 'error', message: err?.message || 'Unable to load this profile' }); });
    return () => { cancelled = true; };
  }, [backendUrl, handle, token]);

  // Following changes whether new-post alerts can be offered, so read the profile again.
  const refresh = () => {
    fetchPublicProfile(backendUrl, handle, token)
      .then((profile) => { if (profile) setState({ status: 'ready', profile }); })
      .catch(() => undefined);
  };

  const openTrip = (path: string) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.assign(path);
  };

  const body = (() => {
    if (state.status === 'loading') return <ActivityIndicator testID="public-profile-loading" color={theme.colors.textMuted} />;
    if (state.status === 'missing') return <Text testID="public-profile-missing" style={themeStyle('components_PublicProfilePage_1', {}, theme)}>This profile isn't available.</Text>;
    if (state.status === 'error') return <Text testID="public-profile-error" style={themeStyle('components_PublicProfilePage_1', {}, theme)}>{state.message}</Text>;
    const { profile } = state;
    return (
      <>
        <View style={themeStyle('components_PublicProfilePage_2', {}, theme)}>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={themeStyle('components_PublicProfilePage_3', {}, theme)}>
            <Text style={themeStyle('components_PublicProfilePage_4', {}, theme)}>{initialsOf(profile.displayName)}</Text>
          </View>
          <View style={themeStyle('components_PublicProfilePage_5', {}, theme)}>
            <Text accessibilityRole="header" testID="public-profile-name" style={themeStyle('components_PublicProfilePage_6', {}, theme)}>{profile.displayName}</Text>
            <Text style={themeStyle('components_PublicProfilePage_7', {}, theme)}>
              {profile.trips.length === 1 ? '1 trip blog' : `${profile.trips.length} trip blogs`}
            </Text>
          </View>
          <FollowButton testID="public-profile-follow" backendUrl={backendUrl} handle={profile.handle} displayName={profile.displayName}
            following={profile.viewer.following} isSelf={profile.viewer.isSelf} token={profile.viewer.signedIn ? token : null} onChange={refresh} />
        </View>
        {token && profile.viewer.following && typeof profile.viewer.postAlerts === 'boolean' ? (
          <PostAlertToggle testID="public-profile-post-alerts" backendUrl={backendUrl} headers={{ Authorization: 'Bearer ' + token }}
            handle={profile.handle} displayName={profile.displayName} value={profile.viewer.postAlerts} />
        ) : null}
        <Text style={themeStyle('components_PublicProfilePage_8', {}, theme)}>
          Following shows you {profile.displayName}'s public trip blogs. It doesn't give access to their trips.
        </Text>
        {token && profile.viewer.signedIn && !profile.viewer.isSelf ? (
          <ProfileSafety key={profile.handle} handle={profile.handle} backendUrl={backendUrl} token={token} onBlocked={() => setState({ status: 'missing' })} />
        ) : null}
        {profile.trips.length ? (
          <View testID="public-profile-trips" style={themeStyle('components_PublicProfilePage_9', {}, theme)}>
            {profile.trips.map((trip) => (
              <Pressable key={trip.path} testID={`public-profile-trip-${trip.path}`} accessibilityRole="link" accessibilityLabel={`Open ${trip.title}`}
                onPress={() => openTrip(trip.path)} style={themeStyle('components_PublicProfilePage_10', {}, theme)}>
                <View style={themeStyle('components_PublicProfilePage_11', {}, theme)}>
                  {trip.coverUrl ? <Image source={{ uri: trip.coverUrl }} accessibilityIgnoresInvertColors style={themeStyle('publicBlogPhotoImage', {}, theme)} resizeMode="cover" /> : null}
                </View>
                <Text numberOfLines={2} style={themeStyle('components_PublicProfilePage_12', {}, theme)}>{trip.title}</Text>
                <Text style={themeStyle('components_PublicProfilePage_7', {}, theme)}>
                  {[trip.startDate ? formatDateLong(trip.startDate) : null, trip.postCount === 1 ? '1 post' : `${trip.postCount} posts`].filter(Boolean).join(' · ')}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : (
          <Text testID="public-profile-empty" style={themeStyle('components_PublicProfilePage_1', {}, theme)}>No public trip blogs yet.</Text>
        )}
      </>
    );
  })();

  return (
    <ScrollView testID="public-profile-scroll" style={themeStyle('components_PublicProfilePage_13', {}, theme)} contentContainerStyle={themeStyle('publicBlogScrollContent', {}, theme)}>
      <View style={themeStyle('publicBlogTopBar', {}, theme)}>
        <Text style={themeStyle('publicBlogBrand', { displayFont: undefined }, theme)}>WanderBunnies</Text>
        <Text style={themeStyle('publicBlogTopBarLabel', {}, theme)}>Traveller</Text>
      </View>
      <View style={themeStyle('components_PublicProfilePage_14', {}, theme)}>{body}</View>
    </ScrollView>
  );
};

export default PublicProfilePage;
