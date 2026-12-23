/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { render, fireEvent, within } from '@testing-library/react-native';
import DayMediaGallery from '../components/DayMediaGallery';
import DayMediaLightbox from '../components/DayMediaLightbox';

const styles = { button: {}, buttonText: {} };

const makeItems = () => [
  { id: 'item-1', assetId: 'asset-1', kindKey: 'media.photo', primaryUrl: 'https://example.com/1.jpg', thumbnailUrl: 'https://example.com/1-thumb.jpg', caption: 'First caption' },
  { id: 'item-2', assetId: 'asset-2', kindKey: 'media.photo', primaryUrl: 'https://example.com/2.jpg', thumbnailUrl: 'https://example.com/2-thumb.jpg', caption: null },
  { id: 'item-3', assetId: 'asset-3', kindKey: 'media.video', primaryUrl: 'https://example.com/3.mp4', thumbnailUrl: null, caption: 'Third caption' },
];

describe('DayMediaGallery — photo mosaic', () => {
  it('renders every item (up to 4) as its own tile, each opening the lightbox', () => {
    const items = makeItems();
    const onOpenLightbox = jest.fn();
    const { getByTestId } = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" canSetCover={false} onSetCover={() => {}} onOpenLightbox={onOpenLightbox} styles={styles} />
    );
    items.forEach((item) => expect(getByTestId(`day-media-grid-tile-${item.id}`)).toBeTruthy());
    fireEvent.press(getByTestId('day-media-grid-tile-item-2'));
    expect(onOpenLightbox).toHaveBeenCalledWith(items[1]);
  });

  it('shows only captions that exist, each attributed to its own tile', () => {
    const items = makeItems();
    const { getByTestId, queryByTestId } = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" canSetCover={false} onSetCover={() => {}} onOpenLightbox={() => {}} styles={styles} />
    );
    const mosaic = within(getByTestId('day-photo-mosaic-2026-09-10'));
    expect(mosaic.getByTestId('day-media-grid-tile-item-2')).toBeTruthy();
    expect(mosaic.queryByTestId('day-media-grid-tile-item-1')).toBeNull();
    expect(mosaic.queryByTestId('day-media-grid-tile-item-3')).toBeNull();
    expect(getByTestId('day-media-caption-item-1').props.children).toBe('First caption');
    expect(queryByTestId('day-media-caption-item-2')).toBeNull();
    expect(getByTestId('day-media-caption-item-3').props.children).toBe('Third caption');
  });

  it('shows a "+N" overflow badge on the fourth tile once there are more than four items', () => {
    const items = Array.from({ length: 5 }, (_, index) => ({ id: 'item-' + (index + 1), kindKey: 'media.photo', primaryUrl: 'https://example.com/photo.jpg' }));
    const { getByTestId, queryByTestId } = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" canSetCover={false} onSetCover={() => {}} onOpenLightbox={() => {}} styles={styles} />
    );
    // Only the first four render as tiles — the rest are reachable through the lightbox, not a fifth tile.
    expect(queryByTestId('day-media-grid-tile-item-5')).toBeNull();
    expect(getByTestId('day-media-overflow-count').props.children.join('')).toBe('+1');
  });

  it('only offers cover controls in edit mode', () => {
    const items = makeItems();
    const readOnlyRender = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" canSetCover={false} onSetCover={() => {}} onOpenLightbox={() => {}} styles={styles} />
    );
    expect(readOnlyRender.queryByTestId('day-media-set-cover-item-2')).toBeNull();
    expect(readOnlyRender.queryByTestId('day-media-cover-badge-item-1')).toBeNull();
  });

  it('shows a filled "Cover" badge on the current cover tile and an actionable star on every other tile, so the two states read consistently instead of a button just disappearing', () => {
    const items = makeItems();
    const { getByTestId, queryByTestId } = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" canSetCover onSetCover={() => {}} onOpenLightbox={() => {}} styles={styles} />
    );
    // item-1 is the cover — it shows the non-interactive badge, not the action button.
    expect(getByTestId('day-media-cover-badge-item-1')).toBeTruthy();
    expect(queryByTestId('day-media-set-cover-item-1')).toBeNull();
    // Every other eligible tile shows the actionable button, not a badge.
    expect(getByTestId('day-media-set-cover-item-2')).toBeTruthy();
    expect(queryByTestId('day-media-cover-badge-item-2')).toBeNull();
    expect(getByTestId('day-media-set-cover-item-3')).toBeTruthy();
  });

  it('calls onSetCover with the pressed tile\'s own item', () => {
    const items = makeItems();
    const onSetCover = jest.fn();
    const { getByTestId } = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" canSetCover onSetCover={onSetCover} onOpenLightbox={() => {}} styles={styles} />
    );
    fireEvent.press(getByTestId('day-media-set-cover-item-3'));
    expect(onSetCover).toHaveBeenCalledWith(items[2]);
  });

  it('marks the proposed most-loved photo on its own tile, leaving confirmation to the traveler', () => {
    const items = makeItems();
    const onSetCover = jest.fn();
    const { getByTestId, queryByTestId } = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" proposedCoverAssetId="asset-3" canSetCover onSetCover={onSetCover} onOpenLightbox={() => {}} styles={styles} />
    );
    expect(getByTestId('day-media-cover-proposal-item-3')).toBeTruthy();
    expect(queryByTestId('day-media-cover-proposal-item-1')).toBeNull();
    expect(onSetCover).not.toHaveBeenCalled();
    fireEvent.press(getByTestId('day-media-set-cover-item-3'));
    expect(onSetCover).toHaveBeenCalledWith(items[2]);
  });

  it('removes a specific tile\'s item without disturbing the others', () => {
    const items = makeItems();
    const onRemove = jest.fn();
    const { getByTestId } = render(
      <DayMediaGallery items={items} dayDate="2026-09-10" coverItemId="item-1" canRemove onRemove={onRemove} onOpenLightbox={() => {}} styles={styles} />
    );
    fireEvent.press(getByTestId('day-media-remove-item-2'));
    expect(onRemove).toHaveBeenCalledWith(items[1]);
  });
});

