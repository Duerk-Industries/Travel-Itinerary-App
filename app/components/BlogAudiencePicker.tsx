import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Who sees a blog post or photo: everyone, Trip Followers (all, or chosen lists), or travelers only
// (docs/social-feed-and-stories-plan.md, step 4).
import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { DEFAULT_BLOG_AUDIENCE, type AudienceList, type BlogAudienceChoice } from '../tabs/audienceLists';

type Props = {
  value: BlogAudienceChoice;
  onChange: (next: BlogAudienceChoice) => void;
  /** The author's lists; null while lists are switched off, so nothing suggests making one. */
  lists: AudienceList[] | null;
  disabled?: boolean;
  theme?: AppTheme;
  testID?: string;
  /** Replaces the explanation under a choice, where it means something slightly different. */
  hints?: Partial<Record<BlogAudienceChoice['audience'], string>>;
};

const OPTIONS: Array<{ audience: BlogAudienceChoice['audience']; label: string; hint: string }> = [
  { audience: 'public', label: 'Everyone', hint: 'Travelers, Trip Followers, and anyone who opens the blog while it is public.' },
  { audience: 'followers', label: 'Followers', hint: 'Travelers and every Trip Follower. Never shown on the public blog.' },
  { audience: 'travelers', label: 'Travelers only', hint: 'Only people on this trip.' },
];

const BlogAudiencePicker: React.FC<Props> = ({ value: _value, onChange, lists: _lists, disabled = false, theme: _providedTheme, testID = 'blog-audience', hints }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme) ?? _styleTheme;
  const value = _value?.audience ? _value : DEFAULT_BLOG_AUDIENCE;
  const lists = Array.isArray(_lists) ? _lists : [];
  // An id can outlive its list. Only lists that still exist count, so what is shown is what is saved.
  const chosen = value.audienceListIds.filter((id) => lists.some((list) => list.id === id));

  const chip = (key: string, label: string, selected: boolean, role: 'radio' | 'checkbox', onPress: () => void, locked = false) => (
    <TouchableOpacity key={key} testID={`${testID}-${key}`} accessibilityRole={role} accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled: disabled || locked }} disabled={disabled || locked} onPress={onPress}
      style={themeStyle('components_BlogAudiencePicker_3', { selected }, theme)}>
      <Text style={themeStyle('components_BlogAudiencePicker_4', { selected }, theme)}>{label}</Text>
    </TouchableOpacity>
  );
  const toggle = (id: string) => {
    // The last list can't be switched off by itself: that would quietly mean every follower.
    if (chosen.length === 1 && chosen[0] === id) return;
    onChange({ audience: 'followers', audienceListIds: chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id] });
  };

  return (
    <View testID={testID} style={themeStyle('components_BlogAudiencePicker_1', {}, theme)}>
      <Text style={themeStyle('components_BlogAudiencePicker_5', {}, theme)}>Who can see this</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Who can see this" style={themeStyle('components_BlogAudiencePicker_2', {}, theme)}>
        {OPTIONS.map((option) => chip(option.audience, option.label, value.audience === option.audience, 'radio',
          () => { if (value.audience !== option.audience) onChange({ audience: option.audience, audienceListIds: [] }); }))}
      </View>
      {value.audience === 'followers' && lists.length ? (
        <View style={themeStyle('components_BlogAudiencePicker_2', {}, theme)}>
          {chip('all-followers', 'All followers', !chosen.length, 'checkbox', () => onChange({ audience: 'followers', audienceListIds: [] }), !chosen.length)}
          {lists.map((list) => chip(`list-${list.id}`, list.name, chosen.includes(list.id), 'checkbox', () => toggle(list.id), chosen.length === 1 && chosen[0] === list.id))}
        </View>
      ) : null}
      <Text testID={`${testID}-hint`} style={themeStyle('components_BlogAudiencePicker_6', {}, theme)}>
        {value.audience === 'followers' && chosen.length
          ? 'Travelers, and only the Trip Followers on these lists. Nobody is told that a list is used.'
          : hints?.[value.audience] ?? OPTIONS.find((option) => option.audience === value.audience)?.hint}
        {value.audience === 'followers' && _lists && !lists.length ? ' To choose only some, make a list in Account → Privacy.' : ''}
      </Text>
    </View>
  );
};

export default BlogAudiencePicker;
