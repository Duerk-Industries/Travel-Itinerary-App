// The Stories row at the top of the Home feed (docs/social-feed-and-stories-plan.md, step 7): my own
// Story, then one circle for each person with a live Story. Hidden while Stories are switched off.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { fetchAudienceLists, type AudienceList } from '../tabs/audienceLists';
import { fetchStories, readSeenStories, writeSeenStories, type StoriesRowData, type StoryCard, type StoryPerson } from '../tabs/stories';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { useImageSource } from '../utils/imageSource';
import Icon from './Icon';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import StoryComposer from './StoryComposer';
import StoryViewer from './StoryViewer';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  /** Changes when the feed is refreshed. */
  refreshKey?: number;
  readOnly?: boolean;
  /** A new Story starts on this trip when the person travels on it. */
  activeTripId?: string | null;
  onPosted?: () => void;
  onAuthorBlocked?: () => void;
  onOpenDay: (story: StoryCard) => void;
};

const PersonCircle: React.FC<{ testID: string; name: string; label: string; photo: string | null; unseen: boolean; onPress: () => void }> = ({ testID, name, label, photo, unseen, onPress }) => {
  const theme = useStyleTheme();
  const source = useImageSource(photo);
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={themeStyle('components_StoriesRow_person', {}, theme)}>
      <View style={themeStyle('components_StoriesRow_ring', { unseen }, theme)}>
        {source ? <Image source={source} resizeMode="cover" style={themeStyle('components_StoriesRow_photo', {}, theme)} />
          : <View style={themeStyle('components_StoriesRow_photo', {}, theme)}><Text style={themeStyle('components_StoriesRow_initial', {}, theme)}>{name.charAt(0).toUpperCase()}</Text></View>}
      </View>
      <Text numberOfLines={1} style={themeStyle('components_StoriesRow_name', { unseen }, theme)}>{name}</Text>
    </Pressable>
  );
};

