// @ts-nocheck
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// @ts-nocheck
// Rich-text (WYSIWYG) editor for Trip Blog entries, backed by @10play/tentap-editor
// (TipTap/ProseMirror under a WebView on native, an iframe shim on web via
// @10play/react-native-web-webview — see metro.shared.cjs for the web resolver
// aliases this depends on). One component, one HTML output format, on every
// platform the app runs on — matching the "co-located per tab" convention isn't
// possible for a genuinely shared editor widget, so this lives in app/components/
// like the other cross-tab UI (LodgingForm, ConfirmDialog, etc.).
//
// Content is stored/exchanged as an HTML string, matching blog_item.body in the
// existing schema — no changes needed server-side.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useEditorBridge, RichText, Toolbar, DEFAULT_TOOLBAR_ITEMS, TenTapStartKit, CoreBridge } from '@10play/tentap-editor';
import BlogRichTextView from './BlogRichTextView';
import VoiceNoteRecorder from './VoiceNoteRecorder';
import type { RecordedVoiceNote } from '../hooks/useVoiceRecording';
import { ThemedText as Text } from './ThemedText';

type Props = {
  value: string;
  onChangeHTML?: (html: string) => void;
  onTranscribe?: (recording: RecordedVoiceNote) => Promise<string>;
  editable?: boolean;
  minHeight?: number;
  borderColor?: string;
  backgroundColor?: string;
  textColor?: string;
  testID?: string;
  onPressText?: () => void;
  autoFocus?: boolean;
};

const BlogRichTextEditable = ({
  value,
  onChangeHTML,
  onTranscribe,
  editable = true,
  minHeight = 160,
  borderColor: _borderColorOverride,
  backgroundColor: _backgroundColorOverride,
  textColor: _textColorOverride,
  testID,
  autoFocus = false,
}: Props) => {
  const _styleTheme = useStyleTheme();
  const borderColor = _borderColorOverride ?? themeStyle('components_BlogRichTextEditor_4', {  }, _styleTheme);
  const backgroundColor = _backgroundColorOverride ?? themeStyle('components_BlogRichTextEditor_5', {  }, _styleTheme);
  const textColor = _textColorOverride ?? themeStyle('components_BlogRichTextEditor_6', {  }, _styleTheme);
  const [dictationError, setDictationError] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // theme.webview.backgroundColor (below) only paints the WebView/iframe's own background — it
  // doesn't touch the actual document text color, which TipTap otherwise renders in its default
  // black regardless of the app's light/dark theme (illegible against a dark background). Rather
  // than fix that up after the fact with injectCSS (which leaves a brief flash of black text
  // before the post-mount effect lands), configure the color into CoreBridge's CSS at bridge
  // creation time so the WebView never paints the wrong color to begin with. This — like
  // `theme`/`initialContent` below — is only read once at mount; a color that needs to update on
  // an already-mounted editor (e.g. a live light/dark toggle) requires remounting via `key`,
  // same as the existing content-refresh caveat below.
  const bridgeExtensions = useMemo(
    () => [
      ...TenTapStartKit,
      CoreBridge.configureCSS(
        `body, .ProseMirror, .ProseMirror p, .ProseMirror li, .ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4, .ProseMirror h5, .ProseMirror h6, .ProseMirror blockquote { color: ${textColor}; } .ProseMirror { caret-color: ${textColor}; }`
      ),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // initialContent is only read once by the bridge on mount; changing `value`
  // afterward (e.g. after a save/reload) intentionally does not re-sync the
  // live document — that would clobber in-progress edits. Callers that need
  // to show fresh content (switching which item is being edited, or a
  // read-only viewer whose underlying data changed) should remount via `key`.
  const editor = useEditorBridge({
    editable,
    autofocus: autoFocus,
    avoidIosKeyboard: true,
    dynamicHeight: !editable,
    initialContent: value || '',
    bridgeExtensions,
    theme: {
      webview: themeStyle('components_BlogRichTextEditor_1', { backgroundColor: backgroundColor }, _styleTheme),
      toolbar: { toolbarBody: themeStyle('components_BlogRichTextEditor_2', { backgroundColor: backgroundColor, borderColor: borderColor }, _styleTheme) },
    },
    onChange: async () => {
      if (!onChangeHTML) return;
      const html = await editor.getHTML();
      onChangeHTML(html);
    },
  });

  return (
    <View
      testID={testID}
      style={themeStyle('components_BlogRichTextEditor_3', { editable: editable, borderColor: borderColor, backgroundColor: backgroundColor, minHeight: minHeight }, _styleTheme)}
    >
      <RichText editor={editor} />
      {editable ? <Toolbar editor={editor} items={DEFAULT_TOOLBAR_ITEMS} /> : null}
      {editable && onTranscribe ? <View>
        <VoiceNoteRecorder label="Dictate text" testID={testID ? `${testID}-dictate` : undefined} processingLabel="Transcribing…"
          style={themeStyle('blogDayTarget', {}, _styleTheme)} textStyle={themeStyle('blogPublicationText', {}, _styleTheme)}
          onError={setDictationError} onRecorded={async recording => {
            setDictationError('');
            const text = await onTranscribe(recording);
            if (!text || !mounted.current) return;
            const previous = await editor.getHTML();
            if (!mounted.current) return;
            const paragraphs = text.split(/\r?\n/).filter(line => line.trim()).map(line =>
              `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`,
            ).join('');
            const html = (previous === '<p></p>' ? '' : previous) + paragraphs;
            editor.setContent(html, { emitUpdate: false });
            onChangeHTML?.(html);
          }} />
        {dictationError ? <Text accessibilityRole="alert">{dictationError}</Text> : null}
      </View> : null}
    </View>
  );
};

// Read-only notes render as plain React Native text sized to their content. The WebView editor
// can't auto-size under Expo (tentap's content-height listener is a no-op there), so a read-only
// one kept a fixed frame with blank space under short notes. Editing still uses the real editor.
const BlogRichTextEditor = (props: Props) =>
  props.editable === false ? (
    <BlogRichTextView html={props.value} textColor={props.textColor} testID={props.testID} onPressText={props.onPressText} />
  ) : (
    <BlogRichTextEditable {...props} />
  );

export default BlogRichTextEditor;
