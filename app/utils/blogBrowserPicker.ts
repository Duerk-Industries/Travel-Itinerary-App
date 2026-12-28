import { guessMimeTypeFromName, SUPPORTED_MIME_TYPES, type PickedMediaFile } from './blogUpload';
import { readImageCaptureMetadata } from './exifCapture';
import { isHeicMimeType, toJpegName } from './heicToJpeg';

const decodeBrowserPhotoAsJpeg = async (file: File): Promise<Blob | null> => {
  const original = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = original;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(original);
  }
};

export const pickBlogBrowserMedia = async (signal: AbortSignal, takePhoto = false): Promise<PickedMediaFile[]> => {
  if (typeof document === 'undefined' || signal.aborted) return [];
  const files = await new Promise<File[]>((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = takePhoto ? 'image/*' : [...SUPPORTED_MIME_TYPES, 'image/heic', 'image/heif', '.heic', '.heif'].join(',');
    input.multiple = !takePhoto;
    if (takePhoto) input.setAttribute('capture', 'environment');
    input.hidden = true;

    const cleanup = () => {
      input.remove();
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => { cleanup(); resolve([]); };
    input.addEventListener('cancel', cancel, { once: true });
    input.addEventListener('change', () => {
      const chosen = Array.from(input.files ?? []);
      cleanup();
      resolve(chosen);
    }, { once: true });
    signal.addEventListener('abort', cancel, { once: true });
    document.body.appendChild(input);
    try { input.click(); } catch (error) { cleanup(); reject(error); }
  });

  // Convert one at a time so a batch of large pictures doesn't decode all of them in memory.
  const picked: PickedMediaFile[] = [];
  for (const file of files) {
    if (signal.aborted) break;
    let blob: Blob = file;
    let name = file.name;
    const reportedType = file.type.toLowerCase();
    let mimeType = SUPPORTED_MIME_TYPES.includes(reportedType) ? reportedType : guessMimeTypeFromName(name) || reportedType;
    // Some browsers report no type for HEIC.
    const capture = await readImageCaptureMetadata(file, isHeicMimeType(reportedType, name) ? 'image/heic' : mimeType);
    if (!SUPPORTED_MIME_TYPES.includes(reportedType) && isHeicMimeType(reportedType, name)) {
      const jpeg = await decodeBrowserPhotoAsJpeg(file);
      if (jpeg?.type === 'image/jpeg' && jpeg.size > 0) {
        blob = jpeg;
        name = toJpegName(name);
        mimeType = 'image/jpeg';
      }
    }
    picked.push({ blob, mimeType, size: blob.size, name, ...capture });
  }
  return signal.aborted ? [] : picked;
};
