import { getApiCacheSetting } from '../config/apiLimits';
import { createTtlCache } from '../utils/ttlCache';
import { getUnsplashRandomPhoto, searchUnsplashPhotos, type UnsplashSearchResult } from './unsplashApi';
import { logInfo } from '../logger';
import { ApiLimitExceededError } from './usageLimiter';

const UNSPLASH_CALLER_IMAGE_SERVICE_LOCATION = 'IMAGE_SERVICE_LOCATION_IMAGE';
const UNSPLASH_CALLER_IMAGE_SERVICE_ITINERARY = 'IMAGE_SERVICE_ITINERARY_IMAGE';
const UNSPLASH_CALLER_IMAGE_SERVICE_GOOGLE_PLACE_FALLBACK = 'IMAGE_SERVICE_GOOGLE_PLACE_FALLBACK';
const UNSPLASH_CALLER_ACTIVITY_PHOTO = 'ACTIVITY_PHOTO';
const UNSPLASH_CALLER_HEALTH_CHECK = 'UNSPLASH_HEALTH_CHECK';

export type ItineraryImageVariant = 'culture' | 'food' | 'outdoors';

const itineraryVariantQueries: Record<ItineraryImageVariant, string> = {
  culture: 'culture landmarks',
  food: 'local food',
  outdoors: 'nature outdoors',
};

type SearchResults = Awaited<ReturnType<typeof searchUnsplashPhotos>>;
type PickResult = (data: SearchResults) => string | null;

const regularUrl = (result: UnsplashSearchResult | undefined): string | null => {
  const url = result?.urls?.regular;
  return typeof url === 'string' && url.trim().length > 0 ? url : null;
};

const firstRegularUrl: PickResult = (data) => regularUrl(data?.results?.[0]);

const foldText = (value: string): string =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// The place a photo must mention: the first comma segment of the destination
// ("Lisbon" from "Lisbon, Portugal"), so a photo merely tagged with the country
// doesn't count as the city.
const destinationPhrase = (locationName: string): string => foldText(String(locationName ?? '').split(',')[0] ?? '');

const resultMentions = (result: UnsplashSearchResult, phrase: string): boolean => {
  if (!phrase) return false;
  const text = foldText([
    result.description,
    result.alt_description,
    result.location?.name,
    result.location?.city,
    result.location?.country,
    ...(result.tags ?? []).map((tag) => tag?.title),
  ].filter(Boolean).join(' '));
  return ` ${text} `.includes(` ${phrase} `);
};

// Unsplash ranks a themed query like "Lisbon culture landmarks" largely on the theme words,
// so its top hit can be another city's landmark (the Louvre on a Lisbon day). Only accept a
// result whose description, location or tags actually name the destination.
// `offset` spreads the day themes across different photos when several qualify, so a plain
// destination search used as the fallback doesn't give every day the same top photo.
const pickMentioning = (locationName: string, fallbackToAny: boolean, offset = 0): PickResult => (data) => {
  const phrase = destinationPhrase(locationName);
  const usable = (data?.results ?? []).filter((result) => regularUrl(result));
  const matches = usable.filter((result) => resultMentions(result, phrase));
  const pool = matches.length ? matches : fallbackToAny ? usable : [];
  return pool.length ? regularUrl(pool[offset % pool.length]) : null;
};

const ITINERARY_SEARCH_PAGE_SIZE = 10;
const ITINERARY_VARIANT_ORDER: readonly ItineraryImageVariant[] = ['culture', 'food', 'outdoors'];

const getUrlLookupTtlMs = (): number => {
  const raw = getApiCacheSetting('unsplash', 'urlLookupTtlMs');
  if (Number.isFinite(raw) && (raw as number) > 0) return raw as number;
  return 10 * 60 * 1000;
};

const getNegativeUrlLookupTtlMs = (): number => {
  const configured = getApiCacheSetting('unsplash', 'negativeUrlLookupTtlMs');
  return Number.isFinite(configured) && (configured as number) > 0
    ? configured as number
    : 24 * 60 * 60 * 1000;
};

