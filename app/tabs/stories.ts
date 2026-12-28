// Photo Stories (docs/social-feed-and-stories-plan.md, step 7): loading, posting and the "already seen"
// list, which stays on this device. Server: storyRoutes.ts, which decides who sees each Story.
import { readAsync, writeAsync } from '../utils/persistentStorage';
import type { BlogReactionEmoji } from '../utils/useBlogEngagement';
import type { PickedPhoto } from '../utils/pickPhotos';
import type { BlogAudienceChoice } from './audienceLists';

export type StoryPhoto = { id: string; url: string | null; thumbnailUrl: string | null; altText: string | null };
export type StoryCard = {
  id: string;
  tripTitle: string;
  localDate: string;
  caption: string | null;
  createdAt: string;
  expiresAt: string;
  photos: StoryPhoto[];
  myReaction: BlogReactionEmoji | null;
  /** Set on trips I can open; null when I only follow the author's blog. */
  tripId: string | null;
  publicPath: string | null;
  own: (BlogAudienceChoice & { kept: boolean; hidden: boolean; reactions: Array<{ emoji: BlogReactionEmoji; name: string }> }) | null;
};
export type StoryPerson = { key: string; name: string; stories: StoryCard[] };
export type StoriesRowData = { mine: StoryCard[]; people: StoryPerson[] };
export type StoryTrip = { id: string; name: string; startDate: string; endDate: string };

export const MAX_STORY_PHOTOS = 10;
export const MAX_STORY_CAPTION = 200;

type Headers = Record<string, string>;
const errorFrom = async (response: Response, fallback: string): Promise<Error> =>
  new Error(((await response.json().catch(() => ({}))) as { error?: string }).error || fallback);
const send = async (url: string, method: string, headers: Headers, fallback: string, body?: unknown): Promise<Response> => {
  const response = await fetch(url, { method, headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw await errorFrom(response, fallback);
  return response;
};
const storyUrl = (backendUrl: string, id: string, action = '') => `${backendUrl}/api/stories/${encodeURIComponent(id)}${action}`;

/** `null` when Stories are switched off, so the row can be hidden. */
export const fetchStories = async (backendUrl: string, headers: Headers): Promise<StoriesRowData | null> => {
  const response = await fetch(`${backendUrl}/api/stories`, { headers, cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await errorFrom(response, 'Unable to load Stories');
  return response.json();
};

export const localToday = (now = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** My trips that have dates: under way first, then the most recently started, then upcoming. */
export const fetchStoryTrips = async (backendUrl: string, headers: Headers, today = localToday()): Promise<StoryTrip[]> => {
  const response = await fetch(`${backendUrl}/api/trips`, { headers });
  if (!response.ok) throw await errorFrom(response, 'Unable to load your trips');
  const trips = ((await response.json()) as Array<{ id: string; name: string; startDate?: string | null; endDate?: string | null }>)
    .filter((trip) => trip.startDate)
    .map((trip) => ({ id: String(trip.id), name: String(trip.name), startDate: String(trip.startDate).slice(0, 10), endDate: String(trip.endDate || trip.startDate).slice(0, 10) }));
  const rank = (trip: StoryTrip) => (trip.startDate > today ? 2 : trip.endDate >= today ? 0 : 1);
  return trips.sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? a.startDate.localeCompare(b.startDate) : b.startDate.localeCompare(a.startDate)));
};

export const daysOf = (trip: StoryTrip): string[] => {
  const days: string[] = [];
  for (let at = Date.parse(`${trip.startDate}T00:00:00Z`); at <= Date.parse(`${trip.endDate}T00:00:00Z`) && days.length < 366; at += 86_400_000) days.push(new Date(at).toISOString().slice(0, 10));
  return days;
};
/** Today when the trip is under way, otherwise its nearest day. */
export const defaultDay = (trip: StoryTrip, today = localToday()): string => (today < trip.startDate ? trip.startDate : today > trip.endDate ? trip.endDate : today);

export type NewStory = { tripId: string; localDate: string; caption: string; audience: BlogAudienceChoice; photos: Array<PickedPhoto & { altText: string }> };

/** Uploads the photos, then shows the Story. Nobody sees anything if a step before the last one fails. */
export const postStory = async (backendUrl: string, headers: Headers, story: NewStory, onProgress?: (done: number, total: number) => void): Promise<void> => {
  const { photos, audience, ...rest } = story;
  const { id, uploads } = await (await send(`${backendUrl}/api/stories`, 'POST', headers, 'Unable to post your Story', {
    ...rest, ...audience, photos: photos.map((photo) => ({ mimeType: photo.mimeType, byteSize: photo.size, altText: photo.altText,
      capturedAt: photo.capturedAt, capturedLat: photo.capturedLat, capturedLng: photo.capturedLng, photoDetails: photo.photoDetails })),
  })).json() as { id: string; uploads: Array<{ uploadUrl: string | null }> };
  for (let i = 0; i < photos.length; i += 1) {
    onProgress?.(i, photos.length);
    const { uploadUrl } = uploads[i];
    // No address: a development server without photo storage.
    if (!uploadUrl) continue;
    const sent = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': photos[i].mimeType }, body: photos[i].blob as any }).catch(() => null);
    if (!sent?.ok) throw new Error('A photo could not be uploaded. Check your connection and try again.');
  }
  onProgress?.(photos.length, photos.length);
  await send(storyUrl(backendUrl, id, '/publish'), 'POST', headers, 'Unable to post your Story');
};

export const keepStory = async (backendUrl: string, headers: Headers, id: string): Promise<void> => { await send(storyUrl(backendUrl, id, '/keep'), 'POST', headers, 'Unable to add this to the day'); };
export const deleteStory = async (backendUrl: string, headers: Headers, id: string): Promise<void> => { await send(storyUrl(backendUrl, id), 'DELETE', headers, 'Unable to delete this Story'); };
export const blockStoryAuthor = async (backendUrl: string, headers: Headers, id: string): Promise<void> => { await send(storyUrl(backendUrl, id, '/block'), 'POST', headers, 'Unable to block this person'); };
export const reactToStory = async (backendUrl: string, headers: Headers, id: string, emoji: BlogReactionEmoji | null): Promise<void> => {
  await send(storyUrl(backendUrl, id, '/reaction'), 'PUT', headers, 'Unable to save your reaction', { emoji });
};

// ---- Seen on this device ---------------------------------------------------------------------

const SEEN_KEY = 'wanderbunnies:stories-seen';
/** Story id → when it expires. Expired ones are dropped, so the list stays short. */
export const readSeenStories = async (now = new Date()): Promise<Record<string, string>> => {
  try {
    const stored = JSON.parse((await readAsync(SEEN_KEY)) || '{}') as Record<string, string>;
    return Object.fromEntries(Object.entries(stored).filter(([, expiresAt]) => expiresAt > now.toISOString()));
  } catch { return {}; }
};
export const writeSeenStories = (seen: Record<string, string>): Promise<void> => writeAsync(SEEN_KEY, JSON.stringify(seen));
