import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Account → Privacy: blog follows (docs/social-feed-and-stories-plan.md, step 3). Kept apart from Trip
// Followers, who are managed on each trip: a blog follower only sees public trip blogs. Hidden while
// blog following is switched off.
import React, { useEffect, useState } from 'react';
import { Platform, Text, TouchableOpacity, View } from 'react-native';
import { fetchBlogFollowLists, removeBlogFollower, unfollowWithHeaders, type FollowListEntry } from '../tabs/blogFollows';
import { publicProfilePath } from '../utils/appRoutes';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  styles: Record<string, any>;
  theme: AppTheme;
  /** The Account page's card style; the section draws its own card so nothing shows while it is hidden. */
  cardStyle?: any;
};

const BlogFollowsSection: React.FC<Props> = ({ backendUrl, headers, styles, theme: _providedTheme, cardStyle }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme) ?? _styleTheme;
  const [lists, setLists] = useState<{ following: FollowListEntry[]; followers: FollowListEntry[] } | null>(null);
  const [enabled, setEnabled] = useState(true);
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
    return (
      <View key={key} testID={`blog-${key}`} style={themeStyle('components_BlogFollowsSection_2', {}, theme)}>
        <TouchableOpacity accessibilityRole="link" accessibilityLabel={`${entry.displayName}'s profile`} onPress={() => openProfile(entry.handle)}
          style={themeStyle('components_BlogFollowsSection_6', {}, theme)}>
          <Text style={themeStyle('components_BlogFollowsSection_3', {}, theme)}>{entry.displayName}</Text>
        </TouchableOpacity>
        <TouchableOpacity testID={`blog-${key}-remove`} accessibilityRole="button" accessibilityLabel={`${label} ${entry.displayName}`} disabled={busy === key}
          onPress={() => {
            void act(key,
              () => (kind === 'following' ? unfollowWithHeaders(backendUrl, headers, entry.handle) : removeBlogFollower(backendUrl, headers, entry.handle)),
              (current) => kind === 'following'
                ? { ...current, following: current.following.filter((item) => item.handle !== entry.handle) }
                : { ...current, followers: current.followers.filter((item) => item.handle !== entry.handle) });
          }}>
          <Text style={themeStyle('components_BlogFollowsSection_4', {}, theme)}>{busy === key ? '…' : label}</Text>
        </TouchableOpacity>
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
