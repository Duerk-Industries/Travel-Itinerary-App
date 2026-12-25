/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />

import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import BlogMediaMetadataEditor from '../components/BlogMediaMetadataEditor';
import { useAudioRecorder, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';

describe('BlogMediaMetadataEditor', () => {
  beforeEach(() => {
    (setAudioModeAsync as jest.Mock).mockClear().mockResolvedValue(undefined);
  });

  it('saves a caption without requiring or changing accessibility metadata', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const view = render(<BlogMediaMetadataEditor item={{ assetId: 'asset-1', altText: 'Two travelers beside a lake' }} onSave={onSave} styles={{ button: {}, buttonText: {} }} />);
    expect(view.getByRole('header', { name: 'Photo caption' })).toBeTruthy();
    expect(view.queryByTestId('blog-media-alt-text-input')).toBeNull();
    expect(view.queryByTestId('blog-media-decorative-toggle')).toBeNull();
    fireEvent.changeText(view.getByTestId('blog-media-caption-input'), 'A day by the lake');
    const saveButton = view.getByTestId('blog-media-save-metadata');
    expect(saveButton.props.accessibilityLabel).toBe('Save caption');
    fireEvent.press(saveButton);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ caption: 'A day by the lake', tags: [] }));
  });

  it('keeps AI output as an editable draft and never saves it automatically', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const onSuggest = jest.fn().mockResolvedValue({ caption: 'Lake day', altText: 'A calm lake at sunset' });
    const view = render(<BlogMediaMetadataEditor item={{ assetId: 'asset-2' }} canSuggest onSave={onSave} onSuggest={onSuggest} styles={{ button: {}, buttonText: {} }} />);

    fireEvent.press(view.getByTestId('blog-media-suggest-metadata'));
    await waitFor(() => expect(view.getByTestId('blog-media-caption-input').props.value).toBe('Lake day'));
    expect(onSave).not.toHaveBeenCalled();
    expect(view.getByText('AI suggestion added as a draft. Review it before saving.')).toBeTruthy();
  });

  it('saves optional comma-separated tags with the media details', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const view = render(<BlogMediaMetadataEditor item={{ assetId: 'asset-tags' }} onSave={onSave} styles={{ button: {}, buttonText: {} }} />);
    fireEvent.changeText(view.getByTestId('blog-media-tags-input'), 'Food, Taipei, Night market');
    fireEvent.press(view.getByTestId('blog-media-save-metadata'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ caption: '', tags: ['Food', 'Taipei', 'Night market'] }));
  });

  it('records and transcribes a dictated caption as an editable draft', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const stop = jest.fn().mockResolvedValue(undefined);
    const record = jest.fn();
    (useAudioRecorder as jest.Mock).mockReturnValue({
      prepareToRecordAsync: jest.fn().mockResolvedValue(undefined),
      record,
      stop,
      uri: 'file:///dictated-caption.m4a',
    });
    const onTranscribe = jest.fn().mockResolvedValue({ caption: 'A quiet morning by the lake' });
    const view = render(
      <BlogMediaMetadataEditor item={{ assetId: 'asset-4' }} canRecord onSave={onSave} onTranscribe={onTranscribe} styles={{ button: {}, buttonText: {} }} />
    );

    fireEvent.press(view.getByTestId('blog-media-record-caption'));
    await waitFor(() => expect(record).toHaveBeenCalled());
    // The native recorder refuses to record at all until the app's audio session is switched
    // into a recording-capable mode first (iOS throws RecordingDisabledException otherwise).
    expect(setAudioModeAsync).toHaveBeenNthCalledWith(1, { allowsRecording: true, playsInSilentMode: true });

    fireEvent.press(view.getByTestId('blog-media-record-caption'));
    await waitFor(() => expect(stop).toHaveBeenCalled());
    await waitFor(() => expect(onTranscribe).toHaveBeenCalledWith({ uri: 'file:///dictated-caption.m4a', mimeType: 'audio/m4a', name: 'caption-recording.m4a' }));
    await waitFor(() => expect(view.getByTestId('blog-media-caption-input').props.value).toBe('A quiet morning by the lake'));
    await waitFor(() => expect(setAudioModeAsync).toHaveBeenNthCalledWith(2, { allowsRecording: false }));
    expect(onSave).not.toHaveBeenCalled();
    expect(view.getByText('Transcribed. Review your caption before saving.')).toBeTruthy();
    fireEvent.press(view.getByTestId('blog-media-save-metadata'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ caption: 'A quiet morning by the lake', tags: [] }));
  });

  it('shows a notice instead of recording when microphone permission is denied, and never touches the audio session', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    (requestRecordingPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false, status: 'denied' });
    const onTranscribe = jest.fn();
    const view = render(
      <BlogMediaMetadataEditor item={{ assetId: 'asset-5' }} canRecord onSave={onSave} onTranscribe={onTranscribe} styles={{ button: {}, buttonText: {} }} />
    );

    fireEvent.press(view.getByTestId('blog-media-record-caption'));
    await waitFor(() => expect(view.getByText('Microphone access is needed to record a caption.')).toBeTruthy());
    expect(onTranscribe).not.toHaveBeenCalled();
    expect(setAudioModeAsync).not.toHaveBeenCalled();
  });

  it('shows a notice instead of crashing when the device refuses to enable recording', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    (setAudioModeAsync as jest.Mock).mockRejectedValueOnce(new Error('Recording not allowed on iOS.'));
    const record = jest.fn();
    (useAudioRecorder as jest.Mock).mockReturnValue({
      prepareToRecordAsync: jest.fn().mockResolvedValue(undefined),
      record,
      stop: jest.fn().mockResolvedValue(undefined),
      uri: 'file:///dictated-caption.m4a',
    });
    const onTranscribe = jest.fn();
    const view = render(
      <BlogMediaMetadataEditor item={{ assetId: 'asset-6' }} canRecord onSave={onSave} onTranscribe={onTranscribe} styles={{ button: {}, buttonText: {} }} />
    );

    fireEvent.press(view.getByTestId('blog-media-record-caption'));
    await waitFor(() => expect(view.getByText('Recording not allowed on iOS.')).toBeTruthy());
    expect(record).not.toHaveBeenCalled();
    expect(onTranscribe).not.toHaveBeenCalled();
  });
});
