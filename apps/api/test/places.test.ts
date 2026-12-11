import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dropCitySections, foldPlace, readPlaces } from '../src/library/places.ts';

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
    // Includes the fixtures' city section; loading drops it (dropCitySections).
    expect(rows).toHaveLength(7);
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

  it('drops numbered sections of a city, keeping unrelated numbered places', () => {
    const p = (name: string, population: number, lat = 48.85, lon = 2.35, countryCode = 'FR') => ({
      id: population,
      name,
      region: null,
      country: null,
      countryCode,
      lat,
      lon,
      population,
    });
    const kept = dropCitySections([
      p('Paris', 2_000_000),
      p('Paris 15 Vaugirard', 230_000),
      p('Lyon 03', 100_000, 45.76, 4.85),
      p('Paris 2', 500, 10, 10),
      p('Paris 07', 50_000, 48.85, 2.32, 'US'),
    ]).map((r) => r.name);
    expect(kept).toEqual(['Paris', 'Lyon 03', 'Paris 2', 'Paris 07']);
  });
});
