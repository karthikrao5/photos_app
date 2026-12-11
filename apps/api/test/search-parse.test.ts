import {
  describeFilter,
  isRanked,
  parseDateValue,
  parseSearch,
  quoteValue,
  wantsRejected,
} from '@photos/shared';
import { describe, expect, it } from 'vitest';

const filters = (q: string) => parseSearch(q).filters.map(({ raw: _raw, ...f }) => f);
const terms = (q: string) => parseSearch(q).terms.map((t) => (t.negate ? `-${t.value}` : t.value));

describe('search language (D5.4)', () => {
  it('plain words and quoted phrases are text terms', () => {
    expect(terms('beach  sunset')).toEqual(['beach', 'sunset']);
    expect(terms('"new year" party')).toEqual(['new year', 'party']);
    expect(terms('-blurry')).toEqual(['-blurry']);
    expect(filters('beach')).toEqual([]);
  });

  it('value filters, with quotes and exclusion', () => {
    expect(filters('tag:beach person:Anna album:"Japan 2024" folder:2024/Japan')).toEqual([
      { kind: 'value', field: 'tag', value: 'beach', negate: false },
      { kind: 'value', field: 'person', value: 'Anna', negate: false },
      { kind: 'value', field: 'album', value: 'Japan 2024', negate: false },
      { kind: 'value', field: 'folder', value: '2024/Japan', negate: false },
    ]);
    expect(filters('-tag:x camera:"iPhone 15" place:kyoto TAG:Caps')).toEqual([
      { kind: 'value', field: 'tag', value: 'x', negate: true },
      { kind: 'value', field: 'camera', value: 'iPhone 15', negate: false },
      { kind: 'value', field: 'place', value: 'kyoto', negate: false },
      { kind: 'value', field: 'tag', value: 'Caps', negate: false },
    ]);
  });

  it('flags, bare or with is:/has:', () => {
    expect(filters('fav rejected inbox missing undated has:location -is:fav')).toEqual([
      { kind: 'flag', flag: 'fav', negate: false },
      { kind: 'flag', flag: 'rejected', negate: false },
      { kind: 'flag', flag: 'inbox', negate: false },
      { kind: 'flag', flag: 'missing', negate: false },
      { kind: 'flag', flag: 'undated', negate: false },
      { kind: 'flag', flag: 'location', negate: false },
      { kind: 'flag', flag: 'fav', negate: true },
    ]);
    // Quoting turns a flag word back into text.
    expect(terms('"fav"')).toEqual(['fav']);
    expect(wantsRejected(parseSearch('rejected'))).toBe(true);
    expect(wantsRejected(parseSearch('-rejected'))).toBe(false);
  });

  it('dates: year, month, day and ranges, open-ended', () => {
    expect(parseDateValue('2024')).toEqual({ from: '2024-01-01', to: '2024-12-31' });
    expect(parseDateValue('2024-02')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
    expect(parseDateValue('2023-2')).toEqual({ from: '2023-02-01', to: '2023-02-28' });
    expect(parseDateValue('2024-06-15')).toEqual({ from: '2024-06-15', to: '2024-06-15' });
    expect(parseDateValue('2024-01..2024-03')).toEqual({ from: '2024-01-01', to: '2024-03-31' });
    expect(parseDateValue('2020..')).toEqual({ from: '2020-01-01', to: null });
    expect(parseDateValue('..2019-06')).toEqual({ from: null, to: '2019-06-30' });
    for (const bad of ['2024-13', '2023-02-29', 'June', '2024..2020', '..', '1..2..3', '99999'])
      expect(parseDateValue(bad)).toBeNull();
  });

  it('never fails: garbage stays as text, half-typed filters are ignored', () => {
    expect(terms('date:soon foo:bar')).toEqual(['date:soon', 'foo:bar']);
    expect(filters('date:soon foo:bar')).toEqual([]);
    expect(parseSearch('tag:').filters).toEqual([]);
    expect(parseSearch('tag:').terms).toEqual([]);
    expect(terms('album:"unterminated quote')).toEqual([]);
    expect(filters('album:"unterminated quote')[0]).toMatchObject({ value: 'unterminated quote' });
    expect(parseSearch('   ')).toEqual({ terms: [], filters: [] });
    expect(() => parseSearch('"""" - -- :: -tag:"" date:..')).not.toThrow();
  });

  it('keeps each token’s source text, for removable chips', () => {
    const q = parseSearch('beach album:"Japan 2024" -fav');
    expect(q.filters.map((f) => f.raw)).toEqual(['album:"Japan 2024"', '-fav']);
    expect(q.terms.map((t) => t.raw)).toEqual(['beach']);
    expect(describeFilter(q.filters[0]!)).toBe('album: Japan 2024');
    expect(describeFilter(q.filters[1]!)).toBe('not favorites');
    expect(describeFilter(parseSearch('date:2024').filters[0]!)).toBe('date: 2024');
    expect(describeFilter(parseSearch('-date:2024-01..2024-03').filters[0]!)).toBe(
      'not date: 2024-01 – 2024-03',
    );
    expect(describeFilter(parseSearch('date:2020..').filters[0]!)).toBe('date: from 2020');
    expect(quoteValue('Japan 2024')).toBe('"Japan 2024"');
    expect(quoteValue('beach')).toBe('beach');
  });
});

describe('ranking chips (ADR-0016, D16.4, D16.5)', () => {
  const id = '0f8f8c2e-1d2b-4a5e-9c77-3b1f0a9d4e21';
  it('parses shows: and similar:', () => {
    const q = parseSearch(`shows:"dog on a beach" similar:${id.toUpperCase()} tag:x`);
    expect(q.filters).toEqual([
      { kind: 'shows', text: 'dog on a beach', negate: false, raw: 'shows:"dog on a beach"' },
      { kind: 'similar', itemId: id, negate: false, raw: `similar:${id.toUpperCase()}` },
      { kind: 'value', field: 'tag', value: 'x', negate: false, raw: 'tag:x' },
    ]);
    expect(isRanked(q)).toBe(true);
    expect(isRanked(parseSearch('tag:x'))).toBe(false);
  });
  it('keeps a malformed similar: as text and ignores empty values', () => {
    expect(parseSearch('similar:abc').terms).toEqual([
      { value: 'similar:abc', negate: false, raw: 'similar:abc' },
    ]);
    expect(parseSearch('shows: similar:').filters).toEqual([]);
  });
});
