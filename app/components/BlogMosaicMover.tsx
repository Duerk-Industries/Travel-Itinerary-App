// Puts one of your photos into one of your mosaics for the same day, or a new one.
// Only mosaics shared with the same people are offered: moving a photo never changes who sees it.
import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { resolveComponentTheme, themeStyle, type AppTheme } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';

type Mosaic = { id: string; caption?: string | null };
type Props = {
  mosaics: Mosaic[];
  /** null starts a new mosaic. */
  onMove: (mosaicId: string | null) => Promise<void>;
  theme?: AppTheme;
};

const BlogMosaicMover: React.FC<Props> = ({ mosaics, onMove, theme: provided }) => {
  const ownTheme = useAppTheme();
  const theme = resolveComponentTheme(provided, ownTheme) ?? ownTheme;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const move = async (id: string | null) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await onMove(id); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to move this photo'); }
    finally { setBusy(false); }
  };
  const chip = (id: string | null, label: string) => (
    <TouchableOpacity key={id ?? 'new'} testID={`blog-mosaic-move-${id ?? 'new'}`} accessibilityRole="button" accessibilityLabel={`Move to ${label}`}
      accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => { void move(id); }} style={themeStyle('components_BlogAudiencePicker_3', { selected: false }, theme)}>
      <Text numberOfLines={1} style={themeStyle('components_BlogAudiencePicker_4', { selected: false }, theme)}>{label}</Text>
    </TouchableOpacity>
  );
  return (
    <View testID="blog-mosaic-mover" style={themeStyle('components_BlogAudiencePicker_1', {}, theme)}>
      <Text style={themeStyle('components_BlogAudiencePicker_5', {}, theme)}>Move to a mosaic</Text>
      <View style={themeStyle('components_BlogAudiencePicker_2', {}, theme)}>
        {mosaics.map((mosaic, index) => chip(mosaic.id, mosaic.caption?.trim().slice(0, 40) || `Mosaic ${index + 1}`))}
        {chip(null, 'New mosaic')}
      </View>
      {error ? <Text accessibilityRole="alert" style={themeStyle('components_BlogItemAudienceEditor_5', {}, theme)}>{error}</Text> : null}
    </View>
  );
};

export default BlogMosaicMover;
