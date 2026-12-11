import { z } from 'zod';
import type { Config } from '../config.ts';
import { ANALYSIS_CATEGORIES } from '../db/schema.ts';

/**
 * The only code that talks to the analysis model service (ADR-0015, D15.1): an
 * OpenAI-compatible chat-completions endpoint with a vision model. Never used for faces
 * (ADR-0016, D16.1): test/privacy-guard.test.ts keeps the face code from importing it.
 */
export type AnalysisCategory = (typeof ANALYSIS_CATEGORIES)[number];

export interface ImageAnalysis {
  tags: string[];
  categories: AnalysisCategory[];
  description: string | null;
  ocrText: string | null;
  placeGuess: { name: string; kind: 'landmark' | 'city' | 'region' | 'country' } | null;
}

export class ModelError extends Error {
  constructor(
    message: string,
    /** Worth trying again (network trouble, 5xx, 429, unreadable output). */
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface ModelClient {
  readonly model: string;
  readonly hosting: 'self-hosted' | 'hosted';
  analyzeImage(jpeg: Buffer): Promise<ImageAnalysis>;
  /** Interprets a typed search sentence (ADR-0016, D16.4); the caller checks the names. */
  interpretQuery(sentence: string, context: QueryContext): Promise<QueryInterpretation>;
  /** Whether the service answers (for `cli status`). */
  reachable(): Promise<boolean>;
}

/** What the model is told about the library when interpreting a sentence. */
export interface QueryContext {
  today: string;
  timeZone: string;
  people: string[];
  albums: string[];
  tags: string[];
  categories: string[];
  places: string[];
}

export interface QueryInterpretation {
  people: string[];
  albums: string[];
  tags: string[];
  categories: string[];
  places: string[];
  dateFrom: string | null;
  dateTo: string | null;
  favorites: boolean;
  description: string | null;
}

export const QUERY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'people',
    'albums',
    'tags',
    'categories',
    'places',
    'date_from',
    'date_to',
    'favorites',
    'description',
  ],
  properties: {
    people: { type: 'array', items: { type: 'string' } },
    albums: { type: 'array', items: { type: 'string' } },
    tags: { type: 'array', items: { type: 'string' } },
    categories: { type: 'array', items: { type: 'string' } },
    places: { type: 'array', items: { type: 'string' } },
    date_from: { type: ['string', 'null'] },
    date_to: { type: ['string', 'null'] },
    favorites: { type: 'boolean' },
    description: { type: ['string', 'null'] },
  },
} as const;

export function queryPrompt(c: QueryContext): string {
  return `You turn a search typed into a personal photo library into filters, in JSON.
Today is ${c.today} (time zone ${c.timeZone}).
- people, albums, tags, categories, places: only names from the lists below, spelled as listed. Never invent one.
- date_from, date_to: the dates the photos were taken, as YYYY, YYYY-MM or YYYY-MM-DD (inclusive), or null. "2024" is date_from "2024", date_to "2024"; "last summer" is a range.
- favorites: true only if the search asks for favorites.
- description: whatever else the search asks the photos to show ("near the water", "birthday cake"), in a few words, or null. Names not in the lists go here.

People: ${JSON.stringify(c.people)}
Albums: ${JSON.stringify(c.albums)}
Tags: ${JSON.stringify(c.tags)}
Categories: ${JSON.stringify(c.categories)}
Places: ${JSON.stringify(c.places)}`;
}

const RawQuery = z.object({
  people: z.array(z.string()).default([]),
  albums: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]),
  places: z.array(z.string()).default([]),
  date_from: z.string().nullable().default(null),
  date_to: z.string().nullable().default(null),
  favorites: z.boolean().default(false),
  description: z.string().nullable().default(null),
});

export function parseQueryInterpretation(content: string): QueryInterpretation {
  const json = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const r = RawQuery.parse(json);
  const clean = (a: string[]) => [...new Set(a.map((s) => s.trim()).filter(Boolean))].slice(0, 20);
  return {
    people: clean(r.people),
    albums: clean(r.albums),
    tags: clean(r.tags),
    categories: clean(r.categories),
    places: clean(r.places),
    dateFrom: r.date_from?.trim() || null,
    dateTo: r.date_to?.trim() || null,
    favorites: r.favorites,
    description: r.description?.trim().slice(0, 200) || null,
  };
}

const MAX_TAGS = 30;

const Raw = z.object({
  tags: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]),
  description: z.string().nullable().default(null),
  text_in_image: z.string().nullable().default(null),
  place_guess: z
    .object({ name: z.string(), kind: z.enum(['landmark', 'city', 'region', 'country']) })
    .nullable()
    .default(null),
});

/** The JSON schema the model is asked to answer in. */
export const IMAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tags', 'categories', 'description', 'text_in_image', 'place_guess'],
  properties: {
    tags: { type: 'array', items: { type: 'string' }, maxItems: MAX_TAGS },
    categories: { type: 'array', items: { type: 'string', enum: [...ANALYSIS_CATEGORIES] } },
    description: { type: ['string', 'null'] },
    text_in_image: { type: ['string', 'null'] },
    place_guess: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'kind'],
          properties: {
            name: { type: 'string' },
            kind: { type: 'string', enum: ['landmark', 'city', 'region', 'country'] },
          },
        },
      ],
    },
  },
} as const;

