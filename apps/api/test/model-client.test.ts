import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createModelClient, ModelError, parseImageAnalysis } from '../src/analysis/model-client.ts';
import { type FakeModel, startFakeModel } from '../src/dev/fake-model.ts';

/** The analysis model client (ADR-0015, D15.1–D15.2) against the stand-in (plan A2). */
let fake: FakeModel;
const square = (r: number, g: number, b: number) =>
  sharp({ create: { width: 32, height: 32, channels: 3, background: { r, g, b } } })
    .jpeg()
    .toBuffer();
const client = () =>
  createModelClient({
    ANALYSIS_BASE_URL: fake.url,
    ANALYSIS_API_KEY: 'k',
    ANALYSIS_MODEL: 'fake-vision',
    ANALYSIS_HOSTING: 'self-hosted',
    ANALYSIS_TIMEOUT_MS: 5000,
  })!;

beforeAll(async () => {
  fake = await startFakeModel();
});
beforeEach(() => fake.setMode('normal'));
afterAll(() => fake.close());

describe('model client', () => {
  it('is absent without a model service', () => {
    expect(
      createModelClient({
        ANALYSIS_BASE_URL: undefined,
        ANALYSIS_API_KEY: undefined,
        ANALYSIS_MODEL: '',
        ANALYSIS_HOSTING: 'self-hosted',
        ANALYSIS_TIMEOUT_MS: 5000,
      }),
    ).toBeNull();
  });

  it('analyzes a photo into tags, categories, description, text and a place guess', async () => {
    expect(await client().analyzeImage(await square(20, 40, 220))).toEqual({
      tags: ['blue', 'fixture'],
      categories: ['Travel'],
      description: 'A photo that is mostly blue.',
      ocrText: 'TEXT BLUE',
      placeGuess: { name: 'Paris', kind: 'city' },
    });
  });

  it('falls back to plain JSON when the server refuses structured output', async () => {
    fake.setMode('refuse-schema');
    const r = await client().analyzeImage(await square(220, 20, 20));
    expect(r.categories).toEqual(['Food']);
  });

  it('reports unreadable answers, server errors and rate limits as retryable', async () => {
    const img = await square(20, 200, 20);
    fake.setMode('invalid');
    await expect(client().analyzeImage(img)).rejects.toMatchObject({ retryable: true });
    fake.setMode('error');
    await expect(client().analyzeImage(img)).rejects.toMatchObject({ retryable: true });
    fake.setMode('rate-limit-once');
    const err = await client()
      .analyzeImage(img)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect(err).toMatchObject({ retryable: true, retryAfterMs: 1000 });
  });

  it('says whether the service is reachable', async () => {
    expect(await client().reachable()).toBe(true);
    const gone = createModelClient({
      ANALYSIS_BASE_URL: 'http://127.0.0.1:1/v1',
      ANALYSIS_API_KEY: undefined,
      ANALYSIS_MODEL: 'x',
      ANALYSIS_HOSTING: 'hosted',
      ANALYSIS_TIMEOUT_MS: 2000,
    })!;
    expect(await gone.reachable()).toBe(false);
  });
});

describe('parsing answers', () => {
  it('tidies tags, keeps only known categories, and trims long text', () => {
    const r = parseImageAnalysis(
      '```json\n' +
        JSON.stringify({
          tags: ['Beach', 'beach ', 'x'.repeat(60), '  Sunset  Sky '],
          categories: ['nature', 'Unknown'],
          description: '  Two   people on a beach. ',
          text_in_image: '',
          place_guess: null,
        }) +
        '\n```',
    );
    expect(r).toEqual({
      tags: ['beach', 'sunset sky'],
      categories: ['Nature'],
      description: 'Two people on a beach.',
      ocrText: null,
      placeGuess: null,
    });
  });

  it('uses Other when no known category is given', () => {
    expect(parseImageAnalysis('{"tags":[],"categories":[]}').categories).toEqual(['Other']);
  });
});
