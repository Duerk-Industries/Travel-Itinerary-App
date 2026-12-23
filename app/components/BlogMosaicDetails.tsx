// A photo mosaic's own caption, which any traveler can edit (docs/implementation_plans/trip-blog-benchmark-implementation.md).
import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { resolveComponentTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';
import AutoGrowTextInput from './AutoGrowTextInput';

export const MOSAIC_CAPTION_MAX = 2000;
type Props = {
  mosaic: { id: string; caption?: string | null };
  canEdit: boolean;
  onSaveCaption: (caption: string) => Promise<void>;
  theme?: AppTheme;
};

const BlogMosaicDetails: React.FC<Props> = ({ mosaic, canEdit, onSaveCaption, theme: provided }) => {
  const ownTheme = useAppTheme();
  const theme = resolveComponentTheme(provided, ownTheme) ?? ownTheme;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const testID = `blog-mosaic-caption-${mosaic.id}`;

  const save = async () => {
    if (draft === null || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSaveCaption(draft.trim());
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the caption');
    } finally { setSaving(false); }
  };
  const link = (id: string, label: string, onPress: () => void) => (
    <TouchableOpacity testID={`${testID}-${id}`} accessibilityRole="button" accessibilityState={{ disabled: saving }} disabled={saving} onPress={onPress}
      style={themeStyle('components_BlogItemAudienceEditor_2', {}, theme)}>
      <Text style={themeStyle('components_BlogItemAudienceEditor_3', {}, theme)}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View>
      {draft !== null && canEdit ? (
        <>
          <AutoGrowTextInput testID={`${testID}-input`} accessibilityLabel="Mosaic caption" value={draft} editable={!saving} maxLength={MOSAIC_CAPTION_MAX}
            onChangeText={setDraft} placeholder="Caption for the whole mosaic" placeholderTextColor={theme.colors.textMuted}
            style={themeStyle('blogJournalInput', {}, theme)} />
          <View style={themeStyle('components_BlogItemAudienceEditor_1', {}, theme)}>
            {link('save', saving ? 'Saving…' : 'Save', () => { void save(); })}
            {link('cancel', 'Cancel', () => { setDraft(null); setError(''); })}
          </View>
        </>
      ) : (
        <>
          {mosaic.caption ? <Text testID={testID} style={themeStyle('blogMosaicCaption', {}, theme)}>{mosaic.caption}</Text> : null}
          {canEdit ? link('edit', mosaic.caption ? 'Edit mosaic caption' : 'Add a mosaic caption', () => setDraft(mosaic.caption ?? '')) : null}
        </>
      )}
      {error ? <Text accessibilityRole="alert" testID={`${testID}-error`} style={themeStyle('components_BlogItemAudienceEditor_5', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default BlogMosaicDetails;
