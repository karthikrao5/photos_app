import { describe, expect, it } from 'vitest';
import {
  all,
  count,
  EMPTY,
  isSelected,
  only,
  rangeIds,
  setMany,
  toggle,
  toRequest,
} from '../lib/selection';

describe('selection store (D4.3)', () => {
  it('toggles and counts explicit ids', () => {
    let s = toggle(EMPTY, 'a');
    s = toggle(s, 'b');
    s = toggle(s, 'a');
    expect(isSelected(s, 'b')).toBe(true);
    expect(isSelected(s, 'a')).toBe(false);
    expect(count(s, 100)).toBe(1);
    expect(toRequest(s, { view: 'inbox' })).toEqual({ ids: ['b'] });
  });

  it('selects ranges in either direction, skipping unloaded positions', () => {
    const ids = ['a', 'b', undefined, 'd', 'e'];
    expect(rangeIds(1, 4, (p) => ids[p])).toEqual(['b', 'd', 'e']);
    expect(rangeIds(3, 0, (p) => ids[p])).toEqual(['a', 'b', 'd']);
    const s = setMany(
      only('x'),
      rangeIds(0, 1, (p) => ids[p]),
    );
    expect(count(s, 10)).toBe(3);
  });

  it('select all becomes a query selection with exclusions', () => {
    let s = all();
    expect(count(s, 40_000)).toBe(40_000);
    s = toggle(s, 'a');
    s = setMany(s, ['b', 'c'], false);
    s = setMany(s, ['c']);
    expect(isSelected(s, 'a')).toBe(false);
    expect(isSelected(s, 'c')).toBe(true);
    expect(isSelected(s, 'zzz')).toBe(true);
    expect(count(s, 40_000)).toBe(39_998);
    expect(toRequest(s, { view: 'timeline', showRejected: true })).toEqual({
      query: { view: 'timeline', showRejected: true },
      exclude: ['a', 'b'],
    });
  });
});
