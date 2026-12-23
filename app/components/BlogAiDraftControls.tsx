// AI Draft in the trip blog header: the button, how a run is going, Post all, and the one-time permission.
import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { hitSlop, themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';
import { PRIVATE_BLOG_AUDIENCE, type AudienceList, type BlogAudienceChoice } from '../tabs/audienceLists';
import type { AiDraftChoices, AiDrafts } from '../utils/useAiDrafts';
import BlogAudiencePicker from './BlogAudiencePicker';
import DialogShell from './DialogShell';
import IconText from './IconText';
import { ThemedText as Text } from './ThemedText';

const LOCATION_CHOICES: Array<{ key: keyof AiDraftChoices; label: string; hint: string }> = [
  { key: 'useSavedLocations', label: 'Use locations already saved with my photos', hint: 'Helps match a photo to a place on your itinerary.' },
  { key: 'keepLocations', label: 'Keep the location of photos I add from now on', hint: 'Used for drafts only. It doesn’t change what maps show.' },
  { key: 'lookupPlaces', label: 'Look up nearby places on Wikipedia', hint: 'Sends an approximate location, within about 100 meters. Places near where you stayed are never looked up.' },
];

export const AiDraftLocationChoices: React.FC<{ value: AiDraftChoices; onChange: (next: AiDraftChoices) => void; disabled?: boolean }> = ({ value, onChange, disabled = false }) => {
  const theme = useAppTheme();
  return <>{LOCATION_CHOICES.map(({ key, label, hint }) => (
    <Pressable key={key} testID={`ai-draft-choice-${key}`} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityHint={hint} aria-checked={value[key]}
      accessibilityState={{ checked: value[key], disabled }} disabled={disabled} onPress={() => onChange({ ...value, [key]: !value[key] })} style={themeStyle('blogAiDraftChoice', { dimmed: disabled }, theme)}>
      <IconText style={themeStyle('blogAiDraftCheckbox', {}, theme)}>{value[key] ? '☑' : '☐'}</IconText>
      <View style={themeStyle('blogAiDraftChoiceText', {}, theme)}><Text>{label}</Text><Text tone="muted">{hint}</Text></View>
    </Pressable>
  ))}</>;
};

const NO_CHOICES: AiDraftChoices = { useSavedLocations: false, keepLocations: false, lookupPlaces: false };

const PermissionDialog: React.FC<{ ai: AiDrafts; styles: Record<string, any> }> = ({ ai, styles }) => {
  const theme = useAppTheme();
  const [choices, setChoices] = useState<AiDraftChoices | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const value = choices ?? NO_CHOICES;
  const allow = async () => {
    setBusy(true);
    setError('');
    const problem = await ai.allow(value);
    setBusy(false);
    if (problem) setError(problem);
  };
  return (
    <DialogShell visible={ai.permissionOpen} title="Let AI draft your blog?" styles={styles} testID="ai-draft-permission" onClose={busy ? () => undefined : ai.closePermission}>
      <Text>We’ll send small copies of photos whose uploaders have agreed, relevant trip activities, and any place information you choose to include to our AI provider. Drafts stay in the trip blog for travelers to review before posting.</Text>
      <Text style={themeStyle('blogAiDraftHeading', {}, theme)}>Photo locations (optional)</Text>
      <AiDraftLocationChoices value={value} onChange={setChoices} disabled={busy} />
      <Text tone="muted">You can change this any time in Account, under Privacy.</Text>
      {error ? <Text accessibilityLiveRegion="polite">{error}</Text> : null}
      <View style={themeStyle('publicBlogDayNav', {}, theme)}>
        <Pressable testID="ai-draft-allow" accessibilityRole="button" disabled={busy} onPress={() => void allow()} style={themeStyle('blogHeaderButton', { dimmed: busy }, theme)}>
          <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>{busy ? 'Starting…' : 'Allow and draft'}</Text>
        </Pressable>
        <Pressable testID="ai-draft-not-now" accessibilityRole="button" disabled={busy} onPress={ai.closePermission} style={themeStyle('publicBlogDayChip', {}, theme)}><Text>Not now</Text></Pressable>
      </View>
    </DialogShell>
  );
};

/** Choosing who sees what is posted. Always starts at travelers only. */
export const AiDraftPostDialog: React.FC<{ title: string; message?: string; warning?: string; confirmLabel: string; lists: AudienceList[] | null; styles: Record<string, any>; busy: boolean; testID: string; onPost: (audience: BlogAudienceChoice) => void; onClose: () => void }> = ({ title, message, warning, confirmLabel, lists, styles, busy, testID, onPost, onClose }) => {
  const theme = useAppTheme();
  const [audience, setAudience] = useState<BlogAudienceChoice>(PRIVATE_BLOG_AUDIENCE);
  return (
    <DialogShell visible title={title} styles={styles} testID={testID} onClose={busy ? () => undefined : onClose}>
      {message ? <Text>{message}</Text> : null}
      {warning ? <Text accessibilityLiveRegion="polite" style={themeStyle('blogAiDraftCheck', {}, theme)}>{warning}</Text> : null}
      <BlogAudiencePicker value={audience} onChange={setAudience} lists={lists} disabled={busy} testID={`${testID}-audience`} />
      <View style={themeStyle('publicBlogDayNav', {}, theme)}>
        <Pressable testID={`${testID}-confirm`} accessibilityRole="button" disabled={busy} onPress={() => onPost(audience)} style={themeStyle('blogHeaderButton', { dimmed: busy }, theme)}>
          <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>{busy ? 'Posting…' : confirmLabel}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={busy} onPress={onClose} style={themeStyle('publicBlogDayChip', {}, theme)}><Text>Cancel</Text></Pressable>
      </View>
    </DialogShell>
  );
};

/** The buttons, for the row of blog header buttons. */
export const BlogAiDraftButtons: React.FC<{ ai: AiDrafts; lists: AudienceList[] | null; styles: Record<string, any> }> = ({ ai, lists, styles }) => {
  const theme = useAppTheme();
  const [postingAll, setPostingAll] = useState(false);
  const days = ai.run?.days ?? [];
  // The day being written now, so the count starts at 1.
  const current = Math.min(days.length, days.filter((day) => day.status !== 'queued' && day.status !== 'writing').length + 1);
  const blocked = ai.active || ai.starting || ai.offline;
  const toCheck = ai.readyDrafts.filter((draft) => draft.needsCheck).length;
  return (
    <>
      <Pressable testID="blog-ai-draft" accessibilityRole="button" accessibilityState={{ disabled: blocked, busy: ai.active }} disabled={blocked} onPress={() => void ai.start()} style={themeStyle('blogHeaderButton', { dimmed: blocked }, theme)}>
        <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>{ai.active ? (days.length ? `Drafting ${current} of ${days.length}` : 'Drafting…') : ai.starting ? 'Starting…' : 'AI Draft'}</Text>
      </Pressable>
      {ai.active ? (
        <Pressable testID="blog-ai-draft-stop" accessibilityRole="button" accessibilityLabel="Stop drafting" disabled={ai.offline} onPress={() => void ai.stop()} style={themeStyle('blogHeaderButton', { dimmed: ai.offline }, theme)}>
          <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>Stop</Text>
        </Pressable>
      ) : null}
      {ai.readyDrafts.length > 1 ? (
        <Pressable testID="blog-ai-draft-post-all" accessibilityRole="button" disabled={ai.offline || ai.posting} onPress={() => setPostingAll(true)} style={themeStyle('blogHeaderButton', { dimmed: ai.offline || ai.posting }, theme)}>
          <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>{`Post all (${ai.readyDrafts.length})`}</Text>
        </Pressable>
      ) : null}
      {postingAll ? (
        <AiDraftPostDialog title={`Post ${ai.readyDrafts.length} drafts?`} message="Each draft becomes an entry on its own day, under your name."
          warning={toCheck ? `${toCheck === 1 ? 'One draft has' : `${toCheck} drafts have`} place names to check first.` : undefined}
          confirmLabel={`Post ${ai.readyDrafts.length} entries`} lists={lists} styles={styles} busy={ai.posting} testID="ai-draft-post-all"
          onPost={(audience) => { void ai.postAll(audience).finally(() => setPostingAll(false)); }} onClose={() => setPostingAll(false)} />
      ) : null}
      {ai.permissionOpen ? <PermissionDialog ai={ai} styles={styles} /> : null}
    </>
  );
};

/** What happened, under the buttons. Always mounted, so screen readers hear each change. */
export const BlogAiDraftNotice: React.FC<{ ai: AiDrafts }> = ({ ai }) => {
  const theme = useAppTheme();
  const text = ai.offline && ai.active ? 'You’re offline. Drafting continues, and progress will show when you reconnect.' : ai.notice;
  return (
    <View accessibilityLiveRegion="polite" testID="blog-ai-draft-notice" style={text ? themeStyle('blogAiDraftNotice', {}, theme) : undefined}>
      {text ? <Text>{text}</Text> : null}
      {text && ai.notice ? <Pressable accessibilityRole="button" accessibilityLabel="Dismiss AI Draft message" hitSlop={hitSlop.medium} onPress={() => ai.setNotice('')}><Text tone="link">Dismiss</Text></Pressable> : null}
    </View>
  );
};
