import type { BlogMainPicture } from '../../server/src/types';
// @ts-nocheck
import { screenFetch as fetch } from '../cache/screenFetch';
import IconText from './IconText';
import { themeFontFamilies, themeStyle } from '../theme/theme';


import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// @ts-nocheck
// The editorial public-reader page — the frontend `publicBlogRoutes.ts` never had. Reachable at
// the app's own root as a bare two-segment path (`/{username}/{tripSlug}`, matching
// blogRepository.getPublicPath's format), routed to by App.tsx *before* anything auth-related
// mounts. No login, no app chrome, no session — a stranger with the link gets exactly this page.
//
// Deliberately web-only (App.tsx only checks window.location on Platform.OS === 'web'): a public
// link is a browser-shareable artifact, not something native deep-linking needs to solve today.
import { BlogJournalFacts } from './BlogJournalDetails';
import type { PublishedJournalFact } from '../../server/src/blog/types';
import DayMediaGallery from './DayMediaGallery';
import DayMediaLightbox from './DayMediaLightbox';
import BlogMap from './BlogMap';
import type { BlogMapDay } from '../../server/src/services/blogMapService';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import BlogRichTextView from './BlogRichTextView';
import Constants from 'expo-constants';
import { useFonts, Fraunces_400Regular, Fraunces_500Medium, Fraunces_600SemiBold, Fraunces_600SemiBold_Italic } from '@expo-google-fonts/fraunces';
import { resolveBackendUrl } from '../utils/backendUrl';
import { formatDateLong } from '../utils/formatDateLong';
import { buildDaySegments, formatGapLabel } from '../utils/blogDaySegments';
import { useBlogMediaUrlRefresh } from '../hooks/useBlogMediaUrlRefresh';
import { loadSession } from '../utils/session';
import { createIdempotencyKey } from '../utils/idempotencyKey';
import { clockOptions } from '../utils/timeFormat';
import FollowButton from './FollowButton';
import SaveToTripButton from './SaveToTripButton';
import { fetchPublicTravelers, type PublicTraveler } from '../tabs/blogFollows';
import { publicProfilePath } from '../utils/appRoutes';
import { readPublicSelections, savePublicSelections, sendPublicReaction } from '../utils/publicReactions';

type PublicBlogItem = {
  id: string;
  kindKey: string;
  /** 'ai_draft': started as an AI draft a traveler posted. 'place_rating': a traveler's rating of a place. */
  sourceType?: string | null;
  assetId?: string | null;
  body?: string | null;
  mediaKind?: string | null;
  caption?: string | null;
  altText?: string | null;
  primaryUrl?: string | null;
  thumbnailUrl?: string | null;
  /** The itinerary stop named in this note, which a signed-in reader can save. */
  placeName?: string | null;
  journalFacts?: PublishedJournalFact[];
  journalRecap?: boolean;
  /** A gallery post (kindKey core.gallery) holds its photos here. */
  assets?: PublicBlogItem[];
};

type BlogView = 'Journal' | 'Map' | 'Photos' | 'Itinerary' | 'Recap';

const initialBlogView = (preview: boolean): BlogView => {
  if (preview || Platform.OS !== 'web' || typeof window === 'undefined') return 'Journal';
  const params = new URLSearchParams(window.location.search);
  if (params.has('day')) return 'Journal';
  return params.get('view') === 'recap' ? 'Recap' : 'Journal';
};

type PublicBlogDay = {
  localDate: string;
  headline: string | null;
  summary: string | null;
  items: PublicBlogItem[];
  /** The quieter day layout, sent while trip_blog_day_editor is on. */
  simplified?: boolean;
  /** Set only when the chosen cover is itself public. */
  coverAssetId?: string | null;
};

type PublicBlogPayload = {
  cover?: BlogMainPicture | null;
  title: string;
  subtitle: string | null;
  introduction: string | null;
  days: PublicBlogDay[];
  tripPhotos?: PublicBlogItem[];
};

/**
 * Traveler-only preview: renders the same document the public sees, loaded from the signed-in
 * trip endpoint instead of the public one, so it works before the blog is published. Public
 * engagement and maps are skipped -- they only exist for a published blog, and a preview must
 * never record a reaction.
 */
export type PublicBlogPreview = { tripId: string; headers: Record<string, string> };

/**
 * Who is looking, from GET /public/blog/:username/:tripSlug/viewer. Only a traveler or follower of the
 * trip gets a trip id and day ids; everyone else is just "signed in or not".
 */
type PublicViewer = {
  signedIn: boolean;
  role: 'traveler' | 'follower' | null;
  tripId?: string;
  canComment?: boolean;
  canModerate?: boolean;
  canSavePlaces?: boolean;
  days?: Array<{ localDate: string; id: string }>;
};

/** What the footer needs to let a signed-in follower comment, or a traveler hide a comment. */
type CommentAccess = { tripId: string; dayId: string; token: string; canComment: boolean; canModerate: boolean };

type Props = {
  username: string;
  tripSlug: string;
  preview?: PublicBlogPreview;
};

// Mirrors server/src/blog/engagementTypes.ts BLOG_REACTION_EMOJIS / BlogReactionBar's EMOJI_GLYPH.
const REACTION_GLYPH: Record<string, string> = {
  heart: '❤️', laugh: '😂', wow: '😮', fire: '🔥', clap: '👏', thanks: '🙏',
};
const REACTION_ORDER = ['heart', 'laugh', 'wow', 'fire', 'clap', 'thanks'];

type DayEngagement = {
  reactionCounts: Record<string, number>;
  reactionTotal: number;
  commentCount: number;
  userReaction?: string | null;
};

type PublicComment = {
  id: string;
  body: string | null;
  authorRole: string;
  parentCommentId: string | null;
  replyCount: number;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
};

const stripHtml = (html: string): string => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

// The sanitized public comment carries authorRole but no identity (server strips id/name/email —
// architecture §5.1). 'owner'/'traveler' both read as "Traveler" to a stranger; anything else is
// a follower.
const ROLE_LABEL = (role: string): string => (role === 'follower' ? 'Follower' : 'Traveler');

const formatCommentWhen = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', ...clockOptions() });
};

const COMMENT_PAGE = 20;
const engagementQuery = (params: Record<string, string>): string =>
  Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

const PublicReactionChoices: React.FC<{
  data: DayEngagement;
  selectedReaction: string | null;
  onReact: (emoji: string) => void;
  reacting: boolean;
  bodyFont?: string;
  targetLabel?: string;
}> = ({ data, selectedReaction, onReact, reacting, bodyFont, targetLabel }) => { const _styleTheme = useStyleTheme(); return ((
  <View style={themeStyle('components_PublicTripBlogPage_1', {  }, _styleTheme)}>
    {REACTION_ORDER.map((emoji) => (
      <Pressable key={emoji} onPress={() => onReact(emoji)} disabled={reacting}
        accessibilityRole="button"
        accessibilityLabel={`${selectedReaction === emoji ? 'Remove' : 'React with'} ${emoji}${targetLabel ? ` on ${targetLabel}` : ''}`}
        accessibilityState={{ selected: selectedReaction === emoji, disabled: reacting }}
        style={themeStyle('components_PublicTripBlogPage_2', { selectedReaction: selectedReaction, emoji: emoji }, _styleTheme)}>
        <IconText style={themeStyle('components_PublicTripBlogPage_3', {  }, _styleTheme)}>{REACTION_GLYPH[emoji]}</IconText>
        {(data.reactionCounts[emoji] ?? 0) > 0 ? <Text style={themeStyle('components_PublicTripBlogPage_4', { bodyFont: bodyFont }, _styleTheme)}>{data.reactionCounts[emoji]}</Text> : null}
      </Pressable>
    ))}
  </View>
)); };

