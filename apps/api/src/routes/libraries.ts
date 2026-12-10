import {
  CreateLibraryRequest,
  ErrorResponse,
  LibraryMembership,
  MemberRole,
  PendingLibrary,
} from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccountStore } from '../auth/accounts.ts';
import { LibraryRequestPendingError, type LibrariesService } from '../library/libraries.ts';

/** Account-level library routes (ADR-0010, D10.2–D10.3). */
export const librariesRoutes: FastifyPluginAsyncZod<{
  libraries: LibrariesService;
  accounts: Pick<AccountStore, 'me'>;
}> = async (app, { libraries, accounts }) => {
  app.get(
    '/libraries',
    {
      config: { access: 'account' },
      schema: {
        tags: ['libraries'],
        summary: 'Libraries you belong to',
        response: { 200: z.object({ libraries: z.array(LibraryMembership) }) },
      },
    },
    async (req) => ({ libraries: (await accounts.me(req.account!.id)).libraries }),
  );

  app.post(
    '/libraries',
    {
      config: { access: 'account' },
      schema: {
        tags: ['libraries'],
        summary: 'Ask for a new library; it waits for approval by whoever runs the server (D10.3)',
        body: CreateLibraryRequest,
        response: { 201: PendingLibrary, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        const created = await libraries.request(req.account!.id, req.body.name);
        return reply.code(201).send({ ...created, createdAt: new Date().toISOString() });
      } catch (err) {
        if (err instanceof LibraryRequestPendingError) {
          return reply.code(409).send({ error: 'request_pending', message: err.message });
        }
        throw err;
      }
    },
  );
};

export const LibraryHealth = z.object({
  /** Null when the library has no indexed folder. */
  folderReadable: z.boolean().nullable(),
  /** Scans and new thumbnails wait while the background worker is stopped. */
  processing: z.enum(['ok', 'stopped']),
  workerLastSeenAt: z.iso.datetime().nullable(),
  /** Uploads whose processing failed; their originals are kept (ADR-0012, D12.4). */
  uploadsFailed: z.number().int(),
  /** Storage use (ADR-0010, D10.4), for admins and editors; null for viewers. */
  usage: z.object({ usedBytes: z.number(), quotaBytes: z.number().nullable() }).nullable(),
});
export type LibraryHealth = z.infer<typeof LibraryHealth>;

/** The current library, for the library pages' frame (registered under the library prefix). */
export const libraryInfoRoutes: FastifyPluginAsyncZod<{
  libraries: LibrariesService;
  health: (role: MemberRole) => Promise<LibraryHealth>;
}> = async (app, { libraries, health }) => {
  app.get(
    '/status',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['libraries'],
        summary: 'Problems that stop part of this library working, for its banners',
        response: { 200: LibraryHealth },
      },
    },
    async (req) => health(req.role ?? 'viewer'),
  );

  app.get(
    '',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['libraries'],
        summary: 'This library and your role in it; remembered as the one `/` opens',
        response: { 200: z.object({ id: z.uuid(), name: z.string(), role: MemberRole }) },
      },
    },
    async (req) => {
      const { libraryId } = req.params as { libraryId: string };
      const lib = await libraries.open(libraryId, req.account!.id);
      return { ...lib, role: req.role! };
    },
  );
};
