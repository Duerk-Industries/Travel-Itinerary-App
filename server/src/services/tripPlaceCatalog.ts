import { getLocationsByIds, searchLocations } from '../db';
import { logError } from '../logger';
import { getDestinationLocationOptionsByIds, searchDestinationLocationOptions } from './destinationAttractionAutocompleteService';
import { getLocationOptionsByIds, searchCountryStateOptions } from './locationServices';

// The places a trip's `locationIds` can point at. The app's picker stores ids from the bundled
// catalogs (`country:…`, `state:…`, `destination:…`), which are not rows of the `locations` store;
// older trips hold ids that are. Anything that turns an id into a name, or a name into an id, has
// to look in both.

export interface TripPlace {
  id: string;
  name: string;
  /** "Lisbon, Portugal": what to show a person, so two places with one name can be told apart. */
  label: string;
}

type Option = { id: string; name: string; countryName?: string; stateName?: string };

const CATALOG_ID = /^(country|state|city|destination):/;
const key = (value: string): string => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const toPlace = (option: Option): TripPlace => {
  const country = option.countryName && key(option.countryName) !== key(option.name) ? option.countryName : null;
  return { id: option.id, name: option.name, label: country ? `${option.name}, ${country}` : option.name };
};
const orEmpty = <T>(work: Promise<T[]>): Promise<T[]> => work.catch((error) => {
  logError('[trip-places] catalog lookup failed', error);
  return [];
});

/** The places behind these ids, in order. Ids nothing knows are left out. */
export const tripPlacesByIds = async (userId: string, ids: string[]): Promise<TripPlace[]> => {
  const wanted = [...new Set(ids.map((id) => String(id).trim()).filter(Boolean))];
  if (!wanted.length) return [];
  const catalog = wanted.filter((id) => CATALOG_ID.test(id));
  const [stored, options, destinations] = await Promise.all([
    orEmpty(getLocationsByIds(userId, wanted)),
    catalog.some((id) => !id.startsWith('destination:')) ? orEmpty(getLocationOptionsByIds(catalog)) : [],
    catalog.some((id) => id.startsWith('destination:')) ? orEmpty(getDestinationLocationOptionsByIds(catalog)) : [],
  ]);
  const byId = new Map<string, TripPlace>();
  for (const option of [...destinations, ...options, ...stored] as Option[]) byId.set(option.id, toPlace(option));
  return wanted.map((id) => byId.get(id)).filter((place): place is TripPlace => Boolean(place));
};

/**
 * The place a written name means, or null. "Lisbon, Portugal" narrows by what follows the comma.
 * Only a name that is, or starts with, the one asked for counts: a wrong place is worse than none.
 */
export const findTripPlace = async (userId: string, written: string): Promise<TripPlace | null> => {
  const [head, ...rest] = written.split(',').map((part) => part.trim()).filter(Boolean);
  if (!head) return null;
  const within = rest.map(key).filter(Boolean);
  const [destinations, regions, stored] = await Promise.all([
    orEmpty(searchDestinationLocationOptions(head, 50)),
    orEmpty(searchCountryStateOptions(head, 50)),
    orEmpty(searchLocations(userId, head, ['city', 'country_region'], 50)),
  ]);
  const candidates = ([...destinations, ...regions, ...stored] as Array<Option & { address?: string | null }>).filter((option) => {
    if (!within.length) return true;
    const around = key([option.countryName, option.stateName, option.address].filter(Boolean).join(' '));
    return within.every((part) => around.includes(part));
  });
  const wanted = key(head);
  const match = candidates.find((option) => key(option.name) === wanted) ?? candidates.find((option) => key(option.name).startsWith(`${wanted} `));
  return match ? toPlace(match) : null;
};

/** What a trip's destinations are called: its chosen places, or the older free-text field. */
export const tripDestinationNames = async (userId: string, trip: { locationIds?: string[] | null; destination?: string | null }): Promise<string[]> => {
  const places = await tripPlacesByIds(userId, trip.locationIds ?? []);
  return places.length ? places.map((place) => place.label) : String(trip.destination ?? '').split(/[;\n]/).map((name) => name.trim()).filter(Boolean);
};

/** Turns written names into places. `known` (the trip's current ones) are matched first, so keeping one never changes it. */
export const resolveTripPlaces = async (userId: string, names: string[], known: TripPlace[] = []): Promise<{ places: TripPlace[]; unresolved: string[] }> => {
  const places: TripPlace[] = [];
  const unresolved: string[] = [];
  for (const name of names.slice(0, 10)) {
    const place = known.find((candidate) => key(candidate.label) === key(name) || key(candidate.name) === key(name)) ?? await findTripPlace(userId, name);
    if (!place) unresolved.push(name);
    else if (!places.some((existing) => existing.id === place.id)) places.push(place);
  }
  return { places, unresolved };
};
