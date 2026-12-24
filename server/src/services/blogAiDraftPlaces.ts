// Turns the places a day's photos were taken into names the AI may use
// (docs/implementation_plans/ai-draft-trip-blog-plan.md, section 4.3).
//
// Coordinates stay in this file. Wikipedia receives a rounded position and nothing about the trip or
// the traveler; the AI receives only names, short summaries and "morning" or "evening".
import axios from 'axios';
import { reserveApiUsageOrThrow } from '../apis/usageLimiter';
import { recordProviderRequestCost } from '../apis/providerBudgeting';
import { logError } from '../logger';
import { trimToSentences } from '../utils/sentenceTrim';
import { distanceKm, isRealMapPoint, PRIVATE_ANCHOR_RADIUS_KM, type BlogMapPoint } from './blogMapProjection';

export const MAX_STOPS = 6;
const SAME_STOP_KM = 0.15;
const SAME_STOP_HOURS = 3;
const ITINERARY_MATCH_KM = 0.3;
const LOOKUP_RADIUS_METERS = 500;
const MAX_ARTICLES_PER_STOP = 3;

export interface PlacePhoto {
  id: string;
  caption: string | null;
  tags: string[];
  /** Local wall-clock time, or null when it is missing or belongs to another day. */
  hour: number | null;
  location: BlogMapPoint | null;
  /** Whether this photo's uploader allowed the Wikipedia lookup. */
  mayLookUp: boolean;
}
export interface PlaceActivity { id: string; name: string; completed: boolean; hour: number | null; location: BlogMapPoint | null }

export interface NearbyArticle { sourceId: string; title: string; summary: string; url: string }
export interface DraftStop {
  id: string;
  photoIds: string[];
  timeOfDay: string | null;
  /** Backed by a Completed itinerary item or a traveler's own caption. */
  confirmedName: string | null;
  /** Nearby places nobody has confirmed. The AI may name one only when a picture clearly shows it. */
  candidates: NearbyArticle[];
  /** The article behind `confirmedName`, when there is one. */
  confirmedArticle: NearbyArticle | null;
}

export const normalizeName = (value: string): string =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Whole-word containment, ignoring case, accents and punctuation. */
export const mentions = (text: string, name: string): boolean => {
  const needle = normalizeName(name);
  return needle.length >= 3 && ` ${normalizeName(text)} `.includes(` ${needle} `);
};
const plainTitle = (title: string): string => title.replace(/\s*\([^)]*\)\s*$/, '').trim();
const sameName = (a: string, b: string): boolean => mentions(a, plainTitle(b)) || (normalizeName(a).length >= 5 && mentions(b, a));

export const timeOfDay = (hour: number | null): string | null =>
  hour === null ? null : hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 21 ? 'evening' : 'night';

// An article about one of these near a photo says something about a person that a blog shouldn't guess.
export const SENSITIVE = /\b(hospital|clinic|medical cent(?:er|re)|hospice|sanatorium|psychiatric|asylum|prison|jail|detention|shelter|refugee|abortion|fertility|rehabilitation cent(?:er|re)|addiction|brothel|red-light|strip club|sex shop|massacre|murder|shooting|bombing|embassy|consulate|military base|school shooting|crematorium|funeral home)\b/i;

// --- Wikipedia ------------------------------------------------------------------------------------

type Article = { title: string; summary: string; url: string; location: BlogMapPoint };
const USER_AGENT = 'WanderBunnies-Trip-Blog/1.0 (contact: support@wanderbunnies.app)';
const CACHE_MS = 30 * 24 * 3600_000;
const FAILURE_CACHE_MS = 10 * 60_000;
// Keyed by rounded position and language only, never by trip or person.
const cache = new Map<string, { articles: Article[]; expiresAt: number }>();
export const clearNearbyArticleCacheForTesting = (): void => cache.clear();

export const parseNearbyArticles = (payload: any): Article[] => {
  const pages = Object.values(payload?.query?.pages ?? {}) as any[];
  return pages.sort((a, b) => Number(a?.index ?? 0) - Number(b?.index ?? 0)).flatMap((page): Article[] => {
    const position = page?.coordinates?.[0], extract = String(page?.extract ?? '').replace(/\s+/g, ' ').trim();
    const location = { lat: Number(position?.lat), lng: Number(position?.lon) };
    const title = String(page?.title ?? '').trim(), url = String(page?.fullurl ?? '');
    if (!title || !extract || !isRealMapPoint(location) || !url.startsWith('https://en.wikipedia.org/')) return [];
    const summary = trimToSentences(extract, 3).slice(0, 700);
    return SENSITIVE.test(`${title} ${summary}`) ? [] : [{ title, summary, url, location }];
  });
};

