import {
  CountsResponse,
  ErrorResponse,
  ItemDetail,
  ItemsResponse,
  ListResponse,
  ListView,
  TimelineIndex,
} from '@photos/shared';
import path from 'node:path';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { BrowseApi } from '../library/browse.ts';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Visibility = z.object({
  showRejected: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export const browseRoutes: FastifyPluginAsyncZod<{
  browse: BrowseApi;
  photosDirHost?: string;
}> = async (app, { browse, photosDirHost }) => {
  app.get(
    '/timeline/index',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['browse'],
        summary: 'Item counts per local day, for laying out the timeline and its scrubber (D5.3)',
        querystring: Visibility,
        response: { 200: TimelineIndex },
      },
    },
    async (req) => browse.timelineIndex(req.query),
  );

  app.get(
    '/timeline/days',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['browse'],
        summary: 'Items from day `from` back to day `to` (inclusive), in timeline order',
        querystring: Visibility.extend({ from: Day, to: Day }),
        response: { 200: ItemsResponse, 400: ErrorResponse },
      },
    },
    async (req, reply) => {
      if (req.query.to > req.query.from) {
        return reply
          .code(400)
          .send({ error: 'invalid_range', message: '`to` must not be after `from`.' });
      }
      return { items: await browse.timelineDays(req.query.from, req.query.to, req.query) };
    },
  );

  app.get(
    '/timeline/undated',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['browse'],
        summary: 'Undated items (D3.3), newest indexed first',
        querystring: Visibility.extend({
          offset: z.coerce.number().int().min(0).default(0),
          limit: z.coerce.number().int().min(1).max(1000).default(500),
        }),
        response: { 200: ItemsResponse },
      },
    },
    async (req) => ({ items: await browse.undated(req.query.offset, req.query.limit, req.query) }),
  );

  app.get(
    '/items/:id',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['browse'],
        summary: 'One item with files, extracted and effective metadata, and file history',
        params: z.object({ id: z.uuid() }),
        response: { 200: ItemDetail, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      const item = await browse.item(req.params.id);
      return item ?? reply.code(404).send({ error: 'not_found', message: 'No such item.' });
    },
  );

  app.get(
    '/lists/:view',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['browse'],
        summary: 'A flat list: the Inbox, the Trash, an album, a folder or search results',
        params: z.object({ view: ListView }),
        querystring: Visibility.extend({
          albumId: z.uuid().optional(),
          folderId: z.uuid().optional(),
          /** Search query (view=search), in the language of docs/search.md. */
          q: z.string().max(2000).optional(),
          offset: z.coerce.number().int().min(0).default(0),
          limit: z.coerce.number().int().min(1).max(1000).default(500),
        }),
        response: { 200: ListResponse, 400: ErrorResponse },
      },
    },
    async (req, reply) => {
      const { view } = req.params;
      const { showRejected, albumId, folderId, q: text, offset, limit } = req.query;
      const q =
        view === 'album'
          ? albumId && { view, albumId, showRejected }
          : view === 'folder'
            ? folderId && { view, folderId, showRejected }
            : view === 'search'
              ? { view, q: text ?? '', showRejected }
              : { view, showRejected };
      if (!q)
        return reply.code(400).send({ error: 'missing_id', message: `${view}Id is required.` });
      return browse.list(q, offset, limit);
    },
  );

  app.get(
    '/counts',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['browse'],
        summary: 'Inbox, Trash and rejected counts for the navigation',
        response: { 200: CountsResponse },
      },
    },
    async () => browse.counts(),
  );

  app.post(
    '/trash/empty',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['browse'],
        summary:
          'Empty trash (D4.6): download the files to delete from the drive, one path per line. Nothing is deleted by the app.',
      },
    },
    async (_req, reply) => {
      const { paths } = await browse.emptyTrash();
      const lines = paths.map((p) => (photosDirHost ? path.posix.join(photosDirHost, p) : p));
      const day = new Date().toISOString().slice(0, 10);
      return reply
        .type('text/plain; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="trash-paths-${day}.txt"`)
        .header('Cache-Control', 'no-store')
        .send(lines.length ? `${lines.join('\n')}\n` : '');
    },
  );
};
