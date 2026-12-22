// Account: places saved from trip blogs for later (docs/social-feed-and-stories-plan.md, step 6). Only this
// person can see the list. Hidden while save_to_trip is switched off.
import React, { useEffect, useState } from 'react';
import { Linking, Text, TouchableOpacity, View } from 'react-native';
import SaveToTripButton from './SaveToTripButton';
import { fetchSavedPlaces, removeSavedPlace, type SavedPlace } from '../tabs/savedPlaces';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { buildMapUrl, type MapApp } from '../utils/mapLinks';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  styles: Record<string, any>;
  cardStyle?: any;
  mapPreference?: MapApp;
};

const SavedPlacesSection: React.FC<Props> = ({ backendUrl, headers, styles, cardStyle, mapPreference = 'google' }) => {
  const theme = useStyleTheme();
  const [places, setPlaces] = useState<SavedPlace[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetchSavedPlaces(backendUrl, headers)
      .then((page) => {
        if (cancelled || !page) return;
        setPlaces(page.places);
        setCursor(page.nextCursor);
      })
      // Nothing is drawn until the first load works, so a switched-off feature never shows an error.
      .catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl]);

  if (!places) return null;

  const run = async (work: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await work(); } catch (err: any) { setError(err?.message || fallback); } finally { setBusy(false); }
  };
  const link = (testID: string, label: string, onPress: () => void, accessibilityLabel?: string, role: 'button' | 'link' = 'button') => (
    <TouchableOpacity testID={testID} accessibilityRole={role} accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: busy }} disabled={busy} onPress={onPress}
      style={themeStyle('components_SaveToTripButton_action', {}, theme)}>
      <Text style={themeStyle('components_SaveToTripButton_link', {}, theme)}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View testID="saved-places-section" style={cardStyle}>
      <Text style={styles.modalLabel}>Saved places</Text>
      <Text style={themeStyle('components_SaveToTripButton_text', {}, theme)}>Places you saved from trip blogs. Only you can see this list.</Text>
      {!places.length ? <Text testID="saved-places-empty" style={styles.helperText}>Nothing saved yet. Look for Save to my trip on places in a trip blog.</Text> : null}
      {places.map((place) => {
        const map = buildMapUrl(place.address || place.name, mapPreference);
        return (
          <View key={place.id} testID={`saved-place-${place.id}`} style={themeStyle('components_SavedPlacesSection_row', {}, theme)}>
            <Text style={themeStyle('components_SavedPlacesSection_name', {}, theme)}>{place.name}</Text>
            <Text style={themeStyle('components_SaveToTripButton_text', {}, theme)}>{[place.activityType === 'Other' ? null : place.activityType, place.address || null].filter(Boolean).join('  ·  ')}</Text>
            <SaveToTripButton testID={`saved-place-add-${place.id}`} label="Add to a trip" backendUrl={backendUrl} headers={headers} placeName={place.name} source={{ savedPlaceId: place.id }} />
            <View style={themeStyle('components_SavedPlacesSection_actions', {}, theme)}>
              {map ? link(`saved-place-map-${place.id}`, 'Map', () => { void Linking.openURL(map).catch(() => undefined); }, `${place.name} on a map`, 'link') : null}
              {link(`saved-place-remove-${place.id}`, 'Remove', () => {
                void run(async () => {
                  await removeSavedPlace(backendUrl, headers, place.id);
                  setPlaces((current) => (current ?? []).filter((entry) => entry.id !== place.id));
                }, 'Unable to remove this place');
              }, `Remove ${place.name}`)}
            </View>
          </View>
        );
      })}
      {cursor ? link('saved-places-more', 'Show more', () => {
        void run(async () => {
          const page = await fetchSavedPlaces(backendUrl, headers, cursor);
          setPlaces((current) => [...(current ?? []), ...(page?.places ?? [])]);
          setCursor(page?.nextCursor ?? null);
        }, 'Unable to load more places');
      }) : null}
      {error ? <Text testID="saved-places-error" accessibilityLiveRegion="polite" style={themeStyle('components_SaveToTripButton_error', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default SavedPlacesSection;
