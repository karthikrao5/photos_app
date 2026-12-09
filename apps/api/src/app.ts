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
  await app.register(libraryRoutes, { prefix: '/api', library: deps.library });
  await app.register(browseRoutes, {
    prefix: '/api',
    browse: deps.browse,
    photosDirHost: deps.photosDirHost,
  });
  await app.register(mediaRoutes, { prefix: '/api', browse: deps.browse });
  await app.register(editRoutes, { prefix: '/api', curation: deps.curation });
  await app.register(albumRoutes, { prefix: '/api', organize: deps.organize });
  await app.register(inviteRoutes, { prefix: '/api', share: deps.share });
  // Public share API: only exists when sharing is on, so it 404s otherwise (R1).
  if (deps.share.enabled) {
    await app.register(viewerRoutes, { prefix: '/api/public/s', share: deps.share });
  }
  await app.register(maintenanceRoutes, {
    prefix: '/api',
    maintenance: deps.maintenance,
    photosDirHost: deps.photosDirHost,
  });

  return app;
}
