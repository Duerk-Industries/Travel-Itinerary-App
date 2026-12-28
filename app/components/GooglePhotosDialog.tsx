// Chooses photos from Google Photos: connect, choose in Google's picker, then bring them in one at a time.
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useEscapeToClose } from '../hooks/useEscapeToClose';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { askGoogle, checkGooglePhotos, closeGooglePhotos, fetchGooglePhoto, googlePhotosConsentUrl, openGooglePicker, startGooglePhotos, type GooglePhotosSession } from '../utils/googlePhotos';
import Modal from './KeyboardAwareModal';

export type GooglePhoto = Awaited<ReturnType<typeof fetchGooglePhoto>>;
type Props = { backendUrl: string; headers: Record<string, string>; limit?: number; onClose: () => void; 
  /** `problem` says what could not be brought in, if anything. */
  onPicked: (photos: GooglePhoto[], problem: string) => void };
type Step = { at: 'loading' } | { at: 'connect'; authUrl: string } | { at: 'open'; session: GooglePhotosSession; opened: boolean } | { at: 'adding'; done: number; total: number } | { at: 'failed' };

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => { const timer = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });

const GooglePhotosDialog: React.FC<Props> = ({ backendUrl, headers, limit = Infinity, onClose, onPicked }) => {
  const theme = useStyleTheme();
  const api = { backendUrl, headers };
  const [step, setStep] = useState<Step>({ at: 'loading' });
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const closed = useRef(new AbortController());
  const asking = useRef<AbortController | null>(null);
  const sessionRef = useRef<string | null>(null);
  const endSession = () => { if (sessionRef.current) closeGooglePhotos(api, sessionRef.current); sessionRef.current = null; };
  useEscapeToClose(true, onClose);

  useEffect(() => {
    const control = new AbortController();
    closed.current = control;
    return () => { control.abort(); endSession(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fetched ahead, so that the tap itself opens Google. Browsers block a tab opened later than that.
  useEffect(() => {
    const { signal } = closed.current;
    setStep({ at: 'loading' });
    googlePhotosConsentUrl(api).then((authUrl) => { if (!signal.aborted) setStep({ at: 'connect', authUrl }); })
      .catch((err) => { if (!signal.aborted) { setMessage(err.message); setStep({ at: 'failed' }); } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const restart = (problem = '') => { endSession(); setMessage(problem); setAttempt((count) => count + 1); };

  const connect = async (authUrl: string) => {
    const { signal } = closed.current;
    setMessage('');
    // Tapping again, after closing Google's tab, replaces the earlier wait.
    asking.current?.abort();
    const ask = new AbortController();
    asking.current = ask;
    signal.addEventListener('abort', () => ask.abort(), { once: true });
    try {
      const answer = await askGoogle(authUrl, ask.signal);
      if (ask.signal.aborted) return;
      if (!answer || !('code' in answer)) { restart(answer ? 'Google Photos was not connected.' : ''); return; }
      setStep({ at: 'loading' });
      const session = await startGooglePhotos(api, answer);
      sessionRef.current = session.session;
      if (signal.aborted) { endSession(); return; }
      setStep({ at: 'open', session, opened: false });
    } catch (err: any) { if (!ask.signal.aborted) restart(err.message); }
  };

  const bringIn = async (session: GooglePhotosSession) => {
    const { signal } = closed.current;
    let pollSeconds = session.pollSeconds, misses = 0;
    while (!signal.aborted) {
      await wait(pollSeconds * 1000, signal);
      if (signal.aborted) return;
      const found = await checkGooglePhotos(api, session.session).catch((err) => { misses += 1; if (misses > 3) throw err; return null; });
      if (!found) continue;
      misses = 0;
      if (!found.done) { pollSeconds = Math.max(2, found.pollSeconds); continue; }
      const chosen = found.photos.slice(0, limit), photos: GooglePhoto[] = [];
      let failed = 0;
      for (let i = 0; i < chosen.length && !signal.aborted; i += 1) {
        setStep({ at: 'adding', done: i, total: chosen.length });
        // One at a time, so a large batch is never all in memory on the server.
        await fetchGooglePhoto(api, session.session, chosen[i]).then((photo) => photos.push(photo), () => { failed += 1; });
      }
      if (signal.aborted) return;
      const left = [failed && `${failed} ${failed === 1 ? 'photo' : 'photos'} could not be added`, found.skippedVideos && 'videos can\'t be added from Google Photos'].filter(Boolean).join(', and ');
      const problem = left ? `${left[0].toUpperCase()}${left.slice(1)}.` : '';
      if (photos.length) onPicked(photos, problem);
      else restart(problem || 'No photos were chosen.');
      return;
    }
  };

  const openPicker = async (session: GooglePhotosSession, opened: boolean) => {
    const { signal } = closed.current;
    setMessage('');
    try {
      await openGooglePicker(session.pickerUri);
      if (opened || signal.aborted) return;
      setStep({ at: 'open', session, opened: true });
      await bringIn(session);
    } catch (err: any) { if (!signal.aborted) { if (opened) setMessage(err.message); else restart(err.message); } }
  };

  const button = (id: string, label: string, onPress: () => void) => (
    <Pressable testID={`google-photos-${id}`} accessibilityRole="button" onPress={onPress} style={themeStyle('components_StoryComposer_post', { disabled: false }, theme)}>
      <Text style={themeStyle('components_StoryComposer_postText', {}, theme)}>{label}</Text>
    </Pressable>
  );
  const note = (text: string) => <Text accessibilityLiveRegion="polite" style={themeStyle('components_StoryViewer_meta', {}, theme)}>{text}</Text>;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={themeStyle('components_StoryComposer_overlay', {}, theme)}>
        <View testID="google-photos-dialog" accessibilityViewIsModal style={themeStyle('components_StoryComposer_card', {}, theme)}>
          <Text accessibilityRole="header" style={themeStyle('components_StoryComposer_title', {}, theme)}>Google Photos</Text>
          {step.at === 'connect' ? note('Google will ask which account to use. WanderBunnies sees only the photos you choose, and does not stay connected. Google leaves out where a photo was taken; the date is kept.') : null}
          {step.at === 'open' ? note(step.opened ? 'Choose your photos in Google Photos and tap Done. They will appear here.' : `Connected. Choose up to ${Math.min(limit, step.session.maxPhotos)} photos.`) : null}
          {step.at === 'adding' ? note(`Bringing in photo ${step.done + 1} of ${step.total}…`) : null}
          {step.at === 'loading' || step.at === 'adding' || (step.at === 'open' && step.opened) ? <ActivityIndicator accessibilityLabel="Please wait" color={theme.colors.textMuted} /> : null}
          {message ? <Text testID="google-photos-message" accessibilityRole="alert" style={themeStyle('components_StoryViewer_error', {}, theme)}>{message}</Text> : null}
          <View style={themeStyle('components_StoryViewer_actions', {}, theme)}>
            {step.at === 'connect' ? button('connect', 'Continue with Google', () => { void connect(step.authUrl); }) : null}
            {step.at === 'open' ? button('open', step.opened ? 'Open again' : 'Open Google Photos', () => { void openPicker(step.session, step.opened); }) : null}
            {step.at === 'failed' ? button('retry', 'Try again', () => restart()) : null}
            <Pressable testID="google-photos-cancel" accessibilityRole="button" onPress={onClose} style={themeStyle('components_StoryViewer_action', {}, theme)}>
              <Text style={themeStyle('components_StoryViewer_link', {}, theme)}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
};

export default GooglePhotosDialog;
