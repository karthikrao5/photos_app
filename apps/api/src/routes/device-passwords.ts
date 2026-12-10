import { ErrorResponse } from '@photos/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DevicePasswordService } from '../devices/device-passwords.ts';

const DevicePassword = z.object({
  id: z.string(),
  label: z.string(),
  libraryId: z.uuid(),
  libraryName: z.string().nullable(),
  folderName: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});

/** The signed-in account's device passwords for phone backup (ADR-0011, D11.4). */
export const devicePasswordRoutes: FastifyPluginAsyncZod<{
  devicePasswords: DevicePasswordService;
  publicUrl: string;
}> = async (app, { devicePasswords, publicUrl }) => {
  app.get(
    '/device-passwords',
    {
      config: { access: 'account' },
      schema: {
        tags: ['device passwords'],
        summary: 'Your device passwords that still work',
        response: { 200: z.object({ devicePasswords: z.array(DevicePassword) }) },
      },
    },
    async () => ({
      devicePasswords: (await devicePasswords.list()).map((d) => ({
        ...d,
        createdAt: d.createdAt.toISOString(),
        lastUsedAt: d.lastUsedAt?.toISOString() ?? null,
      })),
    }),
  );

  app.post(
    '/device-passwords',
    {
      config: { access: 'account' },
      schema: {
        tags: ['device passwords'],
        summary: 'Create a device password for a library you can edit; the password is shown once',
        body: z.object({
          label: z.string().trim().min(1, 'Give the device a name.').max(80),
          libraryId: z.uuid(),
        }),
        response: {
          201: z.object({
            id: z.string(),
            username: z.string(),
            password: z.string(),
            serverUrl: z.string(),
            folderName: z.string(),
          }),
          403: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      const created = await devicePasswords.create(req.body);
      if (!created) {
        return reply.code(403).send({
          error: 'forbidden',
          message: 'You can only back up to libraries where you’re an editor or admin.',
        });
      }
      return reply.code(201).send({
        id: created.id,
        username: created.id,
        password: created.password,
        serverUrl: `${publicUrl}/dav/`,
        folderName: created.folderName,
      });
    },
  );

  app.delete(
    '/device-passwords/:id',
    {
      config: { access: 'account' },
      schema: {
        tags: ['device passwords'],
        summary: 'Revoke a device password; it stops working at once',
        params: z.object({ id: z.string().max(40) }),
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      if (!(await devicePasswords.revoke(req.params.id))) {
        return reply.code(404).send({ error: 'not_found', message: 'No such device password.' });
      }
      return reply.code(204).send(null);
    },
  );
};
