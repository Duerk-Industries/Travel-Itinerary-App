// Shows one person's Stories after another (docs/social-feed-and-stories-plan.md, step 7). Each photo
// stays for 5 seconds. Tap the right side for the next photo, the left for the one before; hold to pause.
import React, { useCallback, useEffect, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useEscapeToClose } from '../hooks/useEscapeToClose';
import { describeAudience, type AudienceList } from '../tabs/audienceLists';
import { reportContent } from '../tabs/safety';
import { blockStoryAuthor, deleteStory, keepStory, reactToStory, type StoryCard, type StoryPerson } from '../tabs/stories';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { formatDateLong } from '../utils/formatDateLong';
import { useImageSource } from '../utils/imageSource';
import { BLOG_REACTION_EMOJIS, type BlogReactionEmoji } from '../utils/useBlogEngagement';
import { EMOJI_GLYPH } from './BlogReactionBar';
import IconText from './IconText';
import Modal from './KeyboardAwareModal';
import ReportContentButton from './ReportContentButton';

export const PHOTO_MS = 5000;

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  people: StoryPerson[];
  startAt: { person: number; story: number };
  lists: AudienceList[];
  readOnly?: boolean;
  onClose: () => void;
  onSeen: (story: StoryCard) => void;
  onOpenDay: (story: StoryCard) => void;
  /** A Story was changed, or removed (null). */
  onChanged: (id: string, next: StoryCard | null) => void;
  /** Its author was blocked: everything of theirs goes. */
  onBlocked: () => void;
};

const hoursLeft = (expiresAt: string): string => {
  const minutes = Math.max(1, Math.round((Date.parse(expiresAt) - Date.now()) / 60_000));
  return minutes < 60 ? `${minutes} min left` : `${Math.round(minutes / 60)} h left`;
};

