import { describe, expect, it } from 'vitest';
import {
  buildCuratedDate,
  isValidTimeZone,
  resolveZone,
  shiftLocal,
} from '../src/library/dates.ts';
import { computeEffective, type CuratedInput, NO_CURATION } from '../src/library/effective.ts';

const ex = { takenLocal: '2024-06-01 10:00:00', takenOffsetMinutes: 120, lat: 1, lon: 2 };
const cur = (c: Partial<CuratedInput>): CuratedInput => ({ ...NO_CURATION, ...c });

describe('approximate dates (D3.3, R4)', () => {
  it('builds ranges and labels as entered', () => {
    expect(buildCuratedDate({ precision: 'year', year: 1985 }, 'north')).toEqual({
      precision: 'year',
      local: '1985-01-01 00:00:00.000',
      end: '1985-12-31 23:59:59.999',
      label: '1985',
    });
    expect(buildCuratedDate({ precision: 'month', year: 1985, month: 6 }, 'north')).toMatchObject({
      local: '1985-06-01 00:00:00.000',
      end: '1985-06-30 23:59:59.999',
      label: 'June 1985',
    });
    expect(buildCuratedDate({ precision: 'decade', year: 1994 }, 'north')).toMatchObject({
      local: '1990-01-01 00:00:00.000',
      end: '1999-12-31 23:59:59.999',
      label: '1990s',
    });
    expect(buildCuratedDate({ precision: 'day', date: '2001-02-03' }, 'north')).toMatchObject({
      local: '2001-02-03 00:00:00.000',
      end: '2001-02-03 23:59:59.999',
      label: null,
    });
    expect(
      buildCuratedDate({ precision: 'year', year: 1985, label: "Mum's 40th" }, 'north'),
    ).toMatchObject({
      label: "Mum's 40th",
    });
  });

  it('uses meteorological seasons; Winter crosses the year boundary', () => {
    expect(
      buildCuratedDate({ precision: 'season', year: 1985, season: 'summer' }, 'north'),
    ).toMatchObject({
      local: '1985-06-01 00:00:00.000',
      end: '1985-08-31 23:59:59.999',
      label: 'Summer 1985',
    });
    expect(
      buildCuratedDate({ precision: 'season', year: 1985, season: 'winter' }, 'north'),
    ).toMatchObject({
      local: '1985-12-01 00:00:00.000',
      end: '1986-02-28 23:59:59.999',
    });
    expect(
      buildCuratedDate({ precision: 'season', year: 1987, season: 'winter' }, 'north'),
    ).toMatchObject({
      end: '1988-02-29 23:59:59.999', // leap year
    });
    expect(
      buildCuratedDate({ precision: 'season', year: 1985, season: 'summer' }, 'south'),
    ).toMatchObject({
      local: '1985-12-01 00:00:00.000',
      end: '1986-02-28 23:59:59.999',
    });
  });

  it('rejects invalid input', () => {
    expect(buildCuratedDate({ precision: 'month', year: 1985, month: 13 }, 'north')).toBeTypeOf(
      'string',
    );
    expect(buildCuratedDate({ precision: 'exact', local: 'yesterday' }, 'north')).toBeTypeOf(
      'string',
    );
    expect(buildCuratedDate({ precision: 'year', year: 85 }, 'north')).toBeTypeOf('string');
  });
});

