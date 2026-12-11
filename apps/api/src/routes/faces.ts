import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { FaceError, type FaceActions, type FaceProgress, type PeopleView } from '../faces/faces.ts';

export interface FacesApi {
  progress(): Promise<FaceProgress>;
  setEnabled(enabled: boolean): Promise<void>;
  people(opts: { editor: boolean }): Promise<PeopleView>;
  actions: FaceActions;
  /** A square JPEG of one face, cut from its photo's preview; null if there's no such face. */
  crop(faceId: string): Promise<Buffer | null>;
}

const Box = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const Face = z.object({ id: z.string(), hash: z.string(), box: Box });
const Status = z.object({
  enabled: z.boolean(),
  total: z.number().int(),
  done: z.number().int(),
  faces: z.number().int(),
  groups: z.number().int(),
});
const People = z.object({
  people: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      count: z.number().int(),
      cover: Face.nullable(),
      /** A photo (content hash) to show when the person has no recognized face. */
      coverHash: z.string().nullable(),
    }),
  ),
  /** Editors and admins only: unnamed groups, largest first. */
  groups: z.array(
    z.object({ id: z.string(), faceCount: z.number().int(), cover: Face.nullable() }),
  ),
  /** Editors and admins only: "Same person?". */
  proposals: z.array(
    z.object({
      a: z.object({ id: z.string(), name: z.string().nullable(), cover: Face.nullable() }),
      b: z.object({ id: z.string(), name: z.string().nullable(), cover: Face.nullable() }),
    }),
  ),
});
const Id = z.object({ id: z.uuid() });
const Ok = z.object({ ok: z.literal(true) });

/** Face recognition and the People view (ADR-0016, D16.1, D16.2). */
export const faceRoutes: FastifyPluginAsyncZod<{ faces: FacesApi }> = async (app, { faces }) => {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof FaceError) return reply.code(err.status).send({ error: err.message });
    throw err;
  });

  const ok = async (p: Promise<unknown>) => {
    await p;
    return { ok: true as const };
  };

  app.get(
    '/faces',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['faces'],
        summary: 'Whether face recognition is on, and how far detection has got (D16.1)',
        response: { 200: Status },
      },
    },
    () => faces.progress(),
  );

  app.put(
    '/faces',
    {
      config: { access: 'library:admin' },
      schema: {
        tags: ['faces'],
        summary:
          'Switch face recognition on (detects faces in every photo) or off (deletes all face data) (D16.1)',
        body: z.object({ enabled: z.boolean() }),
        response: { 200: Status },
      },
    },
    async (req) => {
      await faces.setEnabled(req.body.enabled);
      return faces.progress();
    },
  );

  app.get(
    '/people/overview',
    {
      config: { access: 'library:viewer' },
      schema: {
        tags: ['faces'],
        summary:
          'The People view: named people with cover face and photo count; for editors, unnamed groups and "Same person?" (D16.2)',
        response: { 200: People },
      },
    },
    (req) => faces.people({ editor: req.role === 'editor' || req.role === 'admin' }),
  );

  app.patch(
    '/face-groups/:id',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['faces'],
        summary: 'Name a face group (links or creates the person; null unnames it), or hide it',
        params: Id,
        body: z
          .object({ name: z.string().trim().max(200).nullable(), hidden: z.boolean() })
          .partial(),
        response: { 200: Ok },
      },
    },
    (req) => ok(faces.actions.updateGroup(req.params.id, req.body)),
  );

  app.post(
    '/face-groups/:id/merge',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['faces'],
        summary: 'Merge this group into another group of the same person',
        params: Id,
        body: z.object({ into: z.uuid() }),
        response: { 200: Ok },
      },
    },
    (req) => ok(faces.actions.mergeGroups(req.params.id, req.body.into)),
  );

  app.post(
    '/face-proposals/dismiss',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['faces'],
        summary: '"Not the same person": the proposal isn\'t offered again',
        body: z.object({ a: z.uuid(), b: z.uuid() }),
        response: { 200: Ok },
      },
    },
    (req) => ok(faces.actions.dismissProposal(req.body.a, req.body.b)),
  );

  app.post(
    '/faces/:id/move',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['faces'],
        summary: 'Move a face to another group, or to a new group of its own (groupId null)',
        params: Id,
        body: z.object({ groupId: z.uuid().nullable() }),
        response: { 200: Ok },
      },
    },
    (req) => ok(faces.actions.moveFace(req.params.id, req.body.groupId)),
  );

  app.post(
    '/faces/:id/remove',
    {
      config: { access: 'library:editor' },
      schema: {
        tags: ['faces'],
        summary: 'Take a face out of its group: it stands for nobody',
        params: Id,
        response: { 200: Ok },
      },
    },
    (req) => ok(faces.actions.removeFace(req.params.id)),
  );

  app.get<{ Params: { id: string } }>(
    '/faces/:id/image',
    { config: { access: 'library:viewer' }, schema: { hide: true } },
    async (req, reply) => {
      if (!z.uuid().safeParse(req.params.id).success) return reply.code(404).send();
      const etag = `"face-${req.params.id}"`;
      reply
        .header('ETag', etag)
        .header('Cache-Control', 'private, max-age=86400')
        .header('X-Content-Type-Options', 'nosniff');
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      const jpeg = await faces.crop(req.params.id);
      if (!jpeg) return reply.code(404).send();
      return reply.type('image/jpeg').send(jpeg);
    },
  );
};
