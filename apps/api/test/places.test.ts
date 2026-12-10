import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { foldPlace, readPlaces } from '../src/library/places.ts';

/** Place names (ADR-0016, D16.3): folding and reading GeoNames files. */
describe('places', () => {
  it('folds accents and case', () => {
    expect(foldPlace('Zürich')).toBe('zurich');
    expect(foldPlace('  Île-de-France ')).toBe('ile-de-france');
    expect(foldPlace('Kraków Łódź')).toBe('krakow lodz');
    expect(foldPlace('Straße')).toBe('strasse');
    expect(foldPlace('São Paulo')).toBe('sao paulo');
    expect(foldPlace('東京')).toBe('東京');
  });

  it('reads cities with their region and country names', async () => {
    const rows = [];
    for await (const p of readPlaces(path.join(import.meta.dirname, 'fixtures/places')))
      rows.push(p);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({
      id: 2988507,
      name: 'Paris',
      region: 'Île-de-France',
      country: 'France',
      countryCode: 'FR',
      lat: 48.85341,
      lon: 2.3488,
      population: 2138551,
    });
  });
});
