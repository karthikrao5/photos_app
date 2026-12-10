import type { Readable } from 'node:stream';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { ErrorResponse } from '@photos/shared';
import {
  acceptUpload,
  exceedsQuota,
  storedPaths,
  type UploadDeps,
  UploadRefused,
} from '../library/uploads.ts';

/** HTTP status for each reason an upload is refused. */
export const REFUSED_STATUS = {
  quota: 507,
  unsupported: 415,
  exists: 409,
  bad_path: 400,
  no_source: 403,
} as const;

const MAX_CHECK = 1000;

/**
 * Uploading files and folders from the browser (ADR-0014, D14.4). A folder is sent as one file
 * at a time, each with its path inside the folder, so the structure is kept and an interrupted
 * upload continues where it stopped: `check` says which files are already stored.
 */
export const uploadRoutes: FastifyPluginAsyncZod<{ uploads: UploadDeps }> = async (
  app,
  { uploads },
) => {
  // The file's bytes stream to storage as they arrive: never parsed, never held in memory.
  app.addContentTypeParser('application/octet-stream', (_req, _payload, done) => done(null));

  app.post(
    '/uploads/check',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['uploads'],
        summary:
          'Which of these files are already stored (same path and size), and which paths hold a different file',
        body: z.object({
          files: z
            .array(z.object({ path: z.string().min(1).max(4096), size: z.number().int().min(0) }))
            .max(MAX_CHECK),
        }),
        response: {
          200: z.object({ stored: z.array(z.string()), taken: z.array(z.string()) }),
        },
      },
    },
    async (req) => storedPaths(uploads.db, req.body.files),
  );

  app.put(
    '/uploads/file',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['uploads'],
        summary:
          'Upload one file (body: its bytes, application/octet-stream) at a path in the library’s uploads',
        querystring: z.object({ path: z.string().min(1).max(4096) }),
        response: {
          201: z.object({
            status: z.enum(['created', 'unchanged']),
            kind: z.enum(['photo', 'video']),
          }),
          400: ErrorResponse,
          403: ErrorResponse,
          409: ErrorResponse,
          415: ErrorResponse,
          507: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      if (req.headers['content-type'] !== 'application/octet-stream') {
        req.raw.resume();
        return reply.code(415).send({
          error: 'unsupported',
          message: 'Send the file’s bytes as application/octet-stream.',
        });
      }
      const length = Number(req.headers['content-length']);
      if (Number.isFinite(length) && (await exceedsQuota(uploads.db, req.query.path, length))) {
        req.raw.resume();
        return reply.code(507).header('connection', 'close').send({
          error: 'quota',
          message: 'This library has no storage left for this file.',
        });
      }
      try {
        const r = await acceptUpload(uploads, {
          path: req.query.path,
          body: req.raw as unknown as Readable,
        });
        return reply.code(201).send({ status: r.status, kind: r.kind });
      } catch (err) {
        if (!(err instanceof UploadRefused)) throw err;
        return reply
          .code(REFUSED_STATUS[err.reason])
          .send({ error: err.reason, message: err.message });
      }
    },
  );
};
