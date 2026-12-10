import { CurrentScanResponse, ErrorResponse, LibraryStats } from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ControlResult } from '../library/scans.ts';

export interface LibraryApi {
  startScan(): Promise<{ id: string } | { activeId: string }>;
  pauseScan(id: string): Promise<ControlResult>;
  resumeScan(id: string): Promise<ControlResult>;
  cancelScan(id: string): Promise<ControlResult>;
  currentScan(): Promise<CurrentScanResponse['scan']>;
  stats(): Promise<LibraryStats>;
  rebuildThumbnails(): Promise<void>;
}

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
          409: ErrorResponse.extend({ activeId: z.string() }),
        },
      },
    },
    async (_req, reply) => {
      const r = await library.startScan();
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
};
