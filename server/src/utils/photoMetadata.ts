// Generated from packages/domain/src/photoMetadata.ts by scripts/sync-planning-points.cjs.
/**
 * Reads what a camera wrote into a photo: when and where it was taken, and with what. The app reads it before a photo is
 * converted (converting drops it); the server reads it from the uploaded file, so every way of adding a photo is covered.
 *
 * Handles JPEG, PNG, WebP and HEIC/HEIF. Never throws: a photo with damaged or missing details simply has fewer of them.
 */
export type PhotoDetails = {
  cameraMake?: string;
  cameraModel?: string;
  lens?: string;
  focalLengthMm?: number;
  aperture?: number;
  exposureSeconds?: number;
  iso?: number;
  /** The camera's offset from UTC when it took the photo, such as "+02:00". */
  utcOffset?: string;
};

export type CaptureMetadata = {
  /** The camera's own clock, with no time zone: "YYYY-MM-DDTHH:MM:SS". */
  capturedAt?: string;
  capturedLat?: number;
  capturedLng?: number;
  photoDetails?: PhotoDetails;
};

export const photoCaptureDay = (capturedAt?: string | null): string | null => {
  const day = capturedAt?.match(/^(\d{4}-\d{2}-\d{2})(?:T|$)/)?.[1];
  if (!day || !capturedAt || !Number.isFinite(Date.parse(capturedAt))) return null;
  return new Date(day).toISOString().slice(0, 10) === day ? day : null;
};

