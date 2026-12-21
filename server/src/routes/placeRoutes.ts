import { Router } from 'express';
import { authenticate } from '../auth';
import { getLocationsByIds, searchLocations } from '../db';
import { logError, logInfo } from '../logger';
import { autocompletePlaces } from '../services/placeService';
import { getLocationOptionsByIds, searchCityOptions, searchCountryStateOptions } from '../services/locationServices';
import {
  getDestinationLocationOptionsByIds,
  searchAttractionOptionsForSelectedLocations,
  searchDestinationLocationOptions,
  splitSelectedLocationIds,
  splitSelectedLocationNames,
} from '../services/destinationAttractionAutocompleteService';

interface LocationResult {
  id: string;
  place_id: string;
  name: string;
  address?: string;
  lat?: number;
  lng?: number;
  types?: string[];
  image_url?: string | null;
}

const isTransientNetworkError = (err: unknown): boolean => {
  const code = String((err as any)?.code ?? '').toUpperCase();
  return code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'ECONNABORTED' || code === 'EAI_AGAIN';
};

const fallbackLocationNameFromId = (id: string): string => {
  const [kind, raw] = String(id).split(':', 2);
  const normalizedKind =
    kind === 'country'
      ? 'Country'
      : kind === 'state'
        ? 'State'
        : kind === 'city'
          ? 'City'
          : kind === 'destination'
            ? 'Destination'
            : kind === 'attraction'
              ? 'Attraction'
              : 'Location';
  return raw ? `${normalizedKind} ${raw}` : normalizedKind;
};

const normalizeMergedLocationKey = (item: {
  id?: string;
  sourceType?: string;
  name?: string;
  countryName?: string;
  stateName?: string;
}): string => {
  const sourceType = String(item.sourceType ?? '').trim().toLowerCase();
  const name = String(item.name ?? '').trim().toLowerCase();
  const countryName = String(
    item.countryName ?? (sourceType === 'country' ? item.name ?? '' : '')
  )
    .trim()
    .toLowerCase();
  const stateName = String(item.stateName ?? '').trim().toLowerCase();
  if (!name) return String(item.id ?? '').trim().toLowerCase();
  return [name, stateName, countryName].join('|');
};

const mergedLocationPriority = (item: { sourceType?: string }): number => {
  const sourceType = String(item.sourceType ?? '').trim().toLowerCase();
  if (sourceType === 'country') return 0;
  if (sourceType === 'state') return 1;
  if (sourceType === 'city') return 2;
  if (sourceType === 'destination') return 3;
  return 4;
};

const router = Router();
router.use(authenticate);

router.get('/autocomplete', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.json([]);
    return;
  }
  const results = await autocompletePlaces(q);
  res.json(results);
});

router.get('/search', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.json([]);
    return;
  }
  const rawTypes = String(req.query.types ?? '').trim();
  const types = rawTypes
    ? rawTypes
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is 'country_region' | 'city' => item === 'country_region' || item === 'city')
    : undefined;
  const limit = Number(req.query.limit);
  const results = await searchLocations(userId, q, types, Number.isFinite(limit) ? limit : 15);
  res.json(results);
});

