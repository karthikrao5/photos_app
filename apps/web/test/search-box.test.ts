import { describe, expect, it } from 'vitest';
import { splitQuery } from '../lib/search-chips';

describe('search box chips', () => {
  it('turns finished filters into chips and keeps the rest as text', () => {
    expect(splitQuery('tag:beach sunset ')).toEqual({ chips: ['tag:beach'], text: 'sunset ' });
    expect(splitQuery('tag:beach sunset')).toEqual({ chips: ['tag:beach'], text: 'sunset' });
    // Still typing the last token: not a chip yet.
    expect(splitQuery('sunset tag:bea')).toEqual({ chips: [], text: 'sunset tag:bea' });
    // An open quote isn't finished, even after a space.
    expect(splitQuery('album:"Japan ')).toEqual({ chips: [], text: 'album:"Japan ' });
    expect(splitQuery('album:"Japan 2024" ')).toEqual({ chips: ['album:"Japan 2024"'], text: '' });
    expect(splitQuery('fav -tag:x date:2024 ')).toEqual({
      chips: ['fav', '-tag:x', 'date:2024'],
      text: '',
    });
    // Invalid filters stay as text.
    expect(splitQuery('date:soon ')).toEqual({ chips: [], text: 'date:soon ' });
  });
});
