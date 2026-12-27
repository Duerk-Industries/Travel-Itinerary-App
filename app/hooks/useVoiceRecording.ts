import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { actualAudioType } from '../utils/localBlob';

export type RecordedVoiceNote = { mimeType: string; name: string } & (
  { uri: string; blob?: never } | { blob: Blob; uri?: never }
);

const startBrowserRecording = async () => {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Microphone recording needs a supported browser and a secure connection.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const stopTracks = () => stream.getTracks().forEach(track => track.stop());
  try {
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    const result = new Promise<RecordedVoiceNote>((resolve, reject) => {
      recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('error', () => { stopTracks(); reject(new Error('The browser could not record audio.')); });
      recorder.addEventListener('stop', () => {
        stopTracks();
        if (!chunks.length) { reject(new Error('No recording was captured')); return; }
        const format = actualAudioType(chunks[0].type || recorder.mimeType, mimeType?.split(';')[0] ?? '');
        if (!format.mimeType) { reject(new Error('This browser recorded an unsupported audio format.')); return; }
        resolve({ blob: new Blob(chunks, { type: format.mimeType }), mimeType: format.mimeType, name: `recording.${format.extension}` });
      });
    });
    // A device can disconnect before the user presses Stop.
    void result.catch(() => {});
    recorder.start();
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
    return { finish: () => { stop(); return result; }, cancel: () => { stop(); stopTracks(); } };
  } catch (error) {
    stopTracks();
    throw error;
  }
};

type State = 'idle' | 'starting' | 'recording' | 'processing';
type Session = { finish: () => Promise<RecordedVoiceNote>; cancel: () => void };

export const useVoiceRecording = ({ onRecorded, onError, permissionMessage }: {
  onRecorded: (recording: RecordedVoiceNote) => Promise<void> | void;
  onError?: (message: string) => void;
  permissionMessage: string;
}) => {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [state, setState] = useState<State>('idle');
  const status = useRef<State>('idle');
  const session = useRef<Session | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; session.current?.cancel(); };
  }, []);
  const update = (next: State) => { status.current = next; if (mounted.current) setState(next); };
  const restoreAudioMode = async () => { try { await setAudioModeAsync({ allowsRecording: false }); } catch { /* best effort */ } };
  const toggle = async () => {
    if (status.current === 'starting' || status.current === 'processing') return;
    if (status.current === 'recording') {
      update('processing');
      try {
        const pending = session.current?.finish();
        session.current = null;
        const recording = await pending;
        if (recording && mounted.current) await onRecorded(recording);
      } catch (error) {
        if (mounted.current) onError?.(error instanceof Error ? error.message : 'Unable to process the recording');
      } finally {
        session.current = null;
        update('idle');
      }
      return;
    }
    update('starting');
    let nativeAudioMode = false;
    try {
      if (Platform.OS === 'web') {
        session.current = await startBrowserRecording();
      } else {
        if (!(await requestRecordingPermissionsAsync()).granted) throw new Error(permissionMessage);
        if (!mounted.current) return;
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        nativeAudioMode = true;
        await recorder.prepareToRecordAsync();
        if (!mounted.current) { await restoreAudioMode(); return; }
        recorder.record();
        session.current = {
          finish: async () => {
            await recorder.stop().finally(restoreAudioMode);
            if (!recorder.uri) throw new Error('No recording was captured');
            return { uri: recorder.uri, mimeType: 'audio/m4a', name: 'voice-note.m4a' };
          },
          cancel: () => { void recorder.stop().catch(() => {}).finally(restoreAudioMode); },
        };
      }
      if (!mounted.current) { session.current?.cancel(); return; }
      update('recording');
    } catch (error) {
      if (nativeAudioMode) await restoreAudioMode();
      if (mounted.current) onError?.(error instanceof Error && error.name === 'NotAllowedError' ? permissionMessage
        : error instanceof Error ? error.message : 'Unable to start recording');
      update('idle');
    }
  };
  return { state, toggle };
};
