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
import { fetchPublicTravelers, type PublicTraveler } from '../tabs/blogFollows';
import { publicProfilePath } from '../utils/appRoutes';

type PublicBlogItem = {
  id: string;
  kindKey: string;
  assetId?: string | null;
  body?: string | null;
  mediaKind?: string | null;
  caption?: string | null;
  altText?: string | null;
  primaryUrl?: string | null;
  thumbnailUrl?: string | null;
  /** A gallery post (kindKey core.gallery) holds its photos here. */
  assets?: PublicBlogItem[];
};

type PublicBlogDay = {
  localDate: string;
  headline: string | null;
  summary: string | null;
  items: PublicBlogItem[];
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
                    <Pressable onPress={() => hideComment(comment.id)} accessibilityRole="button" accessibilityLabel="Hide this comment" testID={`public-comment-hide-${comment.id}`}>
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
                <Pressable onPress={() => loadPage(comments[comments.length - 1]?.id)} accessibilityRole="button" disabled={loading}>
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

const PublicTripBlogPage: React.FC<Props> = ({ username, tripSlug, preview }) => {
  const _styleTheme = useStyleTheme();
  const [fontsLoaded] = useFonts({ Fraunces_400Regular, Fraunces_500Medium, Fraunces_600SemiBold, Fraunces_600SemiBold_Italic });
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'not-found' | 'error'; blog: PublicBlogPayload | null; message: string | null }>({
    status: 'loading', blog: null, message: null,
  });
  const [mapDays, setMapDays] = useState<BlogMapDay[]>([]);
  const [viewer, setViewer] = useState<PublicViewer | null>(null);
  const [documentRefreshVersion, setDocumentRefreshVersion] = useState(0);
  // Where each day starts in the scrolled page, for the "Day 1 · Day 2" links.
  const scrollRef = useRef<ScrollView | null>(null);
  const dayOffsets = useRef<Record<string, number>>({});
  const contentTop = useRef(0);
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
    if (preview || typeof document === 'undefined') return;
    const controller = new AbortController();
    const refresh = async () => {
      setMapDays([]);
      if (document.visibilityState === 'hidden') return;
      try {
        const response = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/maps`, { cache: 'no-store', signal: controller.signal });
        const data = response.ok ? await response.json() : {};
        if (!cancelled) setMapDays(Array.isArray(data.days) ? data.days : []);
      } catch { /* prose remains readable */ }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { cancelled = true; controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [backendUrl, username, tripSlug, documentRefreshVersion]);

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
  const visitorKey = `wanderbunnies:public-reaction:${username}:${tripSlug}`;
  const getVisitorId = (): string | null => {
    if (typeof window === 'undefined' || !window.localStorage || !window.crypto?.getRandomValues) return null;
    try {
      let id = window.localStorage.getItem(`${visitorKey}:id`);
      if (id) return id;
      const bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      window.localStorage.setItem(`${visitorKey}:id`, id);
      return id;
    } catch { return null; }
  };
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(`${visitorKey}:selected`);
      if (stored) setSelectedReactions(JSON.parse(stored));
    } catch { /* Browsers may block session storage. */ }
  }, [visitorKey]);
  const reactToTarget = async (kind: 'day' | 'item' | 'asset', targetId: string, selectionKey: string, emoji: string) => {
    const visitorId = getVisitorId();
    if (!visitorId) {
      setReactionError((current) => ({ ...current, [selectionKey]: 'Reactions are unavailable in this browser.' }));
      return;
    }
    const clear = selectedReactions[selectionKey] === emoji;
    setReactingTarget(selectionKey);
    setReactionError((current) => ({ ...current, [selectionKey]: '' }));
    try {
      const response = await fetch(`${backendUrl}/public/blog/${encodeURIComponent(username)}/${encodeURIComponent(tripSlug)}/engagement/${kind}/${encodeURIComponent(targetId)}/reaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ visitorId, action: clear ? 'clear' : 'set', emoji }).toString(),
      });
      if (!response.ok) throw new Error(response.status === 429 ? 'Please wait a moment before reacting again.' : 'Could not save your reaction. Please try again.');
      const summary = await response.json();
      if (kind === 'day') setEngagement((current) => ({ ...current, [targetId]: summary }));
      else setPostEngagement((current) => ({ ...current, [`${kind}:${targetId}`]: summary }));
      const next = { ...selectedReactions };
      if (clear) delete next[selectionKey];
      else next[selectionKey] = emoji;
      setSelectedReactions(next);
      try {
        if (Object.keys(next).length) window.localStorage.setItem(`${visitorKey}:selected`, JSON.stringify(next));
        else {
          window.localStorage.removeItem(`${visitorKey}:selected`);
          window.localStorage.removeItem(`${visitorKey}:id`);
        }
      } catch { /* The reaction is still saved. */ }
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
  }, [backendUrl, username, tripSlug, state.status, visitorKey]);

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
  const firstDate = blog.days[0]?.localDate;
  const lastDate = blog.days[blog.days.length - 1]?.localDate;
  const metaLine = [
    firstDate && lastDate ? (firstDate === lastDate ? formatDateLong(firstDate) : `${formatDateLong(firstDate)} – ${formatDateLong(lastDate)}`) : null,
    firstDate && lastDate ? (() => { const count = dayNumber(lastDate); return `${count} ${count === 1 ? 'day' : 'days'}`; })() : null,
    photoCount ? `${photoCount} ${photoCount === 1 ? 'photo' : 'photos'}` : null,
  ].filter(Boolean).join('  ·  ');

  const openFullSize = (url?: string | null) => {
    if (url && Platform.OS === 'web' && typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
  };
  const jumpToDay = (localDate: string) => {
    const y = dayOffsets.current[localDate];
    if (typeof y === 'number') scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
  };

  const renderPostReactions = (item: PublicBlogItem) => {
    const kind = item.kindKey === 'core.text' ? 'item' : item.assetId ? 'asset' : null;
    const targetId = kind === 'item' ? item.id : item.assetId;
    if (!kind || !targetId || !engagementAvailable || !reactionsEnabled) return null;
    const key = `${kind}:${targetId}`;
    const summary = postEngagement[key];
    if (!summary) return null;
    return (
      <View style={themeStyle('components_PublicTripBlogPage_27', {  }, _styleTheme)}>
        <PublicReactionChoices data={summary} selectedReaction={selectedReactions[key] ?? null}
          onReact={(emoji) => reactToTarget(kind, targetId, key, emoji)} reacting={reactingTarget === key}
          bodyFont={bodyDisplayFont} targetLabel={kind === 'item' ? 'note' : 'photo or video'} />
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

  // Several photos read as a grid: two across, with the first one wide when the count is odd.
  const renderGallery = (item: PublicBlogItem) => {
    const photos = (item.assets ?? []).filter((asset) => asset.mediaKind === 'photo' && asset.primaryUrl);
    const others = (item.assets ?? []).filter((asset) => asset.mediaKind !== 'photo');
    if (!photos.length && !others.length) return null;
    return (
      <View key={item.id} testID={`public-blog-gallery-${item.id}`} style={themeStyle('components_PublicTripBlogPage_35', {  }, _styleTheme)}>
        <View style={themeStyle('publicBlogGalleryGrid', {}, _styleTheme)}>
          {photos.map((photo, index) => renderPhoto(photo, photos.length === 1 || (photos.length % 2 === 1 && index === 0) ? fullTile : halfTile, `public-blog-photo-${photo.assetId}`))}
        </View>
        {others.map((asset) => renderMedia({ ...asset, id: asset.assetId ?? item.id, kindKey: `media.${asset.mediaKind}` } as PublicBlogItem))}
        {item.caption ? <Text style={themeStyle('components_PublicTripBlogPage_37', {  }, _styleTheme)}>{item.caption}</Text> : null}
      </View>
    );
  };

  const renderMedia = (item: PublicBlogItem) => {
    if (item.mediaKind === 'photo' && item.primaryUrl) {
      return (
        <View key={item.id} style={themeStyle('components_PublicTripBlogPage_35', {  }, _styleTheme)}>
          {renderPhoto(item, fullTile, `public-blog-photo-${item.assetId ?? item.id}`)}
          {item.caption ? <Text style={themeStyle('components_PublicTripBlogPage_37', {  }, _styleTheme)}>{item.caption}</Text> : null}
          {renderPostReactions(item)}
        </View>
      );
    }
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

  const renderDay = (day: PublicBlogDay) => {
    const map = mapDays.find((d) => d.dayDate === day.localDate)?.mapPoints;
    return (
      <View key={day.localDate} testID={`public-blog-day-${day.localDate}`} style={themeStyle('components_PublicTripBlogPage_29', {  }, _styleTheme)}
        onLayout={(event) => { dayOffsets.current[day.localDate] = event.nativeEvent.layout.y + contentTop.current; }}>
        <Text style={themeStyle('components_PublicTripBlogPage_30', {  }, _styleTheme)}>
          {`Day ${dayNumber(day.localDate)}  ·  ${formatDateLong(day.localDate)}`}
        </Text>
        {day.headline ? (
          <Text accessibilityRole="header" style={themeStyle('components_PublicTripBlogPage_31', { displayFont: displayFont, day: day }, _styleTheme)}>{day.headline}</Text>
        ) : null}
        {day.summary ? (
          <Text style={themeStyle('publicBlogDaySummary', { displayFontItalic: displayFontItalic }, _styleTheme)}>{day.summary}</Text>
        ) : null}
        {map ? <BlogMap testID={`public-map-${day.localDate}`} map={map} /> : null}
        {day.items.map((item) => {
          if (item.kindKey === 'core.text') {
            if (!stripHtml(item.body || '')) return null;
            return (
              <View key={item.id} testID={`public-blog-note-${item.id}`} style={themeStyle('components_PublicTripBlogPage_33', {  }, _styleTheme)}>
                <BlogRichTextView html={item.body || ''} />
                {renderPostReactions(item)}
              </View>
            );
          }
          if (item.kindKey === 'core.gallery') return renderGallery(item);
          return renderMedia(item);
        })}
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
          reactionError={reactionError[day.localDate] ?? null}
          reactionsEnabled={reactionsEnabled}
          access={commentAccessFor(day.localDate)}
        />
      </View>
    );
  };

  // The whole page scrolls: on the web the app's root is fixed to the window with body scrolling turned
  // off, so without this nothing below the first screen could be reached.
  return (
    <ScrollView ref={scrollRef} testID="public-blog-scroll" style={themeStyle('components_PublicTripBlogPage_41', {  }, _styleTheme)}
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
        {tripPhotos.length ? (
          <View style={themeStyle('publicBlogGalleryGrid', {}, _styleTheme)} testID="public-blog-trip-photos">
            {tripPhotos.slice(0, 6).map((photo, index) => renderPhoto(photo, tripPhotos.length === 1 ? fullTile : halfTile, `public-blog-trip-photo-${index}`))}
          </View>
        ) : null}

        {daysWithContent.length > 1 ? (
          <View testID="public-blog-day-nav" style={themeStyle('publicBlogDayNav', {}, _styleTheme)}>
            {daysWithContent.map((day) => (
              <Pressable key={day.localDate} accessibilityRole="link" accessibilityLabel={`Go to day ${dayNumber(day.localDate)}`}
                onPress={() => jumpToDay(day.localDate)} testID={`public-blog-day-link-${day.localDate}`} style={themeStyle('publicBlogDayChip', {}, _styleTheme)}>
                <Text style={themeStyle('publicBlogDayChipText', {}, _styleTheme)}>{`Day ${dayNumber(day.localDate)}`}</Text>
              </Pressable>
            ))}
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

        <View style={themeStyle('components_PublicTripBlogPage_53', {  }, _styleTheme)}>
          <Text style={themeStyle('components_PublicTripBlogPage_54', {  }, _styleTheme)}>Told with WanderBunnies</Text>
        </View>
      </View>
    </ScrollView>
  );
};

export default PublicTripBlogPage;
