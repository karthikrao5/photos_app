import { describe, expect, it } from 'vitest';
import { isSentence } from '@photos/shared';
import { interpretLocally, toQuery, type Vocabulary } from '../src/analysis/interpret.ts';
import { parseQueryInterpretation } from '../src/analysis/model-client.ts';

/** Sentences in the search box (ADR-0016, D16.4; plan A10). */
const v: Vocabulary = {
  people: ['David', 'Anna Maria'],
  albums: ['Japan 2024'],
  tags: ['beach'],
  categories: ['Food', 'Travel'],
  places: ['Paris', 'Zürich', 'France'],
};
const none = {
  people: [],
  albums: [],
  tags: [],
  categories: [],
  places: [],
  dateFrom: null,
  dateTo: null,
  favorites: false,
  description: null,
};

describe('sentence detection (A10)', () => {
  it('needs three words that are not typed filters', () => {
    expect(isSentence('photos in paris')).toBe(true);
    expect(isSentence('beach sunset')).toBe(false);
    expect(isSentence('tag:beach date:2024 sunset')).toBe(false);
    expect(isSentence('tag:beach dog on sand')).toBe(true);
  });
});

describe('mapping an interpretation onto chips', () => {
  it('keeps the library’s names, spelled as the library spells them', () => {
    expect(
      toQuery(
        { ...none, people: ['david'], places: ['zurich'], dateFrom: '2024', dateTo: '2024' },
        v,
      ),
    ).toBe('person:David place:Zürich date:2024');
  });
  it('never invents a filter: unknown names become description text', () => {
    expect(
      toQuery({ ...none, people: ['Bob'], tags: ['sunset'], description: 'near the water' }, v),
    ).toBe('shows:"near the water Bob sunset"');
  });
  it('dates, ranges and favorites; invalid dates are dropped', () => {
    expect(toQuery({ ...none, dateFrom: '2023-06', dateTo: '2023-08', favorites: true }, v)).toBe(
      'date:2023-06..2023-08 fav',
    );
    expect(toQuery({ ...none, dateFrom: 'last summer', dateTo: null }, v)).toBe('');
    expect(toQuery({ ...none, albums: ['japan 2024'], categories: ['FOOD'] }, v)).toBe(
      'album:"Japan 2024" category:Food',
    );
  });
  it('reads the model’s answer, also wrapped in a code block', () => {
    const r = parseQueryInterpretation(
      '```json\n{"people":["David"],"albums":[],"tags":[],"categories":[],"places":["Paris"],"date_from":"2024","date_to":"2024","favorites":false,"description":null}\n```',
    );
    expect(r).toMatchObject({ people: ['David'], places: ['Paris'], dateFrom: '2024' });
  });
});

describe('without a model service', () => {
  it('maps the library’s names, years and favorites; the rest is one description', () => {
    expect(interpretLocally('Photos in Paris from 2024 with David', v)).toBe(
      'place:Paris date:2024 person:David',
    );
    expect(interpretLocally('favorite pictures of Anna Maria near the water', v)).toBe(
      'fav person:"Anna Maria" shows:"near water"',
    );
    expect(interpretLocally('dog on a beach in zurich', v)).toBe(
      'tag:beach place:Zürich shows:dog',
    );
  });
});