export const IMAGE_PROMPT = `You catalogue personal photos so they can be searched. Look at the photo and answer in JSON:
- tags: up to ${MAX_TAGS} short lower-case keywords for the objects, scene, activity, season and setting you can see. No people's names.
- categories: one or more of ${ANALYSIS_CATEGORIES.join(', ')}.
- description: one or two plain sentences describing the photo. Don't guess who people are.
- text_in_image: the readable text in the photo (signs, documents, screens), or null.
- place_guess: only if the photo clearly shows a recognizable landmark or place: its name and whether it is a landmark, city, region or country; otherwise null.`;

const clip = (s: string | null, max: number) => {
  const t = s?.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

/** Validates and tidies what the model returned. Throws a retryable ModelError if unusable. */
export function parseImageAnalysis(content: string): ImageAnalysis {
  const json = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: z.infer<typeof Raw>;
  try {
    parsed = Raw.parse(JSON.parse(json));
  } catch (err) {
    throw new ModelError(`unreadable answer: ${(err as Error).message.slice(0, 200)}`, true);
  }
  const known = new Map(ANALYSIS_CATEGORIES.map((c) => [c.toLowerCase(), c]));
  const tags = [
    ...new Set(
      parsed.tags
        .map((t) => t.toLowerCase().replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 0 && t.length <= 40),
    ),
  ].slice(0, MAX_TAGS);
  const categories = [
    ...new Set(
      parsed.categories
        .map((c) => known.get(c.trim().toLowerCase()))
        .filter((c): c is AnalysisCategory => !!c),
    ),
  ];
  const place = parsed.place_guess && clip(parsed.place_guess.name, 120);
  return {
    tags,
    categories: categories.length ? categories : ['Other'],
    description: clip(parsed.description, 500),
    ocrText: clip(parsed.text_in_image, 5000),
    placeGuess: place ? { name: place, kind: parsed.place_guess!.kind } : null,
  };
}

/** The model service from the configuration, or null when none is configured. */
export function createModelClient(
  config: Pick<
    Config,
    | 'ANALYSIS_BASE_URL'
    | 'ANALYSIS_API_KEY'
    | 'ANALYSIS_MODEL'
    | 'ANALYSIS_HOSTING'
    | 'ANALYSIS_TIMEOUT_MS'
  >,
): ModelClient | null {
  const base = config.ANALYSIS_BASE_URL;
  if (!base) return null;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.ANALYSIS_API_KEY) headers.authorization = `Bearer ${config.ANALYSIS_API_KEY}`;

  async function complete(body: object): Promise<string> {
    let res: Response;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: config.ANALYSIS_MODEL, temperature: 0, ...body }),
        signal: AbortSignal.timeout(config.ANALYSIS_TIMEOUT_MS),
      });
    } catch (err) {
      throw new ModelError(`model service unreachable: ${(err as Error).message}`, true);
    }
    const text = await res.text();
    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after'));
      throw new ModelError(
        `model service answered ${res.status}: ${text.slice(0, 200)}`,
        res.status === 429 || res.status >= 500,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
      );
    }
    try {
      const content = JSON.parse(text).choices?.[0]?.message?.content;
      if (typeof content === 'string') return content;
    } catch {}
    throw new ModelError('model service answered without a message', true);
  }

  /** Asks for JSON in `schema`; servers without structured output get plain JSON mode. */
  async function askJson(messages: object[], name: string, schema: object): Promise<string> {
    const ask = (format: object) => complete({ messages, response_format: format });
    try {
      return await ask({ type: 'json_schema', json_schema: { name, strict: true, schema } });
    } catch (err) {
      if (!(err instanceof ModelError) || !/answered 4\d\d/.test(err.message)) throw err;
      if (/answered 429/.test(err.message)) throw err;
      return ask({ type: 'json_object' });
    }
  }

  return {
    model: config.ANALYSIS_MODEL,
    hosting: config.ANALYSIS_HOSTING,
    async interpretQuery(sentence, context) {
      const messages = [
        { role: 'system', content: queryPrompt(context) },
        { role: 'user', content: sentence },
      ];
      const content = await askJson(messages, 'search_filters', QUERY_SCHEMA);
      try {
        return parseQueryInterpretation(content);
      } catch {
        throw new ModelError('model service answered unreadable filters', true);
      }
    },
    async analyzeImage(jpeg) {
      const messages = [
        { role: 'system', content: IMAGE_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Catalogue this photo.' },
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` },
            },
          ],
        },
      ];
      const ask = (format: object) => complete({ messages, response_format: format });
      let content: string;
      try {
        content = await ask({
          type: 'json_schema',
          json_schema: { name: 'photo_analysis', strict: true, schema: IMAGE_SCHEMA },
        });
      } catch (err) {
        // Servers without structured output refuse json_schema; ask for plain JSON instead.
        if (!(err instanceof ModelError) || !/answered 4\d\d/.test(err.message)) throw err;
        if (/answered 429/.test(err.message)) throw err;
        content = await ask({ type: 'json_object' });
      }
      try {
        return parseImageAnalysis(content);
      } catch {
        // One more try: models occasionally wrap or truncate their JSON.
        return parseImageAnalysis(await ask({ type: 'json_object' }));
      }
    },
    async reachable() {
      try {
        const res = await fetch(`${base}/models`, {
          headers,
          signal: AbortSignal.timeout(5000),
        });
        return res.status < 500;
      } catch {
        return false;
      }
    },
  };
}
