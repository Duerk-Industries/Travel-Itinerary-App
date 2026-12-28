// The Home feed (docs/social-feed-and-stories-plan.md, step 5): the latest blog days from my trips,
// trips I follow, and public blogs of people I follow. Server: homeFeedService.ts, which decides what
// each person may see. Shown only while the home_feed flag is on.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Platform, Pressable, Text, View } from 'react-native';
import BlogReactionBar from '../components/BlogReactionBar';
import { useEscapeToClose } from '../hooks/useEscapeToClose';
import ReportContentButton from '../components/ReportContentButton';
import StoriesRow from '../components/StoriesRow';
import { SharedScrollView as ScrollView } from '../components/SharedScrollView';
import { scrollClearanceStyle, usePageScrollClearance } from '../contexts/PageScrollClearanceContext';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { formatDateLong } from '../utils/formatDateLong';
import { useImageSource } from '../utils/imageSource';
import { publicVisitorId, readPublicSelections, savePublicSelections, sendPublicReaction } from '../utils/publicReactions';
import type { BlogEngagementSummary, BlogReactionEmoji } from '../utils/useBlogEngagement';

export type FeedCard = {
  contributionRef?: string;
  id: string;
  source: 'traveler' | 'follower' | 'blog';
  localDate: string;
  tripTitle: string;
  headline: string | null;
  excerpt: string | null;
  coverUrl: string | null;
  coverAlt: string | null;
  photoCount: number;
  people: string[];
  postedAt: string;
  /** Set on trips the person can open; null on a public blog of someone they follow. */
  tripId: string | null;
  dayId: string | null;
  publicPath: string | null;
  engagement: BlogEngagementSummary | null;
};
type FeedPage = { days: FeedCard[]; nextCursor: string | null };

const PUBLIC_SITE = 'https://wander-bunnies.com';

/** `null` when the Home feed is switched off. */
export const fetchHomeFeed = async (backendUrl: string, headers: Record<string, string>, options: { cursor?: string | null; refresh?: boolean } = {}): Promise<FeedPage | null> => {
  const query = options.cursor ? `?cursor=${encodeURIComponent(options.cursor)}` : options.refresh ? '?refresh=1' : '';
  const response = await fetch(`${backendUrl}/api/feed${query}`, { headers, cache: 'no-store' });
  if (response.status === 404) return null;
  if (options.cursor && response.status === 400) throw new InvalidCursor();
  if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error || 'Unable to load your feed');
  return response.json();
};

/** Saves a reaction to a day and returns its new counts. Trips use my account; public blogs use this browser's id. */
const saveReaction = async (backendUrl: string, headers: Record<string, string>, card: FeedCard, emoji: BlogReactionEmoji, clear: boolean): Promise<BlogEngagementSummary> => {
  if (card.publicPath) {
    const summary = await sendPublicReaction(backendUrl, card.publicPath, 'day', card.localDate, emoji, clear);
    const selections = readPublicSelections(card.publicPath);
    if (clear) delete selections[card.localDate];
    else selections[card.localDate] = emoji;
    savePublicSelections(card.publicPath, selections);
    return { ...summary, userReaction: clear ? null : emoji };
  }
  const response = await fetch(`${backendUrl}/api/trips/${card.tripId}/blog/day/${card.dayId}/reactions`, {
    method: clear ? 'DELETE' : 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, ...(clear ? {} : { body: JSON.stringify({ emoji }) }),
  });
  if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error || 'Unable to save your reaction');
  return response.json();
};

/** A public page opened from a notification. In the same tab: browsers block a new one opened after a request. */
export const openPublicPath = (path: string): void => {
  if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.assign(path);
  else void Linking.openURL(`${PUBLIC_SITE}${path}`).catch(() => undefined);
};

/** The public page, at this day. Never the trip: a blog follower has no access to it. */
export const openPublicDay = (path: string, localDate: string): void => {
  const target = `${path}?day=${encodeURIComponent(localDate)}`;
  if (Platform.OS === 'web' && typeof window !== 'undefined') window.open(target, '_blank', 'noopener');
  else void Linking.openURL(`${PUBLIC_SITE}${target}`).catch(() => undefined);
};

const listNames = (names: string[]): string =>
  names.length <= 2 ? names.join(' and ') : `${names[0]}, ${names[1]} and ${names.length - 2} more`;

