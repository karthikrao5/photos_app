import {
  AlbumCreate,
  AlbumPatch,
  AlbumSummary,
  AlbumsResponse,
  ErrorResponse,
  FolderResponse,
} from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { createAlbumsService, createFoldersService } from '../library/albums.ts';

export interface OrganizeApi {
  albums: ReturnType<typeof createAlbumsService>;
  folders: ReturnType<typeof createFoldersService>;
}

const messages: Record<string, string> = {
  title_required: 'Give the album a title.',
  too_long: 'That is too long.',
  not_member: 'The cover must be a photo in this album.',
};

/**
 * Albums (D5.1) and the read-only Folders view (D5.2). Album membership and order change
 * through POST /api/edits (addToAlbum, removeFromAlbum, moveInAlbum), so they can be undone.
 * Folders have no write routes.
 */
export const albumRoutes: FastifyPluginAsyncZod<{ organize: OrganizeApi }> = async (
  app,
  { organize },
) => {
  const { albums, folders } = organize;
  const fail = (err: unknown) => {
    if (err instanceof Error && messages[err.message])
      return { error: err.message, message: messages[err.message]! };
    throw err;
  };

  app.get(
    '/albums',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['albums'],
        summary: 'All albums with counts and covers',
        response: { 200: AlbumsResponse },
      },
    },
    async () => ({ albums: await albums.list() }),
  );

  app.post(
    '/albums',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['albums'],
        summary: 'Create an album',
        body: AlbumCreate,
        response: { 201: AlbumSummary, 400: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        return reply.code(201).send(await albums.create(req.body));
      } catch (err) {
        return reply.code(400).send(fail(err));
      }
    },
  );

  const Id = z.object({ id: z.uuid() });

  app.get(
    '/albums/:id',
    {
      config: { access: 'library:viewer' },
      schema: { tags: ['albums'], params: Id, response: { 200: AlbumSummary, 404: ErrorResponse } },
    },
    async (req, reply) =>
      (await albums.get(req.params.id)) ??
      reply.code(404).send({ error: 'not_found', message: 'No such album.' }),
  );

  app.patch(
    '/albums/:id',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['albums'],
        summary: 'Rename, describe, or set the cover',
        params: Id,
        body: AlbumPatch,
        response: { 200: AlbumSummary, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        const a = await albums.update(req.params.id, req.body);
        return a ?? reply.code(404).send({ error: 'not_found', message: 'No such album.' });
      } catch (err) {
        return reply.code(400).send(fail(err));
      }
    },
  );

  app.delete(
    '/albums/:id',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['albums'],
        summary: 'Delete an album (its photos stay in the library)',
        params: Id,
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (req, reply) =>
      (await albums.remove(req.params.id))
        ? reply.code(204).send(null)
        : reply.code(404).send({ error: 'not_found', message: 'No such album.' }),
  );

  app.get(
    '/folders',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['folders'],
        summary:
          'A folder (the photos folder itself if no id) with its path and child folders (D5.2)',
        querystring: z.object({ id: z.uuid().optional() }),
        response: { 200: FolderResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) =>
      (await folders.get(req.query.id)) ??
      reply
        .code(404)
        .send({ error: 'not_found', message: 'No such folder. Has the library been scanned?' }),
  );
};
