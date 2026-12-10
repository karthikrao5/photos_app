import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { LibrariesService } from '../library/libraries.ts';

const LibrarySummary = z.object({ id: z.uuid(), name: z.string() });

/** The libraries the signed-in person can open (ADR-0010, D10.2). */
export const librariesRoutes: FastifyPluginAsyncZod<{ libraries: LibrariesService }> = async (
  app,
  { libraries },
) => {
  app.get(
    '/libraries',
    {
      schema: {
        tags: ['libraries'],
        summary: 'Libraries you can open',
        response: { 200: z.object({ libraries: z.array(LibrarySummary) }) },
      },
    },
    async () => ({ libraries: await libraries.listOpen() }),
  );
};
