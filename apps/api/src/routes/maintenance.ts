import path from 'node:path';
import {
  DuplicateSort,
  DuplicatesResponse,
  ErrorResponse,
  ForgetRequest,
  ForgetResult,
  MissingResponse,
} from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ForgetError, type DuplicatesService, type MissingService } from '../library/missing.ts';

export interface MaintenanceApi {
  missing: MissingService;
  duplicates: DuplicatesService;
}

/** Missing items and forgetting (D2.4, D7.3); the duplicates report (D2.5). */
export const maintenanceRoutes: FastifyPluginAsyncZod<{
  maintenance: MaintenanceApi;
  photosDirHost?: string;
}> = async (app, { maintenance, photosDirHost }) => {
  const { missing, duplicates } = maintenance;
  const hostPath = (p: string) => (photosDirHost ? path.posix.join(photosDirHost, p) : p);

  app.get(
    '/missing',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['maintenance'],
        summary: 'Items whose files are no longer found, most recently missing first (D2.4)',
        querystring: z.object({
          offset: z.coerce.number().int().min(0).default(0),
          limit: z.coerce.number().int().min(1).max(500).default(100),
        }),
        response: { 200: MissingResponse },
      },
    },
    async (req) => missing.list(req.query.offset, req.query.limit),
  );

  app.post(
    '/missing/forget',
    {
      config: { access: 'library:editor' },
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        tags: ['maintenance'],
        summary: 'Permanently delete missing items and their curated data (not undoable, D7.3)',
        body: ForgetRequest,
        response: { 200: ForgetResult, 400: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        return await missing.forget(req.body.selection, req.body.expectedCount);
      } catch (err) {
        if (err instanceof ForgetError) {
          return reply
            .code(err.code === 'nothing_to_forget' ? 400 : 409)
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get(
    '/duplicates',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['maintenance'],
        summary: 'Content found at more than one path (D2.5). The app never removes anything',
        querystring: z.object({
          sort: DuplicateSort.default('wasted'),
          offset: z.coerce.number().int().min(0).default(0),
          limit: z.coerce.number().int().min(1).max(500).default(100),
        }),
        response: { 200: DuplicatesResponse },
      },
    },
    async (req) => {
      const r = await duplicates.list(req.query.sort, req.query.offset, req.query.limit);
      return {
        ...r,
        items: r.items.map((g) => ({
          ...g,
          files: g.files.map((f) => ({ ...f, path: hostPath(f.path) })),
        })),
      };
    },
  );

  app.get(
    '/duplicates/export',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['maintenance'],
        summary: 'The duplicates report as a text file: one group per block, blank line between',
        querystring: z.object({ sort: DuplicateSort.default('wasted') }),
      },
    },
    async (req, reply) => {
      const groups = await duplicates.all(req.query.sort);
      const body = groups
        .map((g) =>
          [
            `# ${g.count} copies, ${g.size} bytes each`,
            ...g.files.map((f) => hostPath(f.path)),
          ].join('\n'),
        )
        .join('\n\n');
      const day = new Date().toISOString().slice(0, 10);
      return reply
        .header('content-type', 'text/plain; charset=utf-8')
        .header('content-disposition', `attachment; filename="duplicates-${day}.txt"`)
        .send(body ? `${body}\n` : '');
    },
  );
};
