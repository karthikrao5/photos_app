import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp, { type Exif } from 'sharp';

/**
 * Writes a small photo library for smoke tests and local development:
 *   node --import tsx scripts/make-fixtures.ts <folder>
 * JPEGs with EXIF (dates, offset, GPS, orientation), a PNG, a HEIC, a duplicate copy, and files
 * that must be ignored (video, text).
 */
const out = process.argv[2];
if (!out) throw new Error('usage: make-fixtures.ts <folder>');

const jpeg = (color: string, exif: Exif, orientation?: number) => {
  let img = sharp({ create: { width: 64, height: 40, channels: 3, background: color } }).jpeg();
  if (orientation) img = img.withMetadata({ orientation });
  return img.withExifMerge(exif);
};

await mkdir(path.join(out, '2024/Japan'), { recursive: true });
await mkdir(path.join(out, 'Scans'), { recursive: true });
await mkdir(path.join(out, 'Backup'), { recursive: true });

await jpeg('#d33', {
  IFD0: { Make: 'FixtureCam', Model: 'F1' },
  IFD2: { DateTimeOriginal: '2024:04:02 09:15:00', OffsetTimeOriginal: '+09:00' },
  IFD3: {
    GPSLatitudeRef: 'N',
    GPSLatitude: '35/1 0/1 0/1',
    GPSLongitudeRef: 'E',
    GPSLongitude: '135/1 46/1 0/1',
  },
}).toFile(path.join(out, '2024/Japan/kyoto.jpg'));
await jpeg('#36c', { IFD2: { DateTimeOriginal: '2024:04:03 18:00:00' } }, 6).toFile(
  path.join(out, '2024/Japan/portrait.jpg'),
);
await sharp({ create: { width: 48, height: 48, channels: 3, background: '#aa3' } })
  .png()
  .toFile(path.join(out, 'Scans/old-scan.png'));
await copyFile(
  path.join(import.meta.dirname, '../test/fixtures/sample.heic'),
  path.join(out, '2024/phone.heic'),
);
await copyFile(path.join(out, '2024/Japan/kyoto.jpg'), path.join(out, 'Backup/kyoto-copy.jpg'));
await writeFile(path.join(out, '2024/clip.mov'), 'not a real video');
await writeFile(path.join(out, 'notes.txt'), 'not a photo');
console.log(`fixtures written to ${out}`);
