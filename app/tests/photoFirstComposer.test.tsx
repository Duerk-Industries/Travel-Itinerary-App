/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const uploadBlogFiles = jest.fn();
const createBlogMosaic = jest.fn();
jest.mock('../utils/blogUpload', () => ({
  uploadBlogFiles: (...args: any[]) => uploadBlogFiles(...args),
  createBlogMosaic: (...args: any[]) => createBlogMosaic(...args),
}));

import PhotoFirstComposer from '../components/PhotoFirstComposer';

const styles = { button: {}, buttonText: {} } as any;
const DAYS = ['2026-09-01', '2026-09-02'];
const context = { backendUrl: 'https://api.test', headers: {}, tripId: 'trip-1' };

const file = (name: string, capturedAt?: string, previewUri?: string) => ({ blob: new Blob(['x']), mimeType: 'image/jpeg', size: 2 * 1024 * 1024, name, capturedAt, previewUri });

const mockFetch = (group: any, storage: any = { availableBytes: 999 * 1024 * 1024, entitlementActive: true }) => {
  (global as any).fetch = jest.fn((url: string) => {
    if (String(url).includes('/blog/media/group')) return Promise.resolve({ ok: true, json: () => Promise.resolve(group) });
    if (String(url).includes('/blog-storage')) return Promise.resolve({ ok: true, json: () => Promise.resolve(storage) });
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
  });
};

const baseProps = {
  visible: true, context, dayDates: DAYS, styles,
  onClose: jest.fn(), onCommitted: jest.fn(), testID: 'pc',
};

