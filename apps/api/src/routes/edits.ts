import {
  BulkEditRequest,
  EditRequest,
  EditResult,
  ErrorResponse,
  ItemHistoryResponse,
  LibrarySettings,
  LibrarySettingsPatch,
  NameSuggestions,
  RecentEditsResponse,
  UndoConflictResponse,
} from '@photos/shared';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { SUGGEST_FIELDS } from '@photos/shared';
import { z } from 'zod';
import { EditError, type EditService } from '../library/edits.ts';

export interface CurationApi {
  edits: EditService;
  suggest(
    kind: 'tags' | 'people' | 'albums' | 'categories' | 'places',
    prefix: string,
    limit: number,
  ): Promise<{ id: string; name: string; count: number; suggested?: boolean }[]>;
  getSettings(): Promise<LibrarySettings>;
  updateSettings(patch: Partial<LibrarySettings>): Promise<LibrarySettings>;
}

function sendEditError(reply: FastifyReply, err: unknown) {
  if (err instanceof EditError) {
    return reply.code(err.status).send({
      error: err.code,
      message: err.message,
      ...(err.details ? { conflicts: err.details as never } : {}),
    });
  }
  throw err;
}

/** Curated edits, history and undo (ADR-0003 D3.4, ADR-0004 D4.1, D4.4). Owner-only. */
export const editRoutes: FastifyPluginAsyncZod<{ curation: CurationApi }> = async (
  app,
  { curation },
) => {
  const { edits } = curation;
  const errors = { 400: ErrorResponse, 404: ErrorResponse, 409: UndoConflictResponse };

  app.patch(
    '/items/:id',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['edits'],
        summary: 'Edit one item; the change is one operation in the history',
        params: z.object({ id: z.uuid() }),
        body: EditRequest,
        response: { 200: EditResult, ...errors },
      },
    },
    async (req, reply) => {
      try {
        return await edits.apply({ ids: [req.params.id] }, req.body);
      } catch (err) {
        return sendEditError(reply, err);
      }
    },
  );

  app.post(
    '/edits',
    {
      config: { access: 'library:editor' },
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        tags: ['edits'],
        summary: 'Edit many items at once; a bulk change is one operation (D3.4)',
        body: BulkEditRequest,
        response: { 200: EditResult, ...errors },
      },
    },
    async (req, reply) => {
      const { selection, ...edit } = req.body;
      try {
        return await edits.apply(selection, edit);
      } catch (err) {
        return sendEditError(reply, err);
      }
    },
  );

  app.post(
    '/edits/:id/undo',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['edits'],
        summary: 'Undo an operation; refused if a later change touched the same values',
        params: z.object({ id: z.uuid() }),
        response: { 200: EditResult, ...errors },
      },
    },
    async (req, reply) => {
      try {
        return await edits.undo(req.params.id);
      } catch (err) {
        return sendEditError(reply, err);
      }
    },
  );

  app.get(
    '/edits/recent',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['edits'],
        summary: 'Recent operations, newest first',
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
        response: { 200: RecentEditsResponse },
      },
    },
    async (req) => ({ operations: await edits.recent(req.query.limit) }),
  );

  app.get(
    '/items/:id/history',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['edits'],
        summary: "An item's edit history, newest first",
        params: z.object({ id: z.uuid() }),
        response: { 200: ItemHistoryResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      const history = await edits.itemHistory(req.params.id);
      if (!history) return reply.code(404).send({ error: 'not_found', message: 'No such photo.' });
      return { edits: history };
    },
  );

  for (const kind of ['tags', 'people'] as const) {
    app.get(
      `/${kind}`,
      {
        config: { access: 'library:viewer' },
        schema: {
          tags: ['edits'],
          summary: `Autocomplete ${kind}, most used first`,
          querystring: z.object({
            prefix: z.string().max(100).default(''),
            limit: z.coerce.number().int().min(1).max(50).default(10),
          }),
          response: { 200: NameSuggestions },
        },
      },
      async (req) => ({ items: await curation.suggest(kind, req.query.prefix, req.query.limit) }),
    );
  }

  const kindOf = {
    tag: 'tags',
    person: 'people',
    album: 'albums',
    category: 'categories',
    place: 'places',
  } as const;
  app.get(
    '/search/suggest',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['search'],
        summary:
          'Autocomplete values for tag:, person:, album:, category: and place: filters (D16.4)',
        querystring: z.object({
          field: z.enum(SUGGEST_FIELDS),
          prefix: z.string().max(100).default(''),
          limit: z.coerce.number().int().min(1).max(50).default(8),
        }),
        response: { 200: NameSuggestions },
      },
    },
    async (req) => ({
      items: await curation.suggest(kindOf[req.query.field], req.query.prefix, req.query.limit),
    }),
  );

  app.get(
    '/settings',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['settings'],
        summary: 'Library settings',
        response: { 200: LibrarySettings },
      },
    },
    async () => curation.getSettings(),
  );

  app.patch(
    '/settings',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['settings'],
        summary: 'Change library settings (default time zone, hemisphere for seasons)',
        body: LibrarySettingsPatch,
        response: { 200: LibrarySettings, 400: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        return await curation.updateSettings(req.body);
      } catch (err) {
        if (err instanceof Error && err.message === 'invalid_time_zone') {
          return reply
            .code(400)
            .send({ error: 'invalid_time_zone', message: 'Unknown time zone.' });
        }
        throw err;
      }
    },
  );
};
