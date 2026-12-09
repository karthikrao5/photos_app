import { ErrorResponse, HealthResponse, SystemStatusResponse } from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Config } from '../config.ts';
import { collectStatus, type SystemChecks } from '../system/checks.ts';

export interface SystemRoutesOptions {
  checks: SystemChecks;
  config: Pick<Config, 'APP_VERSION' | 'PHOTOS_SOURCE_DIR' | 'DATA_DIR'>;
}

export const systemRoutes: FastifyPluginAsyncZod<SystemRoutesOptions> = async (app, opts) => {
  app.get(
    '/health',
    {
      config: { access: 'public' },
      schema: {
        tags: ['system'],
        summary: 'Liveness probe',
        response: { 200: HealthResponse },
      },
    },
    async () => ({ status: 'ok' as const }),
  );

  app.get(
    '/ready',
    {
      config: { access: 'public' },
      schema: {
        tags: ['system'],
        summary: 'Readiness probe: the API can reach the database',
        response: { 200: HealthResponse, 503: z.object({ status: z.literal('unavailable') }) },
      },
    },
    async (_req, reply) => {
      const db = await opts.checks.database();
      return db.status === 'ok'
        ? { status: 'ok' as const }
        : reply.code(503).send({ status: 'unavailable' as const });
    },
  );

  app.get(
    '/status',
    {
      schema: {
        tags: ['system'],
        summary: 'Deployment status: database, worker, source mount and storage',
        response: { 200: SystemStatusResponse, 401: ErrorResponse },
      },
    },
    async () => collectStatus(opts.checks, opts.config),
  );
};