// Public readers may react to a day, while comments remain read-only.
const DayEngagementFooter: React.FC<{
  data?: DayEngagement;
  bodyFont?: string;
  backendUrl: string;
  username: string;
  tripSlug: string;
  localDate: string;
  selectedReaction: string | null;
  onReact: (emoji: string) => void;
  reacting: boolean;
  reactionError: string | null;
  reactionsEnabled: boolean;
  access?: CommentAccess | null;
}> = ({ data, bodyFont, backendUrl, username, tripSlug, localDate, selectedReaction, onReact, reacting, reactionError, reactionsEnabled, access }) => {
  const _styleTheme = useStyleTheme();
  const [expanded, setExpanded] = useState(false);
  const [comments, setComments] = useState<PublicComment[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState('');
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  // Comments added or hidden from this page since the counts were loaded.
  const [delta, setDelta] = useState(0);

  const authHeaders: Record<string, string> = access ? { Authorization: `Bearer ${access.token}` } : {};
  const postComment = async () => {
    if (!access || !draft.trim() || posting) return;
    setPosting(true);
    setPostError(null);
    try {
      const res = await fetch(`${backendUrl}/api/trips/${encodeURIComponent(access.tripId)}/blog/day/${encodeURIComponent(access.dayId)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': createIdempotencyKey('public-comment'), ...authHeaders },
        body: JSON.stringify({ body: draft.trim() }),
      });
      const created = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPostError(created.error || 'Your comment could not be posted.');
        return;
      }
      setDraft('');
      setDelta((current) => current + 1);
      setExpanded(true);
      await loadPage();
    } catch {
      setPostError('Your comment could not be posted.');
    } finally {
      setPosting(false);
    }
  };
  const hideComment = async (commentId: string) => {
    if (!access) return;
    try {
      const res = await fetch(`${backendUrl}/api/trips/${encodeURIComponent(access.tripId)}/blog/comments/${encodeURIComponent(commentId)}/hide`, { method: 'POST', headers: authHeaders });
      if (!res.ok) {
        setPostError('That comment could not be hidden.');
        return;
      }
      setComments((current) => (current ? current.filter((comment) => comment.id !== commentId) : current));
      setDelta((current) => current - 1);
    } catch {
      setPostError('That comment could not be hidden.');
    }
  };

  const loadPage = async (cursor?: string) => {
    setLoading(true);
    setFailed(false);
    try {
      const query = engagementQuery({ dayDate: localDate, limit: String(COMMENT_PAGE), ...(cursor ? { cursor } : {}) });
      const response = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/engagement?${query}`);
      if (!response.ok) { setFailed(true); return; }
      const payload = await response.json();
      const page: PublicComment[] = payload.comments ?? [];
      setComments((prev) => (cursor && prev ? [...prev, ...page] : page));
      // The endpoint returns no next-cursor; a full page means there may be more.
      setHasMore(page.length === COMMENT_PAGE);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const commentCount = Math.max(0, (data?.commentCount ?? 0) + delta);
  if (!data) return null;

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && comments === null && !loading) loadPage();
  };

  return (
    <View style={themeStyle('components_PublicTripBlogPage_6', {  }, _styleTheme)}>
      <View style={themeStyle('components_PublicTripBlogPage_7', {  }, _styleTheme)}>
        {reactionsEnabled ? <PublicReactionChoices data={data} selectedReaction={selectedReaction} onReact={onReact} reacting={reacting} bodyFont={bodyFont} /> : null}
        {commentCount || access?.canComment ? (
          <Pressable
            onPress={toggle}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            style={themeStyle('components_PublicTripBlogPage_8', {  }, _styleTheme)}
          >
            <IconText style={themeStyle('components_PublicTripBlogPage_9', { bodyFont: bodyFont }, _styleTheme)}>
              💬 {commentCount ? `${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}` : 'Comment'} {expanded ? '▲' : '▼'}
            </IconText>
          </Pressable>
        ) : null}
      </View>
      {reactionError ? <Text style={themeStyle('components_PublicTripBlogPage_10', { bodyFont: bodyFont }, _styleTheme)}>{reactionError}</Text> : null}

      {expanded && (commentCount || access?.canComment) ? (
        <View style={themeStyle('components_PublicTripBlogPage_11', {  }, _styleTheme)}>
          {loading && !comments ? (
            <ActivityIndicator size="small" color={themeStyle('components_PublicTripBlogPage_55', {  }, _styleTheme)} />
          ) : failed && !comments ? (
            <Text style={themeStyle('components_PublicTripBlogPage_12', { bodyFont: bodyFont }, _styleTheme)}>Couldn't load comments right now.</Text>
          ) : comments && comments.length ? (
            <>
              {comments.map((comment) => (
                <View key={comment.id} style={themeStyle('components_PublicTripBlogPage_13', {  }, _styleTheme)}>
                  <Text style={themeStyle('components_PublicTripBlogPage_14', { bodyFont: bodyFont }, _styleTheme)}>
                    {ROLE_LABEL(comment.authorRole)} · {formatCommentWhen(comment.createdAt)}{comment.editedAt ? ' (edited)' : ''}
                  </Text>
                  <Text style={themeStyle('components_PublicTripBlogPage_15', { bodyFont: bodyFont, comment: comment }, _styleTheme)}>
                    {comment.deletedAt || comment.body == null ? 'This comment was removed.' : comment.body}
                  </Text>
                  {access?.canModerate && comment.deletedAt == null ? (
                    <Pressable onPress={() => hideComment(comment.id)} accessibilityRole="button" accessibilityLabel="Hide this comment" testID={`public-comment-hide-${comment.id}`} style={themeStyle('publicBlogTapTarget', {}, _styleTheme)}>
                      <Text style={themeStyle('components_PublicTripBlogPage_60', { bodyFont: bodyFont }, _styleTheme)}>Hide</Text>
                    </Pressable>
                  ) : null}
                  {comment.replyCount > 0 ? (
                    <Text style={themeStyle('components_PublicTripBlogPage_16', { bodyFont: bodyFont }, _styleTheme)}>
                      {comment.replyCount} {comment.replyCount === 1 ? 'reply' : 'replies'}
                    </Text>
                  ) : null}
                </View>
              ))}
              {hasMore ? (
                <Pressable onPress={() => loadPage(comments[comments.length - 1]?.id)} accessibilityRole="button" disabled={loading} style={themeStyle('publicBlogTapTarget', {}, _styleTheme)}>
                  <Text style={themeStyle('components_PublicTripBlogPage_17', { bodyFont: bodyFont }, _styleTheme)}>
                    {loading ? 'Loading…' : 'Show more comments'}
                  </Text>
                </Pressable>
              ) : null}
              {failed ? (
                <Text style={themeStyle('components_PublicTripBlogPage_18', { bodyFont: bodyFont }, _styleTheme)}>Couldn't load more comments.</Text>
              ) : null}
            </>
          ) : (
            <Text style={themeStyle('components_PublicTripBlogPage_19', { bodyFont: bodyFont }, _styleTheme)}>No public comments on this day.</Text>
          )}
          {access?.canComment ? (
            <View testID={`public-comment-composer-${localDate}`}>
              <TextInput
                value={draft}
                onChangeText={setDraft}
                multiline
                maxLength={2000}
                placeholder="Add a comment"
                accessibilityLabel="Add a comment"
                testID={`public-comment-input-${localDate}`}
                style={themeStyle('components_PublicTripBlogPage_57', { bodyFont: bodyFont }, _styleTheme)}
              />
              <Pressable onPress={postComment} disabled={posting || !draft.trim()} accessibilityRole="button" testID={`public-comment-post-${localDate}`} style={themeStyle('components_PublicTripBlogPage_58', {  }, _styleTheme)}>
                <Text style={themeStyle('components_PublicTripBlogPage_59', { bodyFont: bodyFont }, _styleTheme)}>{posting ? 'Posting…' : 'Post'}</Text>
              </Pressable>
            </View>
          ) : null}
          {postError ? <Text style={themeStyle('components_PublicTripBlogPage_18', { bodyFont: bodyFont }, _styleTheme)}>{postError}</Text> : null}
        </View>
      ) : null}
    </View>
  );
};

const PHOTOS_PER_BATCH = 24;
/** How far above the end of the page (in pixels) the next photos start loading. */
const PHOTOS_LOAD_AHEAD = 800;

const PublicTripBlogPage: React.FC<Props> = ({ username, tripSlug, preview }) => {
  const _styleTheme = useStyleTheme();
  const [fontsLoaded] = useFonts({ Fraunces_400Regular, Fraunces_500Medium, Fraunces_600SemiBold, Fraunces_600SemiBold_Italic });
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'not-found' | 'error'; blog: PublicBlogPayload | null; message: string | null }>({
    status: 'loading', blog: null, message: null,
  });
  const [dayIndexExpanded, setDayIndexExpanded] = useState(false);
  const [photoSelection, setPhotoSelection] = useState<{ dayDate: string | null; id: string } | null>(null);
  const [view, setView] = useState<BlogView>(() => initialBlogView(Boolean(preview)));
  const [shareNotice, setShareNotice] = useState('');
  const [photoLimit, setPhotoLimit] = useState(PHOTOS_PER_BATCH);
  const scrollPosition = useRef({ top: 0, viewport: 0, content: 0 });
  // Page height when photos were last added.
  const photoLoadHeight = useRef(0);
  const [mapDays, setMapDays] = useState<BlogMapDay[]>([]);
  const [viewer, setViewer] = useState<PublicViewer | null>(null);
  const [documentRefreshVersion, setDocumentRefreshVersion] = useState(0);
  // Where each day starts in the scrolled page, for the "Day 1 · Day 2" links.
  const scrollRef = useRef<ScrollView | null>(null);
  const dayOffsets = useRef<Record<string, number>>({});
  const contentTop = useRef(0);
  useEffect(() => {
    setView(initialBlogView(Boolean(preview)));
    setShareNotice('');
    setPhotoLimit(24);
    setDayIndexExpanded(false);
    setMapDays([]);
    setPhotoSelection(null);
  }, [username, tripSlug, preview?.tripId]);
  useBlogMediaUrlRefresh(state.blog, () => setDocumentRefreshVersion((version) => version + 1));

  const backendUrl = useMemo(() => resolveBackendUrl({
    appConfigured: Constants.expoConfig?.extra?.backendUrl,
    envConfigured: (typeof process !== 'undefined' && (process.env.EXPO_PUBLIC_BACKEND_URL ?? process.env.BACKEND_URL)) || '',
    nodeEnv: typeof process !== 'undefined' ? process.env.NODE_ENV : undefined,
    platformOs: Platform.OS,
    browserLocation: Platform.OS === 'web' && typeof window !== 'undefined' ? window.location : undefined,
  }), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = preview
          ? await fetch(`${backendUrl}/api/trips/${encodeURIComponent(preview.tripId)}/blog/preview`, { cache: 'no-store', headers: preview.headers })
          : await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}`, { cache: 'no-store' });
        if (cancelled) return;
        if (response.status === 404) {
          setState({ status: 'not-found', blog: null, message: null });
          return;
        }
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          setState((current) => current.status === 'ready' ? current : { status: 'error', blog: null, message: data.error || 'Unable to load this trip blog right now.' });
          return;
        }
        const data = await response.json();
        if (cancelled) return;
        setState({ status: 'ready', blog: data, message: null });
      } catch {
        if (!cancelled) setState((current) => current.status === 'ready' ? current : { status: 'error', blog: null, message: 'Unable to load this trip blog right now.' });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, username, tripSlug, documentRefreshVersion, preview?.tripId]);

  useEffect(() => {
    let cancelled = false;
    if (preview || view !== 'Map' || state.status !== 'ready' || typeof document === 'undefined') return;
    const controller = new AbortController();
    const refresh = async () => {
      if (document.visibilityState === 'hidden') { setMapDays([]); return; }
      try {
        const response = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/maps`, { cache: 'no-store', signal: controller.signal });
        const data = response.ok ? await response.json() : {};
        if (!cancelled) setMapDays(Array.isArray(data.days) ? data.days : []);
      } catch { if (!cancelled) setMapDays([]); }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { cancelled = true; controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [backendUrl, username, tripSlug, documentRefreshVersion, view, state.status]);

  useEffect(() => {
    if (preview || view === 'Journal' || typeof document === 'undefined') return;
    const refresh = () => {
      if (document.visibilityState !== 'hidden') setDocumentRefreshVersion(version => version + 1);
    };
    const timer = setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [preview, view]);

  // Who is looking. A signed-in follower or traveler gets a comment box under each day; anyone else
  // sees the page exactly as before. A separate, uncached request from the document, like engagement.
  const sessionToken = useMemo(() => (preview ? null : loadSession()?.token ?? null), [preview]);
  useEffect(() => {
    if (preview || !sessionToken || state.status !== 'ready') return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/viewer`, { headers: { Authorization: `Bearer ${sessionToken}` }, cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setViewer(data);
      } catch {
        // Without it the page is simply the read-only page.
      }
    })();
    return () => { cancelled = true; };
  }, [backendUrl, username, tripSlug, sessionToken, state.status, preview]);
  // The travellers on this trip, each with Follow (step 3 of docs/social-feed-and-stories-plan.md).
  // Empty while blog following is switched off, and never shown in the traveler-only preview.
  const [travelers, setTravelers] = useState<PublicTraveler[]>([]);
  useEffect(() => {
    if (preview || state.status !== 'ready') return undefined;
    let cancelled = false;
    fetchPublicTravelers(backendUrl, username, tripSlug, sessionToken)
      .then((rows) => { if (!cancelled) setTravelers(rows); })
      .catch(() => { /* The page works without it. */ });
    return () => { cancelled = true; };
  }, [backendUrl, username, tripSlug, sessionToken, state.status, preview]);
  const commentAccessFor = (localDate: string): CommentAccess | null => {
    const dayId = viewer?.days?.find((day) => day.localDate === localDate)?.id;
    if (!viewer?.tripId || !dayId || !sessionToken || (!viewer.canComment && !viewer.canModerate)) return null;
    return { tripId: viewer.tripId, dayId, token: sessionToken, canComment: Boolean(viewer.canComment), canModerate: Boolean(viewer.canModerate) };
  };

  // Read-only public engagement — public-audience reaction counts and comment counts per day, on
  // its own endpoint/flag/cache (architecture §5.1/§14.7). A separate request from the document
  // fetch above so an engagement change never busts the CDN-cached prose. Joined to rendered days
  // by localDate (the document endpoint doesn't expose day ids; this endpoint is keyed by date).
  // A 404 here means trip_blog_public_engagement is off — render the page exactly as before.
  const [engagement, setEngagement] = useState<Record<string, DayEngagement>>({});
  const [postEngagement, setPostEngagement] = useState<Record<string, DayEngagement>>({});
  const [engagementAvailable, setEngagementAvailable] = useState(false);
  const [reactionsEnabled, setReactionsEnabled] = useState(false);
  const [selectedReactions, setSelectedReactions] = useState<Record<string, string>>({});
  const [reactingTarget, setReactingTarget] = useState<string | null>(null);
  const [reactionError, setReactionError] = useState<Record<string, string>>({});
  // Opened from a Home feed card: start at that day.
  const shouldFocusLinkedDay = useRef(false);
  const linkedDay = useRef<string | null>(!preview && Platform.OS === 'web' && typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('day') : null);
  const publicPath = `/${username}/${tripSlug}`;
  useEffect(() => { setSelectedReactions(readPublicSelections(publicPath)); }, [publicPath]);
  const reactToTarget = async (kind: 'day' | 'item' | 'asset', targetId: string, selectionKey: string, emoji: string) => {
    const clear = selectedReactions[selectionKey] === emoji;
    setReactingTarget(selectionKey);
    setReactionError((current) => ({ ...current, [selectionKey]: '' }));
    try {
      const summary = await sendPublicReaction(backendUrl, publicPath, kind, targetId, emoji, clear);
      if (kind === 'day') setEngagement((current) => ({ ...current, [targetId]: summary }));
      else setPostEngagement((current) => ({ ...current, [`${kind}:${targetId}`]: summary }));
      const next = { ...selectedReactions };
      if (clear) delete next[selectionKey];
      else next[selectionKey] = emoji;
      setSelectedReactions(next);
      savePublicSelections(publicPath, next);
    } catch (error) {
      setReactionError((current) => ({ ...current, [selectionKey]: error instanceof Error ? error.message : 'Could not save your reaction.' }));
    } finally {
      setReactingTarget(null);
    }
  };
  useEffect(() => {
    if (preview || state.status !== 'ready') return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/engagement`);
        if (cancelled || !response.ok) return;
        const data = await response.json();
        const map: Record<string, DayEngagement> = {};
        const posts: Record<string, DayEngagement> = {};
        for (const day of data.days ?? []) {
          map[day.localDate] = {
            reactionCounts: day.reactionCounts ?? {},
            reactionTotal: day.reactionTotal ?? 0,
            commentCount: day.commentCount ?? 0,
            userReaction: day.userReaction ?? null,
          };
        }
        for (const post of data.posts ?? []) {
          posts[`${post.targetKind}:${post.targetId}`] = { reactionCounts: post.reactionCounts ?? {}, reactionTotal: post.reactionTotal ?? 0, commentCount: 0 };
        }
        if (!cancelled) {
          setEngagement(map);
          setPostEngagement(posts);
          setReactionsEnabled(data.reactionsEnabled === true);
          setEngagementAvailable(true);
        }
      } catch {
        // Non-fatal: the page reads fine without engagement.
      }
    })();
    return () => { cancelled = true; };
  }, [backendUrl, username, tripSlug, state.status]);

  // The server resolves the selected blog cover or the shared itinerary picture.
  // Never turn the first day's uploaded photo into an implicit trip cover.
  const coverPhoto = useMemo(() => {
    const cover = state.blog?.cover;
    if (cover?.url) return { assetId: cover.assetId, primaryUrl: cover.url, altText: 'Trip main picture', caption: null };
    return state.blog?.tripPhotos?.find(photo => photo.primaryUrl) ?? null;
  }, [state.blog]);

  const displayFont = fontsLoaded ? themeFontFamilies.display : undefined;
  const displayFontItalic = fontsLoaded ? themeFontFamilies.displayItalic : undefined;
  const bodyDisplayFont = fontsLoaded ? themeFontFamilies.bodyDisplay : undefined;

  if (state.status === 'loading') {
    return (
      <View style={themeStyle('components_PublicTripBlogPage_20', {  }, _styleTheme)}>
        <ActivityIndicator size="large" color={themeStyle('components_PublicTripBlogPage_56', {  }, _styleTheme)} />
      </View>
    );
  }

  if (state.status === 'not-found') {
    return (
      <View style={themeStyle('components_PublicTripBlogPage_21', {  }, _styleTheme)}>
        <Text style={themeStyle('components_PublicTripBlogPage_22', { displayFont: displayFont }, _styleTheme)}>This trip's story hasn't been shared publicly yet.</Text>
        <Text style={themeStyle('components_PublicTripBlogPage_23', {  }, _styleTheme)}>
          The link may be out of date, or the traveler may have made this trip private again.
        </Text>
      </View>
    );
  }

  if (state.status === 'error' || !state.blog) {
    return (
      <View style={themeStyle('components_PublicTripBlogPage_24', {  }, _styleTheme)}>
        <Text style={themeStyle('components_PublicTripBlogPage_25', { displayFont: displayFont }, _styleTheme)}>Something went wrong</Text>
        <Text style={themeStyle('components_PublicTripBlogPage_26', {  }, _styleTheme)}>{state.message || 'Please try again in a moment.'}</Text>
      </View>
    );
  }

  const blog = state.blog;
  const dayHasContent = (day: PublicBlogDay) => Boolean(day.headline || day.summary || day.items.length > 0);
  const daysWithContent = blog.days.filter(dayHasContent);
  const daySegments = buildDaySegments(blog.days, dayHasContent);
  // "Day 3" counts from the trip's first day, so a gap of empty days keeps the numbering true.
  // Counted by calendar date, not list position, so a day missing from the document can't shift it.
  const dateIndex = (localDate: string) => Math.round(Date.parse(`${localDate}T00:00:00Z`) / 86400000);
  const dayNumber = (localDate: string) => dateIndex(localDate) - dateIndex(blog.days[0].localDate) + 1;
  const mediaOf = (item: PublicBlogItem): PublicBlogItem[] => (item.kindKey === 'core.gallery' ? item.assets ?? [] : [item]);
  const photoCount = blog.days.flatMap((day) => day.items.flatMap(mediaOf)).filter((item) => item.mediaKind === 'photo' && item.primaryUrl).length;
  const tripPhotos = (blog.tripPhotos ?? []).filter((photo) => photo.primaryUrl && photo.primaryUrl !== coverPhoto?.primaryUrl);
  const gallery = blog.days.flatMap(day => day.items.flatMap(mediaOf)
    .filter(photo => photo.mediaKind === 'photo' && photo.primaryUrl)
    .map(photo => ({ photo, day })));
  const factDays = daysWithContent.map(day => ({ day, facts: day.items.flatMap(item => item.journalFacts ?? []) }))
    .filter(({ facts }) => facts.length > 0);
  const recapEntries = daysWithContent.flatMap(day => day.items.filter(item => item.journalRecap).map(item => ({ day, item })));
  const recapCover = coverPhoto ?? gallery.find(({ day }) => recapEntries.some(entry => entry.day === day))?.photo;
  const firstDate = blog.days[0]?.localDate;
  const lastDate = blog.days[blog.days.length - 1]?.localDate;
  const metaLine = [
    firstDate && lastDate ? (firstDate === lastDate ? formatDateLong(firstDate) : `${formatDateLong(firstDate)} – ${formatDateLong(lastDate)}`) : null,
    firstDate && lastDate ? (() => { const count = dayNumber(lastDate); return `${count} ${count === 1 ? 'day' : 'days'}`; })() : null,
    photoCount ? `${photoCount} ${photoCount === 1 ? 'photo' : 'photos'}` : null,
  ].filter(Boolean).join('  ·  ');

  // Photos view: bring in the next photos shortly before the reader reaches the end of the page.
  const loadMorePhotos = () => {
    const { top, viewport, content } = scrollPosition.current;
    if (view !== 'Photos' || !viewport || photoLimit >= tripPhotos.length + gallery.length) return;
    // Wait for the last batch to be laid out, so one scroll adds one batch.
    if (content === photoLoadHeight.current) return;
    if (top + viewport < content - PHOTOS_LOAD_AHEAD) return;
    photoLoadHeight.current = content;
    setPhotoLimit(limit => limit + PHOTOS_PER_BATCH);
  };

  const openFullSize = (url?: string | null) => {
    if (url && Platform.OS === 'web' && typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
  };
  const jumpToDay = (localDate: string, focusHeading = false) => {
    if (focusHeading && Platform.OS === 'web' && typeof document !== 'undefined') {
      const heading = document.getElementById(`public-blog-day-heading-${localDate}`);
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    }
    const y = dayOffsets.current[localDate];
    if (typeof y === 'number') scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
  };

  const openJournalDay = (date: string) => {
    linkedDay.current = date;
    shouldFocusLinkedDay.current = true;
    dayOffsets.current = {};
    setView('Journal');
  };

  const shareRecap = async () => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    url.search = '?view=recap';
    url.hash = '';
    try {
      await navigator.clipboard.writeText(url.toString());
      setShareNotice('Recap link copied.');
    } catch {
      setShareNotice(url.toString());
    }
  };

  // `quiet`: the simplified day ends with its own reaction bar, so an entry shows one only once somebody has reacted to it.
  const renderPostReactions = (item: PublicBlogItem, quiet = false) => {
    const kind = item.kindKey === 'core.text' || item.kindKey === 'core.gallery' ? 'item' : item.assetId ? 'asset' : null;
    const targetId = kind === 'item' ? item.id : item.assetId;
    if (!kind || !targetId || !engagementAvailable || !reactionsEnabled) return null;
    const key = `${kind}:${targetId}`;
    const summary = postEngagement[key];
    if (!summary || (quiet && !summary.reactionTotal && !selectedReactions[key])) return null;
    return (
      <View style={themeStyle('components_PublicTripBlogPage_27', {  }, _styleTheme)}>
        <PublicReactionChoices data={summary} selectedReaction={selectedReactions[key] ?? null}
          onReact={(emoji) => reactToTarget(kind, targetId, key, emoji)} reacting={reactingTarget === key}
          bodyFont={bodyDisplayFont} targetLabel={item.kindKey === 'core.gallery' ? `the mosaic${item.caption ? ` “${item.caption}”` : ''}` : kind === 'item' ? 'note' : 'photo or video'} />
        {reactionError[key] ? <Text style={themeStyle('components_PublicTripBlogPage_28', {  }, _styleTheme)}>{reactionError[key]}</Text> : null}
      </View>
    );
  };

  const renderPhoto = (photo: PublicBlogItem, tileStyle: any, testID: string) => (
    <Pressable key={photo.assetId ?? photo.id} onPress={() => openFullSize(photo.primaryUrl)} accessibilityRole="imagebutton"
      accessibilityLabel={photo.altText || photo.caption || 'Trip photo'} testID={testID} style={tileStyle}>
      <Image source={{ uri: photo.thumbnailUrl && tileStyle !== fullTile ? photo.thumbnailUrl : photo.primaryUrl! }}
        accessibilityIgnoresInvertColors style={themeStyle('publicBlogPhotoImage', {}, _styleTheme)} resizeMode="cover" />
    </Pressable>
  );
  const fullTile = themeStyle('publicBlogPhotoFull', {}, _styleTheme);
  const halfTile = themeStyle('publicBlogPhotoHalf', {}, _styleTheme);

  // Each gallery is its own mosaic, with one caption and one set of reactions.
  const renderGallery = (day: PublicBlogDay, item: PublicBlogItem, coverId: string | null = null) => {
    const photos = photosOf([item]).filter(photo => photo.id !== coverId);
    const others = (item.assets ?? []).filter(asset => asset.mediaKind !== 'photo');
    if (!others.length && !photosOf([item]).length) return null;
    return (
      <View key={item.id} testID={`public-blog-gallery-${item.id}`} style={themeStyle('components_PublicTripBlogPage_35', {  }, _styleTheme)}>
        <DayMediaGallery items={photos} mosaicId={item.id} compactControls={day.simplified} theme={_styleTheme} tileTestId={(photo) => `public-blog-photo-${photo.id}`}
          onOpenLightbox={(photo) => setPhotoSelection({ dayDate: day.localDate, id: photo.id })} />
        {others.map((asset) => renderMedia({ ...asset, id: asset.assetId ?? item.id, kindKey: `media.${asset.mediaKind}` } as PublicBlogItem))}
        {item.caption ? <Text style={themeStyle('components_PublicTripBlogPage_37', {  }, _styleTheme)}>{item.caption}</Text> : null}
        {renderPostReactions(item, day.simplified)}
      </View>
    );
  };

  const renderMedia = (item: PublicBlogItem) => {
    if ((item.mediaKind === 'video' || item.mediaKind === 'audio') && item.primaryUrl && Platform.OS === 'web') {
      return (
        <View key={item.id} testID={`public-blog-${item.mediaKind}-${item.assetId ?? item.id}`} style={themeStyle('components_PublicTripBlogPage_38', {  }, _styleTheme)}>
          {item.mediaKind === 'audio' ? <Text style={themeStyle('publicBlogVoiceLabel', {}, _styleTheme)}>Voice note</Text> : null}
          {React.createElement(item.mediaKind, {
            src: item.primaryUrl,
            controls: true,
            preload: 'metadata',
            style: item.mediaKind === 'video' ? themeStyle('components_PublicTripBlogPage_39', {  }, _styleTheme) : { width: '100%' },
          })}
          {item.caption ? <Text style={themeStyle('components_PublicTripBlogPage_40', {  }, _styleTheme)}>{item.caption}</Text> : null}
          {renderPostReactions(item)}
        </View>
      );
    }
    return null;
  };

  const dayLabel = (day: PublicBlogDay) => `Day ${dayNumber(day.localDate)}${day.headline ? ` · ${day.headline}` : ` · ${formatDateLong(day.localDate)}`}`;
  const renderDayLink = (day: PublicBlogDay, label: string, testID: string) => (
    <Pressable key={day.localDate} accessibilityRole="button" accessibilityLabel={label}
      onPress={() => jumpToDay(day.localDate, true)} testID={testID} style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
      <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>{label}</Text>
    </Pressable>
  );
  const photosOf = (items: PublicBlogItem[]) => items.flatMap(mediaOf)
    .filter(photo => photo.mediaKind === 'photo' && (photo.primaryUrl || photo.thumbnailUrl))
    .map(photo => ({ ...photo, id: photo.assetId ?? photo.id, kindKey: 'media.photo' }));
  // Photos outside a gallery share the day's own mosaic, which comes after the galleries.
  const loosePhotos = (day: PublicBlogDay) => photosOf(day.items.filter(item => item.kindKey !== 'core.gallery'));
  const viewablePhotos = (day: PublicBlogDay) => [...photosOf(day.items.filter(item => item.kindKey === 'core.gallery')), ...loosePhotos(day)];
  const selectedDay = photoSelection?.dayDate ? blog.days.find(day => day.localDate === photoSelection.dayDate) : null;
  const selectedPhotos = selectedDay ? viewablePhotos(selectedDay) : tripPhotos;

  const renderDay = (day: PublicBlogDay) => {
    const viewable = day.simplified ? viewablePhotos(day) : [];
    const dayCover = viewable.find(photo => photo.id === day.coverAssetId) ?? viewable[0] ?? null;
    const photos = loosePhotos(day).filter(photo => photo.id !== dayCover?.id);
    // The quieter layout has one reaction bar, at the end of the day.
    const mosaic = !day.simplified && photos.some(photo => !photo.caption?.trim());
    const voiceAndVideo = day.simplified ? day.items.filter(item => item.kindKey !== 'core.text' && item.kindKey !== 'core.gallery' && item.mediaKind !== 'photo') : [];
    const entries = day.simplified ? [...day.items.filter(item => item.kindKey === 'core.text'), ...day.items.filter(item => item.kindKey === 'core.gallery'), ...voiceAndVideo] : day.items;
    const daySummary = engagement[day.localDate] ?? { reactionCounts: {}, reactionTotal: 0, commentCount: 0 };
    return (
      <View key={day.localDate} testID={`public-blog-day-${day.localDate}`} style={themeStyle('components_PublicTripBlogPage_29', {  }, _styleTheme)}
        onLayout={(event) => { dayOffsets.current[day.localDate] = event.nativeEvent.layout.y + contentTop.current;
          if (linkedDay.current === day.localDate) {
            const focus = shouldFocusLinkedDay.current;
            linkedDay.current = null;
            shouldFocusLinkedDay.current = false;
            setTimeout(() => jumpToDay(day.localDate, focus), 0);
          }
        }}>
        {dayCover ? (
          <Pressable testID={`public-blog-day-cover-${day.localDate}`} accessibilityRole="imagebutton" accessibilityLabel={dayCover.altText || dayCover.caption || `Open the cover photo of day ${dayNumber(day.localDate)}`}
            onPress={() => setPhotoSelection({ dayDate: day.localDate, id: dayCover.id })} style={themeStyle('publicBlogDayCover', {}, _styleTheme)}>
            <Image source={{ uri: (dayCover.primaryUrl || dayCover.thumbnailUrl)! }} accessibilityIgnoresInvertColors style={themeStyle('publicBlogPhotoImage', {}, _styleTheme)} resizeMode="cover" />
          </Pressable>
        ) : null}
        <Text nativeID={day.headline ? undefined : `public-blog-day-heading-${day.localDate}`}
          accessibilityRole={day.headline ? undefined : 'header'} style={[themeStyle('components_PublicTripBlogPage_30', {}, _styleTheme), day.simplified && !dayCover ? themeStyle('blogDayFallback', {}, _styleTheme) : null]}>
          {`Day ${dayNumber(day.localDate)}  ·  ${formatDateLong(day.localDate)}`}
        </Text>
        {day.headline ? (
          <Text nativeID={`public-blog-day-heading-${day.localDate}`} accessibilityRole="header" style={themeStyle('components_PublicTripBlogPage_31', { displayFont: displayFont, day: day }, _styleTheme)}>{day.headline}</Text>
        ) : null}
        {day.summary ? (
          <Text style={themeStyle('publicBlogDaySummary', { displayFontItalic: displayFontItalic }, _styleTheme)}>{day.summary}</Text>
        ) : null}
        {entries.map((item) => {
          if (item.kindKey === 'core.text') {
            if (!stripHtml(item.body || '')) return null;
            return (
              <View key={item.id} testID={`public-blog-note-${item.id}`} style={themeStyle('components_PublicTripBlogPage_33', {  }, _styleTheme)}>
                <BlogRichTextView html={item.body || ''} />
                {item.sourceType === 'ai_draft' ? <Text style={themeStyle('blogAiDraftLabel', {}, _styleTheme)}>Written with AI help</Text> : null}
                <BlogJournalFacts facts={item.journalFacts} />
                {renderPostReactions(item, day.simplified)}
                {item.placeName && viewer?.canSavePlaces && sessionToken ? (
                  <SaveToTripButton testID={`public-blog-save-${item.id}`} backendUrl={backendUrl} headers={{ Authorization: `Bearer ${sessionToken}` }} placeName={item.placeName} source={{ itemId: item.id }} />
                ) : null}
              </View>
            );
          }
          if (item.kindKey === 'core.gallery') return renderGallery(day, item, dayCover?.id);
          return item.mediaKind === 'photo' ? null : renderMedia(item);
        })}
        {photos.length ? (
          <DayMediaGallery items={photos} dayDate={day.localDate} compactControls={day.simplified} theme={_styleTheme}
            tileTestId={(photo) => `public-blog-photo-${photo.id}`}
            onOpenLightbox={(photo) => setPhotoSelection({ dayDate: day.localDate, id: photo.id })}
            mosaicFooter={!day.simplified && engagementAvailable && reactionsEnabled ? (
              <View>
                <PublicReactionChoices data={daySummary} selectedReaction={selectedReactions[day.localDate] ?? null}
                  targetLabel="the photo mosaic" bodyFont={bodyDisplayFont} reacting={reactingTarget === day.localDate}
                  onReact={(emoji) => reactToTarget('day', day.localDate, day.localDate, emoji)} />
                {reactionError[day.localDate] ? <Text accessibilityLiveRegion="polite" style={themeStyle('publicBlogMeta', {}, _styleTheme)}>{reactionError[day.localDate]}</Text> : null}
              </View>
            ) : null} />
        ) : null}
        <DayEngagementFooter
          data={engagementAvailable ? (engagement[day.localDate] ?? { reactionCounts: {}, reactionTotal: 0, commentCount: 0 }) : undefined}
          bodyFont={bodyDisplayFont}
          backendUrl={backendUrl}
          username={username}
          tripSlug={tripSlug}
          localDate={day.localDate}
          selectedReaction={selectedReactions[day.localDate] ?? null}
          onReact={(emoji) => reactToTarget('day', day.localDate, day.localDate, emoji)}
          reacting={reactingTarget === day.localDate}
          reactionError={mosaic ? null : reactionError[day.localDate] ?? null}
          reactionsEnabled={reactionsEnabled && !mosaic}
          access={commentAccessFor(day.localDate)}
        />
      </View>
    );
  };

  // The whole page scrolls: on the web the app's root is fixed to the window with body scrolling turned
  // off, so without this nothing below the first screen could be reached.
  return (
    <ScrollView ref={scrollRef} testID="public-blog-scroll" scrollEventThrottle={100}
      onLayout={(event) => { scrollPosition.current.viewport = event.nativeEvent.layout.height; loadMorePhotos(); }}
      onContentSizeChange={(_width, height) => { scrollPosition.current.content = height; loadMorePhotos(); }}
      onScroll={({ nativeEvent }) => {
        scrollPosition.current = { top: nativeEvent.contentOffset.y, viewport: nativeEvent.layoutMeasurement.height, content: nativeEvent.contentSize.height };
        loadMorePhotos();
      }}
      style={themeStyle('components_PublicTripBlogPage_41', {  }, _styleTheme)}
      contentContainerStyle={themeStyle('publicBlogScrollContent', {}, _styleTheme)}>
      <View style={themeStyle('publicBlogTopBar', {}, _styleTheme)}>
        <Text style={themeStyle('publicBlogBrand', { displayFont: displayFont }, _styleTheme)}>WanderBunnies</Text>
        <Text style={themeStyle('publicBlogTopBarLabel', {}, _styleTheme)}>Trip blog</Text>
      </View>
      {coverPhoto ? (
        <View style={themeStyle('components_PublicTripBlogPage_42', {  }, _styleTheme)}>
          <Image source={{ uri: coverPhoto.primaryUrl! }} accessibilityLabel={coverPhoto.altText || coverPhoto.caption || ''} style={themeStyle('components_PublicTripBlogPage_43', {  }, _styleTheme)} resizeMode="cover" />
        </View>
      ) : null}
      <View style={themeStyle('components_PublicTripBlogPage_44', { coverPhoto: coverPhoto }, _styleTheme)}
        onLayout={(event) => { contentTop.current = event.nativeEvent.layout.y; }}>
        <Text accessibilityRole="header" style={themeStyle('components_PublicTripBlogPage_45', { displayFont: displayFont, blog: blog }, _styleTheme)}>
          {blog.title || 'A trip'}
        </Text>
        {blog.subtitle ? (
          <Text style={themeStyle('components_PublicTripBlogPage_46', { displayFontItalic: displayFontItalic }, _styleTheme)}>{blog.subtitle}</Text>
        ) : null}
        {metaLine ? <Text testID="public-blog-meta" style={themeStyle('publicBlogMeta', {}, _styleTheme)}>{metaLine}</Text> : null}
        {travelers.length ? (
          <View testID="public-blog-travelers" style={themeStyle('components_PublicTripBlogPage_travelers_1', {}, _styleTheme)}>
            {travelers.map((traveler) => (
              <View key={traveler.handle} style={themeStyle('components_PublicTripBlogPage_travelers_2', {}, _styleTheme)}>
                <Pressable accessibilityRole="link" accessibilityLabel={`${traveler.displayName}'s profile`} testID={`public-blog-traveler-${traveler.handle}`}
                  onPress={() => { if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.assign(publicProfilePath(traveler.handle)); }}>
                  <Text style={themeStyle('components_PublicTripBlogPage_travelers_3', {}, _styleTheme)}>{traveler.displayName}</Text>
                </Pressable>
                <FollowButton testID={`public-blog-follow-${traveler.handle}`} backendUrl={backendUrl} handle={traveler.handle} displayName={traveler.displayName}
                  following={traveler.following} isSelf={traveler.isSelf} token={sessionToken} />
              </View>
            ))}
          </View>
        ) : null}
        {blog.introduction ? (
          <Text style={themeStyle('components_PublicTripBlogPage_47', { bodyDisplayFont: bodyDisplayFont }, _styleTheme)}>{blog.introduction}</Text>
        ) : null}
        <View testID="public-blog-views" style={themeStyle('publicBlogDayNav', {}, _styleTheme)}>
          {(['Journal', ...(!preview ? ['Map'] as const : []), 'Photos', ...(factDays.length ? ['Itinerary'] as const : []), ...(recapEntries.length ? ['Recap'] as const : [])] as const).map(name => (
            <Pressable key={name} accessibilityRole="button" accessibilityState={{ selected: view === name }}
              onPress={() => {
                if (name !== view) {
                  setMapDays([]);
                  setView(name);
                  setPhotoLimit(PHOTOS_PER_BATCH);
                  photoLoadHeight.current = 0;
                  if (!preview && name !== 'Journal') setDocumentRefreshVersion(version => version + 1);
                  scrollRef.current?.scrollTo({ y: 0, animated: false });
                }
              }}
              style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
              <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>{name === 'Map' ? 'Days' : name}</Text>
            </Pressable>
          ))}
        </View>
        {view === 'Map' ? (
          <View testID="public-blog-map-view">
            <Text accessibilityRole="header" style={themeStyle('publicBlogDayIndexTitle', {}, _styleTheme)}>Published days on the map</Text>
            {!daysWithContent.some(day => mapDays.some(mapped => mapped.dayDate === day.localDate)) ?
              <Text style={themeStyle('publicBlogMeta', {}, _styleTheme)}>No shared locations to show. You can still browse the journal by day.</Text> : null}
            {daysWithContent.map(day => {
              const map = mapDays.find(mapped => mapped.dayDate === day.localDate)?.mapPoints;
              return <View key={day.localDate}>
                <Pressable accessibilityRole="button" onPress={() => openJournalDay(day.localDate)} style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
                  <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>{dayLabel(day)}</Text>
                </Pressable>
                {map ? <BlogMap testID={`public-map-${day.localDate}`} map={map} onSelect={() => openJournalDay(day.localDate)} /> : null}
              </View>;
            })}
          </View>
        ) : null}
        {view === 'Photos' ? (
          <View testID="public-blog-photos-view">
            <Text accessibilityRole="header" style={themeStyle('publicBlogDayIndexTitle', {}, _styleTheme)}>Trip photos</Text>
            {!tripPhotos.length && !gallery.length ? <Text style={themeStyle('publicBlogMeta', {}, _styleTheme)}>No photos have been shared yet.</Text> : null}
            <View style={themeStyle('publicBlogGalleryGrid', {}, _styleTheme)}>
              {[...tripPhotos.map(photo => ({ photo, day: null })), ...gallery].slice(0, photoLimit).map(({ photo, day }) => (
                <View key={photo.assetId ?? photo.id} style={themeStyle('publicBlogPhotoCard', { captioned: Boolean(photo.caption?.trim()) }, _styleTheme)}>
                  <Pressable style={themeStyle('publicBlogPhotoCardImage', {}, _styleTheme)} accessibilityRole="button" accessibilityLabel={photo.altText || photo.caption || (day ? dayLabel(day) : 'Trip photo')}
                    onPress={() => setPhotoSelection({ dayDate: day?.localDate ?? null, id: photo.assetId ?? photo.id })}>
                    <Image source={{ uri: photo.thumbnailUrl || photo.primaryUrl! }} accessibilityIgnoresInvertColors
                      style={themeStyle('publicBlogPhotoImage', {}, _styleTheme)} resizeMode="cover" />
                  </Pressable>
                  {photo.caption ? <Text style={themeStyle('components_PublicTripBlogPage_37', {}, _styleTheme)}>{photo.caption}</Text> : null}
                  {day ? <Pressable accessibilityRole="button" onPress={() => openJournalDay(day.localDate)} style={themeStyle('publicBlogTapTarget', {}, _styleTheme)}><Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>{dayLabel(day)}</Text></Pressable> : null}
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {view === 'Itinerary' ? (
          <View testID="public-blog-itinerary-view">
            <Text accessibilityRole="header" style={themeStyle('publicBlogDayIndexTitle', {}, _styleTheme)}>Shared itinerary facts</Text>
            {!factDays.length ? <Text style={themeStyle('publicBlogMeta', {}, _styleTheme)}>No itinerary facts are currently shared.</Text> : null}
            {factDays.map(({ day, facts }) => (
              <View key={day.localDate}>
                <Pressable accessibilityRole="button" onPress={() => openJournalDay(day.localDate)}
                  style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
                  <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>{dayLabel(day)}</Text>
                </Pressable>
                <BlogJournalFacts facts={facts} expandedInitially />
              </View>
            ))}
          </View>
        ) : null}
        {view === 'Recap' ? (
          <View testID="public-blog-recap-view">
            <Text accessibilityRole="header" style={themeStyle('publicBlogDayIndexTitle', {}, _styleTheme)}>Trip recap</Text>
            {metaLine ? <Text style={themeStyle('publicBlogMeta', {}, _styleTheme)}>{metaLine}</Text> : null}
            {recapEntries.length && recapCover ? renderPhoto(recapCover as PublicBlogItem, fullTile, 'public-blog-recap-cover') : null}
            {!preview && recapEntries.length && Platform.OS === 'web' ? (
              <Pressable accessibilityRole="button" onPress={() => void shareRecap()} style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
                <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>Copy recap link</Text>
              </Pressable>
            ) : null}
            {shareNotice ? <Text selectable accessibilityLiveRegion="polite" style={themeStyle('publicBlogMeta', {}, _styleTheme)}>{shareNotice}</Text> : null}
            {!recapEntries.length ? <Text style={themeStyle('publicBlogMeta', {}, _styleTheme)}>No recap is currently shared.</Text> : null}
            {recapEntries.map(({ day, item }) => (
              <View key={item.id}>
                <Pressable accessibilityRole="button" onPress={() => openJournalDay(day.localDate)}
                  style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
                  <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>{dayLabel(day)}</Text>
                </Pressable>
                <BlogRichTextView html={item.body || ''} />
                {item.sourceType === 'ai_draft' ? <Text style={themeStyle('blogAiDraftLabel', {}, _styleTheme)}>Written with AI help</Text> : null}
                <BlogJournalFacts facts={item.journalFacts} expandedInitially />
                {viewer?.canSavePlaces && sessionToken && item.journalFacts?.some(fact => fact.copyable) ? (
                  <SaveToTripButton testID={`copy-recap-${item.id}`} backendUrl={backendUrl} headers={{ Authorization: `Bearer ${sessionToken}` }}
                    source={{ recapItemId: item.id }} label="Copy recap places to my trip" placeName="these places" />
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
        {view === 'Journal' ? <>
        {daysWithContent.length > 1 ? (
          <View testID="public-blog-day-index">
            <Text accessibilityRole="header" style={themeStyle('publicBlogDayIndexTitle', {}, _styleTheme)}>Jump to a day</Text>
            <View testID="public-blog-day-nav" style={themeStyle('publicBlogDayNav', {}, _styleTheme)}>
              {(daysWithContent.length > 6 && !dayIndexExpanded
                ? [daysWithContent[0], daysWithContent[daysWithContent.length - 1]]
                : daysWithContent).map(day => renderDayLink(day, dayLabel(day), `public-blog-day-link-${day.localDate}`))}
              {daysWithContent.length > 6 ? (
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: dayIndexExpanded }}
                  onPress={() => setDayIndexExpanded(expanded => !expanded)} style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
                  <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>
                    {dayIndexExpanded ? 'Show fewer days' : `Show all ${daysWithContent.length} days with entries`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}
        {tripPhotos.length ? (
          <View style={themeStyle('publicBlogGalleryGrid', {}, _styleTheme)} testID="public-blog-trip-photos">
            {tripPhotos.slice(0, 6).map((photo, index) => renderPhoto(photo, tripPhotos.length === 1 ? fullTile : halfTile, `public-blog-trip-photo-${index}`))}
          </View>
        ) : null}

        {daySegments.map((segment) => segment.kind === 'gap' ? (
          // Marks days with nothing posted, so the dates don't appear to jump.
          <View key={`gap-${segment.fromDate}`} testID={`public-blog-gap-${segment.fromDate}`} style={themeStyle('components_PublicTripBlogPage_48', {  }, _styleTheme)}>
            <View style={themeStyle('components_PublicTripBlogPage_49', {  }, _styleTheme)} />
            <Text style={themeStyle('components_PublicTripBlogPage_50', {  }, _styleTheme)}>{formatGapLabel(segment)}</Text>
            <View style={themeStyle('components_PublicTripBlogPage_51', {  }, _styleTheme)} />
          </View>
        ) : renderDay(segment.day))}

        {!daysWithContent.length ? (
          <Text style={themeStyle('components_PublicTripBlogPage_52', {  }, _styleTheme)}>This trip's story hasn't been shared publicly yet.</Text>
        ) : null}

        </> : null}
        <View style={themeStyle('components_PublicTripBlogPage_53', {  }, _styleTheme)}>
          <Text style={themeStyle('components_PublicTripBlogPage_54', {  }, _styleTheme)}>Told with WanderBunnies</Text>
        </View>
      </View>
      {photoSelection && selectedPhotos.some(photo => (photo.assetId ?? photo.id) === photoSelection.id) ? (
        <DayMediaLightbox visible initialAssetId={photoSelection.id} items={selectedPhotos}
          dayDate={photoSelection.dayDate ?? undefined} onClose={() => setPhotoSelection(null)}
          textColor={_styleTheme.colors.text} mutedColor={_styleTheme.colors.textMuted}
          backgroundColor={_styleTheme.colors.surface} theme={_styleTheme} renderPhotoReaction={renderPostReactions} />
      ) : null}
    </ScrollView>
  );
};

export default PublicTripBlogPage;