const withOwnPublicReaction = (card: FeedCard): FeedCard => {
  if (!card.publicPath || !card.engagement) return card;
  return { ...card, engagement: { ...card.engagement, userReaction: (readPublicSelections(card.publicPath)[card.localDate] as BlogReactionEmoji) ?? null } };
};

class InvalidCursor extends Error {}

type Contribution = { ref: string; label: string; photo: boolean; thumbnail: string | null };
type Contributors = { blocking: boolean; reporting: boolean; people: { name: string; posts: Contribution[] }[] };

const FeedOptions = ({ backendUrl, headers, card, reset }: Pick<Props, 'backendUrl'|'headers'> & {
  card: FeedCard; reset: (stale?: boolean) => void;
}) => {
  const theme = useStyleTheme();
  const [data, setData] = useState<Contributors | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState('');
  const close = () => { setData(null); setConfirm(null); setError(''); };
  useEscapeToClose(Boolean(data), close);
  const call = async (path: string, body?: object) => {
    const response = await fetch(backendUrl+'/api/feed/'+path, body ? {
      method: 'POST', headers: {...headers,'Content-Type':'application/json'}, body: JSON.stringify(body),
    } : {headers, cache:'no-store'});
    if (response.status === 404) { close(); reset(true); const err = new Error('Contribution unavailable'); err.name = 'StaleContribution'; throw err; }
    if (!response.ok) throw new Error((await response.json().catch(()=>null))?.error || 'Please try again.');
    return response.json();
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (err) {
      if (!(err instanceof Error && err.name === 'StaleContribution')) setError(err instanceof Error ? err.message : 'Please try again.');
    }
    finally { setBusy(false); }
  };
  const link = themeStyle('tabs_homeFeed_link', {}, theme);
  const text = themeStyle('tabs_homeFeed_excerpt', {}, theme);
  const action = (label:string, fn:()=>void) => (
    <Pressable accessibilityRole="button" disabled={busy} onPress={fn} style={themeStyle('tabs_homeFeed_comments',{},theme)}>
      <Text style={link}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={themeStyle('tabs_homeFeed_body',{},theme)}>
      <Pressable accessibilityRole="button" testID={'feed-more-'+card.localDate} disabled={busy}
        accessibilityLabel={'More options for '+card.tripTitle+', '+formatDateLong(card.localDate)}
        accessibilityState={{ expanded: Boolean(data), busy }} style={themeStyle('tabs_homeFeed_comments', {}, theme)}
        onPress={() => data ? close() : void run(async () => setData(await call('contributions?ref='+encodeURIComponent(card.contributionRef!))))}>
        <Text style={link}>{data ? 'Close' : busy ? 'Loading…' : 'More'}</Text>
      </Pressable>
      {data?.people.map(({name,posts}) => (
        <View key={posts[0].ref}>
          <Text accessibilityRole="header" style={text}>{name}</Text>
          {posts.map(post => (
            <View key={post.ref}>
              {post.thumbnail ? <Image source={{uri:post.thumbnail}} accessibilityLabel={post.label} style={themeStyle('tabs_homeFeed_thumbnail', {}, theme)} /> : null}
              <Text style={text}>{post.label}</Text>
              {data.reporting ? <ReportContentButton label={post.photo ? 'Report photo':'Report post'} onReport={async reason => {
                await call('report',{ref:post.ref,reason});
              }} /> : null}
            </View>
          ))}
          {data.blocking && (confirm === posts[0].ref ? (
            <View>
              <Text style={text}>Block {name}? You will stop seeing each other’s posts. Shared trip plans stay visible and anyone can still read public pages while signed out.</Text>
              {action('Confirm block',()=>void run(async()=>{ await call('block',{ref:confirm}); reset(); }))}
              {action('Cancel',()=>setConfirm(null))}
            </View>
          ) : action('Block person',()=>setConfirm(posts[0].ref)))}
        </View>
      ))}
      {error ? <Text accessibilityRole="alert" style={text}>{error}</Text> : null}
    </View>
  );
};

type CardProps = {
  children?: React.ReactNode;
  card: FeedCard;
  onOpen: (card: FeedCard) => void;
  onReact: (card: FeedCard, emoji: BlogReactionEmoji) => Promise<void>;
  canReact: boolean;
};

