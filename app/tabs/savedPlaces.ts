// Save to my trip (docs/social-feed-and-stories-plan.md, step 6): copies a place from a trip blog to one of
// my trips or to my Saved places. Server: savedPlaceRoutes.ts, which decides what is copied.

export type SavedPlace = { id: string; placeId: string | null; name: string; address: string; activityType: string; savedAt: string };
export type TripChoice = { id: string; name: string };
/** A place in a blog note, or one already in my list. */
export type PlaceSource = { itemId: string } | { savedPlaceId: string } | { recapItemId: string };

type Headers = Record<string, string>;
const base = (backendUrl: string) => `${backendUrl}/api/account/saved-places`;

const errorFrom = async (response: Response, fallback: string): Promise<Error> =>
  new Error(((await response.json().catch(() => ({}))) as { error?: string }).error || fallback);
const post = async (url: string, headers: Headers, body: unknown): Promise<{ message: string }> => {
  const response = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw await errorFrom(response, 'Unable to save this place');
  return response.json();
};

/** `null` when the feature is switched off, so the caller can hide the section. */
export const fetchSavedPlaces = async (backendUrl: string, headers: Headers, cursor?: string | null): Promise<{ places: SavedPlace[]; nextCursor: string | null } | null> => {
  const response = await fetch(`${base(backendUrl)}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { headers, cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await errorFrom(response, 'Unable to load your saved places');
  return response.json();
};

export const savePlaceForLater = (backendUrl: string, headers: Headers, itemId: string) => post(base(backendUrl), headers, { itemId });

export const addPlaceToTrip = (backendUrl: string, headers: Headers, tripId: string, source: PlaceSource) => post(`${base(backendUrl)}/${'recapItemId' in source ? 'copy-recap' : 'to-trip'}`, headers, { tripId, ...source });

export const removeSavedPlace = async (backendUrl: string, headers: Headers, id: string): Promise<void> => {
  const response = await fetch(`${base(backendUrl)}/${encodeURIComponent(id)}`, { method: 'DELETE', headers });
  if (!response.ok) throw await errorFrom(response, 'Unable to remove this place');
};

/** My trips to add a place to: those not over yet, soonest first, then undated ones, then past trips. */
export const fetchTripChoices = async (backendUrl: string, headers: Headers, today = new Date().toISOString().slice(0, 10)): Promise<TripChoice[]> => {
  const response = await fetch(`${backendUrl}/api/trips`, { headers });
  if (!response.ok) throw await errorFrom(response, 'Unable to load your trips');
  const trips = (await response.json()) as Array<{ id: string; name: string; startDate?: string | null; endDate?: string | null }>;
  const start = (trip: { startDate?: string | null }) => String(trip.startDate ?? '').slice(0, 10);
  const rank = (trip: { startDate?: string | null; endDate?: string | null }) => (!start(trip) ? 1 : String(trip.endDate || trip.startDate).slice(0, 10) >= today ? 0 : 2);
  return [...trips]
    .sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? start(b).localeCompare(start(a)) : start(a).localeCompare(start(b))))
    .map(({ id, name }) => ({ id: String(id), name: String(name) }));
};
