// Choosing photos from Google Photos: connect, choose in Google's own picker, then bring the chosen photos in as if they
// came from the phone's library. The server does the talking to Google (server/src/services/googlePhotosService.ts).
import { Linking, Platform } from 'react-native';
import { cleanCaptureMetadata } from '../../packages/domain/src/photoMetadata';
import type { PickedMediaFile } from './blogUpload';
import { parseGooglePhotosReturn, type GooglePhotosReturn } from './returnLinks';

type Api = { backendUrl: string; headers: Record<string, string> };
export type GooglePhotosSession = { session: string; pickerUri: string; pollSeconds: number; maxPhotos: number };
export type GooglePhotosCheck = { done: false; pollSeconds: number } | { done: true; skippedVideos: number; photos: string[] };

const call = async ({ backendUrl, headers }: Api, path: string, body?: unknown): Promise<Response> => {
  const response = await fetch(`${backendUrl}/api/photos/google${path}`, body === undefined ? { headers }
    : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (response?.ok) return response;
  const problem = await response?.json().catch(() => null);
  throw new Error(problem?.error || 'Google Photos could not be reached. Check your connection and try again.');
};

export const isGooglePhotosAvailable = async (api: Api): Promise<boolean> =>
  call(api, '').then((response) => response.json()).then((body) => body?.available === true).catch(() => false);

/** Web finishes in the tab Google returns to, which hands the answer to this one. Phones return to the running app. */
const returnAddress = async (): Promise<string> => (Platform.OS === 'web' ? `${window.location.origin}/app` : (await import('expo-linking')).createURL('login'));

export const googlePhotosConsentUrl = async (api: Api): Promise<string> => {
  const { authUrl } = await (await call(api, '/connect', { redirectUri: await returnAddress() })).json();
  if (!/^https:\/\/accounts\.google\.com\//.test(String(authUrl))) throw new Error('Unable to connect to Google Photos.');
  return authUrl;
};

const CHANNEL = 'wanderbunnies-google-photos';

/**
 * Run as the web app loads. If Google just sent this tab back, passes the answer to the tab that asked and closes.
 * A channel, not window.opener: Google's pages can cut a tab off from the one that opened it.
 */
export const passOnGooglePhotosReturn = (): void => {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  const answer = parseGooglePhotosReturn(window.location.href);
  if (!answer) return;
  try { window.history.replaceState({}, '', window.location.pathname); } catch { /* The code works once and only for the person who asked. */ }
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(answer);
  channel.close();
  window.close();
};

/** Opens Google's approval page. Must be called straight from a tap, or browsers block the new tab. Null when cancelled. */
export const askGoogle = async (authUrl: string, signal: AbortSignal): Promise<GooglePhotosReturn | null> => {
  if (Platform.OS !== 'web') {
    const { openAuthSessionAsync } = await import('expo-web-browser');
    const result = await openAuthSessionAsync(authUrl, await returnAddress());
    return result.type === 'success' ? parseGooglePhotosReturn(result.url) : null;
  }
  const state = new URL(authUrl).searchParams.get('state');
  const channel = new BroadcastChannel(CHANNEL);
  try {
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => resolve(null), { once: true });
      channel.onmessage = ({ data }) => { if (!data?.state || data.state === state) resolve(data); };
      if (!window.open(authUrl, '_blank')) reject(new Error('Your browser blocked the Google window. Allow pop-ups for WanderBunnies and try again.'));
    });
  } finally { channel.close(); }
};

export const startGooglePhotos = async (api: Api, approval: { code: string; state: string }): Promise<GooglePhotosSession> => (await call(api, '/start', approval)).json();

/** Google's picker: the Google Photos app on a phone that has it, otherwise a browser tab. Call straight from a tap. */
export const openGooglePicker = async (pickerUri: string): Promise<void> => {
  if (Platform.OS !== 'web') { await Linking.openURL(pickerUri); return; }
  // "autoclose" closes the tab when the person is done.
  if (!window.open(`${pickerUri}/autoclose`, '_blank')) throw new Error('Your browser blocked the Google Photos window. Allow pop-ups for WanderBunnies and try again.');
};

export const checkGooglePhotos = async (api: Api, session: string): Promise<GooglePhotosCheck> => (await call(api, '/check', { session })).json();
export const closeGooglePhotos = (api: Api, session: string): void => { void call(api, '/close', { session }).catch(() => undefined); };

export const fetchGooglePhoto = async (api: Api, session: string, photo: string): Promise<PickedMediaFile & { blob: Blob; mimeType: string; previewUri: string }> => {
  const response = await call(api, '/photo', { session, photo });
  let details: Record<string, unknown> = {};
  try { details = JSON.parse(decodeURIComponent(response.headers.get('X-Photo-Metadata') || '%7B%7D')); } catch { /* The photo is still usable. */ }
  const name = typeof details.name === 'string' ? details.name : 'photo.jpg';
  const mimeType = (response.headers.get('Content-Type') || 'image/jpeg').split(';')[0];
  let blob = await response.blob(), previewUri: string;
  if (Platform.OS === 'web') previewUri = URL.createObjectURL(blob);
  else {
    // A file, like a photo from the library, so it can be shown and kept for a later retry.
    const { File, Paths } = await import('expo-file-system');
    const file = new File(Paths.cache, `google-photo-${Date.now()}-${Math.random().toString(36).slice(2)}.${mimeType === 'image/png' ? 'png' : 'jpg'}`);
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    file.create();
    file.write(base64, { encoding: 'base64' });
    previewUri = file.uri;
    blob = await (await fetch(previewUri)).blob();
  }
  return { blob, mimeType, size: blob.size, name, previewUri, ...cleanCaptureMetadata(details) };
};
