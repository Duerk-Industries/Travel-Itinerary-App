import { randomUUID } from 'crypto';
import { getApiCacheSetting } from '../config/apiLimits';
import { sameAudience } from './mediaTypes';

type Selection = { sourceDate: string; photos: { id: string; itemId: string }[] };
export type PhotoBatch = Selection & (
  { action: 'delete' } |
  { action: 'move'; date: string; destination: 'day' | 'new_mosaic' | 'mosaic'; mosaicId?: string }
);

export class PhotoBatchError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

type Sharing = { audience: string; lists: string[] };
export type PhotoBatchItem = Sharing & { id: string; kind: string; dayId: string; author: string };
export type PhotoBatchAsset = {
  id: string; itemId: string; uploader: string; kind: string; state: string; position: number;
  storageAccount: string; billableBytes: number; blocked: boolean;
};

export const planPhotoBatch = (input: {
  batch: PhotoBatch; sourceDayId: string; targetDayId: string; userId: string;
  items: PhotoBatchItem[]; members: PhotoBatchAsset[];
}) => {
  const { batch, sourceDayId, targetDayId, userId, items, members } = input;
  const itemById = new Map(items.map((item) => [item.id, item]));
  const photoById = new Map(members.map((asset) => [asset.id, asset]));
  const selected = batch.photos.map(({ id, itemId }) => {
    const asset = photoById.get(id), item = itemById.get(itemId);
    if (!asset || !item || item.dayId !== sourceDayId || asset.itemId !== itemId ||
        asset.state !== 'ready' || asset.kind !== 'photo' || asset.blocked ||
        (item.kind !== 'core.gallery' && item.kind !== 'media.photo')) {
      throw new PhotoBatchError('One or more selected photos changed. Refresh the blog and select them again.');
    }
    if (asset.uploader !== userId || item.author !== userId) throw new PhotoBatchError('You can only organize photos you added.', 403);
    return { asset, item };
  });
  const created: PhotoBatchItem[] = [];
  const movedItems: string[] = [];
  const links: { assetId: string; itemId: string; kind: string; position: number }[] = [];
  const removed = batch.action === 'delete' ? selected.map(({ asset }) => asset) : [];
  const storageDeductions = new Map<string, number>();
  for (const { storageAccount, billableBytes } of removed) {
    storageDeductions.set(storageAccount, (storageDeductions.get(storageAccount) ?? 0) + billableBytes);
  }
  const affected = new Set(removed.map(({ id }) => id));

  if (batch.action === 'move' && batch.destination !== 'day') {
    const first = selected[0].item;
    const target = batch.destination === 'new_mosaic'
      ? { id: randomUUID(), kind: 'core.gallery', dayId: targetDayId, author: userId, audience: first.audience, lists: first.lists }
      : itemById.get(batch.mosaicId ?? '');
    if (!target || target.kind !== 'core.gallery' || target.dayId !== targetDayId) throw new PhotoBatchError('That mosaic is no longer available.');
    if (target.author !== userId) throw new PhotoBatchError('You can only add photos to mosaics you created.', 403);
    if (selected.some(({ item }) => !sameAudience(item, target))) throw new PhotoBatchError('Select photos shared with the same audience to put them in one mosaic.');
    const remaining = members.filter((asset) => asset.itemId === target.id);
    const arrivals = selected.filter(({ item }) => item.id !== target.id);
    if (remaining.length + arrivals.length > (getApiCacheSetting('tripBlog', 'maxAssetsPerGallery') ?? 30)) throw new PhotoBatchError('There are too many photos for that mosaic.');
    if (batch.destination === 'new_mosaic') created.push(target);
    let position = Math.max(-1, ...remaining.map((asset) => asset.position)) + 1;
    for (const { asset } of arrivals) {
      affected.add(asset.id);
      links.push({ assetId: asset.id, itemId: target.id, kind: target.kind, position: position++ });
    }
  } else if (batch.action === 'move') {
    for (const { asset, item } of selected) {
      if (item.kind === 'media.photo' && members.filter((member) => member.itemId === item.id).length === 1) {
        if (sourceDayId !== targetDayId) movedItems.push(item.id);
        continue;
      }
      const id = randomUUID();
      created.push({ ...item, id, kind: 'media.photo', dayId: targetDayId });
      links.push({ assetId: asset.id, itemId: id, kind: 'media.photo', position: 0 });
      affected.add(asset.id);
    }
  }

  const emptied = [...new Set(selected.filter(({ asset }) => affected.has(asset.id)).map(({ item }) => item.id))]
    .filter((itemId) => !members.some((asset) => asset.itemId === itemId && !affected.has(asset.id)));
  return { created, movedItems, links, removed, emptied, storageDeductions,
    clearSourceCover: batch.action === 'delete' || sourceDayId !== targetDayId ? selected.map(({ asset }) => asset.id) : [] };
};
