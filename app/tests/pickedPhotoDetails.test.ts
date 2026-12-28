/** @jest-environment jsdom */
import * as ImagePicker from 'expo-image-picker';
import { pickBlogBrowserMedia } from '../utils/blogBrowserPicker';
import { uploadOneBlogFile } from '../utils/blogUpload';
import { readImageCaptureMetadata, readNativeExifCapture } from '../utils/exifCapture';
import { normalizeShareIntentFiles } from '../utils/incomingShare';
import { pickPhotos } from '../utils/pickPhotos';

jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: jest.fn(() => ({ renderAsync: async () => ({ saveAsync: async () => ({ uri: 'file:///converted.jpg' }) }) })) },
  SaveFormat: { JPEG: 'jpeg' },
}), { virtual: true });

// A big-endian TIFF block with the camera, lens-free exposure settings, time and place, as an iPhone writes it.
const tiff = (): Buffer => {
  const ascii = (text: string) => Buffer.from(`${text}\0`, 'latin1');
  const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const ratio = (...values: Array<[number, number]>) => Buffer.concat(values.map(([a, b]) => Buffer.concat([u32(a), u32(b)])));
  type Field = [tag: number, type: number, count: number, value: Buffer];
  const table = (at: number, fields: Field[]): Buffer => {
    let next = at + 2 + fields.length * 12 + 4;
    const extra: Buffer[] = [];
    const rows = fields.map(([tag, type, count, value]) => {
      const inline = value.length <= 4;
      const row = Buffer.concat([u16(tag), u16(type), u32(count), inline ? Buffer.concat([value, Buffer.alloc(4 - value.length)]) : u32(next)]);
      if (!inline) { extra.push(value); next += value.length; }
      return row;
    });
    return Buffer.concat([u16(fields.length), ...rows, u32(0), ...extra]);
  };
  const exif = (at: number) => table(at, [
    [0x829a, 5, 1, ratio([1, 120])], [0x829d, 5, 1, ratio([178, 100])], [0x8827, 3, 1, u16(64)],
    [0x9003, 2, 20, ascii('2027:05:10 09:30:00')], [0x9011, 2, 7, ascii('+01:00')], [0x920a, 5, 1, ratio([677, 100])],
  ]);
  const gps = (at: number) => table(at, [
    [1, 2, 2, ascii('N')], [2, 5, 3, ratio([38, 1], [42, 1], [0, 1])], [3, 2, 2, ascii('W')], [4, 5, 3, ratio([9, 1], [8, 1], [24, 1])],
  ]);
  const main = (exifAt: number, gpsAt: number) => table(8, [
    [0x010f, 2, 6, ascii('Apple')], [0x0110, 2, 10, ascii('iPhone 17')], [0x8769, 4, 1, u32(exifAt)], [0x8825, 4, 1, u32(gpsAt)],
  ]);
  const exifAt = 8 + main(0, 0).length, gpsAt = exifAt + exif(0).length;
  return Buffer.concat([Buffer.from('MM', 'latin1'), u16(0x2a), u32(8), main(exifAt, gpsAt), exif(exifAt), gps(gpsAt)]);
};
const heic = (leading = 0) => Buffer.concat([
  Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(12 + leading), Buffer.from('Exif\0\0', 'latin1'), tiff(), Buffer.alloc(64),
]);
const asBlob = (bytes: Buffer, type = 'image/heic') => ({
  type, size: bytes.length, slice: (from: number, to: number) => ({ arrayBuffer: async () => new Uint8Array(bytes.subarray(from, to)).buffer }),
}) as unknown as Blob;

const taken = {
  capturedAt: '2027-05-10T09:30:00', capturedLat: 38.7, capturedLng: expect.closeTo(-9.14, 4),
  photoDetails: { cameraMake: 'Apple', cameraModel: 'iPhone 17', exposureSeconds: 0.00833333, aperture: 1.78, iso: 64, focalLengthMm: 6.77, utcOffset: '+01:00' },
};

describe('photo details in every way of adding a photo', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; document.querySelectorAll('input[type=file]').forEach((input) => input.remove()); });

  it('reads an iPhone HEIC file, wherever the details are in it', async () => {
    expect(await readImageCaptureMetadata(asBlob(heic()))).toEqual(taken);
    expect(await readImageCaptureMetadata(asBlob(heic(1_500_000)))).toEqual(taken);
    expect(await readImageCaptureMetadata(asBlob(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(100)])))).toEqual({});
  });

  it('reads camera settings from the phone\'s picker on iOS and Android', () => {
    expect(readNativeExifCapture({
      '{TIFF}': { Make: 'Apple', Model: 'iPhone 17' }, '{GPS}': {},
      '{Exif}': { DateTimeOriginal: '2027:05:10 09:30:00', FNumber: 1.78, ISOSpeedRatings: [64], ExposureTime: 0.01, LensModel: 'Main', OffsetTimeOriginal: '+01:00' },
    }).photoDetails).toEqual({ cameraMake: 'Apple', cameraModel: 'iPhone 17', aperture: 1.78, iso: 64, exposureSeconds: 0.01, lens: 'Main', utcOffset: '+01:00' });
    expect(readNativeExifCapture({ Make: 'Google', Model: 'Pixel 11', PhotographicSensitivity: '100', FocalLength: 6.9 }).photoDetails)
      .toEqual({ cameraMake: 'Google', cameraModel: 'Pixel 11', iso: 100, focalLengthMm: 6.9 });
  });

  it('keeps the details of a HEIC photo shared from another app, read before it is converted', async () => {
    global.fetch = jest.fn(async (path: string) => ({ blob: async () => (path.endsWith('.HEIC') ? asBlob(heic()) : { size: 10 }) })) as any;
    const [file] = await normalizeShareIntentFiles([{ path: 'file:///a.HEIC', mimeType: 'image/heic', fileName: 'a.HEIC' }]);
    expect(file).toMatchObject({ mimeType: 'image/jpeg', name: 'a.jpg', ...taken });
  });

  it('keeps them for a Story, and asks the phone for them', async () => {
    (ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///a.heic', mimeType: 'image/heic', fileName: 'a.heic', exif: null }] });
    global.fetch = jest.fn(async (path: string) => ({ blob: async () => (path.endsWith('.heic') ? asBlob(heic()) : { size: 10 }) })) as any;
    expect(await pickPhotos(3)).toEqual([{ uri: 'file:///converted.jpg', blob: { size: 10 }, size: 10, mimeType: 'image/jpeg', ...taken }]);
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ exif: true }));
  });

  it('reads a HEIC file chosen in the browser, even when it can\'t be converted', async () => {
    Object.assign(URL, { createObjectURL: () => 'blob:photo', revokeObjectURL: () => undefined }); // jsdom has neither
    const picked = pickBlogBrowserMedia(new AbortController().signal);
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [Object.assign(asBlob(heic(), ''), { name: 'IMG_1.HEIC' })] });
    input.dispatchEvent(new Event('change'));
    expect(await picked).toMatchObject([{ name: 'IMG_1.HEIC', ...taken }]);
  });

  it('sends the details with the upload', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ asset: { id: 'a', state: 'ready' } }) }) as any;
    await uploadOneBlogFile({ backendUrl: 'https://api.test', headers: {}, tripId: 't' }, '2027-05-10', { blob: {}, mimeType: 'image/jpeg', size: 5, capturedAt: taken.capturedAt, photoDetails: taken.photoDetails });
    expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).toMatchObject({ capturedAt: taken.capturedAt, photoDetails: taken.photoDetails });
  });
});
