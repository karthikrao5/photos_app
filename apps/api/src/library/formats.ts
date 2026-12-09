/** Supported still images (ADR-0002, D2.6); everything else is counted and ignored. */
export type ImageFormat = 'jpeg' | 'heic' | 'png';
export type IgnoredCategory = 'video' | 'raw' | 'other';

const IMAGE_EXT: Record<string, ImageFormat> = {
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.jpe': 'jpeg',
  '.heic': 'heic',
  '.heif': 'heic',
  '.hif': 'heic',
  '.png': 'png',
};
const VIDEO_EXT = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.avi',
  '.mkv',
  '.3gp',
  '.mts',
  '.m2ts',
  '.wmv',
  '.webm',
]);
const RAW_EXT = new Set([
  '.cr2',
  '.cr3',
  '.crw',
  '.nef',
  '.nrw',
  '.arw',
  '.srf',
  '.sr2',
  '.dng',
  '.raf',
  '.orf',
  '.rw2',
  '.pef',
  '.srw',
  '.x3f',
  '.3fr',
  '.iiq',
]);

export function classifyByName(
  name: string,
): { image: ImageFormat } | { ignored: IgnoredCategory } {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  const image = IMAGE_EXT[ext];
  if (image) return { image };
  if (VIDEO_EXT.has(ext)) return { ignored: 'video' };
  if (RAW_EXT.has(ext)) return { ignored: 'raw' };
  return { ignored: 'other' };
}

const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);

/** Confirms the content really is a supported image, whatever the extension says. */
export function sniffFormat(head: Buffer): ImageFormat | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (
    head.length >= 8 &&
    head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') {
    if (HEIF_BRANDS.has(head.toString('latin1', 8, 12))) return 'heic';
  }
  return null;
}
