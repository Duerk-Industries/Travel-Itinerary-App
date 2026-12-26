import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Shows an author who can see one of their posts or photos, and lets them change it. Nothing changes
// until Save, so passing through "Followers" on the way to a list never shows it to all of them.
import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import BlogAudiencePicker from './BlogAudiencePicker';
import { audienceOf, describeAudience, type AudienceList, type BlogAudienceChoice } from '../tabs/audienceLists';

type Props = {
  item: { audience?: string | null; audienceListIds?: string[] };
  lists: AudienceList[] | null;
  onSave: (next: BlogAudienceChoice) => Promise<void>;
  theme?: AppTheme;
  testID?: string;
  openOnMount?: boolean;
};

const BlogItemAudienceEditor: React.FC<Props> = ({ item, lists, onSave, theme: _providedTheme, testID = 'blog-item-audience', openOnMount = false }) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme) ?? _styleTheme;
  const [draft, setDraft] = useState<BlogAudienceChoice | null>(() => openOnMount ? audienceOf(item) : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const current = audienceOf(item);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError('');
    try {
      await onSave(draft);
      setDraft(null);
    } catch (err: any) {
      setError(err?.message || 'Unable to change who sees this');
    } finally {
      setSaving(false);
    }
  };
  const link = (id: string, label: string, onPress: () => void) => (
    <TouchableOpacity testID={`${testID}-${id}`} accessibilityRole="button" accessibilityState={{ disabled: saving }} disabled={saving} onPress={onPress}
      style={themeStyle('components_BlogItemAudienceEditor_2', {}, theme)}>
      <Text style={themeStyle('components_BlogItemAudienceEditor_3', {}, theme)}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View testID={testID}>
      {draft ? <BlogAudiencePicker testID={`${testID}-picker`} value={draft} onChange={setDraft} lists={lists} disabled={saving} theme={theme} /> : null}
      <View style={themeStyle('components_BlogItemAudienceEditor_1', {}, theme)}>
        {draft ? (
          <>
            {link('save', saving ? 'Saving…' : 'Save', () => { void save(); })}
            {link('cancel', 'Cancel', () => { setDraft(null); setError(''); })}
          </>
        ) : (
          <>
            <Text testID={`${testID}-summary`} style={themeStyle('components_BlogItemAudienceEditor_4', {}, theme)}>Visible to: {describeAudience(current, lists ?? [])}</Text>
            {link('change', 'Change', () => setDraft(current))}
          </>
        )}
      </View>
      {error ? <Text testID={`${testID}-error`} style={themeStyle('components_BlogItemAudienceEditor_5', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default BlogItemAudienceEditor;
