import {
  ErrorResponse,
  InviteCreate,
  InviteCreated,
  InvitePatch,
  InviteSummary,
  InvitesResponse,
  OkResponse,
  RedeemRequest,
  ViewerAlbumResponse,
  ViewerAlbumsResponse,
} from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { clearSessionCookie, setSessionCookie, VIEWER_SESSION_COOKIE } from '../auth/cookies.ts';
import type { SessionStore } from '../auth/sessions.ts';
import type { BrowseApi } from '../library/browse.ts';
import { InviteError, type InviteService } from '../sharing/invites.ts';

export interface ShareDeps {
  invites: InviteService;
  sessions: SessionStore;
  browse: BrowseApi;
  enabled: boolean;
  /**
   * Opens a share code: the invite and its library, or null. Records the visit. Runs outside
   * any library scope (src/sharing/invites.ts findInviteByCode).
   */
  redeem: (code: string) => Promise<{ id: string; libraryId: string } | null>;
  /** Typed-code attempts per client IP per minute (D9.4). */
  redeemRateLimit?: { max: number; timeWindow: string | number };
}

const notFound = { error: 'not_found', message: 'Not found.' };

/** Owner management of invites: Settings → Sharing. */
export const inviteRoutes: FastifyPluginAsyncZod<{ share: ShareDeps }> = async (app, { share }) => {
  const { invites } = share;
  const Id = z.object({ id: z.uuid() });
  const fail = (err: unknown) => {
    if (err instanceof InviteError) return { error: err.code, message: err.message };
    throw err;
  };

  app.get(
    '/invites',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['sharing'],
        summary: 'Share invites, and whether sharing is on',
        response: { 200: InvitesResponse },
      },
    },
    async () => ({ enabled: share.enabled, invites: await invites.list() }),
  );

  app.post(
    '/invites',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['sharing'],
        summary: 'Create an invite; the code is returned once',
        body: InviteCreate,
        response: { 201: InviteCreated, 400: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        const { invite, code } = await invites.create(req.body);
        return reply.code(201).send({ invite, code, link: `/s/i/${code}` });
      } catch (err) {
        return reply.code(400).send(fail(err));
      }
    },
  );

  app.patch(
    '/invites/:id',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['sharing'],
        summary: 'Change an invite’s label, albums or expiry',
        params: Id,
        body: InvitePatch,
        response: { 200: InviteSummary, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      try {
        return (await invites.update(req.params.id, req.body)) ?? reply.code(404).send(notFound);
      } catch (err) {
        return reply.code(400).send(fail(err));
      }
    },
  );

  app.delete(
    '/invites/:id',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['sharing'],
        summary: 'Delete an invite: its viewers lose access on their next request',
        params: Id,
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (req, reply) =>
      (await invites.remove(req.params.id))
        ? reply.code(204).send(null)
        : reply.code(404).send(notFound),
  );
};

/**
 * The viewer API (D9.5, D6.4) under /api/public/s. Registered only when sharing is enabled.
 * Response schemas are the allow-list of what viewers see.
 */
export const viewerRoutes: FastifyPluginAsyncZod<{ share: ShareDeps }> = async (app, { share }) => {
  const { invites, sessions, browse } = share;
  const rateLimit = share.redeemRateLimit ?? { max: 10, timeWindow: '1 minute' };

  // Lets the share pages tell "sharing is on" from "off" (then this route doesn't exist: 404).
  app.get(
    '/status',
    { config: { access: 'public' }, schema: { tags: ['viewer'], response: { 200: OkResponse } } },
    async () => ({ ok: true as const }),
  );

  app.post(
    '/redeem',
    {
      config: { access: 'public', rateLimit },
      schema: {
        tags: ['viewer'],
        summary: 'Open an invite with its code (typed or from a link)',
        body: RedeemRequest,
        response: { 200: OkResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      const invite = await share.redeem(req.body.code);
      if (!invite) {
        return reply.code(404).send({
          error: 'invalid_code',
          message: 'That code doesn’t work. Check it, or ask for a new one.',
        });
      }
      const { token } = await sessions.create(
        { inviteId: invite.id, libraryId: invite.libraryId },
        req.headers['user-agent'],
      );
      setSessionCookie(req, reply, token, VIEWER_SESSION_COOKIE);
      return { ok: true as const };
    },
  );

  app.post(
    '/logout',
    { config: { access: 'public' }, schema: { tags: ['viewer'], response: { 200: OkResponse } } },
    async (req, reply) => {
      const t = req.cookies[VIEWER_SESSION_COOKIE];
      if (t) await sessions.revoke(t);
      clearSessionCookie(reply, VIEWER_SESSION_COOKIE);
      return { ok: true as const };
    },
  );

  app.get(
    '/albums',
    {
      config: { access: 'viewer-code' },
      schema: {
        tags: ['viewer'],
        summary: 'Albums this invite can see',
        response: { 200: ViewerAlbumsResponse },
      },
    },
    async (req) => ({ albums: await invites.viewerAlbums(req.viewer!.inviteId!) }),
  );

  app.get(
    '/albums/:id',
    {
      config: { access: 'viewer-code' },
      schema: {
        tags: ['viewer'],
        summary: 'A granted album’s photos in the owner’s order',
        params: z.object({ id: z.uuid() }),
        response: { 200: ViewerAlbumResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) =>
      (await invites.viewerAlbum(req.viewer!.inviteId!, req.params.id)) ??
      reply.code(404).send(notFound),
  );

  // Generated images only (metadata stripped); there is no route to originals or downloads.
  app.get(
    '/media/:hash/:kind',
    {
      config: { access: 'viewer-code' },
      schema: {
        hide: true,
        params: z.object({
          hash: z.string().regex(/^[0-9a-f]{64}$/),
          kind: z.enum(['thumb', 'preview']),
        }),
      },
    },
    async (req, reply) => {
      const { hash, kind } = req.params;
      if (!(await invites.canSeeHash(req.viewer!.inviteId!, hash)))
        return reply.code(404).send(notFound);
      const d = await browse.derivative(hash, kind);
      if (!('key' in d)) return reply.code(404).send(notFound);
      return reply
        .type('image/webp')
        .header('Content-Disposition', 'inline')
        .header('Content-Length', d.size)
        .header('Cache-Control', 'private, max-age=3600')
        .send(await browse.openDerived(d.key));
    },
  );
};