const FeedDayCard: React.FC<CardProps> = ({ card, onOpen, onReact, canReact, children }) => {
  const theme = useStyleTheme();
  const cover = useImageSource(card.coverUrl);
  const [error, setError] = useState('');
  const comments = card.engagement?.commentCount ?? 0;
  const title = card.headline || card.tripTitle;
  return (
    <View testID={`feed-card-${card.localDate}`} style={themeStyle('tabs_homeFeed_card', {}, theme)}>
      <Pressable testID={`feed-open-${card.localDate}`} accessibilityRole={card.publicPath ? 'link' : 'button'}
        accessibilityLabel={`Open ${card.tripTitle}, ${formatDateLong(card.localDate)}`} onPress={() => onOpen(card)}>
        {cover ? <Image source={cover} accessibilityLabel={card.coverAlt || ''} resizeMode="cover" style={themeStyle('tabs_homeFeed_cover', {}, theme)} /> : null}
        <View style={themeStyle('tabs_homeFeed_body', {}, theme)}>
          <Text style={themeStyle('tabs_homeFeed_meta', {}, theme)}>
            {[card.headline ? card.tripTitle : null, formatDateLong(card.localDate), card.source === 'blog' ? 'Public blog' : null].filter(Boolean).join('  ·  ')}
          </Text>
          <Text accessibilityRole="header" style={themeStyle('tabs_homeFeed_title', {}, theme)}>{title}</Text>
          {card.excerpt ? <Text numberOfLines={4} style={themeStyle('tabs_homeFeed_excerpt', {}, theme)}>{card.excerpt}</Text> : null}
          <Text style={themeStyle('tabs_homeFeed_meta', {}, theme)}>
            {[card.people.length ? listNames(card.people) : null, card.photoCount ? `${card.photoCount} ${card.photoCount === 1 ? 'photo' : 'photos'}` : null].filter(Boolean).join('  ·  ')}
          </Text>
        </View>
      </Pressable>
      {children}
      {card.engagement ? (
        <View style={themeStyle('tabs_homeFeed_footer', {}, theme)}>
          <BlogReactionBar targetKind="day" targetId={card.id} summary={card.engagement} canEngage={canReact} size="compact" testID={`feed-reactions-${card.localDate}`}
            onToggle={(_kind, _id, emoji) => { setError(''); return onReact(card, emoji); }} onError={setError} />
          <Pressable testID={`feed-comments-${card.localDate}`} accessibilityRole="button" onPress={() => onOpen(card)} style={themeStyle('tabs_homeFeed_comments', {}, theme)}>
            <Text style={themeStyle('tabs_homeFeed_link', {}, theme)}>{comments ? `${comments} ${comments === 1 ? 'comment' : 'comments'}` : 'Open day'}</Text>
          </Pressable>
        </View>
      ) : null}
      {error ? <Text accessibilityLiveRegion="polite" style={themeStyle('tabs_homeFeed_error', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  /** Opens a day in a trip this person travels on or Trip-Follows. */
  onOpenTripDay: (tripId: string, localDate: string) => void;
  readOnly?: boolean;
  /** The selected trip. The feed covers every trip; only a new Story starts on it. */
  activeTripId?: string | null;
};

const HomeFeedTab: React.FC<Props> = ({ backendUrl, headers, onOpenTripDay, readOnly = false, activeTripId = null }) => {
  const theme = useStyleTheme();
  const scrollClearance = usePageScrollClearance();
  const [cards, setCards] = useState<FeedCard[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshes, setRefreshes] = useState(0);
  // Only the newest request may write: a slow page must not land on top of a refresh.
  const request = useRef(0);
  const [notice,setNotice] = useState('');

  const load = useCallback(async (next: string | null, refresh = false) => {
    const current = ++request.current;
    setLoading(true);
    setError('');
    try {
      let page: FeedPage | null;
      try { page = await fetchHomeFeed(backendUrl,headers,next ? {cursor:next} : {refresh}); }
      catch (err) {
        if (!(err instanceof InvalidCursor) || current !== request.current) throw err;
        next = null;
        setCards([]); setCursor(null);
        page = await fetchHomeFeed(backendUrl,headers,{refresh:true});
      }
      if (current !== request.current) return;
      const days = (page?.days ?? []).map(withOwnPublicReaction);
      // A day posted to while scrolling can come round again on a later page; keep the first.
      setCards((existing) => (next ? [...existing, ...days.filter((day) => !existing.some((card) => card.id === day.id))] : days));
      setCursor(page?.nextCursor ?? null);
    } catch (err: any) {
      if (current === request.current) setError(err?.message || 'Unable to load your feed');
    } finally {
      if (current === request.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, headers.Authorization]);

  const resetFeed = useCallback((refresh = false) => {
    setCards([]);
    setCursor(null);
    void load(null,refresh);
  }, [load]);

  useEffect(() => {
    resetFeed();
    return () => { request.current += 1; };
  }, [resetFeed]);

  const afterAction = (stale = false) => {
    setNotice(stale ? 'This contribution is no longer available.' : '');
    setRefreshes(count => count + 1);
    resetFeed(true);
  };
  const open = (card: Pick<FeedCard, 'tripId' | 'publicPath' | 'localDate'>) => {
    if (card.tripId) onOpenTripDay(card.tripId, card.localDate);
    else if (card.publicPath) openPublicDay(card.publicPath, card.localDate);
  };
  const react = async (card: FeedCard, emoji: BlogReactionEmoji) => {
    const engagement = await saveReaction(backendUrl, headers, card, emoji, card.engagement?.userReaction === emoji);
    setCards((current) => current.map((entry) => (entry.id === card.id ? { ...entry, engagement } : entry)));
  };

  return (
    <ScrollView testID="home-feed" style={themeStyle('tabs_homeFeed_page', {}, theme)} contentContainerStyle={[themeStyle('tabs_homeFeed_content', {}, theme), scrollClearanceStyle(scrollClearance)]}>
      <View style={themeStyle('tabs_homeFeed_header', {}, theme)}>
        <Text accessibilityRole="header" style={themeStyle('tabs_homeFeed_heading', {}, theme)}>Feed</Text>
        <Pressable testID="home-feed-refresh" accessibilityRole="button" accessibilityLabel="Refresh the feed" accessibilityState={{ disabled: loading }} disabled={loading}
          onPress={() => { if (!loading) { setRefreshes((count) => count + 1); setNotice(''); void load(null,true); } }} style={themeStyle('tabs_homeFeed_comments', {}, theme)}>
          <Text style={themeStyle('tabs_homeFeed_link', {}, theme)}>Refresh</Text>
        </Pressable>
      </View>
      {notice ? <Text accessibilityLiveRegion="polite" style={themeStyle('tabs_homeFeed_meta', {}, theme)}>{notice}</Text> : null}
      <StoriesRow key={refreshes} backendUrl={backendUrl} headers={headers} refreshKey={refreshes} activeTripId={activeTripId} readOnly={readOnly} onOpenDay={open} onAuthorBlocked={() => afterAction(false)} onPosted={() => void load(null,true)} />
      {cards.map((card) => (
        <FeedDayCard key={card.id} card={card} onOpen={open} onReact={react}
          canReact={!readOnly && (card.publicPath ? Boolean(publicVisitorId(card.publicPath)) : true)}>
          {!readOnly && card.contributionRef ? <FeedOptions key={card.contributionRef} backendUrl={backendUrl} headers={headers} card={card} reset={afterAction} /> : null}
        </FeedDayCard>
      ))}
      {!loading && !error && !cards.length && !cursor ? (
        <Text testID="home-feed-empty" style={themeStyle('tabs_homeFeed_excerpt', {}, theme)}>
          Nothing new yet. New blog days from your trips, trips you follow and people whose blogs you follow appear here.
        </Text>
      ) : null}
      {error ? (
        <View testID="home-feed-error">
          <Text accessibilityLiveRegion="polite" style={themeStyle('tabs_homeFeed_error', {}, theme)}>{error}</Text>
          <Pressable testID="home-feed-retry" accessibilityRole="button" onPress={() => void load(cards.length ? cursor : null, !cards.length)} style={themeStyle('tabs_homeFeed_comments', {}, theme)}>
            <Text style={themeStyle('tabs_homeFeed_link', {}, theme)}>Try again</Text>
          </Pressable>
        </View>
      ) : null}
      {loading ? <ActivityIndicator accessibilityLabel="Loading the feed" color={theme.colors.textMuted} /> : null}
      {cursor && !loading && !error ? (
        <Pressable testID="home-feed-more" accessibilityRole="button" onPress={() => void load(cursor)} style={themeStyle('tabs_homeFeed_more', {}, theme)}>
          <Text style={themeStyle('tabs_homeFeed_link', {}, theme)}>Show earlier days</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
};

export default HomeFeedTab;
