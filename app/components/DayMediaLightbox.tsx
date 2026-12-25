// @ts-nocheck
import IconText from './IconText';
import { layoutMetrics, resolveComponentTheme as resolveStyleTheme, themeStyle } from '../theme/theme';



import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// Opens the selected day photo at full size. The grid remains available through Back to all photos.
// Videos use the shared media player.
import React, { useEffect, useRef, useState } from 'react';
import { Image, Platform, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import DialogShell from './DialogShell';
import BlogItemAudienceEditor from './BlogItemAudienceEditor';
import type { AudienceList, BlogAudienceChoice } from '../tabs/audienceLists';
import { BlogMediaPreview } from './BlogMediaPreview';
import BlogReactionBar from './BlogReactionBar';
import BlogCommentThread from './BlogCommentThread';
import ReportContentButton from './ReportContentButton';
import type { ReportReason } from '../tabs/safety';

type DayMediaLightboxProps = {
  visible: boolean;
  initialAssetId?: string | null;
  items: any[];
  onClose: () => void;
  dayDate?: string;
  styles?: any;
  textColor?: string;
  mutedColor?: string;
  borderColor?: string;
  backgroundColor?: string;
  // Remove — same contract as DayMediaGallery. The gallery only shows 4 tiles, so for a day with
  // more media this dialog is the only place to delete the rest.
  canRemove?: boolean;
  removing?: boolean;
  onRemove?: (item: any) => void;
  // Individual photo engagement. The reaction bar follows the selection.
  canEngage?: boolean;
  canReact?: boolean;
  renderPhotoReaction?: (item: any) => React.ReactNode;
  getEngagementSummary?: (assetId: string) => any;
  onToggleReaction?: (targetKind: 'asset', targetId: string, emoji: string) => Promise<void>;
  onReactionError?: (message: string) => void;
  theme?: any;
  // Phase 4 (B2) — the comment rail (PRD §6.5: "a right rail on wide screens and a bottom sheet
  // on narrow ones"). All of this is optional so a caller that hasn't wired up useBlogComments yet
  // simply gets no rail at all, the same additive-only contract the engagement props above use.
  currentUserId?: string | null;
  canModerate?: boolean;
  audienceLabel?: string | null;
  getComments?: (assetId: string) => any[];
  onPostComment?: (assetId: string, body: string, parentCommentId?: string | null) => Promise<any>;
  onEditComment?: (commentId: string, body: string) => Promise<void>;
  onDeleteComment?: (commentId: string) => Promise<void>;
  onReportComment?: (commentId: string, reason: ReportReason) => Promise<void>;
  // Blocking a comment's author, and reporting a photo someone else uploaded. Both optional.
  onBlockCommentAuthor?: (userId: string, displayName: string) => Promise<void>;
  onReportAsset?: (assetId: string, reason: ReportReason) => Promise<void>;
  onHideComment?: (commentId: string) => Promise<void>;
  onUnhideComment?: (commentId: string) => Promise<void>;
  onShowEarlierReplies?: (commentId: string) => Promise<void>;
  onCommentError?: (message: string) => void;
  // Who sees the photo. Shown on your own photos only; omitted while choosing an audience is off.
  audienceLists?: AudienceList[] | null;
  onChangeAudience?: (item: any, next: BlogAudienceChoice) => Promise<void>;
  /** Editing controls for the open photo: its caption, or which mosaic it is in. */
  renderEditor?: (item: any) => React.ReactNode;
};

// PRD §6.5's breakpoint is expressed elsewhere in this feature as "mobile (< 700px)" (§6.9) — reused
// here rather than inventing a second breakpoint for the same rail/sheet decision.
const WIDE_LAYOUT_MIN_WIDTH = layoutMetrics.DayMediaLightbox_WIDE_LAYOUT_MIN_WIDTH;

const DayMediaLightbox = ({
  visible, items, onClose, dayDate, initialAssetId = null, styles, textColor, mutedColor, borderColor: _borderColorOverride, backgroundColor,
  canRemove = false, removing = false, onRemove = () => {},
  canEngage = false, canReact = canEngage, getEngagementSummary, onToggleReaction, onReactionError, renderPhotoReaction, theme: _providedTheme,
  currentUserId = null, canModerate = false, audienceLabel = null, getComments,
  onPostComment, onEditComment, onDeleteComment, onReportComment, onBlockCommentAuthor, onReportAsset, onHideComment, onUnhideComment,
  onShowEarlierReplies, onCommentError, audienceLists = null, onChangeAudience, renderEditor,
}: DayMediaLightboxProps) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const borderColor = _borderColorOverride ?? themeStyle('components_DayMediaLightbox_32', {  }, (theme ?? _styleTheme));
  const mediaId = (item: any) => item.assetId ?? item.id;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { setSelectedId(visible ? initialAssetId : null); }, [visible, initialAssetId]);
  const { width, height } = useWindowDimensions();
  const isPhoto = (item: any) => item?.mediaKind === 'photo' || item?.kindKey === 'media.photo';
  const expandedItem = items.find(item => mediaId(item) === selectedId);
  const sequence = isPhoto(expandedItem) ? items.filter(isPhoto) : items;
  const expandedIndex = expandedItem ? sequence.indexOf(expandedItem) : -1;
  const move = (direction: number) => {
    const next = expandedIndex + direction;
    if (expandedIndex >= 0 && next >= 0 && next < sequence.length) setSelectedId(mediaId(sequence[next]));
  };
  useEffect(() => {
    if (!visible || expandedIndex < 0 || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && (event.target.closest('input, textarea, select, video, [contenteditable=true]'))) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        move(event.key === 'ArrowLeft' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, expandedIndex, items]);
  const wideLayout = width >= WIDE_LAYOUT_MIN_WIDTH;

  const close = () => {
    setSelectedId(null);
    onClose();
  };


  return (
    <DialogShell scrollable={Boolean(expandedItem)}
      visible={visible}
      title={dayDate ? `Photos & videos — ${dayDate}` : 'Photos & videos'}
      styles={styles ?? { sectionTitle: themeStyle('publicBlogDayIndexTitle', {}, theme) }}
      onClose={close}
      useNativeModal
      overlayStyle={themeStyle('dayMediaBackdrop', {}, theme)}
      cardStyle={themeStyle('components_DayMediaLightbox_1', {}, (theme ?? _styleTheme))}
    >
      {expandedItem ? (
        <View style={themeStyle('components_DayMediaLightbox_2', { wideLayout: wideLayout }, (theme ?? _styleTheme))}>
          <View style={themeStyle('components_DayMediaLightbox_3', { wideLayout: wideLayout }, (theme ?? _styleTheme))}>
            <View style={themeStyle('components_DayMediaLightbox_4', {  }, (theme ?? _styleTheme))}>
              <TouchableOpacity accessibilityRole="button" onPress={() => setSelectedId(null)}>
                <Text style={themeStyle('components_DayMediaLightbox_5', { textColor: textColor }, (theme ?? _styleTheme))}>‹ Back to all photos</Text>
              </TouchableOpacity>
              {canRemove ? (
                <TouchableOpacity
                  testID={`day-media-lightbox-remove-expanded-${expandedItem.id}`}
                  accessibilityRole="button"
                  disabled={removing}
                  onPress={() => { onRemove(expandedItem); setSelectedId(null); }}
                  style={themeStyle('components_DayMediaLightbox_6', {  }, (theme ?? _styleTheme))}
                >
                  <Text style={themeStyle('components_DayMediaLightbox_7', {  }, (theme ?? _styleTheme))}>{removing ? 'Removing…' : 'Remove'}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <View testID="day-media-swipe-surface"
              onTouchStart={({ nativeEvent }) => {
                const point = nativeEvent.touches?.[0];
                touch.current = nativeEvent.touches?.length === 1 && point ? { x: point.pageX ?? nativeEvent.pageX, y: point.pageY ?? nativeEvent.pageY } : null;
              }}
              onTouchCancel={() => { touch.current = null; }}
              onTouchEnd={({ nativeEvent }) => {
                const start = touch.current;
                touch.current = null;
                if (!start) return;
                const point = nativeEvent.changedTouches?.[0] ?? nativeEvent;
                const dx = point.pageX - start.x;
                const dy = point.pageY - start.y;
                if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) move(dx < 0 ? 1 : -1);
              }}
            >
              {isPhoto(expandedItem) ? (
                <Image testID="day-media-full-photo" source={{ uri: expandedItem.primaryUrl || expandedItem.thumbnailUrl }}
                  accessibilityLabel={expandedItem.altText || expandedItem.caption || 'Trip photo'}
                  style={themeStyle('dayMediaFullPhoto', { height }, theme)} resizeMode="contain" />
              ) : <BlogMediaPreview item={expandedItem} backgroundColor={backgroundColor} />}
            </View>
            {sequence.length > 1 ? (
              <View style={themeStyle('components_DayMediaLightbox_4', {}, theme)}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Previous photo" testID="day-media-previous"
                  disabled={expandedIndex === 0} style={themeStyle('dayMediaNavButton', { disabled: expandedIndex === 0 }, theme)} onPress={() => move(-1)}>
                  <Text style={themeStyle('publicBlogDayChipText', {}, theme)}>Previous</Text>
                </TouchableOpacity>
                <Text accessibilityLiveRegion="polite" style={themeStyle('publicBlogDayChipText', {}, theme)}>{expandedIndex + 1} of {sequence.length}</Text>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Next photo" testID="day-media-next"
                  disabled={expandedIndex === sequence.length - 1} style={themeStyle('dayMediaNavButton', { disabled: expandedIndex === sequence.length - 1 }, theme)} onPress={() => move(1)}>
                  <Text style={themeStyle('publicBlogDayChipText', {}, theme)}>Next</Text>
                </TouchableOpacity>
              </View>
            ) : null}
            {expandedItem.caption ? <Text style={themeStyle('components_DayMediaLightbox_8', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{expandedItem.caption}</Text> : null}
            {renderEditor ? <React.Fragment key={`editor-${mediaId(expandedItem)}`}>{renderEditor(expandedItem)}</React.Fragment> : null}
            {/* A mosaic's photos are shared with whoever the mosaic is, which is changed there. */}
            {onChangeAudience && !expandedItem.isGalleryMember && currentUserId && expandedItem.authorUserId === currentUserId ? (
              <BlogItemAudienceEditor key={`audience-${expandedItem.id}`} testID={`lightbox-audience-${expandedItem.assetId}`} item={expandedItem} lists={audienceLists}
                onSave={(next) => onChangeAudience(expandedItem, next)} theme={theme} />
            ) : null}
            {onReportAsset && expandedItem.assetId && currentUserId && (expandedItem.uploaderUserId ?? expandedItem.authorUserId) !== currentUserId ? (
              <ReportContentButton
                key={`report-${expandedItem.assetId}`}
                testID={`lightbox-report-${expandedItem.assetId}`}
                label={expandedItem.mediaKind === 'video' ? 'Report video' : 'Report photo'}
                onReport={(reason) => onReportAsset(expandedItem.assetId, reason)}
                textColor={textColor ?? theme.colors.text}
                mutedColor={mutedColor ?? theme.colors.textMuted}
                borderColor={borderColor}
                theme={theme}
              />
            ) : null}
            {renderPhotoReaction ? renderPhotoReaction(expandedItem) : canReact && getEngagementSummary && onToggleReaction ? (
              <View style={themeStyle('components_DayMediaLightbox_9', {  }, (theme ?? _styleTheme))}>
                <BlogReactionBar
                  testID={`lightbox-reactions-${expandedItem.assetId}`}
                  targetKind="asset"
                  targetId={expandedItem.assetId}
                  summary={getEngagementSummary(expandedItem.assetId)}
                  canEngage={canReact}
                  onToggle={onToggleReaction}
                  onError={onReactionError}
                  textColor={textColor}
                  mutedColor={mutedColor}
                  theme={theme}
                />
              </View>
            ) : null}
          </View>
          {getComments ? (
            <View
              testID="lightbox-comment-rail"
              style={[
                themeStyle('components_DayMediaLightbox_10', { wideLayout: wideLayout, borderColor: borderColor }, (theme ?? _styleTheme)),
                wideLayout ? themeStyle('components_DayMediaLightbox_11', {  }, (theme ?? _styleTheme)) : themeStyle('components_DayMediaLightbox_12', {  }, (theme ?? _styleTheme)),
              ]}
            >
              <ScrollView scrollPolicy="dialog" style={themeStyle('components_DayMediaLightbox_13', { wideLayout: wideLayout }, (theme ?? _styleTheme))}>
                <Text accessibilityRole="header" style={themeStyle('dayMediaCommentsHeading', { textColor }, theme)}>Comments</Text>
                <BlogCommentThread
                  testID={`lightbox-comments-${expandedItem.assetId}`}
                  comments={getComments(expandedItem.assetId)}
                  targetKind="asset"
                  targetId={expandedItem.assetId}
                  audienceLabel={audienceLabel}
                  commentSubmitLabel="Post comment"
                  currentUserId={currentUserId}
                  canModerate={canModerate}
                  canEngage={canEngage}
                  onPostTopLevel={(body) => onPostComment?.(expandedItem.assetId, body)}
                  onReply={(parentCommentId, body) => onPostComment?.(expandedItem.assetId, body, parentCommentId)}
                  onEdit={(commentId, body) => onEditComment?.(commentId, body) ?? Promise.resolve()}
                  onDelete={(commentId) => onDeleteComment?.(commentId) ?? Promise.resolve()}
                  onReport={(commentId, reason) => onReportComment?.(commentId, reason) ?? Promise.resolve()}
                  onBlock={onBlockCommentAuthor}
                  onHide={(commentId) => onHideComment?.(commentId) ?? Promise.resolve()}
                  onUnhide={(commentId) => onUnhideComment?.(commentId) ?? Promise.resolve()}
                  onShowEarlierReplies={onShowEarlierReplies}
                  onError={onCommentError ?? (() => {})}
                  textColor={textColor}
                  mutedColor={mutedColor}
                  borderColor={borderColor}
                  backgroundColor={backgroundColor}
                  styles={styles}
                  theme={theme}
                />
              </ScrollView>
            </View>
          ) : null}
        </View>
      ) : (
        <ScrollView scrollPolicy="dialog" style={themeStyle('components_DayMediaLightbox_14', {  }, (theme ?? _styleTheme))}>
          {canRemove ? (
            <IconText style={themeStyle('components_DayMediaLightbox_15', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Tap ✕ on a photo to remove it from this day.</IconText>
          ) : null}
          <View style={themeStyle('components_DayMediaLightbox_16', {  }, (theme ?? _styleTheme))}>
            {items.map((item) => {
              const summary = getEngagementSummary?.(item.assetId);
              return (
              // Wrapper View so the Remove control is a *sibling* of the tap target, not nested
              // inside it — nested Touchables don't reliably deliver the inner press on web.
              <View key={mediaId(item)} style={themeStyle('components_DayMediaLightbox_17', {  }, (theme ?? _styleTheme))}>
              <TouchableOpacity
                testID={`day-media-tile-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={item.kindKey === 'media.video' ? 'Play video' : item.kindKey === 'media.audio' ? 'Play voice note' : 'View photo'}
                onPress={() => setSelectedId(mediaId(item))}
                style={themeStyle('components_DayMediaLightbox_18', { backgroundColor: backgroundColor, borderColor: borderColor }, (theme ?? _styleTheme))}
              >
                {item.kindKey === 'media.audio' ? (
                  <View style={themeStyle('components_DayMediaLightbox_19', {  }, (theme ?? _styleTheme))}><IconText style={themeStyle('components_DayMediaLightbox_20', {  }, (theme ?? _styleTheme))}>🎙</IconText><Text style={themeStyle('components_DayMediaLightbox_21', { textColor: textColor }, (theme ?? _styleTheme))}>Voice note</Text></View>
                ) : <Image source={{ uri: item.thumbnailUrl || item.primaryUrl }} style={themeStyle('components_DayMediaLightbox_22', {  }, (theme ?? _styleTheme))} resizeMode="cover" />}
                {item.kindKey === 'media.video' ? (
                  <View style={themeStyle('components_DayMediaLightbox_23', {  }, (theme ?? _styleTheme))}>
                    <IconText style={themeStyle('components_DayMediaLightbox_24', {  }, (theme ?? _styleTheme))}>▶️</IconText>
                  </View>
                ) : null}
                {canReact && summary && summary.reactionTotal > 0 ? (
                  <View
                    testID={`day-media-tile-reaction-badge-${item.id}`}
                    style={themeStyle('components_DayMediaLightbox_25', {  }, (theme ?? _styleTheme))}
                  >
                    <IconText style={themeStyle('components_DayMediaLightbox_26', {  }, (theme ?? _styleTheme))}>❤️</IconText>
                    <Text style={themeStyle('components_DayMediaLightbox_27', {  }, (theme ?? _styleTheme))}>{summary.reactionTotal}</Text>
                  </View>
                ) : null}
              </TouchableOpacity>
              {canRemove ? (
                <TouchableOpacity
                  testID={`day-media-lightbox-remove-${item.id}`}
                  accessibilityRole="button"
                  accessibilityLabel="Remove this photo"
                  disabled={removing}
                  onPress={() => onRemove(item)}
                  style={themeStyle('components_DayMediaLightbox_28', {  }, (theme ?? _styleTheme))}
                >
                  <IconText style={themeStyle('components_DayMediaLightbox_29', {  }, (theme ?? _styleTheme))}>{removing ? '…' : '✕'}</IconText>
                </TouchableOpacity>
              ) : null}
              </View>
              );
            })}
          </View>
        </ScrollView>
      )}
      <TouchableOpacity
        accessibilityRole="button"
        onPress={close}
        style={[styles?.button, themeStyle('components_DayMediaLightbox_30', { styles: styles, backgroundColor: backgroundColor }, (theme ?? _styleTheme))]}
      >
        <Text style={[styles?.buttonText, themeStyle('components_DayMediaLightbox_31', { textColor: textColor, styles: styles }, (theme ?? _styleTheme))]}>Close</Text>
      </TouchableOpacity>
    </DialogShell>
  );
};

export default DayMediaLightbox;
