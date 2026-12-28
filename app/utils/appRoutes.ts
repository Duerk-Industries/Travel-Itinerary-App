// Web routes the app recognizes before (or regardless of) sign-in: public blog pages, itinerary
// draft review links and the path to return to after logging in. See
// docs/implementation_plans/mcp-a2a-phase-0-decision-record.md §0.7 for the routing contract.

const PUBLIC_BLOG_SLUG = /^[a-z0-9][a-z0-9-]*$/i;
const UUIDISH = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Top-level segments that belong to the app (OAuth consent, deep links, API and well-known
 * documents), never to a blog author. Server-side, the same names are reserved usernames
 * (server/config/auth-flags.yaml), so no new author can own one.
 */
export const RESERVED_TOP_LEVEL_SEGMENTS: ReadonlySet<string> = new Set([
  'oauth', 'app', 'api', 'auth', 'public', 'trips', 'account', 'admin', 'confirm', 'confirm-email', 'reset-password',
  'socket.io', 'mcp', 'a2a', '.well-known', 'well-known', 'login', 'privacy', 'terms', 'people',
]);

/** `/{username}/{tripSlug}` is a public trip blog unless the first segment is reserved for the app. */
export const parsePublicBlogPath = (pathname: string): { username: string; tripSlug: string } | null => {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [username, tripSlug] = parts;
  if (RESERVED_TOP_LEVEL_SEGMENTS.has(username.toLowerCase())) return null;
  if (!PUBLIC_BLOG_SLUG.test(username) || !PUBLIC_BLOG_SLUG.test(tripSlug)) return null;
  return { username, tripSlug };
};

/** `/people/{handle}` is a person's public profile (docs/social-feed-and-stories-plan.md, step 3). */
export const parsePublicProfilePath = (pathname: string): { handle: string } | null => {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'people') return null;
  const handle = parts[1].toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(handle) ? { handle } : null;
};

export const publicProfilePath = (handle: string): string => `/people/${encodeURIComponent(handle)}`;

export type DraftReviewLink = { tripId: string; draftId: string; revision: number | null };

/** `/app/trips/{tripId}/drafts/{draftId}?rev={n}` — the review link a person or an agent shares. */
export const parseDraftReviewPath = (pathname: string, search = ''): DraftReviewLink | null => {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 5 || parts[0] !== 'app' || parts[1] !== 'trips' || parts[3] !== 'drafts') return null;
  const [, , tripId, , draftId] = parts;
  if (!UUIDISH.test(tripId) || !UUIDISH.test(draftId)) return null;
  const revRaw = new URLSearchParams(search).get('rev');
  const rev = revRaw != null && /^\d{1,6}$/.test(revRaw) ? Number(revRaw) : null;
  return { tripId, draftId, revision: rev && rev > 0 ? rev : null };
};

export const draftReviewPath = (link: DraftReviewLink): string =>
  `/app/trips/${encodeURIComponent(link.tripId)}/drafts/${encodeURIComponent(link.draftId)}${link.revision ? `?rev=${link.revision}` : ''}`;

// ---------------------------------------------------------------------------
// Return-to-after-login. Google and Apple sign-in leave the page entirely, so a deep link held in
// memory would be lost; it is kept in sessionStorage instead, for one use and 15 minutes.
// ---------------------------------------------------------------------------

const RETURN_TO_KEY = 'wb.returnTo';
const RETURN_TO_TTL_MS = 15 * 60 * 1000;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const defaultStorage = (): StorageLike | null => {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
};

/** Only same-origin paths under the allowed prefixes may be returned to; anything else is dropped. */
export const isAllowedReturnTo = (value: string): boolean => {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false;
  if (value.length > 512) return false;
  try {
    const parsed = new URL(value, 'https://placeholder.invalid');
    if (parsed.origin !== 'https://placeholder.invalid') return false;
    if (parsed.pathname === '/oauth/consent' || parsed.pathname.startsWith('/app/trips/')) return true;
    // A public profile or trip blog, so "Sign in to follow" comes back to the page it started on.
    return parsePublicProfilePath(parsed.pathname) !== null || parsePublicBlogPath(parsed.pathname) !== null;
  } catch {
    return false;
  }
};

export const rememberReturnTo = (pathWithSearch: string, now = Date.now(), storage: StorageLike | null = defaultStorage()): boolean => {
  if (!storage || !isAllowedReturnTo(pathWithSearch)) return false;
  try {
    storage.setItem(RETURN_TO_KEY, JSON.stringify({ path: pathWithSearch, savedAt: now }));
    return true;
  } catch {
    return false;
  }
};

/** Reads and forgets the remembered path. Returns null when absent, expired or not allowed. */
export const consumeReturnTo = (now = Date.now(), storage: StorageLike | null = defaultStorage()): string | null => {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(RETURN_TO_KEY);
    storage.removeItem(RETURN_TO_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { path?: unknown; savedAt?: unknown };
    if (typeof parsed.path !== 'string' || typeof parsed.savedAt !== 'number') return null;
    if (now - parsed.savedAt > RETURN_TO_TTL_MS || now < parsed.savedAt) return null;
    return isAllowedReturnTo(parsed.path) ? parsed.path : null;
  } catch {
    return null;
  }
};

