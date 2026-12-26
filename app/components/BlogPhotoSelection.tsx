import React, { useEffect, useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import type { PhotoBatch } from '../../server/src/blog/photoBatch';
import { sameBlogAudience, type BlogAudienceChoice } from '../tabs/audienceLists';
import { themeStyle, type AppTheme } from '../theme/theme';
import DateField from './DateField';
import DialogShell from './DialogShell';
import IconText from './IconText';
import { ThemedText as Text } from './ThemedText';

export type SelectableBlogPhoto = {
  id: string; itemId: string; caption?: string | null; altText?: string | null;
  thumbnailUrl?: string | null; sharing: BlogAudienceChoice;
};
export type PhotoMoveMosaic = { id: string; caption?: string | null; sharing: BlogAudienceChoice };

type Props = {
  date: string; firstDay?: string; lastDay?: string; photos: SelectableBlogPhoto[]; mosaics: PhotoMoveMosaic[];
  canGroup: boolean; loadMosaics: (date: string) => Promise<PhotoMoveMosaic[]>;
  onApply: (batch: PhotoBatch) => Promise<void>; styles: Record<string, any>; theme: AppTheme;
};

// Matches the batch limit enforced by the blog media API.
const MAX_PHOTOS = 30;

function PhotoSelectionDialog({ date, firstDay, lastDay, photos, mosaics, canGroup, loadMosaics, onApply, styles, theme, onClose }: Props & { onClose: () => void }) {
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [step, setStep] = useState<'select' | 'move' | 'delete'>('select');
  const [targetDate, setTargetDate] = useState(date);
  const [destination, setDestination] = useState('day');
  const [targetMosaics, setTargetMosaics] = useState<PhotoMoveMosaic[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = photos.filter((photo) => selection.includes(photo.id));
  const sharing = selected[0]?.sharing;
  const canShareMosaic = Boolean(canGroup && sharing && selected.every((photo) => sameBlogAudience(sharing, photo.sharing)));
  const candidates = (targetDate === date ? mosaics : targetMosaics)
    .filter((mosaic) => sharing && sameBlogAudience(sharing, mosaic.sharing));
  const existing = candidates.find((mosaic) => mosaic.id === destination);

  useEffect(() => {
    if (step !== 'move' || !canShareMosaic || !targetDate || targetDate === date) return;
    let current = true;
    void loadMosaics(targetDate).then((items) => {
      if (current) setTargetMosaics(items);
    }).catch(() => {
      if (current) setError('Could not load mosaics for that day. You can still move photos to the day’s grid.');
    });
    return () => { current = false; };
  }, [step, date, targetDate, canShareMosaic, loadMosaics]);

  const apply = async (action: 'delete' | 'move', target: 'day' | 'new_mosaic' | 'mosaic' = 'day') => {
    if (busy || !selected.length) return;
    const selectionProps = { sourceDate: date, photos: selected.map(({ id, itemId }) => ({ id, itemId })) };
    const batch: PhotoBatch = action === 'delete' ? { ...selectionProps, action } : {
      ...selectionProps, action, date: step === 'select' ? date : targetDate, destination: target,
      ...(target === 'mosaic' && existing ? { mosaicId: existing.id } : {}),
    };
    setBusy(true);
    setError('');
    try { await onApply(batch); onClose(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not organize these photos.'); }
    finally { setBusy(false); }
  };

  const button = (label: string, press: () => void, disabled = false, testID?: string) => (
    <Pressable accessibilityRole="button" testID={testID} disabled={busy || disabled} onPress={press}
      style={themeStyle('blogAiDraftSecondary', { dimmed: busy || disabled }, theme)}><Text>{label}</Text></Pressable>
  );
  const choice = (id: string, label: string) => (
    <Pressable key={id} accessibilityRole="radio" accessibilityState={{ selected: destination === id }} disabled={busy}
      onPress={() => { setDestination(id); setError(''); }}
      style={themeStyle('blogPhotoSelectionTile', { selected: destination === id }, theme)}>
      <Text>{label}</Text>
    </Pressable>
  );
  const back = () => { setError(''); setStep('select'); };
  const countLabel = `${selected.length} ${selected.length === 1 ? 'photo' : 'photos'}`;
  return (
    <DialogShell visible title={step === 'delete' ? `Delete ${countLabel}?` : step === 'move' ? `Move ${countLabel}` : 'Select photos'}
      styles={styles} onClose={() => { if (!busy) onClose(); }} testID={`blog-photo-selection-${date}`}>
      {step === 'select' ? <>
        <Text accessibilityLiveRegion="polite">{`${selected.length} selected`}</Text>
        <View style={themeStyle('publicBlogDayNav', {}, theme)}>
          {canGroup ? button('Make mosaic', () => void apply('move', 'new_mosaic'), selected.length < 2 || !canShareMosaic, 'blog-photos-group') : null}
          {button('Move', () => { setError(''); setStep('move'); }, !selected.length, 'blog-photos-move')}
          {button('Delete', () => { setError(''); setStep('delete'); }, !selected.length, 'blog-photos-delete')}
          {button('Cancel', onClose)}
        </View>
        {selected.length > 1 && canGroup && !canShareMosaic ? <Text>Photos must have the same audience to share a mosaic.</Text> : null}
        <View style={themeStyle('blogPhotoSelectionGrid', {}, theme)}>
          {photos.map((photo, index) => {
            const checked = selection.includes(photo.id);
            return <Pressable key={photo.id} testID={`blog-photo-select-${photo.id}`} accessibilityRole="checkbox"
              accessibilityLabel={photo.altText || photo.caption || `Photo ${index + 1}`} accessibilityState={{ checked }}
              style={themeStyle('blogPhotoSelectionTile', { selected: checked, photo: true }, theme)}
              disabled={busy} onPress={() => {
                setError('');
                if (!checked && selection.length >= MAX_PHOTOS) {
                  setError(`Select up to ${MAX_PHOTOS} photos at a time.`);
                  return;
                }
                setSelection((current) => checked ? current.filter((id) => id !== photo.id) : [...current, photo.id]);
              }}>
              {photo.thumbnailUrl ? <Image source={{ uri: photo.thumbnailUrl }} resizeMode="cover" style={themeStyle('blogPhotoSelectionImage', {}, theme)} /> : null}
              <IconText numberOfLines={1}>{`${checked ? '✓ ' : ''}${photo.caption || photo.altText || `Photo ${index + 1}`}`}</IconText>
            </Pressable>;
          })}
        </View>
      </> : null}
      {step === 'delete' ? <>
        <Text>These photos will be removed from the trip blog for everyone.</Text>
        <View style={themeStyle('publicBlogDayNav', {}, theme)}>
          {button(busy ? 'Deleting…' : 'Delete photos', () => void apply('delete'), false, 'blog-photos-confirm-delete')}
          {button('Back', back)}
        </View>
      </> : null}
      {step === 'move' ? <>
        <Text>Destination day</Text>
        <DateField value={targetDate} minDate={firstDay} maxDate={lastDay} styles={styles} theme={theme}
          accessibilityLabel="Destination day" testID="blog-photos-destination-day" disabled={busy}
          onChange={(next) => { setTargetDate(next); setDestination('day'); setTargetMosaics([]); setError(''); }} />
        <View accessibilityRole="radiogroup" accessibilityLabel="Photo destination" style={themeStyle('publicBlogDayNav', {}, theme)}>
          {choice('day', 'Day’s main photo grid')}
          {canShareMosaic ? choice('new_mosaic', 'New mosaic') : null}
          {canShareMosaic ? candidates.map((mosaic, index) => choice(mosaic.id, mosaic.caption || `Mosaic ${index + 1}`)) : null}
        </View>
        <View style={themeStyle('publicBlogDayNav', {}, theme)}>
          {button(busy ? 'Moving…' : 'Move photos', () => void apply('move', existing ? 'mosaic' : destination === 'new_mosaic' ? 'new_mosaic' : 'day'),
            !targetDate || (destination !== 'day' && !canShareMosaic), 'blog-photos-confirm-move')}
          {button('Back', back)}
        </View>
      </> : null}
      {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    </DialogShell>
  );
}

export default function BlogPhotoSelection(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Pressable accessibilityRole="button" testID={`blog-select-photos-${props.date}`} onPress={() => setOpen(true)}
      style={themeStyle('blogAiDraftSecondary', {}, props.theme)}><Text>Select photos</Text></Pressable>
    {open ? <PhotoSelectionDialog {...props} onClose={() => setOpen(false)} /> : null}
  </>;
}
