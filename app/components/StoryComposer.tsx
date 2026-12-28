// Posts a Story: photos, trip and day, caption, and who sees it (docs/social-feed-and-stories-plan.md, step 7).
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, TextInput, View } from 'react-native';
import { useEscapeToClose } from '../hooks/useEscapeToClose';
import type { AudienceList, BlogAudienceChoice } from '../tabs/audienceLists';
import { daysOf, defaultDay, fetchStoryTrips, MAX_STORY_CAPTION, MAX_STORY_PHOTOS, postStory, type StoryTrip } from '../tabs/stories';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { formatDateLong } from '../utils/formatDateLong';
import { isGooglePhotosAvailable } from '../utils/googlePhotos';
import { pickPhotos, type PickedPhoto } from '../utils/pickPhotos';
import BlogAudiencePicker from './BlogAudiencePicker';
import GooglePhotosDialog from './GooglePhotosDialog';
import Modal from './KeyboardAwareModal';
import { SharedScrollView as ScrollView } from './SharedScrollView';

type Props = { backendUrl: string; headers: Record<string, string>; lists: AudienceList[]; activeTripId?: string | null; onClose: () => void; onPosted: () => void };

const FIRST_TRIPS = 4;
const HINTS = {
  public: 'Travelers, Trip Followers, and people who follow your blog while this trip\'s blog is public.',
  followers: 'Travelers and every Trip Follower.',
};

