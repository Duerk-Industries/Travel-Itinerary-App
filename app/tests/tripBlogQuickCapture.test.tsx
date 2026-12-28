/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { chooseBlogAction } from './blogActions';
import { Platform } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import TripBlogTab from '../tabs/tripBlog';

const styles: Record<string, any> = { card: {}, sectionTitle: {}, button: {}, buttonText: {} };
const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const tripId = 'trip-1';

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

const blogBody = {
  id: 'blog-1', tripId, title: 'Test Blog', subtitle: null, introduction: null, contentRevision: 1,
  visibilityState: 'private', visibilityEpoch: 0, publicPath: null,
  days: [{ id: 'day-1', tripId, localDate: '2026-09-01', headline: null, summary: null, coverItemId: null, coverIsExplicit: false, items: [], activities: [] }],
};

// quickCapturePhoto (tripBlog.tsx) launches the device's own camera via expo-image-picker rather
// than a custom camera UI, then opens BlogMediaMetadataEditor's existing caption-dictation flow
// for the freshly uploaded asset — see the "fast way to take a picture and dictate a caption"
// request this was built for.
describe('TripBlogTab quick photo capture', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  const renderTab = (props: Partial<Parameters<typeof TripBlogTab>[0]> = {}) => render(
    <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={false} {...props} />
  );

  it('loads the next page automatically near the bottom and stops when no days remain', async () => {
    const days = Array.from({ length: 7 }, (_, index) => ({ ...blogBody.days[0],
      id: `day-${index}`, localDate: `2026-09-0${index + 1}`,
    }));
    const fetcher = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      return jsonResponse({ ...blogBody, days: url.includes('cursor=') ? [] : days });
    });
    global.fetch = fetcher;
    const view = renderTab();
    await view.findByText('Load more days');
    const scroll = () => fireEvent.scroll(view.getByTestId('blog-scroll'), { nativeEvent: {
      layoutMeasurement: { height: 600 }, contentOffset: { y: 1200 }, contentSize: { height: 1900 },
    } });
    scroll(); scroll();
    await waitFor(() => expect(view.queryByText('Load more days')).toBeNull());
    scroll();
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('cursor='))).toHaveLength(1);
  });

  it.each([[true, false], [false, false], [true, true]])('answers an assistant\'s add-photos link (Google Photos set up: %s, read only: %s)', async (google, readOnly) => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => (String(input).includes('/blog/capabilities')
      ? jsonResponse({ features: { trip_blog_photo_composer: true, google_photos_picker: google } })
      : String(input).includes('/blog/publication/status') ? jsonResponse({}, 404) : jsonResponse(blogBody)));
    const handled = jest.fn();
    const Host = () => {
      const [open, setOpen] = React.useState(true);
      return <TripBlogTab backendUrl={backendUrl} headers={headers} activeTripId={tripId} styles={styles} theme={{ colors: {} }} readOnly={readOnly}
        autoOpenGooglePhotos={open} onAutoOpenGooglePhotosHandled={(opened) => { handled(opened); setOpen(false); }} />;
    };
    const view = render(<Host />);
    if (readOnly) { await view.findByText('Test Blog'); expect(handled).not.toHaveBeenCalled(); }
    else await waitFor(() => expect(handled.mock.calls).toEqual([[google]]));
    expect(Boolean(view.queryByTestId('google-photos-dialog'))).toBe(google && !readOnly);
  });

  it('shows the camera quick-capture button outside edit mode, and hides it in edit mode', async () => {
    Platform.OS = 'ios';
    (global as any).fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      return jsonResponse(blogBody);
    });

    const { findByTestId, getByText, queryByTestId } = renderTab();
    await findByTestId('blog-camera-capture');

    await chooseBlogAction({ findByTestId });
    await waitFor(() => expect(queryByTestId('blog-camera-capture')).not.toBeOnTheScreen());
  });

  it('receives multiple browser files from Add photo and lets the traveler place and upload them', async () => {
    Platform.OS = 'web';
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => undefined);
    const startDay = blogBody.days[0].localDate;
    const fetcher = jest.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/blog/capabilities')) return jsonResponse({ enabled: true, features: { trip_blog_photo_composer: true } });
      if (url.endsWith('/blog/media/group')) return jsonResponse({ buckets: [], unassigned: ['f0', 'f1'], dayDates: [startDay] });
      if (url.endsWith('/blog-storage')) return jsonResponse({ availableBytes: 1024, entitlementActive: true });
      if (url.endsWith('/upload-init')) {
        const payload = JSON.parse(String(options?.body));
        expect(payload).toMatchObject({ dayDate: startDay, mimeType: 'image/jpeg' });
        return jsonResponse({ asset: { id: 'photo-1', mediaKind: 'photo' } }, 201);
      }
      if (url.endsWith('/complete')) return jsonResponse({ id: 'photo-1', mediaKind: 'photo', state: 'ready' });
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      return jsonResponse(blogBody);
    });
    global.fetch = fetcher;
    const view = renderTab();
    const chooseSource = async (source: 'take-new' | 'choose-existing') => {
      fireEvent.press(await view.findByTestId('blog-camera-capture'));
      fireEvent.press(await view.findByTestId(`blog-photo-${source}`));
    };
    await chooseSource('take-new');
    const firstPicker = document.querySelector('input[type=file]');
    expect(firstPicker?.getAttribute('capture')).toBe('environment');
    expect(firstPicker?.getAttribute('accept')).toBe('image/*');
    await act(async () => { firstPicker?.dispatchEvent(new Event('cancel')); });
    expect(firstPicker?.isConnected).toBe(false);

    await chooseSource('choose-existing');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input.multiple).toBe(true);
    expect(input.hasAttribute('capture')).toBe(false);
    Object.defineProperty(input, 'files', { value: [
      new File(['photo1'], 'phone1.jpg', { type: 'application/octet-stream' }),
      new File(['photo2'], 'phone2.jpg', { type: 'image/jpeg' }),
    ] });
    await act(async () => { input.dispatchEvent(new Event('change')); });
    expect(input.isConnected).toBe(false);
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    const day1 = await view.findByTestId(`photo-composer-file-f0-day-${startDay}`);
    fireEvent.press(day1);
    fireEvent.press(view.getByTestId(`photo-composer-file-f1-day-${startDay}`));
    fireEvent.press(view.getByTestId('photo-composer-commit'));
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/complete'))).toHaveLength(2));
    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining('2 added')));
  });

  it('opens the native photo library from the blog without entering edit mode', async () => {
    Platform.OS = 'ios';
    (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: true });
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({ canceled: true, assets: null });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/blog/capabilities')) return jsonResponse({ enabled: true, features: { trip_blog_photo_composer: true } });
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      return jsonResponse(blogBody);
    });

    const view = renderTab();
    fireEvent.press(await view.findByTestId('blog-camera-capture'));
    fireEvent.press(await view.findByTestId('blog-photo-choose-existing'));
    await waitFor(() => expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ allowsMultipleSelection: true }),
    ));
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('never shows the camera quick-capture button in a read-only view', async () => {
    (global as any).fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      return jsonResponse(blogBody);
    });

    const { findByText, queryByTestId } = renderTab({ readOnly: true });
    await findByText('Traveler/follower view — all shared trip blog content is shown.');
    expect(queryByTestId('blog-camera-capture')).toBeNull();
  });

  it('captures a photo with the native camera, uploads it, and opens the caption editor for it', async () => {
    Platform.OS = 'ios';
    (ImagePicker.requestCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: true, status: 'granted' });
    (ImagePicker.launchCameraAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file://captured-photo.jpg', mimeType: 'image/jpeg', fileName: 'captured-photo.jpg', fileSize: 2048, exif: null }],
    });

    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === 'file://captured-photo.jpg') {
        return { ok: true, blob: async () => new Blob(['photo-bytes'], { type: 'image/jpeg' }) } as any;
      }
      if (url.includes('/blog/publication/status')) return jsonResponse({}, 404);
      if (method === 'POST' && url.includes('/blog/media/upload-init')) {
        return jsonResponse({ asset: { id: 'quick-asset-1', blogItemId: 'quick-item-1', caption: null, altText: null, tags: [] }, uploadUrl: null }, 201);
      }
      if (method === 'POST' && url.includes('/blog/media/quick-asset-1/complete')) {
        return jsonResponse({ id: 'quick-asset-1', blogItemId: 'quick-item-1' }, 200);
      }
      if (method === 'GET' && url.includes(`/api/trips/${tripId}/blog?`)) return jsonResponse(blogBody);
      throw new Error(`Unhandled fetch: ${method} ${url}`);
    });
    (global as any).fetch = fetchMock;

    const { findByTestId, queryByTestId } = renderTab();
    fireEvent.press(await findByTestId('blog-camera-capture'));
    fireEvent.press(await findByTestId('blog-photo-take-new'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/blog/media/upload-init'),
      expect.objectContaining({ method: 'POST' }),
    ));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/blog/media/quick-asset-1/complete'),
      expect.objectContaining({ method: 'POST' }),
    ));

    // The caption modal opens automatically with the new asset, reusing the existing
    // dictate-a-caption editor — no need to enter edit mode or pick a day first.
    await findByTestId('blog-media-metadata-editor');
    const init = fetchMock.mock.calls.find(([url]) => String(url).includes('/upload-init'));
    expect(JSON.parse(String(init?.[1]?.body)).audience).toBe('travelers');
    expect((await findByTestId('blog-quick-capture-audience-summary')).props.children.join('')).toBe('Visible to: Travelers only');

    fireEvent.press(await findByTestId('blog-quick-capture-done'));
    await waitFor(() => expect(queryByTestId('blog-media-metadata-editor')).not.toBeOnTheScreen());
  });

});
