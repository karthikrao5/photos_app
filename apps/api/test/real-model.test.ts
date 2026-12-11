import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toQuery, type Vocabulary } from '../src/analysis/interpret.ts';
import { createModelClient } from '../src/analysis/model-client.ts';

/**
 * One interpretation by a real model service (plan chunk 24), only with `.env.analysis` at
 * the repository root (ANALYSIS_BASE_URL, ANALYSIS_MODEL, optional ANALYSIS_API_KEY).
 */
const file = path.resolve(import.meta.dirname, '../../../.env.analysis');
if (existsSync(file)) process.loadEnvFile(file);

describe.skipIf(!existsSync(file))('a real model service', () => {
  it('interprets “Photos in Paris from 2024 with David” with at least the place and year', async () => {
    const client = createModelClient({
      ANALYSIS_BASE_URL: process.env.ANALYSIS_BASE_URL,
      ANALYSIS_API_KEY: process.env.ANALYSIS_API_KEY,
      ANALYSIS_MODEL: process.env.ANALYSIS_MODEL ?? '',
      ANALYSIS_HOSTING: process.env.ANALYSIS_HOSTING === 'hosted' ? 'hosted' : 'self-hosted',
      ANALYSIS_TIMEOUT_MS: 60_000,
    })!;
    const v: Vocabulary = {
      people: ['David', 'Anna'],
      albums: ['Summer'],
      tags: ['beach'],
      categories: ['Food', 'Travel'],
      places: ['Paris', 'Lyon', 'France'],
    };
    const q = toQuery(
      await client.interpretQuery('Photos in Paris from 2024 with David', {
        today: '2026-12-10',
        timeZone: 'Europe/Paris',
        ...v,
      }),
      v,
    );
    expect(q).toContain('place:Paris');
    expect(q).toContain('date:2024');
  }, 90_000);
});