describe('DayMediaLightbox', () => {
  it('opens the selected photo and changes the individual reaction target with buttons and swipes', () => {
    const items = makeItems().slice(0, 2);
    const screen = render(
      <DayMediaLightbox visible initialAssetId="asset-2" items={items} onClose={() => {}} styles={styles}
        canReact getEngagementSummary={() => ({ reactionCounts: {}, reactionTotal: 0, commentCount: 0, userReaction: null })} onToggleReaction={async () => {}} />
    );
    expect(screen.getByTestId('day-media-full-photo').props.source.uri).toBe(items[1].primaryUrl);
    expect(screen.getByTestId('lightbox-reactions-asset-2-add')).toBeTruthy();
    fireEvent.press(screen.getByTestId('day-media-previous'));
    expect(screen.getByTestId('lightbox-reactions-asset-1-add')).toBeTruthy();
    const surface = screen.getByTestId('day-media-swipe-surface');
    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 150, pageY: 40 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 30, pageY: 45 }] } });
    expect(screen.getByTestId('lightbox-reactions-asset-2-add')).toBeTruthy();
    fireEvent(surface, 'touchStart', { nativeEvent: { touches: [{ pageX: 30, pageY: 40 }] } });
    fireEvent(surface, 'touchEnd', { nativeEvent: { changedTouches: [{ pageX: 150, pageY: 42 }] } });
    expect(screen.getByTestId('lightbox-reactions-asset-1-add')).toBeTruthy();
  });

  it('renders every item as a tile, and tapping a video tile switches to inline playback', () => {
    const items = makeItems();
    const { getByTestId, queryByTestId } = render(
      <DayMediaLightbox visible items={items} dayDate="2026-09-10" onClose={() => {}} styles={styles} />
    );
    items.forEach((item) => expect(getByTestId(`day-media-tile-${item.id}`)).toBeTruthy());
    fireEvent.press(getByTestId('day-media-tile-item-3'));
    // The grid is replaced by the enlarged/playing view — tiles should no longer be present.
    expect(queryByTestId('day-media-tile-item-3')).toBeNull();
  });
});
