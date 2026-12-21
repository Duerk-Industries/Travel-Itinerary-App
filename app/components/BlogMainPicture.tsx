import { screenFetch as fetch } from '../cache/screenFetch';
import React, { useEffect, useRef, useState } from 'react';
import { Image, Text, TouchableOpacity, View } from 'react-native';
import type { BlogMainPicture as Picture } from '../../server/src/types';
import { useAccountScopeKey } from '../hooks/useAccountScopeKey';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';
import DialogShell from './DialogShell';

type Photo = { id: string; assetId?: string; primaryUrl?: string; thumbnailUrl?: string; caption?: string; altText?: string; mediaKind?: string };
type Props = { tripId: string; backendUrl: string; headers: Record<string, string>; cover?: Picture | null; photos: Photo[]; canEdit: boolean; styles: React.ComponentProps<typeof DialogShell>['styles']; onChanged: () => void };
function PictureControl({ tripId, backendUrl, headers, cover, photos, canEdit, styles, onChanged }: Props) {
  const s = themeStyle('blogMainPicture', {}, useAppTheme());
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const pending = useRef(false), live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const save = async (assetId: string | null) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(null);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${tripId}/blog/main-picture`, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ assetId }) });
      if (!response.ok) throw new Error('Could not change the main picture. Please try again.');
      if (live.current) { setOpen(false); onChanged(); }
    } catch { if (live.current) setError('Could not change the main picture. Please try again.'); }
    finally { pending.current = false; if (live.current) setBusy(false); }
  };
  return <View style={s.section}>
    {cover?.url ? <Image testID="blog-main-picture" source={{ uri: cover.url }} accessibilityLabel="Blog main picture" style={s.image} resizeMode="cover" /> : null}
    {canEdit ? <TouchableOpacity accessibilityRole="button" testID="blog-change-main-picture" style={styles.button} onPress={() => setOpen(true)}><Text style={styles.buttonText}>Change main picture</Text></TouchableOpacity> : null}
    <DialogShell visible={open && canEdit} title="Main picture" styles={styles} onClose={() => { if (!busy) setOpen(false); }} testID="blog-main-picture-picker">
      <Text style={s.text}>By default, the blog uses the itinerary picture. Choose a different blog photo below, or add photos to the blog first.</Text>
      <TouchableOpacity accessibilityRole="button" disabled={busy} style={styles.button} onPress={() => void save(null)}><Text style={styles.buttonText}>Use itinerary picture</Text></TouchableOpacity>
      <View style={s.photos}>{photos.filter(photo => (photo.primaryUrl || photo.thumbnailUrl) && (!photo.mediaKind || photo.mediaKind === 'photo')).map(photo => <TouchableOpacity key={photo.assetId ?? photo.id} accessibilityRole="button" accessibilityLabel={photo.caption || photo.altText || 'Use this photo as the main picture'} disabled={busy} onPress={() => void save(photo.assetId ?? photo.id)}>
        <Image source={{ uri: photo.thumbnailUrl || photo.primaryUrl }} style={s.thumbnail} />
      </TouchableOpacity>)}</View>
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      <TouchableOpacity accessibilityRole="button" disabled={busy} style={styles.button} onPress={() => setOpen(false)}><Text style={styles.buttonText}>Cancel</Text></TouchableOpacity>
    </DialogShell>
  </View>;
}
export default function BlogMainPicture(props: Props) {
  const scope = useAccountScopeKey(props.backendUrl, props.headers.Authorization ?? props.headers.authorization);
  return <PictureControl key={`${scope}:${props.tripId}`} {...props} />;
}
