import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { computeEffective, localToInstant } from '../src/library/effective.ts';
import {
  createMetadataReader,
  normalizeExif,
  normalizeExifDate,
  parseOffset,
} from '../src/library/extract.ts';
import { classifyByName, sniffFormat } from '../src/library/formats.ts';

describe('formats (D2.6)', () => {
  it('classifies supported images and counts the rest by category', () => {
    expect(classifyByName('IMG_1.JPG')).toEqual({ image: 'jpeg' });
    expect(classifyByName('a.heic')).toEqual({ image: 'heic' });
    expect(classifyByName('b.png')).toEqual({ image: 'png' });
    expect(classifyByName('c.MOV')).toEqual({ ignored: 'video' });
    expect(classifyByName('d.CR3')).toEqual({ ignored: 'raw' });
    expect(classifyByName('notes.txt')).toEqual({ ignored: 'other' });
    expect(classifyByName('Makefile')).toEqual({ ignored: 'other' });
  });

  it('sniffs content so a misnamed file is not trusted', async () => {
    expect(sniffFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe1]))).toBe('jpeg');
    expect(sniffFormat(Buffer.from('89504e470d0a1a0a0000', 'hex'))).toBe('png');
    const heic = await readFile(path.join(import.meta.dirname, 'fixtures/sample.heic'));
    expect(sniffFormat(heic.subarray(0, 32))).toBe('heic');
    expect(sniffFormat(Buffer.from('hello world, not an image'))).toBeNull();
  });
});

describe('EXIF normalization', () => {
  it('keeps capture time as camera-local time, with sub-seconds', () => {
    expect(normalizeExifDate('2024:06:01 10:00:05', '25')).toBe('2024-06-01 10:00:05.250');
    expect(normalizeExifDate('2024:06:01 10:00:05')).toBe('2024-06-01 10:00:05.000');
  });

  it('rejects empty and impossible dates instead of inventing one (D3.3)', () => {
    for (const bad of [
      '0000:00:00 00:00:00',
      '    :  :     :  :  ',
      '2024:13:01 10:00:00',
      undefined,
      42,
    ]) {
      expect(normalizeExifDate(bad)).toBeNull();
    }
  });

  it('parses UTC offsets', () => {
    expect(parseOffset('+02:00')).toBe(120);
    expect(parseOffset('-05:30')).toBe(-330);
    expect(parseOffset('+0900')).toBe(540);
    expect(parseOffset('nope')).toBeNull();
  });

  it('maps tags, signs GPS by reference and drops null-island coordinates', () => {
    const e = normalizeExif({
      DateTimeOriginal: '2024:06:01 10:00:00',
      OffsetTimeOriginal: '+02:00',
      GPSLatitude: 33.86,
      GPSLatitudeRef: 'S',
      GPSLongitude: 151.2,
      GPSLongitudeRef: 'E',
      Make: 'Canon\0',
      Model: 'EOS',
      Orientation: 6,
      ImageWidth: 6000,
      ImageHeight: 4000,
    });
    expect(e).toMatchObject({
      takenLocal: '2024-06-01 10:00:00.000',
      takenOffsetMinutes: 120,
      lat: -33.86,
      lon: 151.2,
      make: 'Canon',
      orientation: 6,
      width: 6000,
    });
    expect(normalizeExif({ GPSLatitude: 0, GPSLongitude: 0 }).lat).toBeNull();
  });

  const reader = createMetadataReader(1);
  afterAll(() => reader.close());

  it('reads HEIC metadata written by libheif (layout some JS parsers reject)', async () => {
    const e = await reader.read(path.join(import.meta.dirname, 'fixtures/sample.heic'));
    expect(e).toMatchObject({
      takenLocal: '2023-08-15 18:30:00.000',
      takenOffsetMinutes: 540,
      make: 'FixtureCam',
    });
  });

  it('returns empty metadata for unreadable files rather than failing', async () => {
    const e = await reader.read('/definitely/not/here.jpg');
    expect(e.takenLocal).toBeNull();
  });
});

describe('effective capture time (D3.1, R3)', () => {
  it('uses the camera offset when recorded', () => {
    expect(localToInstant('2024-06-01 10:00:00.000', 120, 'America/New_York')?.toISOString()).toBe(
      '2024-06-01T08:00:00.000Z',
    );
  });

  it('falls back to the library time zone, including DST', () => {
    expect(localToInstant('2024-01-15 12:00:00.000', null, 'Europe/Berlin')?.toISOString()).toBe(
      '2024-01-15T11:00:00.000Z',
    );
    expect(localToInstant('2024-07-15 12:00:00.000', null, 'Europe/Berlin')?.toISOString()).toBe(
      '2024-07-15T10:00:00.000Z',
    );
  });

  it('groups by the local date, not the UTC date', () => {
    const eff = computeEffective(
      { takenLocal: '2024-06-01 23:30:00.000', takenOffsetMinutes: -300, lat: null, lon: null },
      'UTC',
    );
    expect(eff.effSortAt?.toISOString()).toBe('2024-06-02T04:30:00.000Z');
    expect(eff.effLocalDate).toBe('2024-06-01');
  });

  it('leaves undated photos undated', () => {
    expect(computeEffective(null, 'UTC')).toMatchObject({
      effSortAt: null,
      effLocalDate: null,
      effDatePrecision: null,
    });
  });
});