const StoriesRow: React.FC<Props> = ({ backendUrl, headers, refreshKey = 0, readOnly = false, activeTripId = null, onOpenDay, onAuthorBlocked, onPosted }) => {
  const theme = useStyleTheme();
  const [data, setData] = useState<StoriesRowData | null>(null);
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [lists, setLists] = useState<AudienceList[]>([]);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [composing, setComposing] = useState(false);
  // The order people were in when the viewer opened, so nobody moves while it is open.
  const [viewing, setViewing] = useState<{ keys: string[]; start: { person: number; story: number } } | null>(null);
  const seenRef = useRef(seen);

  useEffect(() => {
    setViewing(null);
    setComposing(false);
    setLists([]);
    setData(null);
  }, [backendUrl, headers.Authorization]);

  useEffect(() => {
    let current = true;
    setError('');
    fetchStories(backendUrl, headers)
      .then(async (next) => {
        const stored = await readSeenStories();
        if (!current) return;
        seenRef.current = { ...stored, ...seenRef.current };
        setSeen(seenRef.current);
        setData(next);
      })
      .catch((err) => { if (current) setError(err?.message || 'Unable to load Stories'); });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, headers.Authorization, refreshKey, reload]);
  // A paused viewer or an idle feed may stay mounted beyond the server deadline.
  useEffect(() => {
    if (!data) return;
    const all = [...data.mine, ...data.people.flatMap((person) => person.stories)];
    if (!all.length) return;
    const deadline = Math.min(...all.map((story) => Date.parse(story.expiresAt)));
    const timer = setTimeout(() => {
      const now = Date.now();
      const live = (story: StoryCard) => Date.parse(story.expiresAt) > now;
      setData((current) => current && ({
        mine: current.mine.filter(live),
        people: current.people.map((person) => ({ ...person, stories: person.stories.filter(live) }))
          .filter((person) => person.stories.length),
      }));
    }, Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [data]);

  const enabled = Boolean(data);
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    fetchAudienceLists(backendUrl, headers).then((next) => { if (current) setLists(next); }).catch(() => undefined);
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, backendUrl, headers.Authorization]);

  const everyone = useMemo<StoryPerson[]>(() => (data ? [{ key: 'mine', name: 'Your Story', stories: data.mine }, ...data.people] : []), [data]);
  const hasUnseen = (person: StoryPerson) => person.stories.some((story) => !seen[story.id]);
  // People with something new first; otherwise as the server sent them, newest first.
  const people = data ? [...data.people].sort((a, b) => Number(hasUnseen(b)) - Number(hasUnseen(a))) : [];
  const viewed = useMemo(() => (viewing ? viewing.keys.map((key) => everyone.find((person) => person.key === key) ?? { key, name: '', stories: [] }) : []), [viewing, everyone]);

  if (!data) {
    return error ? (
      <Pressable testID="stories-retry" accessibilityRole="button" onPress={() => setReload((count) => count + 1)} style={themeStyle('components_StoryViewer_action', {}, theme)}>
        <Text style={themeStyle('components_StoryViewer_link', {}, theme)}>{error}. Try again</Text>
      </Pressable>
    ) : null;
  }
  const open = (person: StoryPerson, keys: string[]) => {
    const first = person.stories.findIndex((story) => !seen[story.id]);
    setViewing({ keys, start: { person: keys.indexOf(person.key), story: first < 0 ? 0 : first } });
  };
  const markSeen = (story: StoryCard) => {
    if (seenRef.current[story.id]) return;
    seenRef.current = { ...seenRef.current, [story.id]: story.expiresAt };
    setSeen(seenRef.current);
    void writeSeenStories(seenRef.current);
  };
  const change = (id: string, next: StoryCard | null) => setData((current) => {
    if (!current) return current;
    const update = (stories: StoryCard[]) => stories.flatMap((story) => (story.id !== id ? [story] : next ? [next] : []));
    return { mine: update(current.mine), people: current.people.map((person) => ({ ...person, stories: update(person.stories) })).filter((person) => person.stories.length) };
  });
  const thumb = (stories: StoryCard[]) => stories[stories.length - 1]?.photos[0]?.thumbnailUrl ?? null;
  if (readOnly && !data.mine.length && !people.length) return null;

  return (
    <View testID="stories-row">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={themeStyle('components_StoriesRow_row', {}, theme)}>
        {data.mine.length ? <PersonCircle testID="stories-mine" name="Your Story" label="See your Story" photo={thumb(data.mine)} unseen={false} onPress={() => open(everyone[0], ['mine'])} /> : null}
        {readOnly ? null : (
          <Pressable testID="stories-add" accessibilityRole="button" accessibilityLabel="Post a Story" onPress={() => setComposing(true)} style={themeStyle('components_StoriesRow_person', {}, theme)}>
            <View style={themeStyle('components_StoriesRow_add', {}, theme)}><Icon name="plus" color={theme.colors.linkText} size={26} /></View>
            <Text numberOfLines={1} style={themeStyle('components_StoriesRow_name', { unseen: false }, theme)}>{data.mine.length ? 'Add' : 'Your Story'}</Text>
          </Pressable>
        )}
        {people.map((person) => (
          <PersonCircle key={person.key} testID={`stories-person-${person.key}`} name={person.name} label={`${person.name}'s Story${hasUnseen(person) ? ', new' : ', seen'}`} photo={thumb(person.stories)} unseen={hasUnseen(person)}
            onPress={() => open(person, people.map((entry) => entry.key))} />
        ))}
      </ScrollView>
      {error ? <Text accessibilityLiveRegion="polite" style={themeStyle('components_StoryViewer_error', {}, theme)}>{error}</Text> : null}
      {viewing ? (
        <StoryViewer backendUrl={backendUrl} headers={headers} people={viewed} startAt={viewing.start} lists={lists} readOnly={readOnly}
          onClose={() => setViewing(null)} onSeen={markSeen} onChanged={change}
          onOpenDay={(story) => { setViewing(null); onOpenDay(story); }}
          onBlocked={() => { setViewing(null); setData(null); onAuthorBlocked?.(); setReload((count) => count + 1); }} />
      ) : null}
      {composing ? <StoryComposer activeTripId={activeTripId} backendUrl={backendUrl} headers={headers} lists={lists} onClose={() => setComposing(false)} onPosted={() => { setComposing(false); onPosted?.(); setReload((count) => count + 1); }} /> : null}
    </View>
  );
};

export default StoriesRow;