const urlLookupCache = createTtlCache<string | null>({
  defaultTtlMs: getUrlLookupTtlMs(),
  metricName: 'unsplash.url_lookup',
});

// Once the shared provider limit is reached, avoid attempting every image on
// each overview refresh. The durable hourly limiter remains the source of
// truth; this short local cooldown only turns repeated blocked image requests
// into the normal placeholder path.
const blockedCallerUntil = new Map<string, number>();
const BLOCKED_CALLER_COOLDOWN_MS = 60 * 1000;
// Unsplash itself answers 403 (or 429) once its hourly allowance is used; asking again sooner cannot work.
const PROVIDER_REFUSED_COOLDOWN_MS = 10 * 60 * 1000;
/** The search was not made, so it says nothing about whether the place has a photo. */
class UnsplashPausedError extends Error {}

const providerRefused = (error: unknown): boolean => {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 403 || status === 429;
};

const normalizeQuery = (query: string): string => String(query ?? '').trim().toLowerCase();

const buildKey = (caller: string, query: string): string => `${caller}::${normalizeQuery(query)}`;

export const clearUnsplashUrlCache = (): void => {
  urlLookupCache.clear();
  blockedCallerUntil.clear();
};

const fetchUnsplashImage = async (
  caller: string,
  accessKey: string,
  locationName: string,
  options: { perPage?: number; pick?: PickResult; cacheKeySuffix?: string } = {}
): Promise<string | null> => {
  const trimmedQuery = String(locationName ?? '').trim();
  // Empty queries short-circuit before the cache so a one-off bad input
  // never poisons the lookup cache with a permanent null entry.
  if (!trimmedQuery) return null;

  const blockedUntil = blockedCallerUntil.get(caller) ?? 0;
  if (blockedUntil > Date.now()) return null;
  if (blockedUntil) blockedCallerUntil.delete(caller);

  const key = buildKey(caller, trimmedQuery) + (options.cacheKeySuffix ?? '');
  return urlLookupCache.getOrFetch(
    key,
    async () => {
      let data: Awaited<ReturnType<typeof searchUnsplashPhotos>>;
      try {
        data = await searchUnsplashPhotos({
          caller,
          accessKey,
          query: trimmedQuery,
          perPage: options.perPage ?? 1,
          orientation: 'landscape',
        });
      } catch (error) {
        if (error instanceof ApiLimitExceededError && error.name === 'ApiLimitExceededError') {
          blockedCallerUntil.set(caller, Date.now() + BLOCKED_CALLER_COOLDOWN_MS);
          logInfo(`[unsplash] ${caller} is temporarily paused after reaching the provider limit`);
          throw new UnsplashPausedError();
        }
        if (providerRefused(error)) {
          blockedCallerUntil.set(caller, Date.now() + PROVIDER_REFUSED_COOLDOWN_MS);
          logInfo(`[unsplash] ${caller} is paused for 10 minutes because Unsplash refused a search`);
          throw new UnsplashPausedError();
        }
        throw error;
      }
      const url = (options.pick ?? firstRegularUrl)(data);
      if (!url) {
        logInfo(`[unsplash] no landscape photo returned for caller=${caller} query="${trimmedQuery}"`);
      }
      return url;
    },
    getUrlLookupTtlMs()
  ).then((url) => {
    // A negative lookup is stable enough to retain for a day, while positive
    // results keep the shorter configured TTL. This avoids retrying a missing
    // destination photo on every overview refresh.
    if (url === null) urlLookupCache.set(key, null, getNegativeUrlLookupTtlMs());
    return url;
  }, (error) => {
    if (error instanceof UnsplashPausedError) return null;
    throw error;
  });
};

export const fetchUnsplashImageForLocation = async (
  accessKey: string,
  locationName: string
): Promise<string | null> =>
  fetchUnsplashImage(UNSPLASH_CALLER_IMAGE_SERVICE_LOCATION, accessKey, locationName);

