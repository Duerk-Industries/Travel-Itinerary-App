import { screenFetch as fetch } from '../cache/screenFetch';
import { useScreenQuery, ScreenRequestError } from '../cache/useScreenQuery';
import type { QueryKey } from '@tanstack/react-query';
import type { PackingListItem, PackingListTraveler, PackingListV2Trip, PackingPresetPreference } from '../../server/src/types';
import IconText from './IconText';
import { packingListPrintCss, themeStyle, getAppTheme, type AppTheme } from '../theme/theme';

import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native';
import HorizontalTableScroll from './HorizontalTableScroll';
import PackingListMatrix from './PackingListMatrix';
import SelectField, { type SelectFieldOption } from './SelectField';

import { normalizePackingLabel } from '../utils/packingListNormalize';

export type PackingItem = PackingListItem & { packedBy?: string[]; isCategory?: boolean };
type PackingResponse = Partial<PackingListV2Trip> & { preferences?: Pick<PackingPresetPreference, 'presetKeys'> };
const isPackingResponse = (value: unknown): value is PackingResponse => {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  const item = (entry: unknown) => Boolean(entry && typeof entry === 'object' &&
    typeof (entry as PackingListItem).id === 'string' && typeof (entry as PackingListItem).label === 'string');
  const groupsValid = Array.isArray(data.groups) && data.groups.every(group => group && typeof group.label === 'string' && Array.isArray(group.items) && group.items.every(item));
  const itemsValid = Array.isArray(data.items) && data.items.every(item);
  return (data.groups === undefined ? itemsValid : groupsValid) &&
    (data.travelers === undefined || (Array.isArray(data.travelers) && data.travelers.every(traveler => traveler && typeof traveler.id === 'string' && typeof traveler.name === 'string')));
};
type Traveler = PackingListTraveler;

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  tripId?: string | null;
  variant: 'trip' | 'user' | 'admin';
  title?: string;
  allowPrint?: boolean;
  printTitle?: string;
  /** Reuse the app's persisted appearance choice when embedded in a screen. */
  theme?: AppTheme;
};

type PresetOption = {
  key: string;
  label: string;
  items?: PackingItem[];
};

type PackingSource = {
  key: string;
  label: string;
  kind: 'preset' | 'personal';
  active: boolean;
  ownerMemberId?: string | null;
  presetKey?: string | null;
};

const endpointFor = (variant: Props['variant'], backendUrl: string, tripId?: string | null) => {
  if (variant === 'trip') return `${backendUrl}/api/trips/${tripId}/packing-list`;
  if (variant === 'admin') return `${backendUrl}/api/admin/packing-list-defaults`;
  return `${backendUrl}/api/account/packing-list`;
};

