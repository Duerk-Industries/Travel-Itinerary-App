import IconText from './IconText';
import { resolveComponentTheme as resolveStyleTheme, themeStyle } from '../theme/theme';

import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useEffect, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import AutoGrowTextInput from './AutoGrowTextInput';
import { useVoiceRecording, type RecordedVoiceNote } from '../hooks/useVoiceRecording';

export type BlogMediaMetadataPatch = { caption: string; tags: string[] };

type Props = {
  item: any;
  canSuggest?: boolean;
  canRecord?: boolean;
  busy?: boolean;
  onSave: (patch: BlogMediaMetadataPatch) => Promise<void>;
  onSuggest?: () => Promise<{ caption?: string }>;
  onTranscribe?: (recording: RecordedVoiceNote) => Promise<{ caption?: string }>;
  textColor?: string;
  mutedColor?: string;
  borderColor?: string;
  backgroundColor?: string;
  styles?: any;
  theme?: any;
};

const BlogMediaMetadataEditor: React.FC<Props> = ({
  item, canSuggest = false, canRecord = false, busy = false, onSave, onSuggest, onTranscribe, textColor: _textColorOverride,
  mutedColor: _mutedColorOverride, borderColor: _borderColorOverride, backgroundColor: _backgroundColorOverride, styles, theme: _providedTheme,
}) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const textColor = _textColorOverride ?? themeStyle('components_BlogMediaMetadataEditor_15', {  }, (theme ?? _styleTheme));
  const mutedColor = _mutedColorOverride ?? themeStyle('components_BlogMediaMetadataEditor_16', {  }, (theme ?? _styleTheme));
  const borderColor = _borderColorOverride ?? themeStyle('components_BlogMediaMetadataEditor_17', {  }, (theme ?? _styleTheme));
  const backgroundColor = _backgroundColorOverride ?? themeStyle('components_BlogMediaMetadataEditor_18', {  }, (theme ?? _styleTheme));
  const accentColor = theme?.colors?.link ?? themeStyle('components_BlogMediaMetadataEditor_19', {  }, (theme ?? _styleTheme));
  const [caption, setCaption] = useState('');
  const [tags, setTags] = useState('');
  const [notice, setNotice] = useState('');
  const { state: recordingState, toggle: toggleRecording } = useVoiceRecording({
    permissionMessage: 'Microphone access is needed to record a caption.',
    onError: setNotice,
    onRecorded: async recording => {
      const result = await onTranscribe?.(recording);
      if (result?.caption) setCaption(result.caption);
      setNotice('Transcribed. Review your caption before saving.');
    },
  });

  useEffect(() => {
    setCaption(String(item?.caption ?? ''));
    setTags(Array.isArray(item?.tags) ? item.tags.join(', ') : '');
    setNotice('');
  }, [item?.assetId, item?.caption, item?.tags]);

  const suggest = async () => {
    if (!onSuggest || busy) return;
    try {
      const result = await onSuggest();
      if (result.caption) setCaption(result.caption);
      setNotice('AI suggestion added as a draft. Review it before saving.');
    } catch (error: any) {
      setNotice(error?.message || 'Unable to suggest text');
    }
  };

  const save = async () => {
    try {
      await onSave({ caption: caption.trim().slice(0, 500), tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean) });
      setNotice('Caption and tags saved.');
    } catch (error: any) {
      setNotice(error?.message || 'Unable to save the caption');
    }
  };

  return (
    <View testID="blog-media-metadata-editor" style={themeStyle('components_BlogMediaMetadataEditor_1', { borderColor: borderColor, backgroundColor: backgroundColor }, (theme ?? _styleTheme))}>
      <Text accessibilityRole="header" style={themeStyle('components_BlogMediaMetadataEditor_2', { textColor: textColor }, (theme ?? _styleTheme))}>
        {item?.mediaKind === 'video' ? 'Video caption' : 'Photo caption'}
      </Text>
      <AutoGrowTextInput
        testID="blog-media-caption-input"
        accessibilityLabel="Caption"
        value={caption}
        onChangeText={(value) => setCaption(value.slice(0, 500))}
        placeholder="Add a caption"
        placeholderTextColor={mutedColor}
        minHeight={38}
        maxLines={6}
        lineHeight={20}
        style={themeStyle('components_BlogMediaMetadataEditor_3', { textColor: textColor, borderColor: borderColor }, (theme ?? _styleTheme))}
      />
      {item?.mediaKind !== 'video' && !caption.trim() && !item?.altText?.trim() && !item?.isDecorative ? (
        <Text style={themeStyle('components_BlogMediaMetadataEditor_13', { mutedColor }, theme)}>
          Optional: A descriptive caption helps people understand the photo.
        </Text>
      ) : null}
      <TextInput
        testID="blog-media-tags-input"
        accessibilityLabel="Tags (optional)"
        value={tags}
        onChangeText={(value) => setTags(value.slice(0, 720))}
        placeholder="Tags (optional, comma-separated)"
        placeholderTextColor={mutedColor}
        style={themeStyle('components_BlogMediaMetadataEditor_4', { textColor: textColor, borderColor: borderColor }, (theme ?? _styleTheme))}
      />
      <View style={themeStyle('components_BlogMediaMetadataEditor_9', {  }, (theme ?? _styleTheme))}>
        <TouchableOpacity testID="blog-media-save-metadata" accessibilityRole="button" accessibilityLabel="Save caption"
          disabled={busy || recordingState !== 'idle'} onPress={save} style={styles?.button}>
          <Text style={styles?.buttonText}>{busy ? 'Saving…' : 'Save caption'}</Text>
        </TouchableOpacity>
        {canSuggest ? (
          <TouchableOpacity testID="blog-media-suggest-metadata" disabled={busy} onPress={suggest} style={[styles?.button, themeStyle('components_BlogMediaMetadataEditor_11', { accentColor: accentColor }, (theme ?? _styleTheme))]}>
            <Text style={styles?.buttonText}>{busy ? 'Working…' : 'Suggest caption with AI'}</Text>
          </TouchableOpacity>
        ) : null}
        {canRecord && onTranscribe ? (
          <TouchableOpacity
            testID="blog-media-record-caption"
            disabled={busy || recordingState === 'processing' || recordingState === 'starting'}
            onPress={() => { setNotice(''); void toggleRecording(); }}
            style={[styles?.button, themeStyle('components_BlogMediaMetadataEditor_12', { recordingState: recordingState, accentColor: accentColor }, (theme ?? _styleTheme))]}
          >
            <IconText style={styles?.buttonText}>
              {recordingState === 'recording' ? '● Stop' : recordingState === 'processing' ? 'Transcribing…' : recordingState === 'starting' ? 'Opening microphone…' : '🎙 Record caption'}
            </IconText>
          </TouchableOpacity>
        ) : null}
      </View>
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={themeStyle('components_BlogMediaMetadataEditor_13', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{notice}</Text>
      ) : null}
    </View>
  );
};

export default BlogMediaMetadataEditor;
