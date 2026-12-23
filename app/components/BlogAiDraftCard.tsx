// One day's AI draft, shown on that day before it is posted. Only travelers on the trip ever get it.
import React, { useState } from 'react';
import { Linking, Pressable, TextInput, View } from 'react-native';
import { hitSlop, themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';
import type { AudienceList, BlogAudienceChoice } from '../tabs/audienceLists';
import { formatDateLong } from '../utils/formatDateLong';
import { aiDraftReason, isReadyDraft, type AiDrafts } from '../utils/useAiDrafts';
import { AiDraftPostDialog } from './BlogAiDraftControls';
import BlogRichTextEditor from './BlogRichTextEditor';
import ConfirmDialog from './ConfirmDialog';
import { ThemedText as Text } from './ThemedText';

type Props = {
  ai: AiDrafts; date: string; lists: AudienceList[] | null; styles: Record<string, any>;
  /** Writing the day from Completed items without AI, offered when a draft fails. */
  onWriteFromItinerary?: (date: string) => void;
};

export const hasAiDraftToShow = (ai: AiDrafts, date: string): boolean => {
  const waiting = ai.runDays.get(date)?.status;
  const draft = ai.drafts.get(date);
  return ai.available && (waiting === 'queued' || waiting === 'writing' || isReadyDraft(draft) || draft?.state === 'failed' || draft?.state === 'writing');
};

const BlogAiDraftCard: React.FC<Props> = ({ ai, date, lists, styles, onWriteFromItinerary }) => {
  const theme = useAppTheme();
  const [edit, setEdit] = useState<{ headline: string; body: string; version: number | 'latest' } | null>(null);
  const [asking, setAsking] = useState<'post' | 'redraft' | { deleteVersion: number } | null>(null);
  const [photosChanged, setPhotosChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  // Shown here as well as at the top of the blog, which may be scrolled out of sight.
  const [problem, setProblem] = useState('');
  const draft = ai.drafts.get(date);
  if (!hasAiDraftToShow(ai, date)) return null;

  const waiting = ai.runDays.get(date)?.status;
  const day = formatDateLong(date);
  const working = async (work: () => Promise<(Error & { code?: string }) | null>) => {
    setBusy(true);
    setProblem('');
    try {
      const failure = await work();
      if (failure && failure.code !== 'CONSENT_REQUIRED') setProblem(failure.message);
      return failure;
    } finally { setBusy(false); }
  };
  const problemText = <View accessibilityLiveRegion="polite">{problem ? <Text testID={`ai-draft-problem-${date}`} style={themeStyle('blogAiDraftCheck', {}, theme)}>{problem}</Text> : null}</View>;
  const save = async () => {
    if (!edit) return;
    const failure = await working(() => ai.save(date, edit.version === 'latest' ? draft?.version ?? 0 : edit.version, edit.headline, edit.body));
    if (!failure) setEdit(null);
    else if (failure.code === 'VERSION_CONFLICT') {
      // The latest version is loaded by now. Nothing typed is lost, and nobody's change is replaced unseen.
      setProblem('Someone else changed this draft. Save again to replace their version with yours, or Cancel to see theirs.');
      setEdit((current) => (current ? { ...current, version: 'latest' } : current));
    }
  };
  const locked = busy || ai.offline || ai.posting;
  const button = (id: string, label: string, onPress: () => void, primary = false, disabled = locked) => (
    <Pressable key={id} testID={`ai-draft-${id}-${date}`} accessibilityRole="button" accessibilityLabel={`${label}, ${day}`} disabled={disabled} accessibilityState={{ disabled }} onPress={onPress}
      style={primary ? themeStyle('blogHeaderButton', { dimmed: disabled }, theme) : themeStyle('blogAiDraftSecondary', { dimmed: disabled }, theme)}>
      <Text style={primary ? themeStyle('blogHeaderButtonText', {}, theme) : undefined}>{label}</Text>
    </Pressable>
  );
  const redraft = () => { setAsking(null); void working(() => ai.draftDay(date)); };

  if (!isReadyDraft(draft)) {
    const drafting = waiting === 'queued' || waiting === 'writing' || draft?.state === 'writing';
    return (
      <View testID={`ai-draft-card-${date}`} style={themeStyle('blogAiDraftCard', {}, theme)}>
        <Text tone="muted">{drafting ? (waiting === 'queued' ? 'AI draft: waiting its turn' : 'AI draft: writing…') : 'AI draft: not written'}</Text>
        {drafting ? null : <>
          <Text>{aiDraftReason(draft?.errorCode)}</Text>
          <View style={themeStyle('publicBlogDayNav', {}, theme)}>
            {button('retry', 'Try again', redraft, true)}
            {onWriteFromItinerary ? button('itinerary', 'Write from itinerary', () => onWriteFromItinerary(date)) : null}
            {draft ? button('dismiss', 'Dismiss', () => { void working(() => ai.remove(date, draft.version)); }) : null}
          </View>
        </>}
        {problemText}
      </View>
    );
  }

  const post = async (audience: BlogAudienceChoice) => {
    const failure = await ai.post(draft, audience, photosChanged);
    if (failure?.code === 'PHOTOS_CHANGED') { setPhotosChanged(true); return; }
    setProblem(failure?.message ?? '');
    setAsking(null);
    setPhotosChanged(false);
  };
  return (
    <View testID={`ai-draft-card-${date}`} style={themeStyle('blogAiDraftCard', {}, theme)}>
      <Text tone="muted">AI draft · Only travelers on this trip can see it</Text>
      {edit ? <>
        <TextInput testID={`ai-draft-headline-${date}`} accessibilityLabel="Headline" value={edit.headline} maxLength={200} placeholder="Headline" placeholderTextColor={theme.colors.textMuted}
          onChangeText={(headline) => setEdit((current) => (current ? { ...current, headline } : current))} style={themeStyle('blogJournalInput', {}, theme)} />
        <BlogRichTextEditor testID={`ai-draft-editor-${date}`} value={edit.body} onChangeHTML={(body: string) => setEdit((current) => (current ? { ...current, body } : current))}
          borderColor={theme.colors.border} backgroundColor={theme.colors.surface} textColor={theme.colors.text} />
        <View style={themeStyle('publicBlogDayNav', {}, theme)}>
          {button('save', busy ? 'Saving…' : 'Save', () => { void save(); }, true)}
          {button('cancel', 'Cancel', () => { setEdit(null); setProblem(''); }, false, busy)}
        </View>
      </> : <>
        {draft.headline ? <Text accessibilityRole="header" style={themeStyle('blogAiDraftHeading', {}, theme)}>{draft.headline}</Text> : null}
        <BlogRichTextEditor key={`${date}-${draft.version}`} testID={`ai-draft-body-${date}`} value={draft.body ?? ''} editable={false} backgroundColor={themeStyle('tabs_tripBlog_197', {}, theme)} textColor={theme.colors.text} />
        {draft.needsCheck ? <Text style={themeStyle('blogAiDraftCheck', {}, theme)}>Check the place names. A photo may be from a different day.</Text> : null}
        {draft.sources.length ? (
          <View style={themeStyle('publicBlogDayNav', {}, theme)}>
            <Text tone="muted">Sources:</Text>
            {draft.sources.map((source) => (
              <Pressable key={source.url} accessibilityRole="link" hitSlop={hitSlop.medium} onPress={() => { void Linking.openURL(source.url).catch(() => undefined); }}><Text tone="link">{source.title}</Text></Pressable>
            ))}
          </View>
        ) : null}
        {draft.isRewriting || waiting === 'queued' || waiting === 'writing' ? <Text tone="muted">Writing a new version. This one stays until it’s ready.</Text>
          : draft.errorCode ? <Text tone="muted">{`No new version. ${aiDraftReason(draft.errorCode)}`}</Text>
            : draft.newPhotoCount ? <Text tone="muted">{`${draft.newPhotoCount} new ${draft.newPhotoCount === 1 ? 'photo' : 'photos'} since this was written.`}</Text> : null}
        <View style={themeStyle('publicBlogDayNav', {}, theme)}>
          {button('post', 'Post', () => setAsking('post'), true, locked || draft.isRewriting)}
          {button('edit', 'Edit', () => setEdit({ headline: draft.headline ?? '', body: draft.body ?? '', version: draft.version }))}
          {draft.canRedraft ? button('redraft', 'Redraft', () => (draft.editedByPerson ? setAsking('redraft') : redraft()), false, locked || draft.isRewriting) : null}
          {button('delete', 'Delete', () => setAsking({ deleteVersion: draft.version }))}
        </View>
      </>}
      {problemText}
      {asking === 'post' ? (
        <AiDraftPostDialog title="Post this draft?" message={`It becomes an entry on ${day}, under your name.`} confirmLabel={photosChanged ? 'Post anyway' : 'Post'}
          warning={photosChanged ? 'A photo this draft describes has been removed or is no longer shared. Read the draft again before posting.' : draft.needsCheck ? 'Check the place names first. A photo may be from a different day.' : undefined}
          lists={lists} styles={styles} busy={ai.posting} testID="ai-draft-post" onPost={(audience) => { void post(audience); }} onClose={() => { setAsking(null); setPhotosChanged(false); }} />
      ) : null}
      <ConfirmDialog visible={asking === 'redraft'} title="Replace this draft?" message="Someone has edited it. A new version will replace their changes." confirmLabel="Redraft" styles={styles} useNativeModal
        testID="ai-draft-redraft-confirm" onConfirm={redraft} onCancel={() => setAsking(null)} />
      {asking && typeof asking === 'object' ? <ConfirmDialog visible title="Delete this draft?" message="It’s removed for every traveler. AI Draft won’t write this day again unless you ask it to." styles={styles} useNativeModal busy={busy}
        testID="ai-draft-delete-confirm" onConfirm={() => { void working(() => ai.remove(date, asking.deleteVersion)).finally(() => setAsking(null)); }} onCancel={() => setAsking(null)} /> : null}
    </View>
  );
};

export default BlogAiDraftCard;