describe('effective values (D3.1)', () => {
  it('uses extracted values when nothing is curated', () => {
    expect(computeEffective(ex, 'UTC')).toMatchObject({
      effSortAt: new Date('2024-06-01T08:00:00Z'),
      effLocalDate: '2024-06-01',
      effDatePrecision: 'exact',
      effLat: 1,
      effLon: 2,
      effPlace: null,
    });
  });

  it('falls back to the library default zone without a camera offset (R3)', () => {
    const e = computeEffective({ ...ex, takenOffsetMinutes: null }, 'America/New_York');
    expect(e.effSortAt).toEqual(new Date('2024-06-01T14:00:00Z'));
    expect(e.effLocalDate).toBe('2024-06-01');
  });

  it('a time zone change keeps the local time and moves the moment', () => {
    const e = computeEffective(ex, 'UTC', cur({ curTimeZone: 'Asia/Tokyo' }));
    expect(e.effLocalDate).toBe('2024-06-01');
    expect(e.effSortAt).toEqual(new Date('2024-06-01T01:00:00Z'));
    const fixed = computeEffective(ex, 'UTC', cur({ curTimeZone: '-05:00' }));
    expect(fixed.effSortAt).toEqual(new Date('2024-06-01T15:00:00Z'));
  });

  it('a curated exact date overrides the file, in the effective zone', () => {
    const e = computeEffective(
      ex,
      'UTC',
      cur({
        curDatePrecision: 'exact',
        curLocalTime: '2020-01-02 03:04:05',
        curRangeEnd: '2020-01-02 03:04:05',
      }),
    );
    expect(e).toMatchObject({
      effSortAt: new Date('2020-01-02T01:04:05Z'), // camera offset +02:00 still applies
      effLocalDate: '2020-01-02',
      effDatePrecision: 'exact',
    });
  });

  it('approximate dates sort at the start of their range, with label and range', () => {
    const d = buildCuratedDate({ precision: 'season', year: 1985, season: 'winter' }, 'north');
    if (typeof d === 'string') throw new Error(d);
    const e = computeEffective(
      null,
      'UTC',
      cur({
        curDatePrecision: d.precision,
        curLocalTime: d.local,
        curRangeEnd: d.end,
        curDateLabel: d.label,
      }),
    );
    expect(e).toMatchObject({
      effSortAt: new Date('1985-12-01T00:00:00Z'),
      effLocalDate: '1985-12-01',
      effDatePrecision: 'season',
      effDateLabel: 'Winter 1985',
      effRangeStart: new Date('1985-12-01T00:00:00Z'),
      effRangeEnd: new Date('1986-02-28T23:59:59.999Z'),
    });
  });

  it('curated location overrides coordinates; place is curated only', () => {
    expect(
      computeEffective(ex, 'UTC', cur({ curLat: 10, curLon: 20, curPlace: 'Home' })),
    ).toMatchObject({
      effLat: 10,
      effLon: 20,
      effPlace: 'Home',
    });
    // A place name alone keeps the file's coordinates.
    expect(computeEffective(ex, 'UTC', cur({ curPlace: 'Kyoto' }))).toMatchObject({
      effLat: 1,
      effLon: 2,
      effPlace: 'Kyoto',
    });
  });

  it('undated stays undated', () => {
    expect(computeEffective(null, 'UTC')).toMatchObject({
      effSortAt: null,
      effLocalDate: null,
      effDatePrecision: null,
    });
  });
});

describe('time shift and zones', () => {
  it('shifting keeps the spacing between photos', () => {
    const a = shiftLocal('2024-06-01 23:30:00', 120)!;
    const b = shiftLocal('2024-06-01 23:45:00', 120)!;
    expect(a).toBe('2024-06-02 01:30:00.000');
    expect(b).toBe('2024-06-02 01:45:00.000');
    expect(shiftLocal('2024-03-01 00:10:00', -20)).toBe('2024-02-29 23:50:00.000');
  });

  it('validates zones and resolves them in order', () => {
    expect(isValidTimeZone('Europe/Paris')).toBe(true);
    expect(isValidTimeZone('+05:30')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('+25:00')).toBe(false);
    expect(resolveZone(null, null, 'Europe/Paris').name).toBe('Europe/Paris');
    expect(resolveZone(null, 60, 'Europe/Paris').name).toBe('UTC+1');
    expect(resolveZone('Asia/Tokyo', 60, 'Europe/Paris').name).toBe('Asia/Tokyo');
  });
});
