/** @jest-environment jsdom */
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import { Linking, Platform } from 'react-native';
import GooglePhotosDialog from '../components/GooglePhotosDialog';
import { passOnGooglePhotosReturn } from '../utils/googlePhotos';
import { parseGooglePhotosReturn } from '../utils/returnLinks';

jest.mock('expo-web-browser', () => ({ openAuthSessionAsync: jest.fn(), maybeCompleteAuthSession: jest.fn() }));
jest.mock('expo-linking', () => ({ createURL: (path: string) => `wanderbunnies://${path}` }));
const mockWritten: string[] = [];
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache/' },
  File: class { uri: string; constructor(folder: string, name: string) { this.uri = folder + name; } create() {} write(content: string) { mockWritten.push(content); } },
}));

class Channel {
  static open: Channel[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(public name: string) { Channel.open.push(this); }
  postMessage(data: unknown) { Channel.open.filter((other) => other !== this && other.name === this.name).forEach((other) => other.onmessage?.({ data })); }
  close() { Channel.open = Channel.open.filter((other) => other !== this); }
}

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth?state=st';
const PICKER = 'https://photos.google.com/picker/abc';

const tap = async (view: any, id: string) => { const button = await view.findByTestId(id); await act(async () => { fireEvent.press(button); }); };

describe('Google Photos dialog', () => {
  const original = { fetch: global.fetch, os: Platform.OS, open: window.open, close: window.close, channel: (global as any).BroadcastChannel, url: URL.createObjectURL };
  let calls: Array<[string, any]>, answers: Record<string, () => any>;
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const photo = (details: object) => ({ ok: true, status: 200, blob: async () => new Blob(['pic'], { type: 'image/jpeg' }), headers: { get: (key: string) => (key === 'X-Photo-Metadata' ? encodeURIComponent(JSON.stringify(details)) : 'image/jpeg') } });
  const show = (props: Partial<React.ComponentProps<typeof GooglePhotosDialog>> = {}) => {
    const onPicked = jest.fn(), onClose = jest.fn();
    return { onPicked, onClose, ...render(<GooglePhotosDialog backendUrl="https://api.test" headers={{ Authorization: 'Bearer t' }} onPicked={onPicked} onClose={onClose} {...props} />) };
  };
  beforeEach(() => {
    calls = [];
    Channel.open = [];
    mockWritten.length = 0;
    (global as any).BroadcastChannel = Channel;
    URL.createObjectURL = jest.fn(() => 'blob:photo');
    window.open = jest.fn(() => ({})) as any;
    window.close = jest.fn();
    answers = {
      '/connect': () => json({ authUrl: AUTH }),
      '/start': () => json({ session: 'sealed', pickerUri: PICKER, pollSeconds: 0.01, maxPhotos: 30 }, 201),
      '/check': () => json({ done: true, skippedVideos: 0, photos: ['p1', 'p2'] }),
      '/photo': () => photo({ name: 'beach.jpg', capturedAt: '2027-05-10T09:30:00', photoDetails: { cameraModel: 'Pixel 11' } }),
      '/close': () => json({}, 204),
      'file:///cache': () => ({ ok: true, blob: async () => new Blob(['pic'], { type: 'image/jpeg' }) }),
    };
    global.fetch = jest.fn(async (url: string, init?: any) => { calls.push([url, init]); return answers[Object.keys(answers).find((part) => url.includes(part))!](); }) as any;
  });
  afterEach(() => { global.fetch = original.fetch; Platform.OS = original.os; window.open = original.open; window.close = original.close; (global as any).BroadcastChannel = original.channel; URL.createObjectURL = original.url; window.history.replaceState({}, '', '/'); });

  it('on the web, connects through another tab and brings the photos in', async () => {
    Platform.OS = 'web' as any;
    const view = show();
    fireEvent.press(await view.findByTestId('google-photos-connect'));
    // Straight from the tap, so the browser allows it.
    expect(window.open).toHaveBeenCalledWith(AUTH, '_blank');
    // An answer to somebody else's question is ignored.
    act(() => { new Channel('wanderbunnies-google-photos').postMessage({ code: 'old', state: 'other' }); });
    window.history.replaceState({}, '', '/app#google_photos_code=one&google_photos_state=st');
    await act(async () => { passOnGooglePhotosReturn(); });
    expect(window.location.hash).toBe('');
    expect(window.close).toHaveBeenCalled();
    fireEvent.press(await view.findByTestId('google-photos-open'));
    await waitFor(() => expect(view.onPicked).toHaveBeenCalled());
    expect(window.open).toHaveBeenLastCalledWith(`${PICKER}/autoclose`, '_blank');
    expect(JSON.parse(calls.find(([url]) => url.endsWith('/start'))![1].body)).toEqual({ code: 'one', state: 'st' });
    expect(JSON.parse(calls.find(([url]) => url.endsWith('/connect'))![1].body)).toEqual({ redirectUri: `${window.location.origin}/app` });
    const [photos, problem] = view.onPicked.mock.calls[0];
    expect(problem).toBe('');
    expect(photos).toHaveLength(2);
    expect(photos[0]).toMatchObject({ name: 'beach.jpg', mimeType: 'image/jpeg', previewUri: 'blob:photo', capturedAt: '2027-05-10T09:30:00', photoDetails: { cameraModel: 'Pixel 11' } });
    view.unmount();
    expect(calls.at(-1)![0]).toContain('/close');
  });

  it('on a phone, returns to the app, opens Google Photos and saves the photos as files', async () => {
    Platform.OS = 'ios';
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as any);
    (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValue({ type: 'success', url: 'wanderbunnies://login#google_photos_code=one&google_photos_state=st' });
    const view = show({ limit: 1 });
    await tap(view, 'google-photos-connect');
    expect(await view.findByText(/Choose up to 1 photos?/)).toBeTruthy();
    await tap(view, 'google-photos-open');
    await waitFor(() => expect(view.onPicked).toHaveBeenCalled());
    expect(openURL).toHaveBeenCalledWith(PICKER);
    expect(view.onPicked.mock.calls[0][0]).toHaveLength(1);
    expect(view.onPicked.mock.calls[0][0][0].previewUri).toMatch(/^file:\/\/\/cache\/google-photo-.*\.jpg$/);
    expect(mockWritten).toEqual([Buffer.from('pic').toString('base64')]);
    openURL.mockRestore();
  });

  it('explains problems and lets the person try again', async () => {
    Platform.OS = 'ios';
    (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({ type: 'success', url: 'wanderbunnies://login#google_photos_error=not_connected' })
      .mockResolvedValue({ type: 'success', url: 'wanderbunnies://login#google_photos_code=one&google_photos_state=st' });
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as any);
    const view = show();
    await tap(view, 'google-photos-connect');
    expect(await view.findByText('Google Photos was not connected.')).toBeTruthy();
    answers['/start'] = () => json({ error: 'That Google account does not use Google Photos. Try another account.' }, 409);
    await tap(view, 'google-photos-connect');
    expect(await view.findByText(/does not use Google Photos/)).toBeTruthy();
    answers['/start'] = () => json({ session: 'sealed', pickerUri: PICKER, pollSeconds: 0.01, maxPhotos: 30 }, 201);
    answers['/check'] = () => json({ done: true, skippedVideos: 2, photos: ['p1'] });
    await tap(view, 'google-photos-connect');
    await tap(view, 'google-photos-open');
    await waitFor(() => expect(view.onPicked).toHaveBeenCalledWith([expect.anything()], 'Videos can\'t be added from Google Photos.'));
    openURL.mockRestore();
  });

  it('says when the browser blocks the window', async () => {
    Platform.OS = 'web' as any;
    window.open = jest.fn(() => null) as any;
    const view = show();
    await tap(view, 'google-photos-connect');
    expect(await view.findByText(/Allow pop-ups/)).toBeTruthy();
  });

  it('reads only a complete answer', () => {
    expect(parseGooglePhotosReturn('https://x.test/app#google_photos_code=a&google_photos_state=b')).toEqual({ code: 'a', state: 'b' });
    expect(parseGooglePhotosReturn('https://x.test/app#google_photos_code=a')).toBeNull();
    expect(parseGooglePhotosReturn('https://x.test/app')).toBeNull();
  });
});
