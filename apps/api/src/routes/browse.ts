import { ErrorResponse, ItemDetail, ItemsResponse, TimelineIndex } from '@photos/shared';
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

export const browseRoutes: FastifyPluginAsyncZod<{ browse: BrowseApi }> = async (
  app,
  { browse },
) => {
  app.get(
    '/timeline/index',
    {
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
};
