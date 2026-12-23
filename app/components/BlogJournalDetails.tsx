import React, { useState } from 'react';
import { Linking, Pressable, TextInput, View } from 'react-native';
import type { JournalDetails, JournalFact, PublishedJournalFact } from '../../server/src/blog/types';
import { ThemedText as Text } from './ThemedText';
import { themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';

export type JournalChoice = Pick<JournalFact, 'kind' | 'sourceId' | 'label'> & { description?: string };
export const emptyJournalDetails = (): JournalDetails => ({ facts: [], recap: false });
/** What the server accepts: whole minutes and meters, and nothing below zero. A comma works as a decimal point. */
export const parseFactNumber = (field: 'durationMinutes' | 'distanceKm' | 'elevationGainM', text: string): number | undefined => {
  const value = Number(text.trim().replace(',', '.'));
  if (!text.trim() || !Number.isFinite(value) || value < 0) return undefined;
  if (field === 'elevationGainM') return Math.round(value);
  if (value === 0) return undefined;
  return field === 'distanceKm' ? value : Math.max(1, Math.round(value));
};
const factKey = (fact: JournalChoice) => fact.kind + ':' + fact.sourceId;

export function BlogJournalDetailsEditor({ value, choices, onChange }: {
  value: JournalDetails; choices: JournalChoice[]; onChange: (details: JournalDetails) => void;
}) {
  const theme = useAppTheme();
  const [choosing, setChoosing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const updateFact = (index: number, patch: Partial<JournalFact>) =>
    onChange({ ...value, facts: value.facts.map((fact, i) => i === index ? { ...fact, ...patch } : fact) });
  const action = (label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" onPress={onPress} style={themeStyle('publicBlogDayChip', {}, theme)}>
      <Text>{label}</Text>
    </Pressable>
  );
  const available = choices.filter(choice => !value.facts.some(fact => factKey(fact) === factKey(choice)));
  const inputStyle = themeStyle('blogJournalInput', {}, theme);
  const placeholderTextColor = theme.colors.textMuted;
  return (
    <View style={themeStyle('blogJournalDetails', {}, theme)}>
      <Text accessibilityRole="header">Planning facts and recap</Text>
      <Text>Review these fields before sharing them. Editing or removing a fact here leaves the itinerary unchanged.</Text>
      {value.facts.map((fact, index) => (
        <View key={factKey(fact)} style={themeStyle('blogJournalDetails', {}, theme)}>
          {choices.length && !choices.some(choice => factKey(choice) === factKey(fact))
            ? <Text accessibilityRole="alert">This item is no longer in the itinerary, or was cancelled. Remove it to save the note.</Text> : null}
          <TextInput value={fact.label} accessibilityLabel="Shared fact label" placeholder="Shared fact label"
            maxLength={120} onChangeText={label => updateFact(index, { label })} placeholderTextColor={placeholderTextColor} style={inputStyle} />
          <TextInput value={fact.tip ?? ''} accessibilityLabel="Tip" placeholder="Tip (optional)" maxLength={500}
            onChangeText={tip => updateFact(index, { tip })} style={inputStyle} />
          {([
            ['durationMinutes', 'Duration in minutes'],
            ['distanceKm', 'Distance in kilometers'],
            ['elevationGainM', 'Elevation gain in meters'],
          ] as const).map(([field, label]) => (
            <TextInput key={field} defaultValue={fact[field] == null ? '' : String(fact[field])}
              accessibilityLabel={label} placeholder={label} keyboardType="decimal-pad"
              onChangeText={text => updateFact(index, { [field]: parseFactNumber(field, text) })}
              style={inputStyle} />
          ))}
          <TextInput value={fact.routeUrl ?? ''} accessibilityLabel="Public route link" placeholder="Public HTTPS route link (optional)"
            onChangeText={url => updateFact(index, { routeUrl: url.trim() || undefined })} autoCapitalize="none" style={inputStyle} />
          {value.recap && fact.kind === 'activity' ? action(fact.copyable ? 'Remove from copyable places' : 'Let readers copy this place',
            () => updateFact(index, { copyable: !fact.copyable })) : null}
          {action('Remove ' + (fact.label || 'fact'), () => onChange({ ...value, facts: value.facts.filter((_,i) => i !== index) }))}
        </View>
      ))}
      {available.length && value.facts.length < 12 ? action(choosing ? 'Close itinerary choices' : 'Add a fact from itinerary',
        () => { setChoosing(!choosing); setShowAll(false); }) : null}
      {choosing && value.facts.length < 12 ? <>
        {(showAll ? available : available.slice(0,8)).map(({ description, ...choice }) => (
          <View key={factKey(choice)}>
            {action('Add ' + (description || choice.label), () => { onChange({ ...value, facts: [...value.facts,choice] }); setChoosing(false); })}
          </View>
        ))}
        {!showAll && available.length > 8 ? action('Show all itinerary choices', () => setShowAll(true)) : null}
      </> : null}
      {action(value.recap ? 'Remove from recap' : 'Include this note in recap', () => onChange({ ...value, recap: !value.recap }))}
      {value.recap ? <Text>The recap shows this note to its current audience. Review the note and facts before publishing.</Text> : null}
    </View>
  );
}

export function BlogJournalFacts({ facts, expandedInitially = false }: { facts?: PublishedJournalFact[]; expandedInitially?: boolean }) {
  const theme = useAppTheme();
  const [expanded, setExpanded] = useState(expandedInitially);
  if (!facts?.length) return null;
  return (
    <View style={themeStyle('blogJournalDetails', {}, theme)}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        style={themeStyle('publicBlogDayChip', {}, theme)} onPress={() => setExpanded(current => !current)}>
        <Text>{expanded ? 'Hide planning facts' : 'Show planning facts'}</Text>
      </Pressable>
      {expanded ? facts.map((fact,index) => (
        <View key={index} style={themeStyle('blogJournalDetails', {}, theme)}>
          <Text accessibilityRole="header">{fact.label} · {fact.status}</Text>
          {fact.tip ? <Text>{fact.tip}</Text> : null}
          {fact.durationMinutes != null ? <Text>{fact.durationMinutes} min</Text> : null}
          {fact.distanceKm != null ? <Text>{fact.distanceKm} km</Text> : null}
          {fact.elevationGainM != null ? <Text>{fact.elevationGainM} m elevation gain</Text> : null}
          {fact.routeUrl ? <Pressable accessibilityRole="link" onPress={() => { void Linking.openURL(fact.routeUrl!).catch(() => undefined); }}><Text>View route</Text></Pressable> : null}
        </View>
      )) : null}
    </View>
  );
}

