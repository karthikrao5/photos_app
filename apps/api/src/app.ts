import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { type AuthOptions, registerAuth } from './auth/plugin.ts';
import type { LibrariesService } from './library/libraries.ts';
import { librariesRoutes } from './routes/libraries.ts';
import { type InLibrary, scopeToInvite, scopeToLibrary } from './routes/scoping.ts';
import { type BackupApi, backupRoutes } from './routes/backups.ts';
import type { BrowseApi } from './library/browse.ts';
import { albumRoutes, type OrganizeApi } from './routes/albums.ts';
import { type MaintenanceApi, maintenanceRoutes } from './routes/maintenance.ts';
import { inviteRoutes, type ShareDeps, viewerRoutes } from './routes/share.ts';
import { browseRoutes } from './routes/browse.ts';
import { type CurationApi, editRoutes } from './routes/edits.ts';
import { type LibraryApi, libraryRoutes } from './routes/library.ts';
import { mediaRoutes } from './routes/media.ts';
import { systemRoutes, type SystemRoutesOptions } from './routes/system.ts';

export interface AppDeps extends SystemRoutesOptions {
  /** Runs a request in its library's scope (src/db/scope.ts): one connection, set to it. */
  inLibrary: InLibrary;
  libraries: LibrariesService;
  auth: AuthOptions;
  backups: BackupApi;
  library: LibraryApi;
  browse: BrowseApi;
  curation: CurationApi;
  organize: OrganizeApi;
  maintenance: MaintenanceApi;
  share: ShareDeps;
  /** The photos folder's path on the host, for the Empty trash export (D4.6). */
  photosDirHost?: string;
  logger?: FastifyServerOptions['logger'];
  trustProxy?: FastifyServerOptions['trustProxy'];
}

/**
 * Every route lives under /api so a single reverse proxy (Caddy in compose, an Ingress in k8s)
 * can route by path without rewriting. Share pages (/s/...) are served by the web app.
 * Routes require the owner's session unless marked `access: 'public'` (see auth/plugin.ts).
 */
export async function buildApp(deps: AppDeps) {
  const app = Fastify({
    logger: deps.logger ?? false,
    trustProxy: deps.trustProxy ?? false,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Uniform { error, message } bodies; validation errors carry the first issue's message.
  app.setErrorHandler<FastifyError>((err, req, reply) => {
    if (err.validation) {
      return reply
        .code(400)
        .send({ error: 'invalid_request', message: err.validation[0]?.message ?? err.message });
    }
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({
      error: status === 429 ? 'rate_limited' : (err.code ?? 'error'),
      message: status >= 500 ? 'Internal server error' : err.message,
    });
  });

  await app.register(swagger, {
    openapi: { info: { title: 'Photos API', version: deps.config.APP_VERSION } },
    transform: jsonSchemaTransform,
  });
  await registerAuth(app, deps.auth);
  await app.register(swaggerUi, { routePrefix: '/api/docs' });

  await app.register(systemRoutes, { prefix: '/api', ...deps });
  await app.register(backupRoutes, { prefix: '/api', backups: deps.backups });
  await app.register(librariesRoutes, { prefix: '/api', libraries: deps.libraries });

  // Everything about one library's contents (plan M1, src/routes/scoping.ts).
  await app.register(
    async (lib) => {
      lib.addHook('onRoute', (route) => scopeToLibrary(route, deps));
      await lib.register(libraryRoutes, { library: deps.library });
      await lib.register(browseRoutes, { browse: deps.browse, photosDirHost: deps.photosDirHost });
      await lib.register(mediaRoutes, { browse: deps.browse });
      await lib.register(editRoutes, { curation: deps.curation });
      await lib.register(albumRoutes, { organize: deps.organize });
      await lib.register(inviteRoutes, { share: deps.share });
      await lib.register(maintenanceRoutes, {
        maintenance: deps.maintenance,
        photosDirHost: deps.photosDirHost,
      });
    },
    { prefix: '/api/libraries/:libraryId' },
  );

  // Public share API: only exists when sharing is on, so it 404s otherwise (R1).
  if (deps.share.enabled) {
    await app.register(
      async (viewer) => {
        viewer.addHook('onRoute', (route) =>
          scopeToInvite(route, { inLibrary: deps.inLibrary, invites: deps.share.invites }),
        );
        await viewer.register(viewerRoutes, { share: deps.share });
      },
      { prefix: '/api/public/s' },
    );
  }

  return app;
}
