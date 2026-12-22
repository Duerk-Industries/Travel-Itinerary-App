import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Account → Privacy: named lists of your Trip Followers, to show a blog post or photo to only some of
// them (docs/social-feed-and-stories-plan.md, step 4). Hidden while audience lists are switched off.
import React, { useEffect, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import ConfirmDialog from './ConfirmDialog';
import IconText from './IconText';
import {
  createAudienceList, deleteAudienceList, fetchAudienceListSettings, renameAudienceList, setPersonOnAudienceList,
  type AudienceList, type AudienceListSettings,
} from '../tabs/audienceLists';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  styles: Record<string, any>;
  theme: AppTheme;
  /** The Account page's card style; the section draws its own card so nothing shows while it is hidden. */
  cardStyle?: any;
};

const NAME_MAX = 40;
const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`;

const AudienceListsSection: React.FC<Props> = ({ backendUrl, headers, styles, theme: _providedTheme, cardStyle }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme) ?? _styleTheme;
  const [settings, setSettings] = useState<AudienceListSettings | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [rename, setRename] = useState('');
  const [deleting, setDeleting] = useState<AudienceList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetchAudienceListSettings(backendUrl, headers)
      .then((result) => {
        if (cancelled) return;
        if (!result) setEnabled(false);
        else setSettings(result);
      })
      .catch((err: any) => { if (!cancelled) setError(err?.message || 'Unable to load your lists'); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl]);

  if (!enabled) return null;

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await run();
    } catch (err: any) {
      setError(err?.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };
  const updateLists = (update: (lists: AudienceList[]) => AudienceList[]) =>
    setSettings((current) => (current ? { ...current, lists: update(current.lists) } : current));

  const create = () => act(async () => {
    const list = await createAudienceList(backendUrl, headers, newName.trim());
    updateLists((lists) => [...lists, list]);
    setNewName('');
    setOpenId(list.id);
    setRename(list.name);
  });
  const saveName = (list: AudienceList) => act(async () => {
    const name = rename.trim();
    await renameAudienceList(backendUrl, headers, list.id, name);
    updateLists((lists) => lists.map((item) => (item.id === list.id ? { ...item, name } : item)));
  });
  const togglePerson = (list: AudienceList, userId: string) => act(async () => {
    const on = !list.memberUserIds.includes(userId);
    await setPersonOnAudienceList(backendUrl, headers, list.id, userId, on);
    updateLists((lists) => lists.map((item) => (item.id !== list.id ? item
      : { ...item, memberUserIds: on ? [...item.memberUserIds, userId] : item.memberUserIds.filter((id) => id !== userId) })));
  });
  const remove = (list: AudienceList) => act(async () => {
    const { postsNowTravelersOnly: count } = await deleteAudienceList(backendUrl, headers, list.id);
    updateLists((lists) => lists.filter((item) => item.id !== list.id));
    setDeleting(null);
    setNotice(count
      ? `List deleted. ${count} ${count === 1 ? 'post or photo that used only this list is' : 'posts or photos that used only this list are'} now visible to travelers only.`
      : 'List deleted.');
  });

  const button = (testID: string, label: string, onPress: () => void, disabled = false, danger = false) => (
    <TouchableOpacity testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy || disabled }}
      disabled={busy || disabled} onPress={onPress} style={themeStyle('components_AudienceListsSection_4', {}, theme)}>
      <Text style={themeStyle('components_AudienceListsSection_5', { danger, disabled: busy || disabled }, theme)}>{label}</Text>
    </TouchableOpacity>
  );
  const input = (testID: string, value: string, onChangeText: (next: string) => void, label: string) => (
    <TextInput testID={testID} accessibilityLabel={label} placeholder={label} placeholderTextColor={theme.colors.textMuted} value={value} onChangeText={onChangeText}
      maxLength={NAME_MAX} style={themeStyle('components_AudienceListsSection_6', {}, theme)} />
  );

  const manage = (list: AudienceList) => {
    const choices = (settings?.people ?? []).filter((person) => person.trips.length || list.memberUserIds.includes(person.userId));
    return (
      <View testID={`audience-list-manage-${list.id}`} style={themeStyle('components_AudienceListsSection_7', {}, theme)}>
        <View style={themeStyle('components_AudienceListsSection_3', {}, theme)}>
          {input(`audience-list-rename-${list.id}`, rename, setRename, 'List name')}
          {button(`audience-list-rename-save-${list.id}`, 'Rename', () => { void saveName(list); }, !rename.trim() || rename.trim() === list.name)}
        </View>
        {!choices.length ? <Text style={styles.helperText}>Nobody follows your trips yet. People who join with a trip's follow code can be added here.</Text> : null}
        {choices.map((person) => {
          const on = list.memberUserIds.includes(person.userId);
          return (
            <TouchableOpacity key={person.userId} testID={`audience-list-person-${list.id}-${person.userId}`} accessibilityRole="checkbox" accessibilityLabel={person.displayName}
              accessibilityState={{ checked: on, disabled: busy }} disabled={busy} onPress={() => { void togglePerson(list, person.userId); }}
              style={themeStyle('components_AudienceListsSection_8', {}, theme)}>
              <IconText style={themeStyle('components_AudienceListsSection_9', { on }, theme)}>{on ? '✓' : ' '}</IconText>
              <View style={themeStyle('components_AudienceListsSection_10', {}, theme)}>
                <Text style={themeStyle('components_AudienceListsSection_2', {}, theme)}>{person.displayName}</Text>
                <Text style={themeStyle('components_AudienceListsSection_1', {}, theme)}>
                  {person.trips.length ? `Follows ${person.trips.slice(0, 2).join(', ')}${person.trips.length > 2 ? ` and ${person.trips.length - 2} more` : ''}` : 'No longer follows your trips'}
                </Text>
              </View>
            </TouchableOpacity>
          );
        })}
        {button(`audience-list-delete-${list.id}`, 'Delete list', () => setDeleting(list), false, true)}
      </View>
    );
  };

  return (
    <View testID="audience-lists-section" style={cardStyle}>
      <Text style={styles.modalLabel}>Audience lists</Text>
      <Text style={themeStyle('components_AudienceListsSection_1', {}, theme)}>
        Group your Trip Followers, then show a trip blog post or photo to one group only. Your lists are private: nobody is told that a list exists or that they are on it. Everyone traveling on the trip still sees every post.
      </Text>
      {settings && !settings.lists.length ? <Text testID="audience-lists-empty" style={styles.helperText}>You don't have any lists yet.</Text> : null}
      {settings?.lists.map((list) => (
        <View key={list.id} testID={`audience-list-${list.id}`} style={themeStyle('components_AudienceListsSection_11', {}, theme)}>
          <View style={themeStyle('components_AudienceListsSection_3', {}, theme)}>
            <View style={themeStyle('components_AudienceListsSection_10', {}, theme)}>
              <Text style={themeStyle('components_AudienceListsSection_2', {}, theme)}>{list.name}</Text>
              <Text style={themeStyle('components_AudienceListsSection_1', {}, theme)}>{people(list.memberUserIds.length)}</Text>
            </View>
            {button(`audience-list-edit-${list.id}`, openId === list.id ? 'Done' : 'Edit', () => { setOpenId(openId === list.id ? null : list.id); setRename(list.name); })}
          </View>
          {openId === list.id ? manage(list) : null}
        </View>
      ))}
      {settings && settings.lists.length < settings.limits.lists ? (
        <View style={themeStyle('components_AudienceListsSection_3', {}, theme)}>
          {input('audience-list-new-name', newName, setNewName, 'New list name, such as Family')}
          {button('audience-list-create', 'Create', () => { void create(); }, !newName.trim())}
        </View>
      ) : null}
      {settings && settings.lists.length >= settings.limits.lists ? <Text style={styles.helperText}>You have the most lists allowed ({settings.limits.lists}).</Text> : null}
      {notice ? <Text testID="audience-lists-notice" accessibilityLiveRegion="polite" style={themeStyle('components_AudienceListsSection_2', {}, theme)}>{notice}</Text> : null}
      {error && !deleting ? <Text testID="audience-lists-error" accessibilityLiveRegion="polite" style={themeStyle('components_AudienceListsSection_12', {}, theme)}>{error}</Text> : null}
      <ConfirmDialog
        visible={!!deleting}
        useNativeModal
        testID="audience-list-delete-dialog"
        title={`Delete "${deleting?.name ?? ''}"?`}
        message="Posts and photos shared with only this list become visible to travelers only. They are never shown to more people."
        confirmLabel="Delete list"
        onConfirm={() => { if (deleting) void remove(deleting); }}
        onCancel={() => { setDeleting(null); setError(''); }}
        busy={busy}
        busyLabel="Deleting…"
        errorMessage={error || null}
        styles={styles}
      />
    </View>
  );
};

export default AudienceListsSection;
