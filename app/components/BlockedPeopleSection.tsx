import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Account → Privacy: the people this person blocked, with Unblock (docs/social-feed-and-stories-plan.md,
// step 1). Who blocked *them* is never shown.
import React, { useEffect, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { fetchBlockedPeople, unblockPerson, type BlockedPerson } from '../tabs/safety';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  styles: Record<string, any>;
  theme: AppTheme;
};

const BlockedPeopleSection: React.FC<Props> = ({ backendUrl, headers, styles, theme: _providedTheme }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const [people, setPeople] = useState<BlockedPerson[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await fetchBlockedPeople(backendUrl, headers);
        if (!cancelled) setPeople(list);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Unable to load the people you blocked');
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl]);

  const unblock = async (person: BlockedPerson) => {
    setBusyId(person.userId);
    setError('');
    try {
      await unblockPerson(backendUrl, headers, person.userId);
      setPeople((current) => current.filter((entry) => entry.userId !== person.userId));
    } catch (err: any) {
      setError(err?.message || 'Unable to unblock this person');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View testID="blocked-people-section">
      <Text style={styles.modalLabel}>Blocked people</Text>
      <Text style={themeStyle('components_BlockedPeopleSection_1', {  }, (theme ?? _styleTheme))}>
        You and the people you block don't see each other's trip blog posts, photos, comments or reactions, and they can't follow your trips.
        Trips you're both on stay shared. Unblocking shows their posts again but doesn't restore follows.
      </Text>
      {loaded && !people.length && !error ? (
        <Text testID="blocked-people-empty" style={styles.helperText}>You haven't blocked anyone.</Text>
      ) : null}
      {people.map((person) => (
        <View key={person.userId} testID={`blocked-person-${person.userId}`} style={themeStyle('components_BlockedPeopleSection_2', {  }, (theme ?? _styleTheme))}>
          <Text style={themeStyle('components_BlockedPeopleSection_3', {  }, (theme ?? _styleTheme))}>{person.displayName}</Text>
          <TouchableOpacity
            testID={`blocked-person-unblock-${person.userId}`}
            accessibilityRole="button"
            accessibilityLabel={`Unblock ${person.displayName}`}
            disabled={busyId === person.userId}
            onPress={() => { void unblock(person); }}
          >
            <Text style={themeStyle('components_BlockedPeopleSection_4', {  }, (theme ?? _styleTheme))}>{busyId === person.userId ? 'Unblocking…' : 'Unblock'}</Text>
          </TouchableOpacity>
        </View>
      ))}
      {error ? <Text style={themeStyle('components_BlockedPeopleSection_5', {  }, (theme ?? _styleTheme))}>{error}</Text> : null}
    </View>
  );
};

export default BlockedPeopleSection;
