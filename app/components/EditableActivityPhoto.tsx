import React, { useEffect, useState } from 'react';
import { Platform, Text, TouchableOpacity, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import ActivityPhoto, { type ActivityImage } from './ActivityPhoto';
import ConfirmDialog from './ConfirmDialog';
import { convertImageToJpeg, isHeicMimeType } from '../utils/heicToJpeg';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';

export type ActivityPhotoImage = ActivityImage | null;
/** Where the picture came from: found by name, the traveler's own, or removed by a traveler. */
export type ActivityPhotoSource = 'suggested' | 'custom' | 'removed' | null;

type Props = {
  activityId: string;
  name: string;
  image: ActivityPhotoImage | undefined;
  photoSource?: ActivityPhotoSource;
  backendUrl: string;
  headers?: Record<string, string>;
  /** Travelers on the trip can change the photo; followers only see it. */
  canEdit: boolean;
  styles: Record<string, any>;
  testID?: string;
  onChanged?: (image: ActivityPhotoImage, photoSource: ActivityPhotoSource) => void;
};

/**
 * An activity's photo with the controls to change it. The photo found by the activity's name can be wrong for a
 * generic name, so a traveler can upload their own, remove it, or go back to the suggested one.
 */
export default function EditableActivityPhoto({ activityId, name, image, photoSource = null, backendUrl, headers, canEdit, styles, testID, onChanged }: Props) {
  const _styleTheme = useStyleTheme();
  const [current, setCurrent] = useState<{ image: ActivityPhotoImage; source: ActivityPhotoSource }>({ image: image ?? null, source: photoSource });
  const [busy, setBusy] = useState<null | 'upload' | 'remove' | 'suggested'>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  // A reload of the activity brings the server's latest choice.
  useEffect(() => { setCurrent({ image: image ?? null, source: photoSource }); }, [image?.url, photoSource]);

  const base = `${backendUrl}/api/activities/${encodeURIComponent(activityId)}/photo`;
  const apply = (data: any) => {
    const next = { image: data?.image ?? null, source: (data?.photoSource ?? null) as ActivityPhotoSource };
    setCurrent(next);
    onChanged?.(next.image, next.source);
  };
  const send = async (kind: 'upload' | 'remove' | 'suggested', request: () => Promise<Response>, failure: string): Promise<boolean> => {
    setBusy(kind);
    setError(null);
    try {
      const response = await request();
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setError(data.error || failure); return false; }
      apply(data);
      return true;
    } catch {
      setError(failure);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const upload = async () => {
    if (busy) return;
    setError(null);
    try {
      if (Platform.OS !== 'web') {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) { setError('Allow photo library access in Settings to choose a photo.'); return; }
      }
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85, preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      let uri = asset.uri;
      let mimeType = asset.mimeType || 'image/jpeg';
      if (isHeicMimeType(mimeType, asset.fileName)) {
        const converted = await convertImageToJpeg(uri);
        if (!converted) { setError('Please choose a JPEG, PNG or WebP photo.'); return; }
        uri = converted;
        mimeType = 'image/jpeg';
      }
      const form = new FormData();
      if (Platform.OS === 'web') form.append('image', await (await fetch(uri)).blob(), asset.fileName ?? 'photo.jpg');
      else form.append('image', { uri, name: asset.fileName ?? 'photo.jpg', type: mimeType } as any);
      // FormData sets its own multipart Content-Type.
      const uploadHeaders = Object.fromEntries(Object.entries(headers ?? {}).filter(([key]) => key.toLowerCase() !== 'content-type'));
      await send('upload', () => fetch(base, { method: 'PUT', headers: uploadHeaders, body: form }), 'Unable to save the photo. Please try again.');
    } catch {
      setError('Unable to open your photos. Please try again.');
    }
  };

  const remove = async () => {
    if (await send('remove', () => fetch(base, { method: 'DELETE', headers }), 'Unable to remove the photo. Please try again.')) setConfirmingRemove(false);
  };
  const useSuggested = () => send('suggested', () => fetch(`${base}/suggested`, { method: 'POST', headers }), 'Unable to restore the suggested photo. Please try again.');

  const prefix = testID ?? `activity-photo-${activityId}`;
  const link = (label: string, onPress: () => void, id: string, accessibilityLabel: string) => (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={accessibilityLabel} disabled={Boolean(busy)} onPress={onPress} testID={`${prefix}-${id}`}>
      <Text style={styles.linkText}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View>
      <ActivityPhoto image={current.image} name={name} testID={testID} />
      {canEdit ? (
        <View style={themeStyle('components_EditableActivityPhoto_actions', {}, _styleTheme)}>
          {link(busy === 'upload' ? 'Saving…' : current.image ? 'Change photo' : 'Add photo', upload, 'change', current.image ? `Change the photo for ${name}` : `Add a photo for ${name}`)}
          {current.image ? link('Remove photo', () => { setError(null); setConfirmingRemove(true); }, 'remove', `Remove the photo for ${name}`) : null}
          {current.source === 'custom' || current.source === 'removed'
            ? link(busy === 'suggested' ? 'Restoring…' : 'Use suggested photo', () => { void useSuggested(); }, 'suggested', `Use the suggested photo for ${name}`)
            : null}
        </View>
      ) : null}
      {error && !confirmingRemove ? <Text accessibilityRole="alert" style={styles.helperText} testID={`${prefix}-error`}>{error}</Text> : null}
      {confirmingRemove ? <ConfirmDialog
        visible
        useNativeModal
        title="Remove this photo?"
        message={current.source === 'custom'
          ? 'Your photo is deleted, and the activity shows no picture. You can add another or use the suggested photo later.'
          : 'The activity shows no picture for everyone on the trip. You can add your own or use the suggested photo later.'}
        confirmLabel="Remove"
        busy={busy === 'remove'}
        busyLabel="Removing…"
        errorMessage={error}
        onConfirm={() => { void remove(); }}
        onCancel={() => { if (busy !== 'remove') setConfirmingRemove(false); }}
        styles={styles}
        testID={`${prefix}-remove-confirm`}
      /> : null}
    </View>
  );
}
