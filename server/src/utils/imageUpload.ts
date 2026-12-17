// Uploaded photos (expense receipts, activity photos) accept these types only.
export const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

/** The declared type is client-supplied, so the first bytes must agree with it before anything is stored. */
export const looksLikeImage = (bytes: Buffer, mimeType: string): boolean => {
  if (mimeType === 'image/png') return bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mimeType === 'image/webp') return bytes.length > 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
};

/** An accepted image type whose bytes match it. */
export const isAcceptableImage = (bytes: Buffer, mimeType: string): boolean =>
  ALLOWED_IMAGE_MIME_TYPES.has(mimeType) && looksLikeImage(bytes, mimeType);
