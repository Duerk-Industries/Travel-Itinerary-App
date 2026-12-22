// Save to my trip (docs/social-feed-and-stories-plan.md, step 6). Opens a list of my trips under the
// button, plus Saved places when the place isn't already there.
import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { addPlaceToTrip, fetchTripChoices, savePlaceForLater, type PlaceSource, type TripChoice } from '../tabs/savedPlaces';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  placeName: string;
  source: PlaceSource;
  label?: string;
  testID: string;
};

const FIRST_SHOWN = 6;

const SaveToTripButton: React.FC<Props> = ({ backendUrl, headers, placeName, source, label = 'Save to my trip', testID }) => {
  const theme = useStyleTheme();
  const [trips, setTrips] = useState<TripChoice[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (err: any) {
      setError(err?.message || 'Unable to save this place');
    } finally {
      setBusy(false);
    }
  };
  const save = (work: () => Promise<{ message: string }>) => run(async () => {
    const { message } = await work();
    setNotice(message);
    setTrips(null);
  });
  const action = (id: string, text: string, onPress: () => void, accessibilityLabel?: string) => (
    <TouchableOpacity key={id} testID={`${testID}-${id}`} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: busy }} disabled={busy}
      onPress={onPress} style={themeStyle('components_SaveToTripButton_action', {}, theme)}>
      <Text style={themeStyle('components_SaveToTripButton_link', {}, theme)}>{text}</Text>
    </TouchableOpacity>
  );

  return (
    <View testID={testID} style={themeStyle('components_SaveToTripButton_root', {}, theme)}>
      {trips ? (
        <View testID={`${testID}-choices`}>
          <Text style={themeStyle('components_SaveToTripButton_text', {}, theme)}>Add {placeName} to:</Text>
          {(showAll ? trips : trips.slice(0, FIRST_SHOWN)).map((trip) => action(`trip-${trip.id}`, trip.name, () => { void save(() => addPlaceToTrip(backendUrl, headers, trip.id, source)); }))}
          {!showAll && trips.length > FIRST_SHOWN ? action('more', `Show all ${trips.length} trips`, () => setShowAll(true)) : null}
          {!trips.length ? <Text style={themeStyle('components_SaveToTripButton_text', {}, theme)}>You don't have any trips yet.</Text> : null}
          {'itemId' in source ? action('later', 'Saved places, for later', () => { void save(() => savePlaceForLater(backendUrl, headers, source.itemId)); }) : null}
          {action('cancel', 'Cancel', () => setTrips(null))}
        </View>
      ) : action('open', busy ? 'Loading…' : label, () => { void run(async () => { setTrips(await fetchTripChoices(backendUrl, headers)); }); }, `${label}: ${placeName}`)}
      {notice ? <Text testID={`${testID}-notice`} accessibilityLiveRegion="polite" style={themeStyle('components_SaveToTripButton_text', {}, theme)}>{notice}</Text> : null}
      {error ? <Text testID={`${testID}-error`} accessibilityLiveRegion="polite" style={themeStyle('components_SaveToTripButton_error', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default SaveToTripButton;
