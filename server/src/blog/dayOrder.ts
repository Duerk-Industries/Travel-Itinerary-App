type OrderedItem = {
  id: string; kindKey?: string; sortKey?: string; mediaKind?: string;
  createdAt?: string | Date | null; capturedAt?: string | Date | null; assets?: OrderedItem[];
};
const time = (value: string | Date | null | undefined) => value ? new Date(value).getTime() || 0 : 0;
const captureTime = (item: OrderedItem) => time(item.capturedAt) || time(item.createdAt);
const byCapture = (a: OrderedItem, b: OrderedItem) => captureTime(a) - captureTime(b)
  || time(a.createdAt) - time(b.createdAt) || a.id.localeCompare(b.id);
const photo = (item: OrderedItem) => item.mediaKind === 'photo' || item.kindKey === 'media.photo';
const firstPhoto = (item: OrderedItem) => photo(item) ? item : item.assets?.filter(photo).sort(byCapture)[0];

export const orderBlogDayItems = <T extends OrderedItem>(items: T[], saved: boolean): T[] => {
  const ordered = [...items].sort((a, b) => String(a.sortKey ?? '').localeCompare(String(b.sortKey ?? '')) || time(a.createdAt) - time(b.createdAt));
  if (saved || items.some(item => /^\d{12}$/.test(item.sortKey ?? ''))) return ordered;
  const photos = ordered.flatMap(item => {
    const cover = firstPhoto(item);
    return cover ? [{ item, cover }] : [];
  }).sort((a, b) => byCapture(a.cover, b.cover));
  let nextPhoto = 0;
  return ordered.map(item => {
    const next = firstPhoto(item) ? photos[nextPhoto++].item : item;
    return next.assets ? { ...next, assets: [...next.assets].sort(byCapture) } : next;
  });
};

// Capture/upload timestamps are used for ordering and omitted from public documents.
export const publicDayOrder = (items: any[]): any[] =>
  items.map(({ capturedAt, createdAt, assets, ...item }) => ({
    ...item, ...(assets ? { assets: assets.map(({ capturedAt, createdAt, ...asset }: any) => asset) } : {}),
  }));
