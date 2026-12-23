// Account → Privacy: a traveler's permission for AI Draft, and what it may do with photo locations.
// Withdrawing it removes locations kept for drafts and clears unposted drafts made from their photos.
import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { themeStyle } from '../theme/theme';
import { useAppTheme } from '../theme/ThemeContext';
import { AI_DRAFT_NOTICE_VERSION, type AiDraftChoices, type AiDraftConsent } from '../utils/useAiDrafts';
import { AiDraftLocationChoices } from './BlogAiDraftControls';
import { ThemedText as Text } from './ThemedText';

type Props = { backendUrl: string; headers: Record<string, string>; styles: Record<string, any> };

const BlogAiDraftSection: React.FC<Props> = ({ backendUrl, headers, styles }) => {
  const theme = useAppTheme();
  const [state, setState] = useState<{ available: boolean; consent: AiDraftConsent } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const url = `${backendUrl}/api/account/blog-ai-draft`;

  useEffect(() => {
    let live = true;
    void fetch(url, { headers, cache: 'no-store' }).then(async (response) => {
      const data = response.ok ? await response.json() : null;
      if (live && data?.consent) setState(data);
    }).catch(() => undefined);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, headers.Authorization]);

  const save = async (choice: { allowed: boolean } & Partial<AiDraftChoices>) => {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(url, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ noticeVersion: AI_DRAFT_NOTICE_VERSION, ...choice }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to save. Please try again.');
      setState((current) => (current ? { ...current, consent: data.consent } : current));
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  };

  // Someone who agreed can always withdraw, even while the feature is switched off.
  if (!state || (!state.available && !state.consent.allowed)) return null;
  const { consent } = state;
  const choices: AiDraftChoices = { useSavedLocations: consent.useSavedLocations, keepLocations: consent.keepLocations, lookupPlaces: consent.lookupPlaces };
  return (
    <View style={styles.card} testID="account-ai-draft">
      <Text accessibilityRole="header" style={themeStyle('blogAiDraftHeading', {}, theme)}>AI Draft for trip blogs</Text>
      <Text>{consent.allowed
        ? 'Small copies of photos you add to trip blogs, and related trip activities, can be sent to our AI provider to draft blog entries for your trips.'
        : 'Your photos aren’t used for AI drafts. You’ll be asked before AI Draft runs for you.'}</Text>
      {consent.allowed ? <>
        <AiDraftLocationChoices value={choices} disabled={busy} onChange={(next) => { void save({ allowed: true, ...next }); }} />
        <Text tone="muted">Turning this off removes locations kept for drafts and clears unposted drafts made from your photos. Entries already posted stay.</Text>
        <Pressable testID="account-ai-draft-withdraw" accessibilityRole="button" disabled={busy} onPress={() => { void save({ allowed: false }); }} style={themeStyle('blogAiDraftSecondary', { dimmed: busy }, theme)}>
          <Text>{busy ? 'Saving…' : 'Stop using my photos'}</Text>
        </Pressable>
      </> : null}
      <View accessibilityLiveRegion="polite">{error ? <Text style={themeStyle('blogAiDraftCheck', {}, theme)}>{error}</Text> : null}</View>
    </View>
  );
};

export default BlogAiDraftSection;