router.get('/location-options', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.json([]);
    return;
  }
  const kind = String(req.query.kind ?? 'country_state').trim();
  const limit = Number(req.query.limit);
  try {
    if (kind === 'city') {
      const countryIds = String(req.query.countryIds ?? '').split(',').map((item) => item.trim()).filter(Boolean);
      const stateIds = String(req.query.stateIds ?? '').split(',').map((item) => item.trim()).filter(Boolean);
      const results = await searchCityOptions(q, {
        countryIds,
        stateIds,
        limit: Number.isFinite(limit) ? limit : 10,
      });
      res.json(results);
      return;
    }
    if (kind === 'destination') {
      const destinationResults = await searchDestinationLocationOptions(q, Number.isFinite(limit) ? limit : 10);
      res.json(destinationResults);
      return;
    }
    if (kind === 'country_destination') {
      const max = Number.isFinite(limit) ? Number(limit) : 10;
      const [destinationResults, countryStateResults] = await Promise.all([
        searchDestinationLocationOptions(q, Math.max(max, 10)).catch((err) => {
          logError('[places] destination location search failed', err);
          return [] as Awaited<ReturnType<typeof searchDestinationLocationOptions>>;
        }),
        searchCountryStateOptions(q, Math.max(max * 2, 12)).catch((err) => {
          logError('[places] country/state location search failed', err);
          return [] as Awaited<ReturnType<typeof searchCountryStateOptions>>;
        }),
      ]);
      const merged = [...countryStateResults, ...destinationResults];
      const dedupedByKey = new Map<string, (typeof merged)[number]>();
      merged.forEach((item) => {
        const key = normalizeMergedLocationKey(item as any);
        const existing = dedupedByKey.get(key);
        if (!existing || mergedLocationPriority(item as any) < mergedLocationPriority(existing as any)) {
          dedupedByKey.set(key, item);
        }
      });
      const deduped = Array.from(dedupedByKey.values());
      res.json(deduped.slice(0, Math.min(Math.max(max, 1), 50)));
      return;
    }
    if (kind === 'attraction') {
      const selectedLocationIds = splitSelectedLocationIds(req.query.selectedIds);
      const selectedLocationNames = splitSelectedLocationNames(req.query.selectedNames);
      const results = await searchAttractionOptionsForSelectedLocations({
        query: q,
        selectedLocationIds,
        selectedLocationNames,
        limit: Number.isFinite(limit) ? limit : 12,
      });
      res.json(results);
      return;
    }
    const results = await searchCountryStateOptions(q, Number.isFinite(limit) ? limit : 10);
    res.json(results);
  } catch (err) {
    logError('[places] Failed to load location options', err);
    res.json([]);
  }
});

const MAX_PLACE_BATCH_IDS = 200;

router.post('/batch', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const rawIds: string[] = Array.isArray(req.body?.ids)
    ? req.body.ids.map((id: unknown) => String(id ?? '').trim()).filter(Boolean)
    : [];
  const ids = Array.from(new Set(rawIds));
  if (!ids.length) {
    res.json([]);
    return;
  }
  if (ids.length > MAX_PLACE_BATCH_IDS) {
    res.status(400).json({ error: `Too many place ids (max ${MAX_PLACE_BATCH_IDS})` });
    return;
  }

  const results = (await getLocationsByIds(userId, ids)) as unknown as LocationResult[];
  const foundIds = new Set(results.map((r) => r.place_id || r.id));
  const missingIds = ids.filter((id) => !foundIds.has(id));

  if (missingIds.length > 0) {
    const localIds = missingIds.filter(
      (id) =>
        id.startsWith('country:') ||
        id.startsWith('state:') ||
        id.startsWith('city:') ||
        id.startsWith('destination:')
    );
    if (localIds.length) {
      try {
        const locationOptionIds = localIds.filter(
          (id) => id.startsWith('country:') || id.startsWith('state:') || id.startsWith('city:')
        );
        const destinationOptionIds = localIds.filter((id) => id.startsWith('destination:'));
        const [localOptions, destinationOptions] = await Promise.all([
          locationOptionIds.length ? getLocationOptionsByIds(locationOptionIds) : Promise.resolve([]),
          destinationOptionIds.length ? getDestinationLocationOptionsByIds(destinationOptionIds) : Promise.resolve([]),
        ]);
        const mergedOptions = [...localOptions, ...destinationOptions];
        const resolvedLocalIds = new Set(mergedOptions.map((option) => option.id));
        for (const option of mergedOptions) {
          results.push({
            id: option.id,
            place_id: option.id,
            name: option.name,
          });
        }
        for (const id of localIds) {
          if (!resolvedLocalIds.has(id)) {
            results.push({
              id,
              place_id: id,
              name: fallbackLocationNameFromId(id),
            });
          }
        }
      } catch (err) {
        if (isTransientNetworkError(err)) {
          logInfo('Failed to resolve local location ids (transient network issue)');
        } else {
          logError('Failed to resolve local location ids', err);
        }
        // Fallback to id-based labels so batch response remains usable.
        for (const id of localIds) {
          results.push({
            id,
            place_id: id,
            name: fallbackLocationNameFromId(id),
          });
        }
      }
    }
  }

  res.json(results);
});

router.get('/:placeId', async (req, res) => {
  const placeId = String(req.params.placeId || '').trim();
  if (!placeId) {
    res.status(400).json({ error: 'placeId is required' });
    return;
  }

  res.status(404).json({ error: 'Place details endpoint is temporarily unavailable' });
});

export default router;
