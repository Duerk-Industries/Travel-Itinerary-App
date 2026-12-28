import sharp from 'sharp';

/** A real JPEG as a phone writes it: taken in Lisbon, with camera details and a location. */
export const phonePhoto = (takenAt: string, format: 'jpeg' | 'webp' = 'jpeg'): Promise<Buffer> =>
  sharp({ create: { width: 24, height: 16, channels: 3, background: '#4a7' } })
    .withExif({
      IFD0: { Make: 'Apple', Model: 'iPhone 17' },
      IFD2: { DateTimeOriginal: takenAt.replace(/-/g, ':').replace('T', ' '), FNumber: '178/100', ISOSpeedRatings: '64', OffsetTimeOriginal: '+01:00' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '38/1 42/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '9/1 8/1 24/1' },
    } as any)[format]().toBuffer();