const createDraftItem = (position: number): PackingItem => ({
  id: `draft-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  category: 'Other',
  label: '',
  position,
  packedBy: [],
});

const isNewPackingItem = (item: PackingItem): boolean => item.id.startsWith('draft-') || item.id.startsWith('preset-');

// One shared collator: localeCompare with options builds a new one on every call, and a sort makes thousands.
const packingCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
const comparePackingItems = (a: PackingItem, b: PackingItem): number =>
  packingCollator.compare(a.category.trim(), b.category.trim())
  || packingCollator.compare(a.label.trim(), b.label.trim());

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const buildPrintablePackingListHtml = (
  title: string,
  items: PackingItem[],
  travelers: Traveler[]
) => {
  const groups: Array<{ category: string; items: PackingItem[] }> = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last?.category === item.category) last.items.push(item);
    else groups.push({ category: item.category, items: [item] });
  }
  const travelerHeaders = travelers.map((traveler) => `<th>${escapeHtml(traveler.name)}</th>`).join('');
  const rows = groups
    .map((group) => {
      const categoryRow = `<tr class="category"><td colspan="${Math.max(1, travelers.length + 1)}">${escapeHtml(group.category)}</td></tr>`;
      const itemRows = group.items
        .map((item) => {
          const checks = travelers
            .map((traveler) => `<td class="check">${item.packedBy?.includes(traveler.id) ? '&#10003;' : ''}</td>`)
            .join('');
          return `<tr><td>${escapeHtml(item.label)}</td>${checks}</tr>`;
        })
        .join('');
      return `${categoryRow}${itemRows}`;
    })
    .join('');
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>${packingListPrintCss}</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <table>
    <thead><tr><th>Item</th>${travelerHeaders}</tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`;
};

const PackingListTable: React.FC<Props> = ({ backendUrl, headers, tripId, variant, title, allowPrint = false, printTitle, theme: providedTheme }) => {
  const _styleTheme = useStyleTheme();
  const colorScheme = useColorScheme();
  const theme = providedTheme ?? getAppTheme('auto', colorScheme);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [items, setItems] = useState<PackingItem[]>([]);
  const [travelers, setTravelers] = useState<Traveler[]>([]);
  const [draftItems, setDraftItems] = useState<PackingItem[]>([]);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [v2, setV2] = useState(false);
  const [presets, setPresets] = useState<PresetOption[]>([]);
  const [selectedPresetKeys, setSelectedPresetKeys] = useState<string[]>(['general']);
  const [tripPresetKeys, setTripPresetKeys] = useState<string[]>([]);
  const [sources, setSources] = useState<PackingSource[]>([]);
  const [currentTravelerId, setCurrentTravelerId] = useState<string | null>(null);
  const pendingChecks = useRef(new Set<string>());
  const userPresetRequestQueue = useRef<Promise<void>>(Promise.resolve());

  const url = endpointFor(variant, backendUrl, tripId);
  const canLoad = variant !== 'trip' || Boolean(tripId);
  const isTrip = variant === 'trip';

  const orderedTravelers = useMemo(() => {
    const list = isTrip ? [...travelers].sort((a, b) => {
      if (a.id === currentTravelerId) return -1;
      if (b.id === currentTravelerId) return 1;
      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    }) : travelers;

    // Detect duplicate first names for disambiguation
    const firstNameCounts = new Map<string, number>();
    list.forEach(t => {
      const first = t.name.split(' ')[0].trim().toLowerCase();
      if (first) firstNameCounts.set(first, (firstNameCounts.get(first) || 0) + 1);
    });

    return list.map(t => {
      const parts = t.name.trim().split(/\s+/);
      const first = parts[0] || '';
      const hasMultiple = first ? (firstNameCounts.get(first.toLowerCase()) || 0) > 1 : false;

      let displayName = t.name;
      if (first && !hasMultiple) {
        displayName = first;
      } else if (!t.name.trim() && t.email) {
        displayName = t.email.split('@')[0];
      }
      // A traveler with neither a name nor an email (e.g. a guest added with
      // no contact info yet) would otherwise fall through with an empty
      // string here, rendering a blank column header — the checkbox column
      // still exists, just unlabeled. Every column needs a visible label.
      if (!displayName.trim()) {
        displayName = 'Traveler';
      }

      return { ...t, displayName };
    });
  }, [currentTravelerId, isTrip, travelers]);

  const applyResponse = (data: any) => {
    const hasGroups = Array.isArray(data.groups);
    setV2(hasGroups || data.preferences !== undefined || Array.isArray(data.tripPresetKeys));
    if (Array.isArray(data.presets)) setPresets(data.presets);
    if (data.preferences && Array.isArray(data.preferences.presetKeys)) setSelectedPresetKeys(data.preferences.presetKeys);
    if (Array.isArray(data.tripPresetKeys)) setTripPresetKeys(data.tripPresetKeys);
    if (Array.isArray(data.sources)) {
      setSources(data.sources);
    } else if (isTrip && hasGroups) {
      const fallbackPresetSources = data.groups
        .filter((group: any) => group.kind === 'preset')
        .map((group: any) => ({ key: `preset:${group.key}`, label: group.label, kind: 'preset' as const, presetKey: group.key, active: true }));
      const catalogSources = (Array.isArray(data.presets) ? data.presets : [])
        .filter((preset: PresetOption) => !fallbackPresetSources.some((source: PackingSource) => source.presetKey === preset.key))
        .map((preset: PresetOption) => ({ key: `preset:${preset.key}`, label: preset.label, kind: 'preset' as const, presetKey: preset.key, active: Array.isArray(data.tripPresetKeys) && data.tripPresetKeys.includes(preset.key) }));
      setSources([
        ...fallbackPresetSources,
        ...catalogSources,
        ...data.groups.filter((group: any) => group.kind === 'personal').map((group: any) => ({ key: group.key, label: group.label, kind: 'personal' as const, ownerMemberId: group.ownerMemberId, active: true })),
      ]);
    }
    if (typeof data.currentTravelerId === 'string') setCurrentTravelerId(data.currentTravelerId);
    const nextItems = hasGroups
      ? data.groups.flatMap((group: any) =>
          // Group headings are rendered by groupedItems below. Keeping them
          // out of the item collection prevents a heading from becoming a
          // duplicate, checkable packing item.
          (group.items ?? [])
            // A group's own self-titled "heading" item (the preset's own name inside a preset,
            // e.g. "General" in the General preset, or a traveler's own name inside their
            // personal contribution) is a template/label artifact, not something to pack.
            // The server already strips these (packingListDisplayImpl.ts); this is defense in
            // depth so older cached responses can't resurrect a traveler's name as a bare,
            // checkable row instead of only their matrix column header.
            .filter((item: PackingItem) => normalizePackingLabel(item.label) !== normalizePackingLabel(group.label))
            .map((item: PackingItem) => ({ ...item, category: item.category || group.label }))
        )
      : (data.items ?? []).map((item: PackingItem, index: number) => (themeStyle('components_PackingListTable_1', { item: item, index: index }, (theme ?? _styleTheme))));
    setItems(nextItems);
    setDraftItems(hasGroups
      ? ((data.manualItems ?? data.groups.find((group: any) => group.kind === 'trip_manual')?.items ?? []) as PackingItem[])
      : nextItems.filter((item: PackingItem) => !item.isCategory));
    setTravelers(data.travelers ?? []);
    setHasLoaded(true);
  };

  const cached = useScreenQuery<PackingResponse>({
    queryKey: ['packing', variant, tripId ?? 'account'],
    enabled: canLoad,
    paused: editMode || saving,
    policy: variant === 'admin' ? 'sensitive' : 'trip',
    validate: isPackingResponse,
    fetcher: async signal => {
      const res = await fetch(url, { headers, signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ScreenRequestError(data?.error ?? 'Unable to load packing list', res.status);
      return data;
    },
  });
  const mutationError = (message: string, status: number) => {
    if ([401, 403].includes(status)) {
      cached.forget();
      setItems([]); setDraftItems([]); setTravelers([]); setSources([]); setPresets([]); setHasLoaded(false);
    }
    return new ScreenRequestError(message, status);
  };
  const runPackingWrite = <T,>(operation: () => Promise<T>) => cached.runWrite(operation,
    variant === 'trip' ? [] : variant === 'user' ? [['packing', 'trip'] as QueryKey]
      : [['packing', 'trip'] as QueryKey, ['packing', 'user'] as QueryKey]);
  const loading = cached.isFetching;
  const load = cached.refresh;
  useEffect(() => {
    if (cached.data && !editMode && !saving && !cached.isWriting) applyResponse(cached.data);
    if (cached.error) setError(cached.error.message);

    if (cached.error instanceof ScreenRequestError && [401, 403, 404].includes(cached.error.status)) {
      setItems([]); setDraftItems([]); setTravelers([]); setSources([]); setPresets([]);
    }
  }, [cached.data, cached.error, cached.isWriting, editMode, saving]);
  useEffect(() => {
    if (cached.data && !cached.error) setError(null);
  }, [cached.data, cached.error]);
  const commitResponse = (data: PackingResponse) => {
    if (!isPackingResponse(data)) throw new Error('The server returned an invalid packing list.');
    cached.publish(data);
    applyResponse(data);
    setError(null);
  };

  const groupedItems = useMemo(() => {
    const source = [...(editMode ? draftItems : items)].sort(comparePackingItems);
    const groups: Array<{ category: string; items: PackingItem[] }> = [];
    const byCategory = new Map<string, { category: string; items: PackingItem[] }>();
    for (const item of source) {
      const category = item.category?.trim() || 'Other';
      const key = category.toLocaleLowerCase();
      const group = byCategory.get(key) ?? { category, items: [] };
      group.items.push({ ...item, category: group.category });
      byCategory.set(key, group);
    }
    groups.push(...byCategory.values());
    return groups;
  }, [draftItems, editMode, items]);

  const categoryOptions = useMemo<SelectFieldOption[]>(() => {
    const categories = new Map<string, string>();
    [...items, ...draftItems].forEach((item) => {
      const category = item.category.trim();
      if (category && !categories.has(category.toLocaleLowerCase())) categories.set(category.toLocaleLowerCase(), category);
    });
    if (!categories.has('other')) categories.set('other', 'Other');
    return Array.from(categories.values()).map((category) => ({ label: category, value: category }));
  }, [draftItems, items]);

  const categoryPickerStyles = {
    input: themeStyle('components_PackingListTable_2', { theme: theme }, (theme ?? _styleTheme)),
    dropdown: {},
    selectButton: themeStyle('components_PackingListTable_3', {  }, (theme ?? _styleTheme)),
    selectButtonRow: themeStyle('components_PackingListTable_4', {  }, (theme ?? _styleTheme)),
    cellText: themeStyle('components_PackingListTable_5', { theme: theme }, (theme ?? _styleTheme)),
    placeholderText: themeStyle('components_PackingListTable_6', { theme: theme }, (theme ?? _styleTheme)),
    selectCaret: themeStyle('components_PackingListTable_7', { theme: theme }, (theme ?? _styleTheme)),
    dropdownList: themeStyle('components_PackingListTable_8', { theme: theme }, (theme ?? _styleTheme)),
    dropdownOption: themeStyle('components_PackingListTable_9', {  }, (theme ?? _styleTheme)),
  };

  const updateDraft = (id: string, patch: Partial<PackingItem>) => {
    setDraftItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const addDraftItem = () => {
    const item = createDraftItem(0);
    setPendingFocusId(item.id);
    setDraftItems((prev) => [item, ...prev].map((entry, pos) => (themeStyle('components_PackingListTable_10', { entry: entry, pos: pos }, (theme ?? _styleTheme)))));
  };

  const persistItems = (nextDraftItems: PackingItem[], closeEditor: boolean) => runPackingWrite(async () => {
    setSaving(true);
    setError(null);
    try {
      const payload = [...nextDraftItems].sort(comparePackingItems)
        .map((item, index) => ({ ...item, position: index, category: item.category.trim(), label: item.label.trim() }))
        .filter((item) => item.category && item.label);
      const res = await fetch(url, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: payload, preferences: { presetKeys: selectedPresetKeys }, reason: 'Updated packing list defaults' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw mutationError(data?.error ?? 'Unable to save packing list', res.status);
      commitResponse(data);
      if (closeEditor) setEditMode(false);
    } catch (err: any) {
      setError(err.message ?? 'Unable to save packing list');
    } finally {
      setSaving(false);
    }
  });

  const save = async () => {
    await persistItems(draftItems, true);
  };

  const removeDraftItem = (item: PackingItem) => {
    const nextDraftItems = draftItems
      .filter((entry) => entry.id !== item.id)
      .map((entry, pos) => (themeStyle('components_PackingListTable_11', { entry: entry, pos: pos }, (theme ?? _styleTheme))));
    setDraftItems(nextDraftItems);
    if (variant !== 'user') return;
    if (item.id.startsWith('draft-') || item.id.startsWith('preset-')) {
      void persistItems(nextDraftItems, false);
      return;
    }
    setSaving(true);
    setError(null);
    void runPackingWrite(() => fetch(`${backendUrl}/api/account/packing-list/${encodeURIComponent(item.id)}`, { method: 'DELETE', headers })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw mutationError(data?.error ?? 'Unable to remove packing item', res.status);
        commitResponse(data);
      })
      .catch((err: any) => {
        setError(err.message ?? 'Unable to remove packing item');
        void load();
      })
      .finally(() => setSaving(false)));
  };

  const enqueueUserPresetSave = (presetKey: string): Promise<void> => {
    userPresetRequestQueue.current = userPresetRequestQueue.current
      .catch(() => undefined)
      .then(async () => {
        const res = await fetch(`${backendUrl}/api/account/packing-list-presets/${encodeURIComponent(presetKey)}`, {
          method: 'POST',
          headers,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw mutationError(data?.error ?? 'Unable to add preset', res.status);
        // The server assigns fresh ids to every item on every write (see
        // replaceUserPackingPreferencesV2), not just the newly-added preset's
        // items. Without applying the response here, every existing item's id
        // held in local state goes stale the moment a preset materializes in
        // the background — so a later delete-by-id call silently 404s and
        // gets "undone" by its own reload. Sync local state with what the
        // server actually stored so ids stay valid for later edits/deletes.
        commitResponse(data);
      })
      .catch((err: any) => {
        setError(err.message ?? 'Unable to add preset');
        void load();
      });
    return userPresetRequestQueue.current;
  };

  const addPreset = (presetKey: string) => runPackingWrite(async () => {
    if (!isTrip) {
      if (presetKey === 'general') return;
      const preset = presets.find((candidate) => candidate.key === presetKey);
      if (!preset) return;

      // Materialize the preset into the editable list before doing any I/O.
      // This keeps the button responsive even when the server is reconciling
      // several trips for the account in the background.
      const source = editMode ? draftItems : items;
      const seen = new Set(source.map((item) => normalizePackingLabel(`${item.category} ${item.label}`)));
      const additions = (preset.items ?? [])
        .filter((item) => {
          const key = normalizePackingLabel(`${item.category} ${item.label}`);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((item, index) => ({
          ...item,
          id: `preset-${presetKey}-${item.id ?? index}`,
          position: source.length + index,
        }));
      const merged = [...source, ...additions].map((item, index) => (themeStyle('components_PackingListTable_12', { item: item, index: index }, (theme ?? _styleTheme))));
      setItems(merged);
      setDraftItems(merged);
      setSelectedPresetKeys(['general']);
      setEditMode(true);
      await enqueueUserPresetSave(presetKey);
      return;
    }
    try {
      const res = await fetch(`${url}/presets`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ presetKey }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw mutationError(data?.error ?? 'Unable to add preset', res.status);
      commitResponse(data);
    } catch (err: any) {
      setError(err.message ?? 'Unable to add preset');
    }
  });

  const removePreset = (presetKey: string) => runPackingWrite(async () => {
    try {
      const res = await fetch(`${url}/presets/${encodeURIComponent(presetKey)}`, { method: 'DELETE', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw mutationError(data?.error ?? 'Unable to remove preset', res.status);
      commitResponse(data);
    } catch (err: any) {
      setError(err.message ?? 'Unable to remove preset');
    }
  });

  const availableTripSources = useMemo<PackingSource[]>(() => {
    if (sources.length) return sources;
    const presetSources = presets.map((preset) => ({
      key: `preset:${preset.key}`,
      label: preset.label,
      kind: 'preset' as const,
      presetKey: preset.key,
      active: tripPresetKeys.includes(preset.key),
    }));
    return presetSources;
  }, [presets, sources, tripPresetKeys]);

  const toggleTripSource = (source: PackingSource) => runPackingWrite(async () => {
    try {
      const res = await fetch(`${url}/sources`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: source.kind, key: source.key, enabled: !source.active }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw mutationError(data?.error ?? 'Unable to update packing list source', res.status);
      commitResponse(data);
    } catch (err: any) {
      setError(err.message ?? 'Unable to update packing list source');
    }
  });

  const printList = () => {
    const printableTitle = printTitle ?? title ?? 'Packing list';
    const html = buildPrintablePackingListHtml(printableTitle, items, travelers);
    const webWindow = globalThis as typeof globalThis & {
      open?: (url?: string, target?: string) => { document?: { open: () => void; write: (html: string) => void; close: () => void }; focus?: () => void; print?: () => void } | null;
      print?: () => void;
    };
    const printWindow = webWindow.open?.('', '_blank');
    if (printWindow?.document) {
      printWindow.document.open();
      printWindow.document.write(html);
      printWindow.document.close();
      printWindow.focus?.();
      printWindow.print?.();
      return;
    }
    if (typeof webWindow.print === 'function') {
      webWindow.print();
      return;
    }
    setError('Printing is available from a web browser.');
  };

  const togglePacked = (item: PackingItem, traveler: Traveler) => {
    const cell = `${item.id}:${traveler.id}`;
    if (pendingChecks.current.has(cell)) return Promise.resolve();
    pendingChecks.current.add(cell);
    return runPackingWrite(async () => {
      if (!isTrip || editMode) return;
      const currentlyPacked = item.packedBy?.includes(traveler.id) ?? false;
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id
            ? {
                ...entry,
                packedBy: currentlyPacked
                  ? (entry.packedBy ?? []).filter((id) => id !== traveler.id)
                  : Array.from(new Set([...(entry.packedBy ?? []), traveler.id])),
              }
            : entry
        )
      );
      try {
        const res = await fetch(`${url}/checks`, {
          method: 'PATCH',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ itemId: item.id, travelerId: traveler.id, packed: !currentlyPacked }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw mutationError(data?.error ?? 'Unable to save packing checkmark', res.status);
        }
        if (cached.data) {
          const update = (entry: PackingItem) => entry.id !== item.id ? entry : {
            ...entry, packedBy: currentlyPacked ? (entry.packedBy ?? []).filter(id => id !== traveler.id)
              : Array.from(new Set([...(entry.packedBy ?? []), traveler.id])),
          };
          cached.publish(previous => ({ ...previous,
            ...(Array.isArray(previous?.items) ? { items: previous.items.map(update) } : {}),
            ...(Array.isArray(previous?.groups) ? { groups: previous.groups.map(group => ({ ...group, items: (group.items ?? []).map(update) })) } : {}),
          }));
        }
      } catch (err: any) {
        // Restore the exact cell optimistically changed above. Previously HTTP 4xx/5xx responses
        // were treated as success, leaving a temporary checkmark that disappeared on navigation.
        setItems((prev) => prev.map((entry) => {
          if (entry.id !== item.id) return entry;
          const packedBy = entry.packedBy ?? [];
          return {
            ...entry,
            packedBy: currentlyPacked
              ? Array.from(new Set([...packedBy, traveler.id]))
              : packedBy.filter((id) => id !== traveler.id),
          };
        }));
        setError(err?.message ?? 'Unable to save packing checkmark');
      }
    }).finally(() => pendingChecks.current.delete(cell));
  };

  if (!canLoad) return null;

  return (
    <View style={[localStyles((theme ?? _styleTheme)).container, themeStyle('components_PackingListTable_13', { theme: theme }, (theme ?? _styleTheme))]} testID={`${variant}-packing-list`}>
      <View style={localStyles((theme ?? _styleTheme)).header}>
        <Text style={[localStyles((theme ?? _styleTheme)).title, themeStyle('components_PackingListTable_14', { theme: theme }, (theme ?? _styleTheme))]}>{title ?? 'Packing list'}</Text>
        <View style={localStyles((theme ?? _styleTheme)).actions}>
          {editMode ? (
            <>
              <Pressable style={[localStyles((theme ?? _styleTheme)).button, themeStyle('components_PackingListTable_15', { theme: theme }, (theme ?? _styleTheme))]} onPress={() => { if (!v2 || !isTrip) setDraftItems(items); setEditMode(false); }}>
                <Text style={[localStyles((theme ?? _styleTheme)).buttonText, themeStyle('components_PackingListTable_16', { theme: theme }, (theme ?? _styleTheme))]}>Cancel</Text>
              </Pressable>
              <Pressable style={[localStyles((theme ?? _styleTheme)).button, themeStyle('components_PackingListTable_17', { theme: theme }, (theme ?? _styleTheme))]} onPress={() => void save()} disabled={saving}>
                <Text style={[localStyles((theme ?? _styleTheme)).buttonText, themeStyle('components_PackingListTable_18', {  }, (theme ?? _styleTheme))]}>{saving ? 'Saving...' : 'Save'}</Text>
              </Pressable>
            </>
          ) : (
            <>
              {allowPrint && isTrip && Platform.OS === 'web' ? (
                <Pressable
                  style={[localStyles((theme ?? _styleTheme)).button, themeStyle('components_PackingListTable_19', { theme: theme }, (theme ?? _styleTheme))]}
                  onPress={printList}
                  testID={`${variant}-packing-print`}
                >
                  <Text style={[localStyles((theme ?? _styleTheme)).buttonText, themeStyle('components_PackingListTable_20', { theme: theme }, (theme ?? _styleTheme))]}>Print</Text>
                </Pressable>
              ) : null}
              <Pressable style={[localStyles((theme ?? _styleTheme)).button, themeStyle('components_PackingListTable_21', { theme: theme }, (theme ?? _styleTheme))]} onPress={() => { if (!v2 || !isTrip) setDraftItems(items); setEditMode(true); }}>
                <Text style={[localStyles((theme ?? _styleTheme)).buttonText, themeStyle('components_PackingListTable_22', { theme: theme }, (theme ?? _styleTheme))]}>Edit</Text>
              </Pressable>
            </>
          )}
        </View>
      </View>
      {/* Background refreshes of a list already on screen stay silent, so the table does not jump. */}
      {loading && !cached.data ? <Text style={[localStyles((theme ?? _styleTheme)).meta, themeStyle('components_PackingListTable_23', { theme: theme }, (theme ?? _styleTheme))]}>Loading...</Text> : null}
      {error ? <View>
        <Text style={[localStyles((theme ?? _styleTheme)).meta, themeStyle('components_PackingListTable_24', { theme: theme }, (theme ?? _styleTheme))]}>{cached.data && cached.error ? `Showing saved list. ${error}` : error}</Text>
        {!editMode ? <Pressable accessibilityRole="button" accessibilityLabel="Retry loading packing list" testID="packing-refresh" onPress={() => void load()}><Text style={localStyles((theme ?? _styleTheme)).buttonText}>Retry</Text></Pressable> : null}
      </View> : null}
      {editMode ? (
        <Pressable
          style={[localStyles((theme ?? _styleTheme)).addButton, themeStyle('components_PackingListTable_25', { theme: theme }, (theme ?? _styleTheme))]}
          onPress={addDraftItem}
          testID={`${variant}-packing-add-item`}
        >
          <IconText style={[localStyles((theme ?? _styleTheme)).addButtonText, themeStyle('components_PackingListTable_26', { theme: theme }, (theme ?? _styleTheme))]}>+ Add item</IconText>
        </Pressable>
      ) : null}
      {v2 ? (
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator
          style={localStyles((theme ?? _styleTheme)).presetScroll}
          contentContainerStyle={localStyles((theme ?? _styleTheme)).presetActions}
          testID={`${variant}-packing-preset-scroll`}
        >
          {isTrip ? availableTripSources.map((source) => <Pressable key={source.key} style={[localStyles((theme ?? _styleTheme)).presetButton, themeStyle('components_PackingListTable_27', { theme: theme, source: source }, (theme ?? _styleTheme))]} onPress={() => void toggleTripSource(source)}><IconText style={themeStyle('components_PackingListTable_28', { theme: theme, source: source }, (theme ?? _styleTheme))}>{source.active ? '✓ ' : '+ '}{source.label}</IconText></Pressable>) : presets.map((preset) => <Pressable key={preset.key} style={[localStyles((theme ?? _styleTheme)).presetButton, themeStyle('components_PackingListTable_29', { theme: theme, selectedPresetKeys: selectedPresetKeys, preset: preset }, (theme ?? _styleTheme))]} onPress={() => void addPreset(preset.key)}><IconText style={themeStyle('components_PackingListTable_30', { theme: theme, selectedPresetKeys: selectedPresetKeys, preset: preset }, (theme ?? _styleTheme))}>{selectedPresetKeys.includes(preset.key) ? '✓ ' : ''}{preset.label}</IconText></Pressable>)}
        </ScrollView>
      ) : null}
      {!(!editMode && isTrip) ? <HorizontalTableScroll>
        <View>
          <View style={[localStyles((theme ?? _styleTheme)).row, localStyles((theme ?? _styleTheme)).headerRow, themeStyle('components_PackingListTable_31', { theme: theme }, (theme ?? _styleTheme))]}>
            <Text style={[localStyles((theme ?? _styleTheme)).itemHeader, themeStyle('components_PackingListTable_32', { theme: theme }, (theme ?? _styleTheme))]}>Item</Text>
            {isTrip ? orderedTravelers.map((traveler) => (
              <Text key={traveler.id} style={[localStyles((theme ?? _styleTheme)).travelerHeader, themeStyle('components_PackingListTable_33', { theme: theme }, (theme ?? _styleTheme))]} numberOfLines={1}>
                {traveler.displayName}
              </Text>
            )) : null}
            {editMode ? <Text style={[localStyles((theme ?? _styleTheme)).editHeader, themeStyle('components_PackingListTable_34', { theme: theme }, (theme ?? _styleTheme))]}>Actions</Text> : null}
          </View>
          {groupedItems.map((group, groupIndex) => (
            <View key={`${group.category}-${groupIndex}`}>
              <View style={[localStyles((theme ?? _styleTheme)).categoryRow, themeStyle('components_PackingListTable_35', { theme: theme }, (theme ?? _styleTheme))]}>
                <Text style={[localStyles((theme ?? _styleTheme)).categoryText, themeStyle('components_PackingListTable_36', { theme: theme }, (theme ?? _styleTheme))]}>{group.category}</Text>
              </View>
              {group.items.map((item) => (
                <View key={item.id} style={[localStyles((theme ?? _styleTheme)).row, themeStyle('components_PackingListTable_37', { theme: theme }, (theme ?? _styleTheme))]}>
                  <View style={localStyles((theme ?? _styleTheme)).itemCell}>
                    {editMode ? (
                      <>
                        {isNewPackingItem(item) ? (
                          <SelectField
                            value={item.category}
                            options={categoryOptions}
                            onChange={(category) => updateDraft(item.id, { category })}
                            styles={categoryPickerStyles}
                            webStyle={themeStyle('components_PackingListTable_38', { localStyles: localStyles((theme ?? _styleTheme)), theme: theme }, (theme ?? _styleTheme))}
                            title="Packing category"
                            testID={`${variant}-packing-category-${item.id}`}
                          />
                        ) : null}
                        <TextInput
                          style={[localStyles((theme ?? _styleTheme)).input, themeStyle('components_PackingListTable_39', { theme: theme }, (theme ?? _styleTheme))]}
                          value={item.label}
                          onChangeText={(label: string) => updateDraft(item.id, { label })}
                          placeholder="Item"
                          placeholderTextColor={theme.colors.textMuted}
                          autoFocus={item.id === pendingFocusId}
                          onFocus={() => {
                            if (item.id === pendingFocusId) setPendingFocusId(null);
                          }}
                          testID={`${variant}-packing-item-${item.id}`}
                        />
                      </>
                    ) : (
                      <Text style={[localStyles((theme ?? _styleTheme)).itemText, themeStyle('components_PackingListTable_40', { theme: theme }, (theme ?? _styleTheme))]}>{item.label}</Text>
                    )}
                  </View>
                  {isTrip ? orderedTravelers.map((traveler) => {
                    const checked = item.packedBy?.includes(traveler.id) ?? false;
                    return (
                      <Pressable
                        key={`${item.id}-${traveler.id}`}
                        style={[localStyles((theme ?? _styleTheme)).checkCell, themeStyle('components_PackingListTable_41', { theme: theme }, (theme ?? _styleTheme))]}
                        onPress={() => void togglePacked(item, traveler)}
                        disabled={editMode}
                        testID={`packing-check-${item.id}-${traveler.id}`}
                      >
                        <IconText style={[localStyles((theme ?? _styleTheme)).checkText, themeStyle('components_PackingListTable_42', { checked: checked, theme: theme }, (theme ?? _styleTheme))]}>
                          {checked ? '✓' : ''}
                        </IconText>
                      </Pressable>
                    );
                  }) : null}
                  {editMode ? (
                    <View style={localStyles((theme ?? _styleTheme)).editCell}>
                      <Pressable
                        style={localStyles((theme ?? _styleTheme)).orderButton}
                        onPress={() => removeDraftItem(item)}
                        disabled={saving}
                        accessibilityLabel={`Remove ${item.label || 'packing item'}`}
                        testID={`${variant}-packing-remove-item-${item.id}`}
                      >
                        <IconText style={[localStyles((theme ?? _styleTheme)).orderText, themeStyle('components_PackingListTable_43', { theme: theme }, (theme ?? _styleTheme))]}>×</IconText>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
          ))}
        </View>
      </HorizontalTableScroll> : null}
      {!editMode && isTrip && hasLoaded ? (
        <PackingListMatrix
          items={groupedItems.flatMap((group, groupIndex) => [{ id: `separator-${group.category}-${groupIndex}`, label: group.category, category: group.category, isCategory: true }, ...group.items])}
          travelers={orderedTravelers}
          colors={theme.colors}
          onToggle={(item, traveler) => void togglePacked(item as PackingItem, traveler)}
        />
      ) : null}
    </View>
  );
};

const localStyles = (_theme: import('../theme/theme').AppTheme) => themeStyle('components_PackingListTable_44', { StyleSheet: StyleSheet }, _theme);

const ScopedPackingListTable: React.FC<Props> = props => {
  const session = useRef({ token: props.headers.Authorization, epoch: 0 });
  if (session.current.token !== props.headers.Authorization) {
    session.current = { token: props.headers.Authorization, epoch: session.current.epoch + 1 };
  }
  return <PackingListTable key={`${props.backendUrl}:${props.variant}:${props.tripId ?? ''}:${session.current.epoch}`} {...props} />;
};
export default ScopedPackingListTable;