const StoryViewer: React.FC<Props> = ({ backendUrl, headers, people, startAt, lists, readOnly = false, onClose, onSeen, onOpenDay, onChanged, onBlocked }) => {
  const theme = useStyleTheme();
  const [at, setAt] = useState({ ...startAt, photo: 0 });
  const [loaded, setLoaded] = useState<string | null>(null);
  const [holding, setHolding] = useState(false);
  const [paused, setPaused] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEscapeToClose(true, onClose);

  const person = people[at.person];
  const story = person?.stories[at.story];
  const photo = story?.photos[at.photo];
  const source = useImageSource(photo?.url);

  const move = useCallback((step: 1 | -1) => {
    setMenu(false);
    setConfirming(false);
    setError('');
    const photoAt = (personAt: number, storyAt: number) => (people[personAt]?.stories[storyAt]?.photos.length ?? 1) - 1;
    if (step === 1) {
      if (story && at.photo < story.photos.length - 1) setAt({ ...at, photo: at.photo + 1 });
      else if (person && at.story < person.stories.length - 1) setAt({ ...at, story: at.story + 1, photo: 0 });
      else if (at.person < people.length - 1) setAt({ person: at.person + 1, story: 0, photo: 0 });
      else onClose();
    } else if (at.photo > 0) setAt({ ...at, photo: at.photo - 1 });
    else if (at.story > 0) setAt({ ...at, story: at.story - 1, photo: photoAt(at.person, at.story - 1) });
    else if (at.person > 0) { const last = people[at.person - 1].stories.length - 1; setAt({ person: at.person - 1, story: last, photo: photoAt(at.person - 1, last) }); }
  }, [at, people, person, story, onClose]);

  const storyId = story?.id;
  useEffect(() => {
    if (story) onSeen(story);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storyId]);
  // A Story removed here leaves this place empty: carry on with the next person, or close.
  useEffect(() => {
    if (photo) return;
    if (at.person < people.length - 1) setAt({ person: at.person + 1, story: 0, photo: 0 });
    else onClose();
  }, [photo, at.person, people.length, onClose]);

  // The five seconds start once the photo is on screen, so a slow connection doesn't skip it.
  const ready = Boolean(photo) && (!photo?.url || loaded === photo.id);
  const stopped = holding || paused || menu || confirming || busy;
  useEffect(() => {
    if (!ready || stopped) return undefined;
    const timer = setTimeout(() => move(1), PHOTO_MS);
    return () => clearTimeout(timer);
  }, [ready, stopped, move]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await work(); } catch (err: any) { setError(err?.message || 'Something went wrong. Please try again.'); } finally { setBusy(false); }
  };
  if (!person || !story || !photo) return null;

  const react = (emoji: BlogReactionEmoji) => run(async () => {
    const next = story.myReaction === emoji ? null : emoji;
    await reactToStory(backendUrl, headers, story.id, next);
    onChanged(story.id, { ...story, myReaction: next });
  });
  const link = (id: string, text: string, onPress: () => void, label?: string) => (
    <Pressable key={id} testID={`story-${id}`} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy }} disabled={busy} onPress={onPress} style={themeStyle('components_StoryViewer_action', {}, theme)}>
      <Text style={themeStyle('components_StoryViewer_link', {}, theme)}>{text}</Text>
    </Pressable>
  );
  const total = story.photos.length;
  const own = story.own;

  return (
    <Modal visible animationType="fade" onRequestClose={onClose}>
      <SafeAreaView testID="story-viewer" accessibilityViewIsModal style={themeStyle('components_StoryViewer_root', {}, theme)}>
        <View style={themeStyle('components_StoryViewer_bars', {}, theme)} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {person.stories.flatMap((entry, storyAt) => entry.photos.map((item, photoAt) => (
            <View key={item.id} style={themeStyle('components_StoryViewer_bar', { done: storyAt < at.story || (storyAt === at.story && photoAt <= at.photo) }, theme)} />
          )))}
        </View>
        <View style={themeStyle('components_StoryViewer_header', {}, theme)}>
          <View style={themeStyle('components_StoryViewer_titles', {}, theme)}>
            <Text accessibilityRole="header" numberOfLines={1} style={themeStyle('components_StoryViewer_name', {}, theme)}>{own ? 'Your Story' : person.name}</Text>
            <Text numberOfLines={1} style={themeStyle('components_StoryViewer_meta', {}, theme)}>{`${story.tripTitle}  ·  ${formatDateLong(story.localDate)}  ·  ${hoursLeft(story.expiresAt)}`}</Text>
          </View>
          {link('pause', paused ? 'Play' : 'Pause', () => setPaused((current) => !current))}
          {link('close', 'Close', onClose)}
        </View>
        <View style={themeStyle('components_StoryViewer_stage', {}, theme)}>
          {source
            ? <Image testID="story-photo" source={source} resizeMode="contain" accessibilityLabel={photo.altText || `Photo ${at.photo + 1} of ${total}`} onLoad={() => setLoaded(photo.id)} onError={() => setLoaded(photo.id)} style={themeStyle('components_StoryViewer_photo', {}, theme)} />
            : <Text style={themeStyle('components_StoryViewer_meta', {}, theme)}>This photo can't be shown.</Text>}
          <View style={themeStyle('components_StoryViewer_taps', {}, theme)}>
            {([['previous', 'Previous photo', -1, 1], ['next', 'Next photo', 1, 2]] as const).map(([id, label, step, flex]) => (
              <Pressable key={id} testID={`story-${id}`} accessibilityRole="button" accessibilityLabel={label} delayLongPress={250} onLongPress={() => undefined}
                onPressIn={() => setHolding(true)} onPressOut={() => setHolding(false)} onPress={() => move(step)} style={themeStyle('components_StoryViewer_tap', { flex }, theme)} />
            ))}
          </View>
        </View>
        <View style={themeStyle('components_StoryViewer_footer', {}, theme)}>
          {story.caption ? <Text testID="story-caption" style={themeStyle('components_StoryViewer_caption', {}, theme)}>{story.caption}</Text> : null}
          {own ? (
            <>
              <Text testID="story-own-details" style={themeStyle('components_StoryViewer_meta', {}, theme)}>
                {own.hidden ? 'Hidden after a report. Only you can see it.' : `Shown to: ${describeAudience(own, lists)}`}
              </Text>
              <Text testID="story-reactions" style={themeStyle('components_StoryViewer_meta', {}, theme)}>
                {own.reactions.length ? own.reactions.map((entry) => `${EMOJI_GLYPH[entry.emoji]} ${entry.name}`).join('   ') : 'No reactions yet'}
              </Text>
              {readOnly ? null : (
                <View style={themeStyle('components_StoryViewer_actions', {}, theme)}>
                  {own.kept ? <Text testID="story-kept" style={themeStyle('components_StoryViewer_meta', {}, theme)}>Added to the trip blog</Text>
                    : own.hidden ? null : link('keep', 'Add to the day', () => { void run(async () => { await keepStory(backendUrl, headers, story.id); onChanged(story.id, { ...story, own: { ...own, kept: true } }); }); }, 'Add to the day, to keep these photos in the trip blog')}
                  {confirming ? (
                    <>
                      {link('delete-confirm', 'Delete now', () => { void run(async () => { await deleteStory(backendUrl, headers, story.id); setConfirming(false); setAt({ ...at, story: 0, photo: 0 }); onChanged(story.id, null); }); })}
                      {link('delete-cancel', 'Keep it', () => setConfirming(false))}
                    </>
                  ) : link('delete', 'Delete', () => setConfirming(true), 'Delete this Story')}
                </View>
              )}
            </>
          ) : (
            <>
              <View style={themeStyle('components_StoryViewer_actions', {}, theme)}>
                {readOnly ? null : BLOG_REACTION_EMOJIS.map((emoji) => (
                  <Pressable key={emoji} testID={`story-react-${emoji}`} accessibilityRole="button" accessibilityLabel={story.myReaction === emoji ? `Remove ${emoji}` : `React with ${emoji}`} accessibilityState={{ selected: story.myReaction === emoji, disabled: busy }}
                    disabled={busy} onPress={() => { void react(emoji); }} style={themeStyle('components_StoryViewer_emoji', { selected: story.myReaction === emoji }, theme)}>
                    <IconText style={themeStyle('components_StoryViewer_glyph', {}, theme)}>{EMOJI_GLYPH[emoji]}</IconText>
                  </Pressable>
                ))}
                {link('more', menu ? 'Less' : 'More', () => { setMenu((open) => !open); setConfirming(false); }, menu ? 'Fewer options' : 'More options')}
              </View>
              {menu ? (
                <View testID="story-menu">
                  {story.tripId || story.publicPath ? link('open-day', story.tripId ? 'Open this day in the trip blog' : 'Open the public blog', () => onOpenDay(story)) : null}
                  {readOnly ? null : confirming ? (
                    <View style={themeStyle('components_StoryViewer_actions', {}, theme)}>
                      {link('block-confirm', `Block ${person.name}`, () => { void run(async () => { await blockStoryAuthor(backendUrl, headers, story.id); onBlocked(); }); })}
                      {link('block-cancel', 'Cancel', () => setConfirming(false))}
                    </View>
                  ) : link('block', 'Block this person', () => setConfirming(true))}
                  {readOnly ? null : <ReportContentButton key={story.id} testID="story-report" label="Report this Story" onReport={(reason) => reportContent(backendUrl, headers, { targetKind: 'story', targetId: story.id, reason })} />}
                </View>
              ) : null}
            </>
          )}
          {error ? <Text testID="story-error" accessibilityLiveRegion="polite" style={themeStyle('components_StoryViewer_error', {}, theme)}>{error}</Text> : null}
        </View>
      </SafeAreaView>
    </Modal>
  );
};

export default StoryViewer;
