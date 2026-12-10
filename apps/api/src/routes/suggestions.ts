import { EditResult, ErrorResponse, Selection } from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

export interface SuggestionsApi {
  accept(
    selection: Selection,
    tag: string,
  ): Promise<z.infer<typeof EditResult> & { withSuggestion: number }>;
  setHidden(hash: string, tag: string, hidden: boolean): Promise<boolean>;
}

/** Accepting and hiding analysis suggestions (ADR-0015, D15.3, D15.8): editors and admins. */
export const suggestionRoutes: FastifyPluginAsyncZod<{ suggestions: SuggestionsApi }> = async (
  app,
  { suggestions },
) => {
  app.post(
    '/suggestions/accept',
    {
      config: { access: 'library:editor' },
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        tags: ['suggestions'],
        summary:
          'Add a suggested tag as a curated tag to every selected photo that has the suggestion',
        body: z.object({ selection: Selection, tag: z.string().min(1).max(100) }),
        response: {
          200: EditResult.extend({ withSuggestion: z.number().int() }),
          400: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      try {
        return await suggestions.accept(req.body.selection, req.body.tag);
      } catch (err) {
        const e = err as { code?: string; message: string };
        if (e.code === 'not_suggested') {
          return reply.code(400).send({ error: 'not_suggested', message: e.message });
        }
        throw err;
      }
    },
  );

  app.put(
    '/suggestions/hidden',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['suggestions'],
        summary: 'Hide a suggested tag of a photo (or show it again); hidden ones aren’t searched',
        body: z.object({
          hash: z.string().regex(/^[0-9a-f]{64}$/),
          tag: z.string().min(1).max(100),
          hidden: z.boolean(),
        }),
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      const ok = await suggestions.setHidden(req.body.hash, req.body.tag, req.body.hidden);
      return ok
        ? reply.code(204).send(null)
        : reply.code(404).send({ error: 'not_found', message: 'No such suggestion.' });
    },
  );
};