const findArticles = async (point: BlogMapPoint): Promise<Article[]> => {
  // Three decimals is about 100 m: enough to find a landmark, not enough to say which door.
  const key = `en:${point.lat.toFixed(3)}|${point.lng.toFixed(3)}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.articles;
  let articles: Article[] = [], keep = CACHE_MS;
  try {
    await reserveApiUsageOrThrow({ provider: 'WIKIMEDIA', caller: 'BLOG_AI_DRAFT_PLACES', requireConfiguredLimit: true });
    await recordProviderRequestCost({ provider: 'WIKIMEDIA' });
    const response = await axios.get('https://en.wikipedia.org/w/api.php', {
      timeout: 6000, headers: { 'User-Agent': USER_AGENT },
      params: { action: 'query', generator: 'geosearch', ggscoord: key.slice(3), ggsradius: LOOKUP_RADIUS_METERS, ggslimit: 10,
        prop: 'coordinates|extracts|info', colimit: 'max', exintro: 1, explaintext: 1, exlimit: 'max', inprop: 'url', format: 'json' },
    });
    articles = parseNearbyArticles(response.data);
  } catch (error) {
    // No position in the log. The day is still drafted, without this place's name.
    logError('[blog-ai-draft] nearby place lookup failed', error instanceof Error ? error.message : 'unknown');
    keep = FAILURE_CACHE_MS;
  }
  if (cache.size >= 2000) cache.clear();
  cache.set(key, { articles, expiresAt: Date.now() + keep });
  return articles;
};

// --- Stops ----------------------------------------------------------------------------------------

const middle = (points: BlogMapPoint[]): BlogMapPoint => ({
  lat: points.reduce((sum, point) => sum + point.lat, 0) / points.length,
  lng: points.reduce((sum, point) => sum + point.lng, 0) / points.length,
});

type Located = PlacePhoto & { location: BlogMapPoint };

/** Photos taken close together, in place and time, are one stop. Busiest stops first when there are too many. */
export const groupIntoStops = (photos: PlacePhoto[]): Located[][] => {
  const located = photos.filter((photo): photo is Located => photo.location !== null && isRealMapPoint(photo.location))
    .sort((a, b) => (a.hour ?? 24) - (b.hour ?? 24));
  const stops: Located[][] = [];
  for (const photo of located) {
    const stop = stops.find((members) => {
      const last = members[members.length - 1];
      return distanceKm(middle(members.map((member) => member.location)), photo.location) <= SAME_STOP_KM
        && (last.hour === null || photo.hour === null || photo.hour - last.hour <= SAME_STOP_HOURS);
    });
    if (stop) stop.push(photo); else stops.push([photo]);
  }
  return [...stops].sort((a, b) => b.length - a.length).slice(0, MAX_STOPS).sort((a, b) => stops.indexOf(a) - stops.indexOf(b));
};

/**
 * `stays`: where the travelers slept that night. A stop near one is never named or looked up. When a stay
 * has no position we can't tell which photos are near it, so photos from the evening to the morning, and
 * those with no time, are left out instead.
 */
export const describeStops = async (input: {
  photos: PlacePhoto[]; activities: PlaceActivity[]; stays: BlogMapPoint[]; hasUnplacedStay: boolean;
  beforeLookup?: (photoIds: string[]) => Promise<void>;
}): Promise<DraftStop[]> => {
  const privatePlaces = input.stays.filter(isRealMapPoint);
  const stops = groupIntoStops(input.photos).filter((members) => {
    const center = middle(members.map((member) => member.location));
    if (privatePlaces.some((stay) => distanceKm(stay, center) <= PRIVATE_ANCHOR_RADIUS_KM || members.some((member) => distanceKm(stay, member.location) <= PRIVATE_ANCHOR_RADIUS_KM))) return false;
    return !input.hasUnplacedStay || members.every((member) => member.hour !== null && member.hour >= 9 && member.hour < 20);
  });
  return Promise.all(stops.map(async (members, index): Promise<DraftStop> => {
    const id = `stop${index + 1}`;
    const hour = members.find((member) => member.hour !== null)?.hour ?? null;
    const center = middle(members.map((member) => member.location));
    const words = members.map((member) => [member.caption ?? '', ...member.tags].join(' ')).join(' ');
    const nearby = input.activities.filter((activity) => activity.location && isRealMapPoint(activity.location)
      && distanceKm(activity.location, center) <= ITINERARY_MATCH_KM && (activity.hour === null || hour === null || Math.abs(activity.hour - hour) <= 5));
    // Being near a planned stop doesn't prove a visit; a Completed item or a caption does.
    const visited = nearby.find((activity) => activity.completed) ?? nearby.find((activity) => mentions(words, activity.name)) ?? null;
    const allowed = members.filter((member) => member.mayLookUp);
    if (allowed.length) await input.beforeLookup?.(members.map(member => member.id));
    const articles = (allowed.length ? await findArticles(middle(allowed.map((member) => member.location))) : [])
      .map((article, position) => ({ ...article, sourceId: `${id}s${position + 1}` }));
    const confirmed = articles.find((article) => mentions(words, plainTitle(article.title)) || (visited && sameName(visited.name, article.title))) ?? null;
    const toSource = ({ sourceId, title, summary, url }: (typeof articles)[number]): NearbyArticle => ({ sourceId, title: plainTitle(title), summary, url });
    return {
      id, photoIds: members.map((member) => member.id), timeOfDay: timeOfDay(hour),
      confirmedName: visited?.name ?? (confirmed ? plainTitle(confirmed.title) : null),
      confirmedArticle: confirmed ? toSource(confirmed) : null,
      candidates: visited || confirmed ? [] : articles.slice(0, MAX_ARTICLES_PER_STOP).map(toSource),
    };
  }));
};
