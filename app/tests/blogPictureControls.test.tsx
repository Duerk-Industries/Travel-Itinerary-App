/** @jest-environment node */
import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import BlogMainPicture from '../components/BlogMainPicture';
import BlogPhotoUpdateNotice from '../components/BlogPhotoUpdateNotice';

const context = { tripId: 'trip-pictures', backendUrl: 'https://pictures.test', headers: { Authorization: 'Bearer owner' } };
describe('blog picture controls', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => { fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ notified: 2 }) }); global.fetch = fetchMock; });
  it('changes the saved cover and can restore the itinerary default', async () => {
    const changed = jest.fn();
    const screen = render(<BlogMainPicture {...context} cover={{ assetId: null, url: 'https://pictures.test/itinerary.jpg', source: 'itinerary' }} photos={[{ id: 'photo', primaryUrl: 'https://pictures.test/photo.jpg', altText: 'Mountain' }]} canEdit styles={{ button: {}, buttonText: {} } as any} onChanged={changed} />);
    expect(screen.getByTestId('blog-main-picture').props.source.uri).toContain('itinerary.jpg');
    fireEvent.press(screen.getByText('Change main picture'));
    fireEvent.press(screen.getByLabelText('Mountain'));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ assetId: 'photo' });
    fireEvent.press(screen.getByText('Change main picture'));
    fireEvent.press(screen.getByText('Use itinerary picture'));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ assetId: null });
  });
  it('offers notifications after upload and sends only when selected', async () => {
    const screen = render(<BlogPhotoUpdateNotice {...context} assetIds={['new-photo']} onDismiss={jest.fn()} />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText('Notify Trip Followers'));
    await screen.findByText('Trip Followers will be notified, if their notification settings allow it.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ assetIds: ['new-photo'] });
    expect(screen.queryByText('Notify Trip Followers')).toBeNull();
  });
});