const StoryComposer: React.FC<Props> = ({ backendUrl, headers, lists, activeTripId = null, onClose, onPosted }) => {
  const theme = useStyleTheme();
  const [trips, setTrips] = useState<StoryTrip[] | null>(null);
  const [allTrips, setAllTrips] = useState(false);
  const [trip, setTrip] = useState<StoryTrip | null>(null);
  const [day, setDay] = useState('');
  const [photos, setPhotos] = useState<Array<PickedPhoto & { altText: string }>>([]);
  const [caption, setCaption] = useState('');
  // Not "Everyone": a quick post should be made public only on purpose.
  const [audience, setAudience] = useState<BlogAudienceChoice>({ audience: 'followers', audienceListIds: [] });
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [googlePhotos, setGooglePhotos] = useState(false);
  const [choosingGoogle, setChoosingGoogle] = useState(false);
  const busy = Boolean(progress);
  const close = () => { if (!busy) onClose(); };
  useEscapeToClose(!choosingGoogle, close);

  const chooseTrip = (next: StoryTrip) => { setTrip(next); setDay(defaultDay(next)); };
  useEffect(() => {
    let current = true;
    void isGooglePhotosAvailable({ backendUrl, headers }).then((available) => { if (current) setGooglePhotos(available); });
    fetchStoryTrips(backendUrl, headers)
      .then((found) => {
        if (!current) return;
        // Only trips the person travels on are listed, so a selected trip they just follow is not found here.
        const ordered = [...found.filter(({ id }) => id === activeTripId), ...found.filter(({ id }) => id !== activeTripId)];
        setTrips(ordered);
        if (ordered[0]) chooseTrip(ordered[0]);
      })
      .catch((err) => { if (current) { setTrips([]); setError(err?.message || 'Unable to load your trips'); } });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const add = (picked: PickedPhoto[]) => setPhotos((existing) => [...existing, ...picked.map((photo) => ({ ...photo, altText: '' }))].slice(0, MAX_STORY_PHOTOS));
  const addPhotos = async () => {
    setError('');
    try {
      add(await pickPhotos(MAX_STORY_PHOTOS - photos.length));
    } catch (err: any) { setError(err?.message || 'Unable to use those photos'); }
  };
  const post = async () => {
    if (!trip || !photos.length || busy) return;
    setError('');
    setProgress('Posting…');
    try {
      await postStory(backendUrl, headers, { tripId: trip.id, localDate: day, caption: caption.trim(), audience, photos },
        (done, total) => setProgress(done < total ? `Uploading photo ${done + 1} of ${total}…` : 'Almost done…'));
      onPosted();
    } catch (err: any) {
      setError(err?.message || 'Unable to post your Story');
      setProgress('');
    }
  };
  const chip = (id: string, label: string, selected: boolean, onPress: () => void) => (
    <Pressable key={id} testID={`story-composer-${id}`} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: busy }} disabled={busy} onPress={onPress} style={themeStyle('components_BlogAudiencePicker_3', { selected }, theme)}>
      <Text style={themeStyle('components_BlogAudiencePicker_4', { selected }, theme)}>{label}</Text>
    </Pressable>
  );
  const link = (id: string, text: string, onPress: () => void, label?: string) => (
    <Pressable testID={`story-composer-${id}`} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy }} disabled={busy} onPress={onPress} style={themeStyle('components_StoryViewer_action', {}, theme)}>
      <Text style={themeStyle('components_StoryViewer_link', {}, theme)}>{text}</Text>
    </Pressable>
  );
  const heading = (text: string) => <Text style={themeStyle('components_StoryComposer_label', {}, theme)}>{text}</Text>;
  const ready = Boolean(trip && day && photos.length) && !busy;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={themeStyle('components_StoryComposer_overlay', {}, theme)}>
        <View testID="story-composer" accessibilityViewIsModal style={themeStyle('components_StoryComposer_card', {}, theme)}>
          <Text accessibilityRole="header" style={themeStyle('components_StoryComposer_title', {}, theme)}>New Story</Text>
          <Text style={themeStyle('components_StoryViewer_meta', {}, theme)}>Shown for 24 hours, then deleted unless you add it to the day.</Text>
          <ScrollView scrollPolicy="dialog" style={themeStyle('dialogScroll', {}, theme)} contentContainerStyle={themeStyle('components_StoryComposer_content', {}, theme)}>
            {photos.map((photo, i) => (
              <View key={`${photo.uri}-${i}`} style={themeStyle('components_StoryComposer_photoRow', {}, theme)}>
                <Image source={{ uri: photo.uri }} accessibilityLabel={`Photo ${i + 1}`} style={themeStyle('components_StoryComposer_thumb', {}, theme)} />
                <TextInput testID={`story-composer-alt-${i}`} accessibilityLabel={`Describe photo ${i + 1}, optional`} placeholder="Describe this photo (optional)" placeholderTextColor={theme.colors.textMuted} maxLength={500} editable={!busy}
                  value={photo.altText} onChangeText={(altText) => setPhotos((all) => all.map((entry, at) => (at === i ? { ...entry, altText } : entry)))} style={themeStyle('components_StoryComposer_input', {}, theme)} />
                {link(`remove-${i}`, 'Remove', () => setPhotos((all) => all.filter((_, at) => at !== i)), `Remove photo ${i + 1}`)}
              </View>
            ))}
            {photos.length < MAX_STORY_PHOTOS ? link('add-photos', photos.length ? 'Add more photos' : 'Choose photos', () => { void addPhotos(); }) : null}
            {googlePhotos && photos.length < MAX_STORY_PHOTOS ? link('google-photos', 'Choose from Google Photos', () => setChoosingGoogle(true)) : null}

            {heading('Trip')}
            {trips === null ? <ActivityIndicator accessibilityLabel="Loading your trips" color={theme.colors.textMuted} /> : null}
            {trips && !trips.length ? <Text testID="story-composer-no-trips" style={themeStyle('components_StoryViewer_meta', {}, theme)}>A Story belongs to a trip. Create a trip with dates first.</Text> : null}
            <View accessibilityRole="radiogroup" accessibilityLabel="Trip" style={themeStyle('components_BlogAudiencePicker_2', {}, theme)}>
              {(allTrips ? trips ?? [] : (trips ?? []).slice(0, FIRST_TRIPS)).map((entry) => chip(`trip-${entry.id}`, entry.name, trip?.id === entry.id, () => chooseTrip(entry)))}
            </View>
            {!allTrips && (trips?.length ?? 0) > FIRST_TRIPS ? link('all-trips', `Show all ${trips!.length} trips`, () => setAllTrips(true)) : null}
            {trip && trip.startDate !== trip.endDate ? (
              <>
                {heading('Day')}
                <ScrollView horizontal contentContainerStyle={themeStyle('components_StoryComposer_days', {}, theme)}>
                  {daysOf(trip).map((date) => chip(`day-${date}`, formatDateLong(date), day === date, () => setDay(date)))}
                </ScrollView>
              </>
            ) : null}

            {heading('Caption (optional)')}
            <TextInput testID="story-composer-caption" accessibilityLabel="Caption" maxLength={MAX_STORY_CAPTION} editable={!busy} multiline value={caption} onChangeText={setCaption} style={themeStyle('components_StoryComposer_input', {}, theme)} />
            <BlogAudiencePicker value={audience} onChange={setAudience} lists={lists} disabled={busy} testID="story-audience" hints={HINTS} />
          </ScrollView>
          {error ? <Text testID="story-composer-error" accessibilityLiveRegion="polite" style={themeStyle('components_StoryViewer_error', {}, theme)}>{error}</Text> : null}
          {progress ? <Text accessibilityLiveRegion="polite" style={themeStyle('components_StoryViewer_meta', {}, theme)}>{progress}</Text> : null}
          <View style={themeStyle('components_StoryViewer_actions', {}, theme)}>
            <Pressable testID="story-composer-post" accessibilityRole="button" accessibilityState={{ disabled: !ready }} disabled={!ready} onPress={() => { void post(); }} style={themeStyle('components_StoryComposer_post', { disabled: !ready }, theme)}>
              <Text style={themeStyle('components_StoryComposer_postText', {}, theme)}>Post Story</Text>
            </Pressable>
            {link('cancel', 'Cancel', close)}
          </View>
        </View>
      </View>
      {choosingGoogle ? <GooglePhotosDialog backendUrl={backendUrl} headers={headers} limit={MAX_STORY_PHOTOS - photos.length} onClose={() => setChoosingGoogle(false)}
        onPicked={(picked, problem) => { setChoosingGoogle(false); setError(problem); add(picked.map(({ previewUri, ...photo }) => ({ ...photo, uri: previewUri }) as PickedPhoto)); }} /> : null}
    </Modal>
  );
};

export default StoryComposer;
