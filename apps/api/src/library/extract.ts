import { ExifTool } from 'exiftool-vendored';

/** Normalized extracted metadata (ADR-0003, D3.1: what the file says). */
export interface Extracted {
  takenLocal: string | null;
  takenOffsetMinutes: number | null;
  lat: number | null;
  lon: number | null;
  make: string | null;
  model: string | null;
  lens: string | null;
  width: number | null;
  height: number | null;
  orientation: number | null;
  raw: Record<string, unknown>;
}

export const EMPTY_EXTRACTED: Extracted = {
  takenLocal: null,
  takenOffsetMinutes: null,
  lat: null,
  lon: null,
  make: null,
  model: null,
  lens: null,
  width: null,
  height: null,
  orientation: null,
  raw: {},
};

/** 'YYYY:MM:DD HH:MM:SS' (+ sub-seconds) → 'YYYY-MM-DD HH:MM:SS.sss', or null if absent/bogus. */
export function normalizeExifDate(value: unknown, subSec?: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (y < 1800 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60)
    return null;
  const ms =
    typeof subSec === 'string' || typeof subSec === 'number'
      ? String(subSec).padEnd(3, '0').slice(0, 3)
      : '000';
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(y, 4)}-${p(mo)}-${p(d)} ${p(h)}:${p(mi)}:${p(Math.min(s, 59))}.${/^\d{3}$/.test(ms) ? ms : '000'}`;
}

/** '+02:00' / '-0530' → minutes east of UTC. */
export function parseOffset(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const minutes = Number(m[2]) * 60 + Number(m[3]);
  if (minutes > 14 * 60) return null;
  return m[1] === '-' ? -minutes : minutes;
}

function gpsCoord(value: unknown, ref: unknown): number | null {
  let deg: number | null = null;
  if (typeof value === 'number') deg = value;
  else if (Array.isArray(value) && value.length >= 1) {
    const [d = 0, m = 0, s = 0] = value.map(Number);
    deg = d + m / 60 + s / 3600;
  }
  if (deg === null || !Number.isFinite(deg)) return null;
  if (ref === 'S' || ref === 'W') deg = -Math.abs(deg);
  return deg;
}

const str = (v: unknown) =>
  typeof v === 'string' && v.trim() ? v.replace(/\0+$/, '').trim() : null;
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

/** Maps raw exiftool tags (`-n`: numeric, unconverted values) to our fields. Exported for tests. */
export function normalizeExif(t: Record<string, unknown> | undefined | null): Extracted {
  if (!t) return { ...EMPTY_EXTRACTED };
  const takenLocal =
    normalizeExifDate(t.DateTimeOriginal, t.SubSecTimeOriginal) ??
    normalizeExifDate(t.CreateDate, t.SubSecTimeDigitized) ??
    normalizeExifDate(t.DateTimeDigitized, t.SubSecTimeDigitized);
  const lat = gpsCoord(t.GPSLatitude, t.GPSLatitudeRef);
  const lon = gpsCoord(t.GPSLongitude, t.GPSLongitudeRef);
  const validGps =
    lat !== null &&
    lon !== null &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180 &&
    !(lat === 0 && lon === 0);
  const raw: Record<string, unknown> = {};
  for (const k of [
    'Make',
    'Model',
    'LensModel',
    'FNumber',
    'ExposureTime',
    'ISO',
    'FocalLength',
    'Software',
    'GPSAltitude',
  ]) {
    if (t[k] !== undefined && typeof t[k] !== 'object') raw[k] = t[k];
  }
  return {
    takenLocal,
    takenOffsetMinutes: parseOffset(t.OffsetTimeOriginal) ?? parseOffset(t.OffsetTime),
    lat: validGps ? lat : null,
    lon: validGps ? lon : null,
    make: str(t.Make),
    model: str(t.Model),
    lens: str(t.LensModel),
    width: int(t.ImageWidth) ?? int(t.ExifImageWidth),
    height: int(t.ImageHeight) ?? int(t.ExifImageHeight),
    orientation: int(t.Orientation),
    raw,
  };
}

/**
 * EXIF reading uses ExifTool, the reference implementation: it handles HEIC as written by every
 * vendor (lighter JS parsers fail on some layouts). A few exiftool processes stay running.
 */
export interface MetadataReader {
  read(absolutePath: string): Promise<Extracted>;
  close(): Promise<void>;
}

export function createMetadataReader(maxProcs = 2): MetadataReader {
  const tool = new ExifTool({ maxProcs, taskTimeoutMillis: 60_000 });
  return {
    async read(absolutePath) {
      try {
        // -fast: stop at the image data instead of reading whole files (network shares).
        const t = await tool.readRaw(absolutePath, { readArgs: ['-n', '-fast'] });
        return normalizeExif(t as Record<string, unknown>);
      } catch {
        // No readable metadata is not an error: the photo is simply undated (D3.3).
        return { ...EMPTY_EXTRACTED };
      }
    },
    close: () => tool.end(),
  };
}
