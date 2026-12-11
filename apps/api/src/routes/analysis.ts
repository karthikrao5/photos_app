import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AnalysisProgress } from '../analysis/analyze.ts';

export interface AnalysisApi {
  /** The deployment's model service (ADR-0015, D15.1), or null without one. */
  service: { hosting: 'self-hosted' | 'hosted'; model: string } | null;
  progress(): Promise<AnalysisProgress>;
  setEnabled(enabled: boolean): Promise<void>;
  reanalyze(): Promise<number>;
  /** Image embeddings made so far (ADR-0016, D16.4): local, for every library. */
  similarity(): Promise<{ total: number; done: number }>;
  /** Turns a typed sentence into a search (ADR-0016, D16.4). */
  interpret(text: string): Promise<{ query: string; by: 'model' | 'words' }>;
}

const Status = z.object({
  service: z.object({ hosting: z.enum(['self-hosted', 'hosted']), model: z.string() }).nullable(),
  enabled: z.boolean(),
  total: z.number().int(),
  done: z.number().int(),
  failed: z.number().int(),
  waiting: z.number().int(),
  waitingForAllowance: z.number().int(),
  allowance: z.object({ limit: z.number().int().nullable(), used: z.number().int() }),
});

/** Photo analysis in Settings (ADR-0015, D15.4–D15.8). */
export const analysisRoutes: FastifyPluginAsyncZod<{ analysis: AnalysisApi }> = async (
  app,
  { analysis },
) => {
  const status = async () => ({ service: analysis.service, ...(await analysis.progress()) });

  app.get(
    '/analysis',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['analysis'],
        summary: 'Photo analysis: the model service, progress and this month’s allowance',
        response: { 200: Status },
      },
    },
    status,
  );

  app.get(
    '/similarity',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['analysis'],
        summary: 'Image similarity: photo contents with an image embedding so far (D16.4)',
        response: { 200: z.object({ total: z.number().int(), done: z.number().int() }) },
      },
    },
    () => analysis.similarity(),
  );

  app.post(
    '/search/interpret',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['analysis'],
        summary:
          'Interpret a typed sentence as search chips: by the model service, or by local rules without one (D16.4)',
        body: z.object({ text: z.string().trim().min(1).max(500) }),
        response: {
          200: z.object({
            /** In the search language (docs/search.md). */
            query: z.string(),
            by: z.enum(['model', 'words']),
          }),
        },
      },
    },
    (req) => analysis.interpret(req.body.text),
  );

  app.put(
    '/analysis',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['analysis'],
        summary:
          'Switch analysis on or off; off deletes the library’s results (accepted tags stay)',
        body: z.object({ enabled: z.boolean() }),
        response: { 200: Status },
      },
    },
    async (req) => {
      await analysis.setEnabled(req.body.enabled);
      return status();
    },
  );

  app.post(
    '/analysis/reanalyze',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['analysis'],
        summary: 'Analyze every photo again with the current model, in the background',
        response: { 202: z.object({ marked: z.number().int() }) },
      },
    },
    async (_req, reply) => reply.code(202).send({ marked: await analysis.reanalyze() }),
  );
};
