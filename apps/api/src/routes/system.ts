import { HealthResponse } from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { SystemChecks } from '../system/checks.ts';

/** Probes only: deployment status is a server command (`cli status`, ADR-0012 D12.7). */
export interface SystemRoutesOptions {
  checks: Pick<SystemChecks, 'database'>;
  config: { APP_VERSION: string };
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
};
