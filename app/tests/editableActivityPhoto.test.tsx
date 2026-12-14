/** @jest-environment node */
import React from 'react';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import EditableActivityPhoto from '../components/EditableActivityPhoto';

const suggested = { url: 'https://upload.wikimedia.org/cathedral.jpg', credit: 'Julian Lupyan, Public domain', pageUrl: '' };
const mine = { url: 'https://storage.test/activity-photos/mine.jpg?signed', credit: '', pageUrl: '' };
const styles = { linkText: {}, helperText: {}, row: {} };
const headers = { Authorization: 'Bearer test', 'Content-Type': 'application/json' };

const jsonResponse = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

describe('changing an activity photo', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock = jest.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return jsonResponse({ photoSource: 'custom', image: mine });
      if (init?.method === 'DELETE') return jsonResponse({ photoSource: 'removed', image: null });
      if (init?.method === 'POST' && url.endsWith('/photo/suggested')) return jsonResponse({ photoSource: 'suggested', image: suggested });
      return jsonResponse({}, 404);
    });
    global.fetch = fetchMock as any;
    (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///mine.jpg', mimeType: 'image/jpeg', fileName: 'mine.jpg' }] });
  });
  afterEach(() => { global.fetch = originalFetch; });

  const renderPhoto = (props: Partial<React.ComponentProps<typeof EditableActivityPhoto>> = {}) => render(
    <EditableActivityPhoto activityId="act-1" name="Walking Tour" image={suggested} photoSource="suggested" backendUrl="https://api.test"
      headers={headers} canEdit styles={styles} testID="photo" {...props} />,
  );

  it('offers Change and Remove for the suggested photo, and nothing for someone who cannot edit', () => {
    const view = renderPhoto();
    expect(view.getByText('Change photo')).toBeTruthy();
    expect(view.getByText('Remove photo')).toBeTruthy();
    expect(view.queryByText('Use suggested photo')).toBeNull();

    const readOnly = renderPhoto({ canEdit: false });
    expect(readOnly.queryByText('Change photo')).toBeNull();
    expect(readOnly.getAllByTestId('photo').length).toBeGreaterThan(0);
  });

  it('uploads the chosen photo without a JSON content type, and shows it', async () => {
    const onChanged = jest.fn();
    const view = renderPhoto({ onChanged });
    await act(async () => { fireEvent.press(view.getByTestId('photo-change')); });
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(mine, 'custom'));
    const [url, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect(url).toBe('https://api.test/api/activities/act-1/photo');
    expect(init.headers).toEqual({ Authorization: 'Bearer test' });
    expect(init.body).toBeInstanceOf(FormData);
    expect(view.getByText('Use suggested photo')).toBeTruthy();
  });

  it('asks before removing, and Cancel keeps the photo', async () => {
    const view = renderPhoto();
    fireEvent.press(view.getByTestId('photo-remove'));
    const dialog = view.getByTestId('photo-remove-confirm');
    fireEvent.press(within(dialog).getByText('Cancel'));
    expect(view.queryByTestId('photo-remove-confirm')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.press(view.getByTestId('photo-remove'));
    await act(async () => { fireEvent.press(within(view.getByTestId('photo-remove-confirm')).getByText('Remove')); });
    expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/activities/act-1/photo', expect.objectContaining({ method: 'DELETE' }));
    expect(view.queryByTestId('photo-remove-confirm')).toBeNull();
    expect(view.getByText('Add photo')).toBeTruthy();
    expect(view.queryByText('Remove photo')).toBeNull();
    expect(view.getByText('Use suggested photo')).toBeTruthy();
  });

  it('brings back the suggested photo after it was removed', async () => {
    const onChanged = jest.fn();
    const view = renderPhoto({ image: null, photoSource: 'removed', onChanged });
    await act(async () => { fireEvent.press(view.getByTestId('photo-suggested')); });
    expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/activities/act-1/photo/suggested', expect.objectContaining({ method: 'POST' }));
    expect(onChanged).toHaveBeenCalledWith(suggested, 'suggested');
    expect(view.getByText('Change photo')).toBeTruthy();
    expect(view.queryByText('Use suggested photo')).toBeNull();
  });

  it('says so when the upload fails, and keeps the photo it had', async () => {
    fetchMock.mockImplementation(() => jsonResponse({ error: 'Use a JPEG, PNG or WebP photo' }, 400));
    const onChanged = jest.fn();
    const view = renderPhoto({ onChanged });
    await act(async () => { fireEvent.press(view.getByTestId('photo-change')); });
    expect(view.getByTestId('photo-error').props.children).toBe('Use a JPEG, PNG or WebP photo');
    expect(onChanged).not.toHaveBeenCalled();
    expect(view.getByText('Change photo')).toBeTruthy();
  });
});