// Try the themed query first, keeping only a photo that names the destination. If none does,
// search the destination alone, which reliably returns photos of the place itself.
export const fetchUnsplashImageForItinerary = async (
  accessKey: string,
  locationName: string,
  variant?: ItineraryImageVariant
): Promise<string | null> => {
  if (variant) {
    const themed = await fetchUnsplashImage(
      UNSPLASH_CALLER_IMAGE_SERVICE_ITINERARY,
      accessKey,
      `${locationName} ${itineraryVariantQueries[variant]}`,
      { perPage: ITINERARY_SEARCH_PAGE_SIZE, pick: pickMentioning(locationName, false) }
    );
    if (themed) return themed;
  }
  const offset = variant ? ITINERARY_VARIANT_ORDER.indexOf(variant) : 0;
  return fetchUnsplashImage(UNSPLASH_CALLER_IMAGE_SERVICE_ITINERARY, accessKey, locationName, {
    perPage: ITINERARY_SEARCH_PAGE_SIZE,
    pick: pickMentioning(locationName, true, offset),
    cacheKeySuffix: variant ? `#${variant}` : undefined,
  });
};

export type UnsplashPhoto = { url: string; credit: string; pageUrl: string };

const ACTIVITY_SEARCH_PAGE_SIZE = 10;
const MIN_NAME_WORD_LENGTH = 4;

/**
 * A photo for an activity, with the photographer's credit. Unsplash ranks loosely, so a result only counts when its
 * description, location or tags share a word with the activity's name (or the place it is in); otherwise a "Dinner"
 * or "Walk" would get any picture at all. Resolves to null when nothing fits and to undefined when the provider limit
 * stopped the search, so the caller does not record that as "nothing found".
 */
export const fetchUnsplashPhotoForActivity = async (
  accessKey: string,
  activityName: string,
  place = ''
): Promise<UnsplashPhoto | null | undefined> => {
  const name = String(activityName ?? '').trim();
  if (!name) return null;
  const blockedUntil = blockedCallerUntil.get(UNSPLASH_CALLER_ACTIVITY_PHOTO) ?? 0;
  if (blockedUntil > Date.now()) return undefined;
  let data: SearchResults;
  try {
    data = await searchUnsplashPhotos({
      caller: UNSPLASH_CALLER_ACTIVITY_PHOTO,
      accessKey,
      query: [name, place].filter(Boolean).join(' '),
      perPage: ACTIVITY_SEARCH_PAGE_SIZE,
      orientation: 'landscape',
    });
  } catch (error) {
    if (error instanceof ApiLimitExceededError && error.name === 'ApiLimitExceededError') {
      blockedCallerUntil.set(UNSPLASH_CALLER_ACTIVITY_PHOTO, Date.now() + BLOCKED_CALLER_COOLDOWN_MS);
      logInfo('[unsplash] activity photos are temporarily paused after reaching the provider limit');
      return undefined;
    }
    throw error;
  }
  const words = foldText(name).split(' ').filter((word) => word.length >= MIN_NAME_WORD_LENGTH);
  const fits = (result: UnsplashSearchResult): boolean => {
    const text = ` ${foldText([result.description, result.alt_description, result.location?.name, result.location?.city, ...(result.tags ?? []).map((tag) => tag?.title)].filter(Boolean).join(' '))} `;
    return words.some((word) => text.includes(` ${word} `));
  };
  const match = (data?.results ?? []).find((result) => regularUrl(result) && fits(result));
  if (!match) return null;
  const author = String(match.user?.name ?? '').trim();
  return { url: regularUrl(match) as string, credit: author ? `${author}, Unsplash` : 'Unsplash', pageUrl: String(match.links?.html ?? '') };
};

export const fetchUnsplashImageForGooglePlaceFallback = async (
  accessKey: string,
  locationName: string
): Promise<string | null> =>
  fetchUnsplashImage(UNSPLASH_CALLER_IMAGE_SERVICE_GOOGLE_PLACE_FALLBACK, accessKey, locationName);

export const requestUnsplashHealthCheck = async (params: {
  accessKey: string;
  timeoutMs: number;
  validateStatus: (status: number) => boolean;
}) => {
  return getUnsplashRandomPhoto({
    caller: UNSPLASH_CALLER_HEALTH_CHECK,
    accessKey: params.accessKey,
    timeoutMs: params.timeoutMs,
    validateStatus: params.validateStatus,
  });
};
