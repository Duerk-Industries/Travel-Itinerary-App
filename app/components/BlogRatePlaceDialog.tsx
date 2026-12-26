import React, { useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { screenFetch as fetch } from '../cache/screenFetch';
import { themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';
import { createIdempotencyKey } from '../utils/idempotencyKey';
import { canRateItem } from '../utils/votes';
import DialogShell from './DialogShell';
import StarRating from './StarRating';

export type RateablePlace = { id: string; name: string; status?: string | null; userStars?: number | null };

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  tripId: string;
  dayDate: string;
  /** The day's planned activities. Only Completed ones can be rated, as on the itinerary. */
  places: RateablePlace[];
  /** The traveler's own reviews already on this day, by activity id. */
  notes?: Record<string, string>;
  styles: Record<string, any>;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
};

/** The one-line opinion inside a review entry (blogPlaceReviewService.ts writes the stars and name as the first paragraph). */
export const reviewNoteOf = (body: unknown): string => {
  const note = /<\/strong><\/p><p>([\s\S]*)<\/p>$/.exec(String(body ?? ''))?.[1] ?? '';
  return note.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
};

/** "Rate a place": tapping a star picks the activity too, so a rating is saved in four steps from the day. */
const BlogRatePlaceDialog: React.FC<Props> = ({ backendUrl, headers, tripId, dayDate, places, notes = {}, styles, onClose, onSaved }) => {
  const theme = useAppTheme();
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [stars, setStars] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Kept across a retry, so a lost answer cannot leave two reviews.
  const [key, setKey] = useState('');

  const choose = (place: RateablePlace, value: number) => {
    if (place.id !== placeId) {
      setPlaceId(place.id);
      setNote(notes[place.id] ?? '');
      setKey(createIdempotencyKey('place-review'));
    }
    setStars(value);
    setError('');
  };
  const save = async () => {
    if (!placeId || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${backendUrl}/api/trips/${tripId}/blog/days/${dayDate}/ratings`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ activityId: placeId, stars, note: note.trim() }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to save your rating');
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save your rating');
      setBusy(false);
    }
  };

  return (
    <DialogShell visible scrollable title="Rate a place" styles={styles} onClose={onClose} testID="blog-rate-place">
      {places.map((place) => (
        <View key={place.id} style={themeStyle('blogRatePlaceRow', {}, theme)}>
          <Text style={themeStyle('blogRatePlaceName', {}, theme)}>{place.name}</Text>
          {canRateItem(place.status) ? (
            <StarRating value={placeId === place.id ? stars : place.userStars ?? null} size={44} label="Your rating" name={place.name} theme={theme}
              testID={`blog-rate-${place.id}`} disabled={busy} onChange={(value: number) => choose(place, value)} />
          ) : <Text style={styles.helperText}>Mark this Completed on the itinerary to rate it.</Text>}
          {placeId === place.id ? (
            <TextInput testID="blog-rate-note" accessibilityLabel={`Your one-line opinion about ${place.name}`} maxLength={280} value={note} editable={!busy}
              onChangeText={setNote} placeholder="One line about it (optional)" placeholderTextColor={theme.colors.textMuted} style={themeStyle('blogJournalInput', {}, theme)} />
          ) : null}
        </View>
      ))}
      {error ? <Text accessibilityRole="alert" style={styles.helperText}>{error}</Text> : null}
      <TouchableOpacity testID="blog-rate-save" accessibilityRole="button" accessibilityState={{ disabled: !placeId || busy }} disabled={!placeId || busy}
        onPress={() => void save()} style={themeStyle('blogDayTarget', {}, theme)}>
        <Text style={styles.linkText}>{busy ? 'Saving…' : 'Save rating'}</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={onClose} style={themeStyle('blogDayTarget', {}, theme)}>
        <Text style={styles.linkText}>Cancel</Text>
      </TouchableOpacity>
    </DialogShell>
  );
};

export default BlogRatePlaceDialog;
