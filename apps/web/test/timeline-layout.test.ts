import { describe, expect, it } from 'vitest';
import {
  buildLayout,
  chunkFor,
  HEADER_HEIGHT,
  locate,
  movePosition,
  rowAt,
  rowOf,
  UNDATED,
} from '../lib/timeline-layout';

describe('timeline layout', () => {
  const days: [string, number][] = [
    ['2024-06-02', 5],
    ['2024-06-01', 2],
    ['2024-05-31', 1],
  ];

  it('lays out a header plus rows of cells per day, then undated', () => {
    const l = buildLayout(days, 3, 4, 100, 0);
    expect(l.total).toBe(11);
    expect(l.rows.map((r) => (r.kind === 'header' ? 'H' : r.count))).toEqual([
      'H',
      4,
      1,
      'H',
      2,
      'H',
      1,
      'H',
      3,
    ]);
    expect(l.height).toBe(4 * HEADER_HEIGHT + 5 * 100);
    expect(l.sections.at(-1)).toMatchObject({ key: UNDATED, start: 8, count: 3 });
  });

  it('marks month starts for the scrubber', () => {
    const l = buildLayout(days, 1, 4, 100, 0);
    expect(l.months.map((m) => m.key)).toEqual(['2024-06', '2024-05', UNDATED]);
    expect(l.months[1]!.top).toBe(l.rows.find((r) => r.kind === 'header' && r.section === 2)!.top);
  });

  it('locates any position and the chunk that holds it', () => {
    const l = buildLayout(days, 3, 4, 100, 0);
    expect(locate(l, 0)).toEqual({ section: 0, offset: 0 });
    expect(locate(l, 6)).toEqual({ section: 1, offset: 1 });
    expect(locate(l, 9)).toEqual({ section: 3, offset: 1 });
    expect(locate(l, 11)).toBeNull();
    expect(l.chunks[chunkFor(l, 3, 1)]!.undatedOffset).toBe(0);
  });

  it('groups whole days into chunks of a few hundred items', () => {
    const many: [string, number][] = Array.from({ length: 30 }, (_, i) => [
      `2020-01-${String(30 - i).padStart(2, '0')}`,
      50,
    ]);
    const l = buildLayout(many, 0, 5, 100);
    expect(l.chunks.length).toBe(4); // 8 days × 50 = 400 per chunk
    expect(l.chunks[0]).toMatchObject({ fromSection: 0, toSection: 7 });
    // A single huge day is its own chunk.
    const big = buildLayout(
      [
        ['2020-01-02', 10],
        ['2020-01-01', 5000],
      ],
      0,
      5,
      100,
    );
    expect(big.chunks.map((c) => [c.fromSection, c.toSection])).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it('finds the row at a scroll offset', () => {
    const l = buildLayout(days, 0, 4, 100, 0);
    expect(rowAt(l, 0)).toBe(0);
    expect(rowAt(l, HEADER_HEIGHT + 150)).toBe(2);
    expect(rowAt(l, 1e9)).toBe(l.rows.length - 1);
  });

  it('moves focus by keyboard across rows and day headers', () => {
    const l = buildLayout(days, 3, 4, 100, 0); // rows: H [0..3] [4] H [5,6] H [7] H [8..10]
    expect(rowOf(l, 4)).toBe(2);
    expect(movePosition(l, 1, 'down')).toBe(4); // col 1 → row with only col 0
    expect(movePosition(l, 4, 'down')).toBe(5);
    expect(movePosition(l, 6, 'down')).toBe(7);
    expect(movePosition(l, 7, 'up')).toBe(5);
    expect(movePosition(l, 0, 'up')).toBe(0);
    expect(movePosition(l, 10, 'right')).toBe(10);
  });
});