describe('PhotoFirstComposer', () => {
  beforeEach(() => { uploadBlogFiles.mockReset(); uploadBlogFiles.mockResolvedValue({ succeeded: 1, failed: 0, entitlementSkipped: 0, quotaBlocked: false, assets: [], errors: [] }); });

  it('shows server day buckets and flags photos with no capture date', async () => {
    mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: ['f1'], outOfRange: [] });
    const screen = render(<PhotoFirstComposer {...baseProps} files={[file('a.jpg', '2026-09-01T10:00:00'), file('b.jpg')]} />);

    await waitFor(() => expect(screen.getByTestId('pc-day-2026-09-01-count')).toBeTruthy());
    expect(screen.getByTestId('pc-day-2026-09-01-count').props.children).toMatch(/1 photo/);
    expect(screen.getByTestId('pc-unplaced-count')).toBeTruthy();
    // commit is blocked while b.jpg has no day
    expect(screen.getByTestId('pc-commit').props.disabled).toBe(true);
  });

  it('lets the user place an unassigned photo, then commits one batch per day', async () => {
    mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: ['f1'], outOfRange: [] });
    const onCommitted = jest.fn();
    const screen = render(<PhotoFirstComposer {...baseProps} onCommitted={onCommitted} files={[file('a.jpg', '2026-09-01T10:00:00'), file('b.jpg')]} />);

    await waitFor(() => expect(screen.getByTestId('pc-file-f1')).toBeTruthy());
    await act(async () => { fireEvent.press(screen.getByTestId('pc-file-f1-day-2026-09-02')); });

    const commit = screen.getByTestId('pc-commit');
    await waitFor(() => expect(commit.props.disabled).toBe(false));
    await act(async () => { fireEvent.press(commit); });

    await waitFor(() => expect(onCommitted).toHaveBeenCalled());
    expect(uploadBlogFiles).toHaveBeenCalledTimes(2);
    const daysUploaded = uploadBlogFiles.mock.calls.map((c) => c[1]).sort();
    expect(daysUploaded).toEqual(['2026-09-01', '2026-09-02']);
    expect(onCommitted).toHaveBeenCalledWith(expect.objectContaining({ succeeded: 2, quotaBlocked: false }));
  });

  describe('in the day editor', () => {
    const simple = { ...baseProps, simplified: true, files: [file('a.jpg', '2026-09-01T10:00:00')] };
    const sent = (call = 0) => { const [, date, [photo], options] = uploadBlogFiles.mock.calls[call]; return { date, photo, options }; };
    beforeEach(() => mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: [], outOfRange: [] }));

    it('adds a captioned photo that follows the blog\'s own visibility', async () => {
      const screen = render(<PhotoFirstComposer {...simple} />);
      fireEvent.changeText(await screen.findByTestId('pc-file-f0-caption'), 'First swim');
      await waitFor(() => expect(screen.getByTestId('pc-commit').props.disabled).toBe(false));
      await act(async () => { fireEvent.press(screen.getByTestId('pc-commit')); });
      expect(sent()).toMatchObject({ date: '2026-09-01', photo: { caption: 'First swim', useSelectedDay: false }, options: { audience: { audience: 'public' } } });
    });

    it('shows the day a photo went to and keeps a day the traveler picks instead', async () => {
      const screen = render(<PhotoFirstComposer {...simple} />);
      expect(await screen.findByTestId('pc-day-2026-09-01-count')).toBeTruthy();
      fireEvent.press(await screen.findByText('Change day'));
      await act(async () => { fireEvent.press(await screen.findByTestId('pc-file-f0-day-2026-09-02')); });
      await act(async () => { fireEvent.press(screen.getByTestId('pc-commit')); });
      expect(sent()).toMatchObject({ date: '2026-09-02', photo: { useSelectedDay: true } });
    });

    it('keeps the caption when an upload fails, and sends it again on Retry', async () => {
      uploadBlogFiles.mockResolvedValueOnce({ succeeded: 0, failed: 1, entitlementSkipped: 0, quotaBlocked: false, assets: [], errors: ['offline'], failedIndexes: [0] });
      const screen = render(<PhotoFirstComposer {...simple} />);
      fireEvent.changeText(await screen.findByTestId('pc-file-f0-caption'), 'First swim');
      await waitFor(() => expect(screen.getByTestId('pc-commit').props.disabled).toBe(false));
      await act(async () => { fireEvent.press(screen.getByTestId('pc-commit')); });
      expect(screen.getByTestId('pc-file-f0-caption').props.value).toBe('First swim');
      await act(async () => { fireEvent.press(await screen.findByText(/Retry|Try again/)); });
      expect(uploadBlogFiles).toHaveBeenCalledTimes(2);
      expect(sent(1).photo).toMatchObject({ caption: 'First swim' });
    });
  });

  it('blocks commit when the batch exceeds available storage', async () => {
    mockFetch(
      { buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: [], outOfRange: [] },
      { availableBytes: 1024, entitlementActive: true }
    );
    const screen = render(<PhotoFirstComposer {...baseProps} files={[file('big.jpg', '2026-09-01T10:00:00')]} />);
    await waitFor(() => expect(screen.getByTestId('pc-headroom')).toBeTruthy());
    expect(screen.getByText(/only .* is free/)).toBeTruthy();
    expect(screen.getByTestId('pc-commit').props.disabled).toBe(true);
  });

  it('requires an explicit day for an out-of-range photo when no day was chosen', async () => {
    mockFetch({ buckets: [], unassigned: [], outOfRange: [{ clientId: 'f0', capturedAt: '2025-01-01T09:00:00' }] });
    const screen = render(<PhotoFirstComposer {...baseProps} files={[file('old.jpg', '2025-01-01T09:00:00')]} />);
    await waitFor(() => expect(screen.getByText(/outside this trip.s dates. Pick a day/)).toBeTruthy());
    expect(screen.getByTestId('pc-commit').props.disabled).toBe(true);
    await act(async () => { fireEvent.press(screen.getByTestId('pc-file-f0-day-2026-09-01')); });
    await waitFor(() => expect(screen.getByTestId('pc-commit').props.disabled).toBe(false));
  });

  it('puts an out-of-range photo on the day it was added from', async () => {
    mockFetch({ buckets: [], unassigned: [], outOfRange: [{ clientId: 'f0', capturedAt: '2025-01-01T09:00:00' }] });
    const screen = render(<PhotoFirstComposer {...baseProps} defaultDayDate='2026-09-02' files={[file('old.jpg', '2025-01-01T09:00:00')]} />);
    await waitFor(() => expect(screen.getByText(/outside this trip.s dates\.$/)).toBeTruthy());
    expect(screen.queryByText(/Pick a day/)).toBeNull();
    expect(screen.getByTestId('pc-commit').props.disabled).toBe(false);
  });

  it('renders a thumbnail from previewUri', async () => {
    mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: [], outOfRange: [] });
    const screen = render(<PhotoFirstComposer {...baseProps} files={[file('a.jpg', '2026-09-01T10:00:00', 'blob:preview-1')]} />);
    await waitFor(() => expect(screen.getByTestId('pc-file-f0')).toBeTruthy());
    const images = screen.UNSAFE_getAllByType(require('react-native').Image);
    expect(images.some((img: any) => img.props.source?.uri === 'blob:preview-1')).toBe(true);
  });

  it('on an upload failure, stays open and shows the underlying error instead of just closing', async () => {
    mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: [], outOfRange: [] });
    uploadBlogFiles.mockResolvedValue({
      succeeded: 0, failed: 1, entitlementSkipped: 0, quotaBlocked: false, assets: [],
      errors: ['Storage rejected the photo (HTTP 403). The upload bucket may not allow this site — check its CORS config.'],
    });
    const onCommitted = jest.fn();
    const screen = render(<PhotoFirstComposer {...baseProps} onCommitted={onCommitted} files={[file('a.jpg', '2026-09-01T10:00:00')]} />);

    await waitFor(() => expect(screen.getByTestId('pc-commit').props.disabled).toBe(false));
    await act(async () => { fireEvent.press(screen.getByTestId('pc-commit')); });

    await waitFor(() => expect(screen.getByTestId('pc-error')).toBeTruthy());
    expect(screen.getByText(/CORS config/)).toBeTruthy();
    expect(onCommitted).not.toHaveBeenCalled(); // nothing succeeded -> no parent reload
    expect(screen.getByTestId('pc-commit').props.disabled).toBe(false); // can retry
  });

  it('offers every trip day from the grouping response, not just the dayDates prop', async () => {
    // The blog tab has only paged in 2026-09-01/02, but the trip also has 2026-09-05.
    mockFetch({
      buckets: [], unassigned: ['f0'], outOfRange: [],
      dayDates: ['2026-09-01', '2026-09-02', '2026-09-05'],
    });
    const onCommitted = jest.fn();
    const screen = render(<PhotoFirstComposer {...baseProps} onCommitted={onCommitted} files={[file('a.jpg')]} />);

    await waitFor(() => expect(screen.getByTestId('pc-file-f0')).toBeTruthy());
    // A chip for the un-paged day exists.
    await act(async () => { fireEvent.press(screen.getByTestId('pc-file-f0-day-2026-09-05')); });
    await waitFor(() => expect(screen.getByTestId('pc-commit').props.disabled).toBe(false));

    await act(async () => { fireEvent.press(screen.getByTestId('pc-commit')); });
    await waitFor(() => expect(onCommitted).toHaveBeenCalled());
    expect(uploadBlogFiles.mock.calls[0][1]).toBe('2026-09-05');
  });

  it('still uploads when the batch is too large to keep for a retry, but a draft that cannot be saved says so', async () => {
    mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: [], outOfRange: [] });
    const onPersist = jest.fn().mockRejectedValue(new Error('Save a batch of up to 20 files and 100 MB for offline retry.'));
    const onCommitted = jest.fn();
    const screen = render(<PhotoFirstComposer {...baseProps} onPersist={onPersist} onCommitted={onCommitted} files={[file('a.jpg', '2026-09-01T10:00:00')]} />);
    await waitFor(() => expect(screen.getByTestId('pc-commit').props.disabled).toBe(false));
    await act(async () => { fireEvent.press(screen.getByText('Save photo draft')); });
    expect(screen.getByTestId('pc-error').props.children).toMatch(/up to 20 files/);
    expect(uploadBlogFiles).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(screen.getByTestId('pc-commit')); });
    await waitFor(() => expect(onCommitted).toHaveBeenCalled());
    expect(uploadBlogFiles).toHaveBeenCalledTimes(1);
  });

  it('puts every photo on the day it was added from, whatever its capture day, and keeps that day on upload', async () => {
    mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: ['f1'], outOfRange: [] });
    const onCommitted = jest.fn();
    const screen = render(<PhotoFirstComposer {...baseProps} onCommitted={onCommitted} defaultDayDate="2026-09-02"
      files={[file('dated.jpg', '2026-09-01T23:30:00-04:00'), file('undated.jpg')]} />);
    expect(await screen.findByTestId('pc-day-2026-09-02-count')).toBeTruthy();
    expect(screen.getByTestId('pc-day-2026-09-02-count').props.children).toMatch(/2 photos/);
    expect(screen.queryByTestId('pc-unplaced-count')).toBeNull();
    expect(screen.queryByText('No capture date. Choose a day.')).toBeNull();
    expect(screen.getByTestId('pc-commit').props.disabled).toBe(false);

    await act(async () => { fireEvent.press(screen.getByTestId('pc-commit')); });
    await waitFor(() => expect(onCommitted).toHaveBeenCalled());
    expect(uploadBlogFiles).toHaveBeenCalledTimes(1);
    const [, dayDate, uploaded] = uploadBlogFiles.mock.calls[0];
    expect(dayDate).toBe('2026-09-02');
    // The camera said 2026-09-01, so the server is told to keep the chosen day.
    expect(uploaded.find((f: any) => f.name === 'dated.jpg').useSelectedDay).toBe(true);
  });

  it('still lets a photo be moved off the day it was added from', async () => {
    mockFetch({ buckets: [{ dayDate: '2026-09-01', clientIds: ['f0'] }], unassigned: [], outOfRange: [] });
    const screen = render(<PhotoFirstComposer {...baseProps} defaultDayDate="2026-09-02" files={[file('dated.jpg', '2026-09-01T10:00:00')]} />);
    await screen.findByTestId('pc-day-2026-09-02-count');
    await act(async () => { fireEvent.press(screen.getByTestId('pc-file-f0-day-2026-09-01')); });
    await waitFor(() => expect(screen.getByTestId('pc-day-2026-09-01-count')).toBeTruthy());
    expect(screen.queryByTestId('pc-day-2026-09-02-count')).toBeNull();
  });

  describe('mosaics', () => {
    const twoDays = { buckets: [{ dayDate: '2026-09-01', clientIds: ['f0', 'f1'] }, { dayDate: '2026-09-02', clientIds: ['f2'] }], unassigned: [], outOfRange: [] };
    const files = ['a', 'b', 'c'].map((name) => ({ ...file(`${name}.jpg`, name === 'c' ? '2026-09-02T10:00:00' : '2026-09-01T10:00:00'), uploadKey: `key-${name}` }));
    beforeEach(() => { createBlogMosaic.mockReset(); createBlogMosaic.mockResolvedValue('mosaic-1'); });
    const press = async (screen: any, id: string) => { await act(async () => { fireEvent.press(screen.getByTestId(id)); }); };

    it('makes one captioned mosaic for the chosen day, and a retry fills the same one', async () => {
      mockFetch(twoDays);
      const onPersist = jest.fn().mockResolvedValue(undefined);
      const onCommitted = jest.fn();
      const screen = render(<PhotoFirstComposer {...baseProps} mosaicsEnabled onPersist={onPersist} onCommitted={onCommitted} files={files} />);
      await screen.findByTestId('pc-day-2026-09-01-mosaic');
      await press(screen, 'pc-day-2026-09-01-mosaic');
      fireEvent.changeText(screen.getByTestId('pc-day-2026-09-01-mosaic-caption'), 'At the beach');

      uploadBlogFiles.mockResolvedValueOnce({ succeeded: 1, failed: 1, entitlementSkipped: 0, quotaBlocked: false, assets: [], errors: ['Lost connection'] });
      await press(screen, 'pc-commit');
      await screen.findByText('Lost connection');
      expect(onPersist).toHaveBeenCalledWith(expect.anything(), expect.anything(), { newByDay: { '2026-09-01': 'At the beach' }, existing: null });
      await press(screen, 'pc-commit');
      await waitFor(() => expect(onCommitted).toHaveBeenCalled());

      expect(createBlogMosaic.mock.calls.map((call) => [call[1], call[2].caption, call[2].audience.audience, call[2].key]))
        .toEqual([['2026-09-01', 'At the beach', 'travelers', 'mosaic-key-a'], ['2026-09-01', 'At the beach', 'travelers', 'mosaic-key-a']]);
      expect(uploadBlogFiles.mock.calls.map((call) => [call[1], call[3].galleryItemId])).toEqual([
        ['2026-09-01', 'mosaic-1'], ['2026-09-02', null], ['2026-09-01', 'mosaic-1'], ['2026-09-02', null]]);
    });

    it('uploads nothing for a day whose mosaic could not be made', async () => {
      mockFetch({ ...twoDays, buckets: [{ dayDate: '2026-09-01', clientIds: ['f0', 'f1', 'f2'] }] });
      createBlogMosaic.mockRejectedValue(new Error('Trip blog is at capacity right now'));
      const screen = render(<PhotoFirstComposer {...baseProps} mosaicsEnabled files={files} />);
      await screen.findByTestId('pc-day-2026-09-01-mosaic');
      await press(screen, 'pc-day-2026-09-01-mosaic');
      await press(screen, 'pc-commit');
      expect(await screen.findByText('Trip blog is at capacity right now')).toBeTruthy();
      expect(uploadBlogFiles).not.toHaveBeenCalled();
    });

    it('resumes a saved draft with its mosaic and caption', async () => {
      const resume = { days: ['2026-09-01', '2026-09-01', '2026-09-02'], audience: { audience: 'public' as const, audienceListIds: [] }, mosaics: { newByDay: { '2026-09-02': 'Later' } } };
      const screen = render(<PhotoFirstComposer {...baseProps} mosaicsEnabled resume={resume} files={files} />);
      expect((await screen.findByTestId('pc-day-2026-09-02-mosaic-caption')).props.value).toBe('Later');
      await press(screen, 'pc-commit');
      expect(createBlogMosaic).toHaveBeenCalledWith(context, '2026-09-02', { caption: 'Later', audience: resume.audience, key: 'mosaic-key-c' });
    });

    it('blocks adding a photo to a mosaic from a different trip day', async () => {
      mockFetch(twoDays);
      const existingMosaic = { id: 'm9', dayDate: '2026-09-02', caption: 'Market', photoCount: 0 };
      const screen = render(<PhotoFirstComposer {...baseProps} mosaicsEnabled existingMosaic={existingMosaic} files={files} />);
      expect(await screen.findAllByText(/Remove this photo to add it to that day/)).toHaveLength(2);
      expect(screen.getByTestId('pc-commit').props.disabled).toBe(true);
    });

    it('adds same-day photos to an existing mosaic, up to its limit', async () => {
      mockFetch({ buckets: [{ dayDate: '2026-09-02', clientIds: ['f0', 'f1', 'f2'] }], unassigned: [], outOfRange: [] });
      const sameDayFiles = files.map(file => ({ ...file, capturedAt: '2026-09-02T10:00:00' }));
      const existing = { id: 'm9', dayDate: '2026-09-02', caption: 'Market', photoCount: 26 };
      const screen = render(<PhotoFirstComposer {...baseProps} mosaicsEnabled existingMosaic={existing} files={sameDayFiles} />);
      expect(await screen.findByTestId('pc-existing-mosaic')).toBeTruthy();
      expect(screen.queryByTestId('pc-audience')).toBeNull();
      await waitFor(() => expect(screen.getByTestId('pc-commit').props.disabled).toBe(false));
      screen.rerender(<PhotoFirstComposer {...baseProps} mosaicsEnabled existingMosaic={{ ...existing, photoCount: 28 }} files={sameDayFiles} />);
      expect(screen.getByTestId('pc-mosaic-full')).toBeTruthy();
      expect(screen.getByTestId('pc-commit').props.disabled).toBe(true);
      screen.rerender(<PhotoFirstComposer {...baseProps} mosaicsEnabled existingMosaic={existing} files={sameDayFiles} />);
      await press(screen, 'pc-commit');
      expect(createBlogMosaic).not.toHaveBeenCalled();
      expect(uploadBlogFiles).toHaveBeenCalledTimes(1);
      expect(uploadBlogFiles.mock.calls[0].slice(1, 2)).toEqual(['2026-09-02']);
      expect(uploadBlogFiles.mock.calls[0][3].galleryItemId).toBe('m9');
    });
  });
});
