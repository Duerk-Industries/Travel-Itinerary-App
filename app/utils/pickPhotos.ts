// Picks photos from the phone's library, or the file chooser on the web, ready to upload.
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { SUPPORTED_PHOTO_MIME_TYPES, guessMimeTypeFromName } from './blogUpload';
import { convertImageToJpeg, isHeicMimeType } from './heicToJpeg';

export type PickedPhoto = { uri: string; blob: Blob; mimeType: string; size: number };

/** Empty when the person cancels. Throws a message to show when photos can't be used. */
export const pickPhotos = async (limit: number): Promise<PickedPhoto[]> => {
  if (Platform.OS !== 'web' && !(await ImagePicker.requestMediaLibraryPermissionsAsync()).granted) {
    throw new Error('Allow photo library access in Settings to choose photos.');
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: limit, quality: 1,
    // iPhone photos are HEIC, which browsers can't show; this asks iOS for a JPEG.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  if (result.canceled || !result.assets?.length) return [];
  return Promise.all(result.assets.slice(0, limit).map(async (asset) => {
    let uri = asset.uri;
    let mimeType = asset.mimeType || guessMimeTypeFromName(asset.fileName) || 'image/jpeg';
    if (isHeicMimeType(mimeType, asset.fileName)) {
      const converted = await convertImageToJpeg(uri).catch(() => null);
      if (converted) { uri = converted; mimeType = 'image/jpeg'; }
    }
    if (!SUPPORTED_PHOTO_MIME_TYPES.includes(mimeType)) throw new Error('Please choose JPEG or PNG photos.');
    const blob = await (await fetch(uri)).blob();
    return { uri, blob, mimeType, size: blob.size };
  }));
};
