// Slice 1 of the photo-first composer (A2) — the client is the only place a photo's capture time
// and location can be read (architecture §8/§14.7: "the server never parses EXIF itself"). The
// composer buckets photos by capture day, and the day-facts time-span chip reads the same field;
// without this every asset's captured_at is NULL and every photo lands in "Unassigned".
//
// Native goes through expo-image-picker's own `exif: true` output (see readNativeExifCapture).
// Web has no picker EXIF, so this is a deliberately small JPEG and PNG Exif reader — enough for
// DateTimeOriginal and the GPS IFD, nothing more. Any parse failure returns {} and the upload
// proceeds exactly as it does today.

export const photoCaptureDay = (capturedAt?: string | null): string | null => {
  const day = capturedAt?.match(/^(\d{4}-\d{2}-\d{2})(?:T|$)/)?.[1];
  if (!day || !capturedAt || !Number.isFinite(Date.parse(capturedAt))) return null;
  return new Date(day).toISOString().slice(0, 10) === day ? day : null;
};

export type CaptureMetadata = {
  capturedAt?: string;
  capturedLat?: number;
  capturedLng?: number;
};

// EXIF DateTimeOriginal is "YYYY:MM:DD HH:MM:SS" with no zone. Keep it as a naive local wall-clock
// ISO string ("YYYY-MM-DDTHH:MM:SS") — the server buckets against the trip's own calendar days.
const exifDateToIso = (raw: string): string | undefined => {
  const value = raw.trim();
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value);
  if (!m) return photoCaptureDay(value) ? value : undefined;
  const [, y, mo, d, h, mi, s] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`;
  return photoCaptureDay(iso) ? iso : undefined;
};

// GPS coordinates are three RATIONALs (degrees, minutes, seconds) plus a N/S/E/W ref.
const dmsToDecimal = (dms: [number, number, number], ref: string): number | undefined => {
  if (!dms || dms.some((n) => !Number.isFinite(n))) return undefined;
  const decimal = dms[0] + dms[1] / 60 + dms[2] / 3600;
  if (!Number.isFinite(decimal)) return undefined;
  return /[SW]/i.test(ref) ? -decimal : decimal;
};

// --- Web: minimal JPEG Exif reader -----------------------------------------------------------

const TAG_DATETIME_ORIGINAL = 0x9003;
const TAG_EXIF_IFD_POINTER = 0x8769;
const TAG_GPS_IFD_POINTER = 0x8825;
const TAG_GPS_LAT_REF = 0x0001;
const TAG_GPS_LAT = 0x0002;
const TAG_GPS_LNG_REF = 0x0003;
const TAG_GPS_LNG = 0x0004;

type Reader = { u16: (o: number) => number; u32: (o: number) => number; le: boolean };

const readAscii = (view: DataView, offset: number, count: number): string => {
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
};

const readRationals = (view: DataView, r: Reader, offset: number, count: number): number[] => {
  const values: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const num = r.u32(offset + i * 8);
    const den = r.u32(offset + i * 8 + 4);
    values.push(den === 0 ? 0 : num / den);
  }
  return values;
};

// Walk one IFD, returning { tag -> {type, count, valueOffset} }. `tiffStart` is the base every
// offset in the Exif block is relative to.
const parseIfd = (view: DataView, r: Reader, tiffStart: number, ifdOffset: number): Map<number, { type: number; count: number; valueOffset: number }> => {
  const entries = new Map<number, { type: number; count: number; valueOffset: number }>();
  const count = r.u16(tiffStart + ifdOffset);
  for (let i = 0; i < count; i += 1) {
    const entry = tiffStart + ifdOffset + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = r.u16(entry);
    const type = r.u16(entry + 2);
    const valueCount = r.u32(entry + 4);
    const typeSize = type === 1 || type === 2 || type === 7 ? 1 : type === 3 ? 2 : type === 4 || type === 9 ? 4 : 8;
    const byteLength = typeSize * valueCount;
    const valueOffset = byteLength <= 4 ? entry + 8 : tiffStart + r.u32(entry + 8);
    entries.set(tag, { type, count: valueCount, valueOffset });
  }
  return entries;
};

const readGps = (view: DataView, r: Reader, tiffStart: number, gpsIfdOffset: number): { lat?: number; lng?: number } => {
  const gps = parseIfd(view, r, tiffStart, gpsIfdOffset);
  const latEntry = gps.get(TAG_GPS_LAT);
  const lngEntry = gps.get(TAG_GPS_LNG);
  const latRef = gps.get(TAG_GPS_LAT_REF);
  const lngRef = gps.get(TAG_GPS_LNG_REF);
  const result: { lat?: number; lng?: number } = {};
  if (latEntry && latEntry.count === 3 && latRef) {
    const [d, m, s] = readRationals(view, r, latEntry.valueOffset, 3);
    result.lat = dmsToDecimal([d, m, s], readAscii(view, latRef.valueOffset, latRef.count));
  }
  if (lngEntry && lngEntry.count === 3 && lngRef) {
    const [d, m, s] = readRationals(view, r, lngEntry.valueOffset, 3);
    result.lng = dmsToDecimal([d, m, s], readAscii(view, lngRef.valueOffset, lngRef.count));
  }
  return result;
};

const PNG_SIGNATURE = [0x89504e47, 0x0d0a1a0a];

/** Where the TIFF block starts, or -1. A PNG keeps the same block in an eXIf chunk, without the prefix. */
const findExif = (view: DataView): number => {
  if (view.byteLength >= 16 && view.getUint32(0) === PNG_SIGNATURE[0] && view.getUint32(4) === PNG_SIGNATURE[1]) {
    let offset = 8;
    while (offset + 8 <= view.byteLength) {
      const type = readAscii(view, offset + 4, 4);
      if (type === 'eXIf') return offset + 8;
      if (type === 'IDAT' || type === 'IEND') return -1; // the picture itself; cameras and phones write eXIf before it
      offset += 12 + view.getUint32(offset);
    }
    return -1;
  }
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return -1; // not a JPEG
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    // The segment can start inside what was read and its marker text just past it.
    if (marker === 0xe1 && offset + 8 <= view.byteLength && readAscii(view, offset + 4, 4) === 'Exif') return offset + 4 + 6; // skip "Exif\0\0"
    if (marker === 0xda) break; // start of scan — no more metadata
    offset += 2 + view.getUint16(offset + 2);
  }
  return -1;
};

export const readImageCaptureMetadataFromBuffer = (buffer: ArrayBuffer): CaptureMetadata => {
  const out: CaptureMetadata = {};
  try {
    const view = new DataView(buffer);
    const app1Start = findExif(view);
    if (app1Start < 0) return {};

    const byteOrder = view.getUint16(app1Start);
    const le = byteOrder === 0x4949;
    if (!le && byteOrder !== 0x4d4d) return {};
    const r: Reader = {
      le,
      u16: (o) => view.getUint16(o, le),
      u32: (o) => view.getUint32(o, le),
    };
    const tiffStart = app1Start;
    const ifd0Offset = r.u32(tiffStart + 4);
    const ifd0 = parseIfd(view, r, tiffStart, ifd0Offset);

    // Filled in as it goes, so a damaged location never loses the capture time.
    const exifPointer = ifd0.get(TAG_EXIF_IFD_POINTER);
    if (exifPointer) {
      const exifIfd = parseIfd(view, r, tiffStart, r.u32(exifPointer.valueOffset));
      const dto = exifIfd.get(TAG_DATETIME_ORIGINAL);
      if (dto && dto.type === 2) {
        const iso = exifDateToIso(readAscii(view, dto.valueOffset, dto.count));
        if (iso) out.capturedAt = iso;
      }
    }

    const gpsPointer = ifd0.get(TAG_GPS_IFD_POINTER);
    if (gpsPointer) {
      const { lat, lng } = readGps(view, r, tiffStart, r.u32(gpsPointer.valueOffset));
      // Phones without a fix write zeros. Nobody's photo is from 0, 0.
      if (lat != null && lng != null && (lat !== 0 || lng !== 0)) { out.capturedLat = lat; out.capturedLng = lng; }
    }

    return out;
  } catch {
    return out;
  }
};

export const readImageCaptureMetadata = async (blob: Blob, mimeType = blob?.type): Promise<CaptureMetadata> => {
  try {
    if (!/^image\/(jpe?g|png)$/i.test(mimeType || '')) return {};
    const read = async (bytes: number) => {
      const chunk = blob.slice(0, bytes);
      // React Native's Blob exposes its bytes through FileReader.
      if (typeof chunk.arrayBuffer === 'function') {
        return readImageCaptureMetadataFromBuffer(await chunk.arrayBuffer());
      }
      const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.onabort = () => reject(new Error('Photo metadata read was canceled'));
        reader.readAsArrayBuffer(chunk);
      });
      return readImageCaptureMetadataFromBuffer(buffer);
    };
    // Some phones put a color profile or preview picture before EXIF.
    const near = await read(128 * 1024);
    if ((near.capturedAt && near.capturedLat != null) || blob.size <= 128 * 1024) return near;
    return { ...near, ...(await read(1024 * 1024).catch(() => ({}))) };
  } catch {
    return {};
  }
};

// --- Native: normalize expo-image-picker's exif output ---------------------------------------

// expo-image-picker returns a loosely-typed object whose keys differ by platform (iOS nests under
// "{Exif}" / "{GPS}", Android flattens). Pull what we can, defensively.
export const readNativeExifCapture = (exif: Record<string, any> | null | undefined): CaptureMetadata => {
  if (!exif || typeof exif !== 'object') return {};
  const nestedExif = exif['{Exif}'] ?? exif.Exif ?? exif;
  const nestedGps = exif['{GPS}'] ?? exif.GPS ?? exif;
  const out: CaptureMetadata = {};

  for (const rawDate of [nestedExif?.DateTimeOriginal, exif.DateTimeOriginal, nestedExif?.DateTimeDigitized, exif.DateTimeDigitized]) {
    const iso = typeof rawDate === 'string' ? exifDateToIso(rawDate) : undefined;
    if (iso) {
      out.capturedAt = iso;
      break;
    }
  }

  const lat = Number(nestedGps?.Latitude ?? nestedGps?.GPSLatitude ?? exif?.GPSLatitude);
  const lng = Number(nestedGps?.Longitude ?? nestedGps?.GPSLongitude ?? exif?.GPSLongitude);
  const latRef = String(nestedGps?.LatitudeRef ?? nestedGps?.GPSLatitudeRef ?? exif?.GPSLatitudeRef ?? 'N');
  const lngRef = String(nestedGps?.LongitudeRef ?? nestedGps?.GPSLongitudeRef ?? exif?.GPSLongitudeRef ?? 'E');
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
    out.capturedLat = /S/i.test(latRef) ? -Math.abs(lat) : Math.abs(lat);
    out.capturedLng = /W/i.test(lngRef) ? -Math.abs(lng) : Math.abs(lng);
  }

  return out;
};
