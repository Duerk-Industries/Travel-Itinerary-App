/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { chooseBlogAction } from './blogActions';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import TripBlogTab from '../tabs/tripBlog';
import { useAudioRecorder } from 'expo-audio';

const styles: Record<string, any> = {
  card: {},
  sectionTitle: {},
  button: {},
  buttonText: {},
};

const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const tripId = 'trip-1';

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);

const blogBody = {
  id: 'blog-1', tripId, title: 'Test Blog', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [{ id: 'day-1', tripId, localDate: '2026-09-01', headline: null, summary: null, coverItemId: null, coverIsExplicit: false, items: [], activities: [] }],
};

describe('TripBlogTab in-app voice note recording', () => {
  let fetchMock: jest.Mock;
  let transcriptionEnabled = true;
  const originalOS = Platform.OS;
  afterEach(() => { Platform.OS = originalOS; transcriptionEnabled = true; });

  beforeEach(() => {
    (useAudioRecorder as jest.Mock).mockReturnValue({
      prepareToRecordAsync: jest.fn().mockResolvedValue(undefined),
      record: jest.fn(),
      stop: jest.fn().mockResolvedValue(undefined),
      uri: 'file:///recorded-voice-note.m4a',
    });
    fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.startsWith('file:///')) return { ok: true, blob: async () => new Blob(['audio']) } as any;
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      if (url.includes('/blog/capabilities')) {
        return jsonResponse({ features: { trip_blog_audio: true, trip_blog_audio_transcription: transcriptionEnabled }, limits: {} });
      }
      if (method === 'GET' && url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(blogBody);
      if (method === 'POST' && url.includes('/blog/media/upload-init')) {
        return jsonResponse({ asset: { id: 'asset-new' }, uploadUrl: 'https://storage.test/upload' });
      }
      if (method === 'PUT' && url === 'https://storage.test/upload') return jsonResponse({});
      if (method === 'POST' && url.includes('/blog/media/asset-new/complete')) return jsonResponse({ ok: true });
      if (method === 'POST' && url.endsWith('/blog/media/asset-new/transcribe')) {
        return jsonResponse({ caption: 'A quiet walk along the harbor.' });
      }
      throw new Error(`Unhandled fetch: ${method} ${url}`);
    });
    (global as any).fetch = fetchMock;
  });

  const renderTab = () => render(
    <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false} />
  );

  it('records a voice note, uploads it, and requests a saved transcript', async () => {
    const { findByTestId, getByTestId, getByLabelText, queryByTestId } = renderTab();
    await chooseBlogAction({ findByTestId });

    expect(queryByTestId('blog-add-voice-2026-09-01')).toBeNull();
    const recordButton = await waitFor(() => getByTestId('blog-record-voice-2026-09-01'));
    fireEvent.press(recordButton);
    await waitFor(() => expect(getByLabelText('Stop recording')).toBeTruthy());

    fireEvent.press(recordButton);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/media/upload-init`,
      expect.objectContaining({ method: 'POST' }),
    ));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/media/asset-new/transcribe`,
      expect.objectContaining({ method: 'POST' }),
    ));
  });

  it('still offers Record when transcription is off, saving the audio without a transcript', async () => {
    transcriptionEnabled = false;
    const { findByTestId, getByTestId, getByLabelText } = renderTab();
    await chooseBlogAction({ findByTestId });

    const recordButton = await waitFor(() => getByTestId('blog-record-voice-2026-09-01'));
    fireEvent.press(recordButton);
    await waitFor(() => expect(getByLabelText('Stop recording')).toBeTruthy());
    fireEvent.press(recordButton);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/media/asset-new/complete`,
      expect.objectContaining({ method: 'POST' }),
    ));
    const transcribeCalls = fetchMock.mock.calls.filter(([reqUrl]: [string]) => String(reqUrl).endsWith('/transcribe'));
    expect(transcribeCalls).toHaveLength(0);
  });

  it.each([['audio/webm;codecs=opus', 'audio/webm', 'webm'], ['audio/mp4', 'audio/mp4', 'm4a']])(
    'uploads and transcribes browser recordings in their actual format (%s)', async (codec, mimeType, extension) => {
    Platform.OS = 'web';
    const originalRecorder = globalThis.MediaRecorder;
    const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const stopTrack = jest.fn();
    const getUserMedia = jest.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    class BrowserRecorder extends EventTarget {
      static isTypeSupported(type: string) { return type === codec; }
      mimeType = codec;
      state = 'inactive';
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['audio'], { type: codec }) }));
        this.dispatchEvent(new Event('stop'));
      }
    }
    globalThis.MediaRecorder = BrowserRecorder as unknown as typeof MediaRecorder;
    try {
      const view = renderTab();
      await chooseBlogAction(view);
      const recordButton = await view.findByTestId('blog-record-voice-2026-09-01');
      fireEvent.press(recordButton);
      await view.findByLabelText('Stop recording');
      fireEvent.press(recordButton);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
        `${backendUrl}/api/trips/${tripId}/blog/media/asset-new/transcribe`, expect.objectContaining({ method: 'POST' }),
      ));
      const transcribeCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/transcribe'));
      const audio = (transcribeCall[1].body as FormData).get('audio');
      expect(audio).toMatchObject({ name: `recording.${extension}`, type: mimeType, size: 5 });
      expect(fetchMock).toHaveBeenCalledWith('https://storage.test/upload', expect.objectContaining({
        headers: { 'Content-Type': mimeType }, body: expect.objectContaining({ type: mimeType, size: 5 }),
      }));
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(stopTrack).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.MediaRecorder = originalRecorder;
      if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it.each(['ios', 'android'] as const)('sends the native recording by file URI on %s', async platform => {
    Platform.OS = platform;
    const { findByTestId, getByTestId, getByLabelText } = renderTab();
    await chooseBlogAction({ findByTestId });

    const recordButton = await waitFor(() => getByTestId('blog-record-voice-2026-09-01'));
    fireEvent.press(recordButton);
    await waitFor(() => expect(getByLabelText('Stop recording')).toBeTruthy());
    fireEvent.press(recordButton);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      `${backendUrl}/api/trips/${tripId}/blog/media/asset-new/transcribe`,
      expect.objectContaining({ method: 'POST' }),
    ));
    const recordingUriFetches = fetchMock.mock.calls.filter(([reqUrl]: [string]) => String(reqUrl) === 'file:///recorded-voice-note.m4a');
    expect(recordingUriFetches).toHaveLength(1);
  });

  it('shows the actual upload failure only in edit mode when storage cannot sign an upload', async () => {
    const baseFetch = fetchMock;
    fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/blog/media/upload-init')
        ? jsonResponse({ error: 'Voice-note storage is unavailable. Please try again later.' }, 503)
        : baseFetch(input, init));
    (global as any).fetch = fetchMock;

    const view = renderTab();
    await chooseBlogAction(view);
    const recordButton = await view.findByTestId('blog-record-voice-2026-09-01');
    fireEvent.press(recordButton);
    await waitFor(() => expect(view.getByLabelText('Stop recording')).toBeTruthy());
    fireEvent.press(recordButton);

    const failure = await view.findByTestId('blog-voice-upload-failure-2026-09-01');
    expect(failure).toBeTruthy();
    expect(view.getByText(/Voice note failed: Voice-note storage is unavailable/)).toBeTruthy();
    expect(view.queryByTestId('blog-voice-note-item-1')).toBeNull();
    await chooseBlogAction(view);
    expect(view.queryByTestId('blog-voice-upload-failure-2026-09-01')).toBeNull();
  });
});

describe('TripBlogTab voice note rendering', () => {
  const originalOS = Platform.OS;
  afterEach(() => { Platform.OS = originalOS; });

  const renderWithAudioItem = (audioItem: any) => {
    const body = {
      id: 'blog-1', tripId, title: 'Test Blog', subtitle: null, introduction: null, contentRevision: 1,
      visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
      days: [{
        id: 'day-1', tripId, localDate: '2026-09-01', headline: null, summary: null, coverItemId: null, coverIsExplicit: false,
        items: [{ id: 'item-1', assetId: 'asset-1', kindKey: 'media.audio', mediaKind: 'audio', state: 'ready', ...audioItem }],
        activities: [],
      }],
    };
    (global as any).fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      if (url.includes('/blog/capabilities')) return jsonResponse({ features: {}, limits: {} });
      if (url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(body);
      throw new Error(`Unhandled fetch: ${url}`);
    });
    return render(
      <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false} />
    );
  };

  // Regression test: manual testing found a real voice note (ready, with a transcript) still
  // showing "🎙 Voice note — processed, no preview available" and no way to play it back --
  // DayMediaGallery's photo mosaic forces every tile into a fixed-height cropped frame built for
  // images, which isn't a sensible layout for an <audio> element or a native "Play voice note"
  // button, and the fallback path for anything without a thumbnail used that confusing phrase
  // regardless of media kind. Voice notes are now rendered in their own dedicated block (transcript
  // first, playback control below), outside both the mosaic and that fallback text.
  it('shows the transcript and a real playback control for a ready voice note, never the old "no preview available" text', async () => {
    Platform.OS = 'web';
    const { findByTestId, getByText, queryByText } = renderWithAudioItem({
      primaryUrl: 'https://cdn.test/asset-1/source.m4a',
      caption: 'A quiet walk along the harbor.',
    });

    expect(await findByTestId('blog-voice-note-item-1')).toBeTruthy();
    expect(getByText('A quiet walk along the harbor.')).toBeTruthy();
    expect(await findByTestId('blog-media-audio-web')).toBeTruthy();
    expect(queryByText(/no preview available/i)).toBeNull();
  });

  it('hides an unplayable completed voice note from reading, but shows its failure in edit mode', async () => {
    const view = renderWithAudioItem({ primaryUrl: null, caption: null });

    expect(await view.findByTestId('blog-actions-menu')).toBeTruthy();
    expect(view.queryByTestId('blog-day-2026-09-01')).toBeNull();
    expect(view.queryByTestId('blog-voice-note-item-1')).toBeNull();

    await chooseBlogAction(view);
    expect(view.getByTestId('blog-voice-note-item-1')).toBeTruthy();
    expect(view.getByText('Audio unavailable — please add this voice note again.')).toBeTruthy();
    expect(view.queryByText('Uploading…')).toBeNull();
  });

  it('hides an unfinished upload from reading, but lets the editor remove it', async () => {
    const view = renderWithAudioItem({ state: 'uploading', primaryUrl: null, caption: null });
    expect(await view.findByTestId('blog-actions-menu')).toBeTruthy();
    expect(view.queryByTestId('blog-day-2026-09-01')).toBeNull();
    await chooseBlogAction(view);
    expect(view.getByTestId('blog-voice-note-item-1')).toBeTruthy();
    expect(view.getByText('Upload incomplete — please add this voice note again.')).toBeTruthy();
    expect(view.getByText('Remove')).toBeTruthy();
  });
});