/** Reads the remembered path without forgetting it. Null when absent, expired or not allowed. */
export const peekReturnTo = (now = Date.now(), storage: StorageLike | null = defaultStorage()): string | null => {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RETURN_TO_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { path?: unknown; savedAt?: unknown };
    if (typeof parsed.path !== 'string' || typeof parsed.savedAt !== 'number') return null;
    if (now - parsed.savedAt > RETURN_TO_TTL_MS || now < parsed.savedAt) return null;
    return isAllowedReturnTo(parsed.path) ? parsed.path : null;
  } catch {
    return null;
  }
};

export type ConsentLink = { interaction: string };

/** `/oauth/consent?interaction={uid}` — where an outside assistant's sign-in request asks for approval. */
export const parseConsentPath = (pathname: string, search = ''): ConsentLink | null => {
  if (pathname.replace(/\/+$/, '') !== '/oauth/consent') return null;
  const interaction = new URLSearchParams(search).get('interaction');
  return interaction && /^[A-Za-z0-9_-]{10,64}$/.test(interaction) ? { interaction } : null;
};

/**
 * The consent request to show once signed in: the page's own, or one remembered before a sign-in
 * that left the page. Only consumes a remembered path that is a consent link.
 */
export const initialConsentLink = (
  pathname: string,
  search: string,
  now = Date.now(),
  storage: StorageLike | null = defaultStorage(),
): ConsentLink | null => {
  const direct = parseConsentPath(pathname, search);
  if (direct) {
    rememberReturnTo(`${pathname}${search}`, now, storage);
    return direct;
  }
  const saved = peekReturnTo(now, storage);
  if (!saved) return null;
  const url = new URL(saved, 'https://placeholder.invalid');
  const link = parseConsentPath(url.pathname, url.search);
  if (link) consumeReturnTo(now, storage);
  return link;
};

/**
 * The draft review link to open once signed in: the page's own path when it is one, otherwise a
 * link remembered before a sign-in that left the page. A direct link is remembered too, because
 * Google and Apple sign-in reload the app at another path.
 */
export const initialDraftReviewLink = (
  pathname: string,
  search: string,
  now = Date.now(),
  storage: StorageLike | null = defaultStorage(),
): DraftReviewLink | null => {
  const direct = parseDraftReviewPath(pathname, search);
  if (direct) {
    rememberReturnTo(`${pathname}${search}`, now, storage);
    return direct;
  }
  const saved = peekReturnTo(now, storage);
  if (!saved) return null;
  const url = new URL(saved, 'https://placeholder.invalid');
  const link = parseDraftReviewPath(url.pathname, url.search);
  if (link) consumeReturnTo(now, storage); // leave a remembered consent request for its own reader
  return link;
};

export type AgentPageLink =
  | { kind: 'share-request'; tripId: string; requestId: string }
  | { kind: 'trip-assistants'; tripId: string }
  | { kind: 'add-photos'; tripId: string };

const ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * `/app/trips/{tripId}/share-requests/{requestId}` (an assistant asked to share a trip: the group
 * owner reviews it), `/app/trips/{tripId}/assistants` (the owner's direct-apply settings) and
 * `/app/trips/{tripId}/photos` (an assistant that can't send photo files sends the traveler here to choose them).
 */
export const parseAgentPagePath = (pathname: string): AgentPageLink | null => {
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts[0] !== 'app' || parts[1] !== 'trips' || !parts[2]) return null;
  let tripId: string;
  try { tripId = decodeURIComponent(parts[2]); } catch { return null; }
  if (!ID.test(tripId)) return null;
  if (parts.length === 4 && parts[3] === 'photos') return { kind: 'add-photos', tripId };
  if (parts.length === 4 && parts[3] === 'assistants') return { kind: 'trip-assistants', tripId };
  if (parts.length === 5 && parts[3] === 'share-requests') {
    let requestId: string;
    try { requestId = decodeURIComponent(parts[4]); } catch { return null; }
    return ID.test(requestId) ? { kind: 'share-request', tripId, requestId } : null;
  }
  return null;
};

/** The assistant page to show once signed in: the page's own, or one remembered across a sign-in that left the page. */
export const initialAgentPageLink = (
  pathname: string,
  now = Date.now(),
  storage: StorageLike | null = defaultStorage(),
): AgentPageLink | null => {
  const direct = parseAgentPagePath(pathname);
  if (direct) {
    rememberReturnTo(pathname, now, storage);
    return direct;
  }
  const saved = peekReturnTo(now, storage);
  if (!saved) return null;
  const link = parseAgentPagePath(new URL(saved, 'https://placeholder.invalid').pathname);
  if (link) consumeReturnTo(now, storage);
  return link;
};

/**
 * After signing in from a public profile or trip blog ("Sign in to follow"), the page to go back to.
 * Reads and forgets the saved path only when it is one of those pages.
 */
export const takePublicPageReturnPath = (now = Date.now(), storage: StorageLike | null = defaultStorage()): string | null => {
  const saved = peekReturnTo(now, storage);
  if (!saved) return null;
  const pathname = saved.split('?')[0];
  if (!parsePublicProfilePath(pathname) && !parsePublicBlogPath(pathname)) return null;
  return consumeReturnTo(now, storage);
};
