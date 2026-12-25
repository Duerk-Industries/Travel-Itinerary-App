/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import IncomingShareModal from '../components/IncomingShareModal';
import DateField from '../components/DateField';
import * as exifCapture from '../utils/exifCapture';
import { useShareIntent } from 'expo-share-intent';

const styles = { button: {}, buttonText: {} };
const trips = [
  { id: 'trip-1', name: 'Japan Trip', startDate: '2026-08-01', endDate: '2026-08-10' },
  { id: 'trip-2', name: 'Italy Trip', startDate: '2026-09-01', endDate: '2026-09-10' },
];

const mockedUseShareIntent = useShareIntent as jest.Mock;

describe('IncomingShareModal', () => {
  const originalFetch = (global as any).fetch;
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    (global as any).fetch = originalFetch;
  });

  it('renders nothing when there is no pending share', () => {
    mockedUseShareIntent.mockReturnValue({ hasShareIntent: false, shareIntent: {}, resetShareIntent: jest.fn() });
    const { toJSON } = render(
      <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={trips} activeTripId="trip-1" styles={styles} />
    );
    expect(toJSON()).toBeNull();
  });

  it('shows a trip picker defaulting to the active trip when a share is pending', () => {
    // Pin "now" before trip-2's window so the default-day clamp is deterministic — otherwise this
    // asserts trip-2's start only while the real clock happens to be earlier than 2026-09-01.
    jest.useFakeTimers({ now: new Date('2026-07-15T12:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    try {
      mockedUseShareIntent.mockReturnValue({
        hasShareIntent: true,
        shareIntent: { files: [{ path: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', size: 100 }], text: null },
        resetShareIntent: jest.fn(),
      });
      const { getByTestId, getByText, UNSAFE_getByType } = render(
        <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={trips} activeTripId="trip-2" styles={styles} />
      );
      expect(getByTestId('share-trip-trip-1')).toBeTruthy();
      expect(getByTestId('share-trip-trip-2')).toBeTruthy();
      expect(getByText('Choose a day')).toBeTruthy();
      expect(UNSAFE_getByType(DateField).props.pickerInitialDate).toBe('2026-09-01');
    } finally {
      jest.useRealTimers();
    }
  });

  it('prefills the message from the share intent\'s text', () => {
    mockedUseShareIntent.mockReturnValue({
      hasShareIntent: true,
      shareIntent: { files: [{ path: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', size: 100 }], text: 'Look at this!' },
      resetShareIntent: jest.fn(),
    });
    const { getByTestId } = render(
      <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={trips} activeTripId="trip-1" styles={styles} />
    );
    expect(getByTestId('share-message-input').props.value).toBe('Look at this!');
  });

  it('starts as travelers only', () => {
    mockedUseShareIntent.mockReturnValue({ hasShareIntent: true, resetShareIntent: jest.fn(),
      shareIntent: { files: [{ path: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', size: 100 }], text: null } });
    const { getByTestId } = render(
      <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={trips} activeTripId="trip-1" styles={styles} />
    );
    expect(getByTestId('share-audience-travelers').props.accessibilityState.checked).toBe(true);
  });

  it('cancel resets the share intent without uploading', () => {
    const resetShareIntent = jest.fn();
    mockedUseShareIntent.mockReturnValue({
      hasShareIntent: true,
      shareIntent: { files: [{ path: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', size: 100 }], text: null },
      resetShareIntent,
    });
    const { getByTestId } = render(
      <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={trips} activeTripId="trip-1" styles={styles} />
    );
    fireEvent.press(getByTestId('share-cancel'));
    expect(resetShareIntent).toHaveBeenCalled();
  });

  it('selects the matching trip and uploads shared photos on their local capture days', async () => {
    const resetShareIntent = jest.fn();
    mockedUseShareIntent.mockReturnValue({
      hasShareIntent: true,
      shareIntent: { files: [
        { path: 'file:///a.jpg', mimeType: 'image/jpeg', size: 100 },
        { path: 'file:///b.jpg', mimeType: 'image/jpeg', size: 100 },
      ] },
      resetShareIntent,
    });
    jest.spyOn(exifCapture, 'readImageCaptureMetadata')
      .mockResolvedValueOnce({ capturedAt: '2026-09-10T23:50:00-07:00' })
      .mockResolvedValueOnce({ capturedAt: '2026-09-01T11:00:00' });
    const destinations: Array<{ url: string; dayDate: string }> = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, options?: RequestInit) => {
      const path = String(url);
      if (path.startsWith('file:')) return { blob: async () => new Blob(['photo']) } as Response;
      if (path.endsWith('/upload-init')) {
        destinations.push({ url: path, dayDate: JSON.parse(String(options?.body)).dayDate });
        return { ok: true, status: 201, json: async () => ({ asset: { id: 'asset-' + destinations.length } }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });

    const { getByTestId } = render(
      <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={trips} styles={styles} />
    );
    await waitFor(() => expect(getByTestId('share-trip-trip-2').props.accessibilityState.selected).toBe(true));
    expect(destinations).toHaveLength(0);
    fireEvent.press(getByTestId('share-submit'));
    await waitFor(() => expect(resetShareIntent).toHaveBeenCalled());
    expect(destinations).toEqual([
      { url: expect.stringContaining('/trips/trip-2/'), dayDate: '2026-09-10' },
      { url: expect.stringContaining('/trips/trip-2/'), dayDate: '2026-09-01' },
    ]);
  });

  it.each([
    ['no matching trip', '2026-10-05T11:00:00'],
    ['more than one matching trip', '2026-09-05T11:00:00'],
    ['no capture date', undefined],
  ])('asks for a trip when there is %s', async (_reason, capturedAt) => {
    mockedUseShareIntent.mockReturnValue({
      hasShareIntent: true,
      shareIntent: { files: [{ path: 'file:///a.jpg', mimeType: 'image/jpeg', size: 100 }] },
    });
    jest.spyOn(exifCapture, 'readImageCaptureMetadata').mockResolvedValue({ capturedAt });
    global.fetch = jest.fn(async () => ({ blob: async () => new Blob(['photo']) } as Response));
    const overlappingTrips = [...trips, { ...trips[1], id: 'trip-3', name: 'Another Italy Trip' }];
    const { findByText, getByTestId } = render(
      <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={overlappingTrips} styles={styles} />
    );
    await findByText('Choose a trip for these items.');
    expect(getByTestId('share-submit').props.disabled).toBe(true);
    fireEvent.press(getByTestId('share-trip-trip-2'));
    expect(getByTestId('share-trip-trip-2').props.accessibilityState.selected).toBe(true);
  });

  it('uploads a single shared item with the message as its caption', async () => {
    const resetShareIntent = jest.fn();
    mockedUseShareIntent.mockReturnValue({
      hasShareIntent: true,
      shareIntent: { files: [{ path: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', size: 100 }], text: 'A caption' },
      resetShareIntent,
    });
    const calls: any[] = [];
    (global as any).fetch = jest.fn(async (url: string, options?: any) => {
      calls.push({ url, options });
      if (url.includes('/a.jpg') || url === 'file:///a.jpg') return { blob: async () => ({ size: 100 }) };
      if (url.includes('upload-init')) return { ok: true, status: 201, json: async () => ({ asset: { id: 'asset-1' }, uploadUrl: null }) };
      if (url.includes('/complete')) return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const { getByTestId, UNSAFE_getByType } = render(
      <IncomingShareModal backendUrl="https://api.example.com" headers={{}} trips={trips} activeTripId="trip-1" styles={styles} />
    );
    fireEvent(UNSAFE_getByType(DateField), 'change', '2026-08-02');
    fireEvent.press(getByTestId('share-audience-followers'));
    fireEvent.press(getByTestId('share-submit'));

    await waitFor(() => expect(resetShareIntent).toHaveBeenCalled());

    const initCall = calls.find((c) => c.url.includes('upload-init'));
    expect(initCall).toBeTruthy();
    const body = JSON.parse(initCall.options.body);
    expect(body.caption).toBe('A caption');
    expect(body.mediaKind).toBe('photo');
    expect(body.audience).toBe('followers');
  });
});
