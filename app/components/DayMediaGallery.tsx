// @ts-nocheck
import IconText from './IconText';
import { layoutMetrics, resolveComponentTheme as resolveStyleTheme, themeStyle } from '../theme/theme';



import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Photo mosaic for a day's combined media (every traveler's uploads, not just the current user's).
// Phase 0 of the trip-blog visual redesign (docs/trip-blog-social-prd.md §6.2's gallery + reaction
// badges): replaces the old one-item-at-a-time carousel with a predictable editorial mosaic — 1
// photo full-width, 2 split evenly, 3 one large + two stacked, 4+ one hero + three tiles with a
// "+N" overflow badge on the last one. Each tile opens that photo directly. The viewer can
// navigate to the other photos, including any outside the mosaic.
//
// Cover selection, remove, and metadata editing move from a single "active item" toolbar (the old
// model) to a small per-tile overlay that only appears in edit mode — "edit-mode overlays, not
// permanent controls below the image" per the redesign notes.
import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { BlogMediaPreview } from './BlogMediaPreview';
import BlogMediaMetadataEditor, { type BlogMediaMetadataPatch } from './BlogMediaMetadataEditor';

type DayMediaGalleryProps = {
  items: any[];
  dayDate?: string;
  /** One named mosaic: every photo is part of it, captioned or not. Its photos' own captions show in the viewer. */
  mosaicId?: string;
  coverItemId?: string | null;
  canSetCover?: boolean;
  settingCover?: boolean;
  onSetCover?: (item: any) => void;
  onOpenLightbox?: (item: any) => void;
  tileTestId?: (item: any) => string;
  mosaicFooter?: React.ReactNode;
  canRemove?: boolean;
  removing?: boolean;
  onRemove?: (item: any) => void;
  textColor?: string;
  mutedColor?: string;
  borderColor?: string;
  backgroundColor?: string;
  styles?: any;
  theme?: any;
  canEditMetadata?: boolean;
  canSuggestMetadata?: boolean;
  canRecordCaption?: boolean;
  metadataBusy?: boolean;
  onSaveMetadata?: (item: any, patch: BlogMediaMetadataPatch) => Promise<void>;
  onSuggestMetadata?: (item: any) => Promise<{ caption?: string; altText?: string }>;
  onTranscribeMetadata?: (item: any, recording: { uri: string; mimeType?: string; name?: string }) => Promise<{ caption?: string }>;
  proposedCoverAssetId?: string | null;
  compactControls?: boolean;
  /** The day editor's controls for a photo. Given, every photo is shown, and these replace the tile's own buttons. */
  itemActions?: (item: any) => React.ReactNode;
};

const MOSAIC_HEIGHT = layoutMetrics.DayMediaGallery_MOSAIC_HEIGHT;
const GAP = 4;
const MAX_TILES = 4;

const isAudioItem = (item: any) => item.mediaKind === 'audio' || item.kindKey === 'media.audio';

