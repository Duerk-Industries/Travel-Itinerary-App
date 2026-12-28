// When, where and with what a photo was taken, read on the device. The composer sorts photos into days by capture time,
// and converting a photo (HEIC to JPEG) drops these details, so they are read from the original file first.
// The server reads the uploaded file too and fills in what is missing (blogMediaProcessingService.ts).
//
// Native goes through expo-image-picker's own `exif: true` output (readNativeExifCapture); everything else reads the file.
import { cleanPhotoDetails, exifDateToIso, readPhotoMetadata, type CaptureMetadata, type PhotoDetails } from '../../packages/domain/src/photoMetadata';

export { photoCaptureDay } from '../../packages/domain/src/photoMetadata';
export type { CaptureMetadata, PhotoDetails };

export const readImageCaptureMetadataFromBuffer = readPhotoMetadata;

const readBytes = (blob: Blob): Promise<ArrayBuffer> => {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  // React Native's Blob exposes its bytes through FileReader.
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new Error('Photo metadata read was canceled'));
    reader.readAsArrayBuffer(blob);
  });
};

export const readImageCaptureMetadata = async (blob: Blob, mimeType = blob?.type): Promise<CaptureMetadata> => {
  try {
    const heic = /^image\/hei[cf]/i.test(mimeType || '');
    if (!heic && !/^image\/(jpe?g|png)$/i.test(mimeType || '')) return {};
    // Some phones put a color profile or preview picture before EXIF. A HEIC file can have it at the end.
    let found: CaptureMetadata = {};
    for (const bytes of [128 * 1024, 1024 * 1024, ...(heic ? [blob.size] : [])]) {
      found = { ...found, ...(await readBytes(blob.slice(0, bytes)).then(readPhotoMetadata, () => ({}))) };
      if ((found.capturedAt && found.capturedLat != null) || blob.size <= bytes) break;
    }
    return found;
  } catch {
    return {};
  }
};

// expo-image-picker returns a loosely-typed object whose keys differ by platform (iOS nests under
// "{Exif}" / "{GPS}" / "{TIFF}", Android flattens). Pull what we can, defensively.
export const readNativeExifCapture = (exif: Record<string, any> | null | undefined): CaptureMetadata => {
  if (!exif || typeof exif !== 'object') return {};
  const nestedExif = exif['{Exif}'] ?? exif.Exif ?? exif;
  const nestedGps = exif['{GPS}'] ?? exif.GPS ?? exif;
  const nestedTiff = exif['{TIFF}'] ?? exif.TIFF ?? exif;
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

  const number = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const raw = nestedExif?.[key] ?? exif[key];
      const value = Number(Array.isArray(raw) ? raw[0] : raw ?? NaN);
      if (Number.isFinite(value) && value > 0) return value;
    }
    return undefined;
  };
  const photoDetails = cleanPhotoDetails({
    cameraMake: nestedTiff?.Make ?? exif.Make, cameraModel: nestedTiff?.Model ?? exif.Model, lens: nestedExif?.LensModel ?? exif.LensModel,
    focalLengthMm: number('FocalLength'), aperture: number('FNumber'), exposureSeconds: number('ExposureTime'),
    iso: number('ISOSpeedRatings', 'PhotographicSensitivity'), utcOffset: nestedExif?.OffsetTimeOriginal ?? exif.OffsetTimeOriginal,
  });
  if (photoDetails) out.photoDetails = photoDetails;
  return out;
};
