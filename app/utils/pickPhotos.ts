// Picks photos from the phone's library, or the file chooser on the web, ready to upload.
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { SUPPORTED_PHOTO_MIME_TYPES, guessMimeTypeFromName, isVideoMimeType, type PickedMediaFile } from './blogUpload';
import { readImageCaptureMetadata, readNativeExifCapture, type CaptureMetadata } from './exifCapture';
import { convertImageToJpeg, isHeicMimeType, toJpegName } from './heicToJpeg';

export type PickedPhoto = CaptureMetadata & { uri: string; blob: Blob; mimeType: string; size: number };

/**
 * Turns what the phone's picker or camera returned into a file to upload, with when, where and how it was taken.
 * A HEIC photo becomes a JPEG, which drops those details, so they are read from the original first.
 */
export const readPickedAsset = async (asset: ImagePicker.ImagePickerAsset): Promise<PickedMediaFile & { blob: Blob; previewUri: string }> => {
  let mimeType = asset.mimeType || guessMimeTypeFromName(asset.fileName);
  let uri = asset.uri;
  let name = asset.fileName ?? null;
  const pickerCapture = readNativeExifCapture(asset.exif);
  let blob: Blob | null = null;
  let fileCapture: CaptureMetadata = {};
  if (isHeicMimeType(mimeType, name)) {
    if (!pickerCapture.capturedAt) {
      fileCapture = await fetch(uri).then((response) => response.blob()).then((original) => readImageCaptureMetadata(original, 'image/heic')).catch(() => ({}));
    }
    const jpegUri = await convertImageToJpeg(uri).catch(() => null);
    if (jpegUri) { uri = jpegUri; mimeType = 'image/jpeg'; name = toJpegName(name); }
    blob = await (await fetch(uri)).blob();
  } else {
    blob = await (await fetch(uri)).blob();
    if (!pickerCapture.capturedAt) fileCapture = await readImageCaptureMetadata(blob, mimeType ?? undefined);
  }
  return {
    blob, mimeType, size: uri !== asset.uri ? blob.size : (asset.fileSize ?? blob.size),
    name: name ?? (isVideoMimeType(mimeType) ? 'video' : 'photo'), previewUri: uri, ...fileCapture, ...pickerCapture,
  };
};

/** Empty when the person cancels. Throws a message to show when photos can't be used. */
export const pickPhotos = async (limit: number): Promise<PickedPhoto[]> => {
  if (Platform.OS !== 'web' && !(await ImagePicker.requestMediaLibraryPermissionsAsync()).granted) {
    throw new Error('Allow photo library access in Settings to choose photos.');
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: limit, quality: 1, exif: true,
    // iPhone photos are HEIC, which browsers can't show; this asks iOS for a JPEG.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  if (result.canceled || !result.assets?.length) return [];
  return Promise.all(result.assets.slice(0, limit).map(async (asset) => {
    const { previewUri, name: _name, ...file } = await readPickedAsset(asset);
    const mimeType = file.mimeType || 'image/jpeg';
    if (!SUPPORTED_PHOTO_MIME_TYPES.includes(mimeType)) throw new Error('Please choose JPEG or PNG photos.');
    return { ...file, uri: previewUri, mimeType, size: file.blob.size } as PickedPhoto;
  }));
};
