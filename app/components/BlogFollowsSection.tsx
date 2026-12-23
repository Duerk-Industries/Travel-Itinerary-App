import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Account → Privacy: blog follows (docs/social-feed-and-stories-plan.md, step 3). Kept apart from Trip
// Followers, who are managed on each trip: a blog follower only sees public trip blogs. Hidden while
// blog following is switched off.
import React, { useEffect, useState } from 'react';
import { Platform, Text, TouchableOpacity, View } from 'react-native';
import { fetchBlogFollowLists, removeBlogFollower, unfollowWithHeaders, type FollowListEntry } from '../tabs/blogFollows';
import { fetchBlockingEnabled } from '../tabs/safety';
import BlockFollowerButton from './BlockFollowerButton';
import PostAlertToggle from './PostAlertToggle';
import { publicProfilePath } from '../utils/appRoutes';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  styles: Record<string, any>;
  theme: AppTheme;
  /** The Account page's card style; the section draws its own card so nothing shows while it is hidden. */
  cardStyle?: any;
  /** Someone was blocked here, so a list of blocked people elsewhere on the page is out of date. */
  onBlocked?: () => void;
};

const BlogFollowsSection: React.FC<Props> = ({ backendUrl, headers, styles, theme: _providedTheme, cardStyle, onBlocked }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme) ?? _styleTheme;
  const [lists, setLists] = useState<{ following: FollowListEntry[]; followers: FollowListEntry[] } | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [canBlock, setCanBlock] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetchBlogFollowLists(backendUrl, headers)
      .then((result) => {
        if (cancelled) return;
        if (!result) setEnabled(false);
        else setLists(result);
      })
      .catch((err: any) => { if (!cancelled) setError(err?.message || 'Unable to load your follows'); });
    void fetchBlockingEnabled(backendUrl, headers).then((value) => { if (!cancelled) setCanBlock(value); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl]);

  if (!enabled) return null;

  const act = async (key: string, run: () => Promise<void>, update: (current: NonNullable<typeof lists>) => NonNullable<typeof lists>) => {
    setBusy(key);
    setError('');
    try {
      await run();
      setLists((current) => (current ? update(current) : current));
    } catch (err: any) {
      setError(err?.message || 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  const openProfile = (handle: string) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.open(publicProfilePath(handle), '_blank', 'noopener');
  };

  const row = (entry: FollowListEntry, kind: 'following' | 'follower') => {
    const key = `${kind}-${entry.handle}`;
    const label = kind === 'following' ? 'Unfollow' : 'Remove';
    const drop = (current: NonNullable<typeof lists>) => kind === 'following'
      ? { ...current, following: current.following.filter((item) => item.handle !== entry.handle) }
      : { ...current, followers: current.followers.filter((item) => item.handle !== entry.handle) };
    return (
      <View key={key} testID={`blog-${key}`} style={themeStyle('components_BlogFollowsSection_2', {}, theme)}>
        <View style={themeStyle('components_BlogFollowsSection_6', {}, theme)}>
          <TouchableOpacity accessibilityRole="link" accessibilityLabel={`${entry.displayName}'s profile`} onPress={() => openProfile(entry.handle)}>
            <Text style={themeStyle('components_BlogFollowsSection_3', {}, theme)}>{entry.displayName}</Text>
          </TouchableOpacity>
          {kind === 'following' && typeof entry.postAlerts === 'boolean' ? (
            <PostAlertToggle testID={`blog-${key}-alerts`} backendUrl={backendUrl} headers={headers} handle={entry.handle} displayName={entry.displayName} value={entry.postAlerts} />
          ) : null}
        </View>
        <TouchableOpacity testID={`blog-${key}-remove`} accessibilityRole="button" accessibilityLabel={`${label} ${entry.displayName}`} disabled={busy === key}
          onPress={() => {
            void act(key,
              () => (kind === 'following' ? unfollowWithHeaders(backendUrl, headers, entry.handle) : removeBlogFollower(backendUrl, headers, entry.handle)),
              drop);
          }}>
          <Text style={themeStyle('components_BlogFollowsSection_4', {}, theme)}>{busy === key ? '…' : label}</Text>
        </TouchableOpacity>
        {kind === 'follower' && canBlock ? (
          <BlockFollowerButton testID={`blog-${key}-block`} backendUrl={backendUrl} headers={headers} person={{ handle: entry.handle }} name={entry.displayName}
            styles={styles}
            // Blocking also ends my follow of them.
            onBlocked={() => {
              setLists((current) => current && {
                following: current.following.filter((item) => item.handle !== entry.handle),
                followers: current.followers.filter((item) => item.handle !== entry.handle),
              });
              onBlocked?.();
            }} />
        ) : null}
      </View>
    );
  };

  return (
    <View testID="blog-follows-section" style={cardStyle}>
      <Text style={styles.modalLabel}>Blog followers and following</Text>
      <Text style={themeStyle('components_BlogFollowsSection_1', {}, theme)}>
        Blog followers see only your public trip blogs, never your trips or plans. They are not Trip Followers, whom you add to a trip with a follow code.
      </Text>
      <Text style={themeStyle('components_BlogFollowsSection_7', {}, theme)}>Following</Text>
      {lists && !lists.following.length ? <Text testID="blog-following-empty" style={styles.helperText}>You don't follow anyone's blog yet.</Text> : null}
      {lists?.following.map((entry) => row(entry, 'following'))}
      <Text style={themeStyle('components_BlogFollowsSection_7', {}, theme)}>Blog followers</Text>
      {lists && !lists.followers.length ? <Text testID="blog-followers-empty" style={styles.helperText}>Nobody follows your blog yet.</Text> : null}
      {lists?.followers.map((entry) => row(entry, 'follower'))}
      {error ? <Text style={themeStyle('components_BlogFollowsSection_5', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default BlogFollowsSection;
