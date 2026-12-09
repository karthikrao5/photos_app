import { BackupsResponse, ErrorResponse } from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

export interface BackupApi {
  get(): Promise<BackupsResponse>;
  /** Queues a backup; false if one is already queued or running. */
  request(): Promise<boolean>;
}

export const backupRoutes: FastifyPluginAsyncZod<{ backups: BackupApi }> = async (app, opts) => {
  app.get(
    '/backups',
    {
      schema: {
        tags: ['backups'],
        summary: 'Backup health and recent runs',
        response: { 200: BackupsResponse, 401: ErrorResponse },
      },
    },
    async () => opts.backups.get(),
  );

  app.post(
    '/backups',
    {
      schema: {
        tags: ['backups'],
        summary: 'Back up now',
        response: { 202: z.object({ queued: z.literal(true) }), 409: ErrorResponse },
      },
    },
    async (_req, reply) => {
      if (!(await opts.backups.request())) {
        return reply
          .code(409)
          .send({ error: 'backup_in_progress', message: 'A backup is already queued or running.' });
      }
      return reply.code(202).send({ queued: true as const });
    },
  );
};
