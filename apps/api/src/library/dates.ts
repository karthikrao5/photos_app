import { DateTime, FixedOffsetZone, IANAZone, type Zone } from 'luxon';

/**
 * Curated dates (ADR-0003, D3.3). Every curated date is stored as wall-clock (local) times plus
 * a precision and label; the time zone is resolved separately, so a time zone correction keeps
 * the local time and moves the moment.
 */
export type Precision = 'exact' | 'day' | 'month' | 'season' | 'year' | 'decade';
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export type Hemisphere = 'north' | 'south';

/** What the owner enters. */
export type DateInput =
  | { precision: 'exact'; local: string; label?: string }
  | { precision: 'day'; date: string; label?: string }
  | { precision: 'month'; year: number; month: number; label?: string }
  | { precision: 'season'; year: number; season: Season; label?: string }
  | { precision: 'year'; year: number; label?: string }
  | { precision: 'decade'; year: number; label?: string };

/** What is stored (items.cur_*). `local` is the start of the range for approximate dates. */
export interface CuratedDate {
  precision: Precision;
  local: string;
  end: string;
  label: string | null;
}

const SQL_FMT = 'yyyy-MM-dd HH:mm:ss.SSS';
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** First month of each season (meteorological, plan R4). Winter Y runs Dec Y to Feb Y+1. */
const SEASON_START: Record<Hemisphere, Record<Season, number>> = {
  north: { spring: 3, summer: 6, autumn: 9, winter: 12 },
  south: { spring: 9, summer: 12, autumn: 3, winter: 6 },
};

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function parseLocal(local: string): DateTime | null {
  const iso = DateTime.fromISO(local, { zone: 'utc' });
  if (iso.isValid) return iso;
  const sqlTime = DateTime.fromSQL(local, { zone: 'utc' });
  return sqlTime.isValid ? sqlTime : null;
}

export const formatLocal = (dt: DateTime): string => dt.toUTC().toFormat(SQL_FMT);

/** Turns what the owner entered into the stored form, or an error message. */
export function buildCuratedDate(input: DateInput, hemisphere: Hemisphere): CuratedDate | string {
  const range = (start: DateTime, end: DateTime, label: string | null): CuratedDate => ({
    precision: input.precision,
    local: formatLocal(start),
    end: formatLocal(end),
    label: input.label?.trim() || label,
  });
  const utc = (y: number, m = 1, d = 1) => DateTime.utc(y, m, d);
  const okYear = (y: number) => Number.isInteger(y) && y >= 1000 && y <= 9999;

  switch (input.precision) {
    case 'exact': {
      const dt = parseLocal(input.local);
      if (!dt || !okYear(dt.year)) return 'Enter a valid date and time.';
      return range(dt, dt, input.label?.trim() || null);
    }
    case 'day': {
      const dt = DateTime.fromISO(input.date, { zone: 'utc' });
      if (!dt.isValid || !okYear(dt.year)) return 'Enter a valid date.';
      return range(dt.startOf('day'), dt.endOf('day'), null);
    }
    case 'month': {
      if (!okYear(input.year) || input.month < 1 || input.month > 12)
        return 'Enter a valid month and year.';
      const s = utc(input.year, input.month);
      return range(s, s.endOf('month'), `${MONTHS[input.month - 1]} ${input.year}`);
    }
    case 'season': {
      if (!okYear(input.year)) return 'Enter a valid year.';
      const s = utc(input.year, SEASON_START[hemisphere][input.season]);
      return range(s, s.plus({ months: 2 }).endOf('month'), `${cap(input.season)} ${input.year}`);
    }
    case 'year': {
      if (!okYear(input.year)) return 'Enter a valid year.';
      const s = utc(input.year);
      return range(s, s.endOf('year'), String(input.year));
    }
    case 'decade': {
      if (!okYear(input.year)) return 'Enter a valid year.';
      const start = input.year - (input.year % 10);
      return range(utc(start), utc(start + 9).endOf('year'), `${start}s`);
    }
  }
}

export function isValidTimeZone(tz: string): boolean {
  return /^[+-](0\d|1[0-4]):[0-5]\d$/.test(tz) || IANAZone.isValidZone(tz);
}

function zoneFromString(tz: string): Zone | null {
  const m = /^([+-])(\d\d):(\d\d)$/.exec(tz);
  if (m)
    return FixedOffsetZone.instance((m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])));
  const z = IANAZone.create(tz);
  return z.isValid ? z : null;
}

/** The zone a photo's local time is in: curated, else the camera's offset, else the library default (R3). */
export function resolveZone(
  curated: string | null,
  offsetMinutes: number | null,
  defaultZone: string,
): Zone {
  if (curated) {
    const z = zoneFromString(curated);
    if (z) return z;
  }
  if (offsetMinutes !== null) return FixedOffsetZone.instance(offsetMinutes);
  return zoneFromString(defaultZone) ?? FixedOffsetZone.utcInstance;
}

/** The moment a wall-clock time happened in a zone. */
export function instantOf(local: string, zone: Zone): Date | null {
  const dt = DateTime.fromSQL(local, { zone });
  if (dt.isValid) return dt.toJSDate();
  const iso = DateTime.fromISO(local, { zone });
  return iso.isValid ? iso.toJSDate() : null;
}

/** Shift a local time by minutes (batch time shift keeps relative spacing, D3.3). */
export function shiftLocal(local: string, minutes: number): string | null {
  const dt = parseLocal(local);
  return dt ? formatLocal(dt.plus({ minutes })) : null;
}
