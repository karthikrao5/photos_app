import { CurrentScanResponse, ErrorResponse, LibraryStats } from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ControlResult } from '../library/scans.ts';

export interface LibraryApi {
  startScan(): Promise<{ id: string } | { activeId: string } | { noFolder: true }>;
  pauseScan(id: string): Promise<ControlResult>;
  resumeScan(id: string): Promise<ControlResult>;
  cancelScan(id: string): Promise<ControlResult>;
  currentScan(): Promise<CurrentScanResponse['scan']>;
  stats(): Promise<LibraryStats>;
  rebuildThumbnails(): Promise<void>;
  uploads(): Promise<{
    failed: { id: string; path: string; error: string | null; attempts: number; createdAt: Date }[];
    videos: { count: number; bytes: number };
  }>;
  retryUploads(id?: string): Promise<number>;
}

const UploadProblems = z.object({
  failed: z.array(
    z.object({
      id: z.uuid(),
      path: z.string(),
      error: z.string().nullable(),
      attempts: z.number().int(),
      createdAt: z.iso.datetime(),
    }),
  ),
  /** Videos are kept and counted against the quota, but not shown yet (ADR-0012, D12.6). */
  videos: z.object({ count: z.number().int(), bytes: z.number() }),
});

const IdParams = z.object({ id: z.uuid() });
const Accepted = z.object({ ok: z.literal(true) });

export const libraryRoutes: FastifyPluginAsyncZod<{ library: LibraryApi }> = async (
  app,
  { library },
) => {
  const control = (action: 'pauseScan' | 'resumeScan' | 'cancelScan', summary: string) =>
    app.post(
      `/scans/:id/${action.replace('Scan', '')}`,
      {
        config: { access: 'library:admin' },
        schema: {
          tags: ['library'],
          summary,
          params: IdParams,
          response: { 202: Accepted, 404: ErrorResponse, 409: ErrorResponse },
        },
      },
      async (req, reply) => {
        const r = await library[action](req.params.id);
        if (r === 'not_found')
          return reply.code(404).send({ error: 'not_found', message: 'No such scan.' });
        if (r === 'invalid_state') {
          return reply.code(409).send({
            error: 'invalid_state',
            message: 'The scan is not in a state that allows this.',
          });
        }
        return reply.code(202).send({ ok: true as const });
      },
    );

  app.post(
    '/scans',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['library'],
        summary: 'Scan now (ADR-0002, D2.3)',
        response: {
          202: z.object({ id: z.string() }),
          409: ErrorResponse.extend({ activeId: z.string().optional() }),
        },
      },
    },
    async (_req, reply) => {
      const r = await library.startScan();
      if ('noFolder' in r) {
        return reply.code(409).send({
          error: 'no_folder',
          message: 'No folder is attached to this library, so there is nothing to scan.',
        });
      }
      if ('activeId' in r) {
        return reply.code(409).send({
          error: 'scan_active',
          message: 'A scan is already in progress.',
          activeId: r.activeId,
        });
      }
      return reply.code(202).send(r);
    },
  );
  control('pauseScan', 'Pause a running scan; finished work is kept');
  control('resumeScan', 'Resume a paused scan where it stopped');
  control('cancelScan', 'Cancel a scan; the library is left as it was before it started');

  app.get(
    '/scans/current',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['library'],
        summary: 'The latest scan with progress',
        response: { 200: CurrentScanResponse },
      },
    },
    async () => ({ scan: await library.currentScan() }),
  );

  app.get(
    '/library/stats',
    {
      config: { access: 'library:viewer' },
      schema: { tags: ['library'], summary: 'Library counts', response: { 200: LibraryStats } },
    },
    async () => library.stats(),
  );

  app.post(
    '/library/thumbnails/rebuild',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['library'],
        summary: 'Delete all generated thumbnails and previews and regenerate them (D7.2)',
        response: { 202: Accepted },
      },
    },
    async (_req, reply) => {
      await library.rebuildThumbnails();
      return reply.code(202).send({ ok: true as const });
    },
  );

  app.get(
    '/uploads',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['library'],
        summary: 'Uploads that failed processing, and videos kept but not shown',
        response: { 200: UploadProblems },
      },
    },
    async () => {
      const r = await library.uploads();
      return {
        ...r,
        failed: r.failed.map((f) => ({ ...f, createdAt: f.createdAt.toISOString() })),
      };
    },
  );

  app.post(
    '/uploads/retry',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['library'],
        summary: 'Process failed uploads again (all, or one by id); the originals were kept',
        body: z.object({ id: z.uuid().optional() }).default({}),
        response: { 202: z.object({ queued: z.number().int() }) },
      },
    },
    async (req, reply) => reply.code(202).send({ queued: await library.retryUploads(req.body.id) }),
  );
};