const DayMediaGallery = ({
  items,
  dayDate,
  mosaicId,
  coverItemId = null,
  canSetCover = false,
  settingCover = false,
  onSetCover = () => {},
  onOpenLightbox = () => {},
  tileTestId = item => `day-media-grid-tile-${item.id}`,
  mosaicFooter,
  canRemove = false,
  removing = false,
  onRemove = () => {},
  textColor,
  mutedColor,
  borderColor,
  backgroundColor,
  styles,
  theme: _providedTheme,
  canEditMetadata = false,
  canSuggestMetadata = false,
  canRecordCaption = false,
  metadataBusy = false,
  onSaveMetadata,
  onSuggestMetadata,
  onTranscribeMetadata,
  proposedCoverAssetId = null,
  compactControls = false,
  itemActions,
}: DayMediaGalleryProps) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const [expandedMetadataItemId, setExpandedMetadataItemId] = useState(null);

  if (!items.length) return null;

  const isCaptioned = (item: any) => typeof item.caption === 'string' && Boolean(item.caption.trim());
  const mosaicItems = items.filter(item => (item.mediaKind === 'photo' || item.kindKey === 'media.photo') && (compactControls || mosaicId || !isCaptioned(item)));
  const standalone = items.filter(item => !mosaicItems.includes(item));
  const arranging = compactControls && Boolean(itemActions);
  const visible = arranging ? mosaicItems : mosaicItems.slice(0, compactControls && mosaicItems.length > 3 ? 2 : MAX_TILES);
  const overflowCount = mosaicItems.length - visible.length;
  const expandedItem = expandedMetadataItemId ? items.find((item) => item.id === expandedMetadataItemId) : null;

  const editRow = (item: any) => {
    const isCover = item.id === coverItemId;
    const showCoverControl = canSetCover && !isAudioItem(item);
    const showMetadata = (canEditMetadata || canRecordCaption) && !isAudioItem(item) && onSaveMetadata;
    if (arranging ? !(showCoverControl && isCover) : !showCoverControl && !canRemove && !showMetadata) return null;
    return (
      <View style={themeStyle('components_DayMediaGallery_1', {  }, (theme ?? _styleTheme))}>
        {showCoverControl && (isCover || !arranging) ? (
          // Every eligible tile always carries a cover control -- either the filled badge marking
          // the current cover, or an outlined button offering to make this the cover -- rather than
          // the old design where the button was simply absent on whichever tile happened to be the
          // cover. That made cover selection look like buttons randomly appearing/disappearing on
          // other tiles after a click, instead of one obvious, consistent toggle per tile.
          isCover ? (
            <View
              testID={`day-media-cover-badge-${item.id}`}
              accessibilityLabel="This is the current cover photo for this day"
              style={themeStyle('components_DayMediaGallery_2', {  }, (theme ?? _styleTheme))}
            >
              <Text style={themeStyle('components_DayMediaGallery_3', {  }, (theme ?? _styleTheme))}>⭐</Text>
              <Text style={themeStyle('components_DayMediaGallery_4', {  }, (theme ?? _styleTheme))}>Cover</Text>
            </View>
          ) : (
            <TouchableOpacity
              testID={`day-media-set-cover-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel="Set as this day's cover photo"
              disabled={settingCover}
              onPress={() => onSetCover(item)}
              style={themeStyle('components_DayMediaGallery_5', {  }, (theme ?? _styleTheme))}
            >
              <IconText style={themeStyle('components_DayMediaGallery_6', {  }, (theme ?? _styleTheme))}>{settingCover ? '…' : '☆'}</IconText>
            </TouchableOpacity>
          )
        ) : null}
        {showMetadata && !arranging ? (
          <TouchableOpacity
            testID={`day-media-edit-details-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel="Edit photo details"
            onPress={() => setExpandedMetadataItemId((current) => (current === item.id ? null : item.id))}
            style={themeStyle('components_DayMediaGallery_7', {  }, (theme ?? _styleTheme))}
          >
            <IconText style={themeStyle('components_DayMediaGallery_8', {  }, (theme ?? _styleTheme))}>✎</IconText>
          </TouchableOpacity>
        ) : null}
        {canRemove && !arranging ? (
          <TouchableOpacity
            testID={`day-media-remove-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel="Remove"
            disabled={removing}
            onPress={() => onRemove(item)}
            style={themeStyle('components_DayMediaGallery_9', {  }, (theme ?? _styleTheme))}
          >
            <IconText style={themeStyle('components_DayMediaGallery_10', {  }, (theme ?? _styleTheme))}>{removing ? '…' : '✕'}</IconText>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  };

  const tile = (item: any, tileHeight: number, isLast: boolean, extraStyle: any = {}) => (
    <View key={item.id} style={[themeStyle('components_DayMediaGallery_11', {  }, (theme ?? _styleTheme)), extraStyle]}>
      <TouchableOpacity
        testID={tileTestId(item)}
        accessibilityRole="button"
        accessibilityLabel={item.altText || item.caption || (item.mediaKind === 'video' ? 'Open video' : 'Open photo')}
        activeOpacity={0.85}
        onPress={() => onOpenLightbox(item)}
      >
        <BlogMediaPreview item={item} backgroundColor={backgroundColor} tileHeight={tileHeight} />
        {isLast && overflowCount > 0 && !compactControls ? (
          <View style={themeStyle('components_DayMediaGallery_12', {  }, (theme ?? _styleTheme))}>
            <Text testID="day-media-overflow-count" style={themeStyle('components_DayMediaGallery_13', {  }, (theme ?? _styleTheme))}>+{overflowCount}</Text>
          </View>
        ) : null}
      </TouchableOpacity>
      {editRow(item)}
      {itemActions?.(item)}
      {item.assetId === proposedCoverAssetId && item.id !== coverItemId ? (
        <View testID={`day-media-cover-proposal-${item.id}`} style={themeStyle('components_DayMediaGallery_14', {  }, (theme ?? _styleTheme))}>
          <IconText style={themeStyle('components_DayMediaGallery_15', {  }, (theme ?? _styleTheme))}>♥ Most-loved</IconText>
        </View>
      ) : null}
    </View>
  );

  // Editorial mosaic (redesign notes §3): 1 = full width, 2 = even split, 3 = one large + two
  // stacked, 4+ = one hero + three tiles with a "+N" overlay on the last.
  const compactGrid = visible.length ? <View style={themeStyle('blogPhotoGrid', { arranging }, theme)}>
    {visible.map(item => tile(item, visible.length === 1 ? 200 : 120, false, themeStyle('blogPhotoGridTile', { arranging }, theme)))}
    {overflowCount > 0 ? <TouchableOpacity testID="day-media-overflow" accessibilityRole="button"
      accessibilityLabel={`Open ${overflowCount} more photos`} onPress={() => onOpenLightbox(mosaicItems[visible.length])}
      style={themeStyle('blogPhotoOverflow', {}, theme)}>
      <Text testID="day-media-overflow-count" style={themeStyle('blogPhotoOverflowText', {}, theme)}>+{overflowCount}</Text>
    </TouchableOpacity> : null}
  </View> : null;
  // Captions of grouped photos are read in the lightbox; a photo on its own has room for one.
  const onlyCaption = compactControls && mosaicItems.length === 1 && isCaptioned(mosaicItems[0]) ? mosaicItems[0] : null;
  const mosaic = compactControls ? compactGrid : !visible.length ? null : visible.length === 1 ? (
    <View>{tile(visible[0], MOSAIC_HEIGHT, true)}</View>
  ) : visible.length === 2 ? (
    <View style={themeStyle('components_DayMediaGallery_16', { GAP: GAP }, (theme ?? _styleTheme))}>
      {tile(visible[0], MOSAIC_HEIGHT, false, themeStyle('components_DayMediaGallery_17', {  }, (theme ?? _styleTheme)))}
      {tile(visible[1], MOSAIC_HEIGHT, true, themeStyle('components_DayMediaGallery_18', {  }, (theme ?? _styleTheme)))}
    </View>
  ) : (
    <View style={themeStyle('components_DayMediaGallery_19', { GAP: GAP, MOSAIC_HEIGHT: MOSAIC_HEIGHT }, (theme ?? _styleTheme))}>
      {tile(visible[0], MOSAIC_HEIGHT, false, themeStyle('components_DayMediaGallery_20', {  }, (theme ?? _styleTheme)))}
      <View style={themeStyle('components_DayMediaGallery_21', { GAP: GAP }, (theme ?? _styleTheme))}>
        {visible.slice(1).map((item, i) =>
          tile(item, (MOSAIC_HEIGHT - GAP * (visible.length - 2)) / (visible.length - 1), i === visible.length - 2, themeStyle('components_DayMediaGallery_22', {  }, (theme ?? _styleTheme)))
        )}
      </View>
    </View>
  );

  return (
    <View style={themeStyle('components_DayMediaGallery_23', {  }, (theme ?? _styleTheme))}>
      {mosaic ? <View testID={`day-photo-mosaic-${mosaicId ?? dayDate ?? 'trip'}`}>{mosaic}{onlyCaption ? <Text testID={`day-media-caption-${onlyCaption.id}`} style={themeStyle('components_DayMediaGallery_25', { mutedColor }, theme)}>{onlyCaption.caption}</Text> : null}{mosaicFooter}</View> : null}
      {standalone.map(item => (
        <View key={item.id} style={themeStyle('components_DayMediaGallery_24', {  }, (theme ?? _styleTheme))}>
          {tile(item, MOSAIC_HEIGHT, false)}
          {isCaptioned(item) ?
            <Text key={item.id} testID={`day-media-caption-${item.id}`} style={themeStyle('components_DayMediaGallery_25', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{item.caption}</Text> : null}
        </View>
      ))}
      {expandedItem ? (
        <BlogMediaMetadataEditor
          item={expandedItem}
          canSuggest={canSuggestMetadata}
          canRecord={canRecordCaption}
          busy={metadataBusy}
          onSave={(patch) => onSaveMetadata(expandedItem, patch)}
          onSuggest={onSuggestMetadata ? () => onSuggestMetadata(expandedItem) : undefined}
          onTranscribe={onTranscribeMetadata ? (recording) => onTranscribeMetadata(expandedItem, recording) : undefined}
          textColor={textColor}
          mutedColor={mutedColor}
          borderColor={borderColor}
          backgroundColor={backgroundColor}
          styles={styles}
          theme={theme}
        />
      ) : null}
    </View>
  );
};

export default DayMediaGallery;