/** EXIF writes "YYYY:MM:DD HH:MM:SS" with no zone. */
export const exifDateToIso = (raw: string): string | undefined => {
  const value = raw.trim();
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value);
  if (!m) return photoCaptureDay(value) ? value : undefined;
  const [, y, mo, d, h, mi, s] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`;
  return photoCaptureDay(iso) ? iso : undefined;
};

const LIMITS = { focalLengthMm: 5000, aperture: 200, exposureSeconds: 86_400, iso: 10_000_000 } as const;

/** Keeps only known, sensible values, whoever sent them. Undefined when nothing is left. */
export const cleanPhotoDetails = (value: unknown): PhotoDetails | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const input = value as Record<string, unknown>;
  const out: PhotoDetails = {};
  for (const key of ['cameraMake', 'cameraModel', 'lens'] as const) {
    // eslint-disable-next-line no-control-regex
    const text = typeof input[key] === 'string' ? (input[key] as string).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100) : '';
    if (text) out[key] = text;
  }
  for (const key of ['focalLengthMm', 'aperture', 'exposureSeconds', 'iso'] as const) {
    const number = input[key];
    if (typeof number === 'number' && Number.isFinite(number) && number > 0 && number <= LIMITS[key]) out[key] = Number(number.toPrecision(6));
  }
  if (typeof input.utcOffset === 'string' && /^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(input.utcOffset.trim())) out.utcOffset = input.utcOffset.trim();
  return Object.keys(out).length ? out : undefined;
};

/** The same for everything about when, where and how a photo was taken. Used on whatever an app or assistant sends. */
export const cleanCaptureMetadata = (value: unknown): CaptureMetadata => {
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const out: CaptureMetadata = {};
  if (typeof input.capturedAt === 'string' && input.capturedAt.length <= 40 && Number.isFinite(Date.parse(input.capturedAt))) out.capturedAt = input.capturedAt;
  const lat = input.capturedLat, lng = input.capturedLng;
  if (typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)) { out.capturedLat = lat; out.capturedLng = lng; }
  const photoDetails = cleanPhotoDetails(input.photoDetails);
  if (photoDetails) out.photoDetails = photoDetails;
  return out;
};

type Entry = { type: number; count: number; at: number };
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8 };

const ascii = (view: DataView, at: number, count: number): string => {
  let out = '';
  for (let i = 0; i < count && at + i < view.byteLength; i += 1) {
    const code = view.getUint8(at + i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
};

/** Where the TIFF block that holds the details starts, or -1. */
const findTiff = (view: DataView): number => {
  const size = view.byteLength;
  // PNG keeps it in an eXIf chunk, without the "Exif" prefix the others have.
  if (size >= 16 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    let at = 8;
    while (at + 8 <= size) {
      const type = ascii(view, at + 4, 4);
      if (type === 'eXIf') return at + 8;
      if (type === 'IDAT' || type === 'IEND') return -1; // the picture itself; cameras and phones write eXIf before it
      at += 12 + view.getUint32(at);
    }
    return -1;
  }
  if (size >= 4 && view.getUint16(0) === 0xffd8) {
    let at = 2;
    while (at + 4 <= size && view.getUint8(at) === 0xff) {
      const marker = view.getUint8(at + 1);
      // The segment can start inside what was read and its marker text just past it.
      if (marker === 0xe1 && at + 8 <= size && ascii(view, at + 4, 4) === 'Exif') return at + 10;
      if (marker === 0xda) return -1; // the picture itself
      at += 2 + view.getUint16(at + 2);
    }
    return -1;
  }
  if (size >= 20 && ascii(view, 0, 4) === 'RIFF' && ascii(view, 8, 4) === 'WEBP') {
    let at = 12;
    while (at + 8 <= size) {
      // Some programs repeat JPEG's "Exif" marker in front of the block.
      if (ascii(view, at, 4) === 'EXIF') return ascii(view, at + 8, 4) === 'Exif' ? at + 14 : at + 8;
      const length = view.getUint32(at + 4, true);
      at += 8 + length + (length % 2);
    }
    return -1;
  }
  // HEIC/HEIF: the block can be anywhere in the file, so look for its unmistakable first bytes.
  if (size >= 16 && ascii(view, 4, 4) === 'ftyp') {
    for (let at = 8; at + 14 <= size; at += 1) {
      if (view.getUint8(at) !== 0x45 || view.getUint32(at) !== 0x45786966 || view.getUint16(at + 4) !== 0) continue;
      const order = view.getUint32(at + 6);
      if (order === 0x49492a00 || order === 0x4d4d002a) return at + 6;
    }
  }
  return -1;
};

export const readPhotoMetadata = (buffer: ArrayBuffer): CaptureMetadata => {
  // Filled in as it goes, so a damaged location never loses the capture time.
  const out: CaptureMetadata = {};
  try {
    const view = new DataView(buffer);
    const start = findTiff(view);
    if (start < 0) return out;
    const order = view.getUint16(start);
    const le = order === 0x4949;
    if (!le && order !== 0x4d4d) return out;
    const u16 = (at: number) => view.getUint16(at, le);
    const u32 = (at: number) => view.getUint32(at, le);

    const directory = (offset: number): Map<number, Entry> => {
      const entries = new Map<number, Entry>();
      const count = u16(start + offset);
      for (let i = 0; i < count; i += 1) {
        const at = start + offset + 2 + i * 12;
        if (at + 12 > view.byteLength) break;
        const type = u16(at + 2);
        const values = u32(at + 4);
        entries.set(u16(at), { type, count: values, at: (TYPE_SIZE[type] ?? 8) * values <= 4 ? at + 8 : start + u32(at + 8) });
      }
      return entries;
    };
    // One damaged value must not lose the others.
    const attempt = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };
    const text = (entries: Map<number, Entry>, tag: number) => attempt(() => {
      const entry = entries.get(tag);
      return entry && entry.type === 2 ? ascii(view, entry.at, Math.min(entry.count, 256)) : undefined;
    });
    const numbers = (entry: Entry): number[] => Array.from({ length: Math.min(entry.count, 4) }, (_, i) => {
      if (entry.type === 5) { const bottom = u32(entry.at + i * 8 + 4); return bottom === 0 ? 0 : u32(entry.at + i * 8) / bottom; }
      return entry.type === 3 ? u16(entry.at + i * 2) : entry.type === 4 ? u32(entry.at + i * 4) : NaN;
    });
    const number = (entries: Map<number, Entry>, tag: number) => attempt(() => { const entry = entries.get(tag); return entry ? numbers(entry)[0] : undefined; });
    const pointer = (entries: Map<number, Entry>, tag: number) => attempt(() => { const entry = entries.get(tag); return entry ? directory(u32(entry.at)) : undefined; }) ?? new Map<number, Entry>();

    const main = directory(u32(start + 4));
    const exif = pointer(main, 0x8769);
    const gps = pointer(main, 0x8825);

    const taken = exifDateToIso(text(exif, 0x9003) ?? '') ?? exifDateToIso(text(exif, 0x9004) ?? '');
    if (taken) out.capturedAt = taken;

    const photoDetails = cleanPhotoDetails({
      cameraMake: text(main, 0x010f), cameraModel: text(main, 0x0110), lens: text(exif, 0xa434),
      focalLengthMm: number(exif, 0x920a), aperture: number(exif, 0x829d), exposureSeconds: number(exif, 0x829a), iso: number(exif, 0x8827),
      utcOffset: text(exif, 0x9011),
    });
    if (photoDetails) out.photoDetails = photoDetails;

    const degrees = (tag: number, refTag: number): number | undefined => attempt(() => {
      const entry = gps.get(tag);
      const ref = text(gps, refTag);
      if (!entry || entry.type !== 5 || entry.count !== 3 || !ref) return undefined;
      const [d, m, s] = numbers(entry);
      const value = d + m / 60 + s / 3600;
      return Number.isFinite(value) ? (/[SW]/i.test(ref) ? -value : value) : undefined;
    });
    const lat = degrees(2, 1), lng = degrees(4, 3);
    // Phones without a fix write zeros. Nobody's photo is from 0, 0.
    if (lat != null && lng != null && (lat !== 0 || lng !== 0) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) { out.capturedLat = lat; out.capturedLng = lng; }
  } catch { /* Keep what was read. */ }
  return out;
};
