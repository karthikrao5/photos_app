import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
  type RouteOptions,
} from 'fastify';
import type { RouteAccess } from './auth/access.ts';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { type AuthOptions, registerAuth } from './auth/plugin.ts';
import type { LibrariesService } from './library/libraries.ts';
import type { MemberRole } from '@photos/shared';
import { type LibraryHealth, libraryInfoRoutes, librariesRoutes } from './routes/libraries.ts';
import { type InLibrary, scopeToInvite, scopeToLibrary } from './routes/scoping.ts';
import type { BrowseApi } from './library/browse.ts';
import { albumRoutes, type OrganizeApi } from './routes/albums.ts';
import { type MaintenanceApi, maintenanceRoutes } from './routes/maintenance.ts';
import { inviteRoutes, type ShareDeps, viewerRoutes } from './routes/share.ts';
import { browseRoutes } from './routes/browse.ts';
import { type CurationApi, editRoutes } from './routes/edits.ts';
import { type LibraryApi, libraryRoutes } from './routes/library.ts';
import { mediaRoutes } from './routes/media.ts';
import { memberRoutes, type MembersDeps, redeemRoutes } from './routes/members.ts';
import { DAV_METHODS, type DavDeps, davRoutes } from './dav/webdav.ts';
import type { DevicePasswordService } from './devices/device-passwords.ts';
import { devicePasswordRoutes } from './routes/device-passwords.ts';
import { uploadRoutes } from './routes/uploads.ts';
import { type AnalysisApi, analysisRoutes } from './routes/analysis.ts';
import { type FacesApi, faceRoutes } from './routes/faces.ts';
import { type SuggestionsApi, suggestionRoutes } from './routes/suggestions.ts';
import type { UploadDeps } from './library/uploads.ts';
import { systemRoutes, type SystemRoutesOptions } from './routes/system.ts';

export interface AppDeps extends SystemRoutesOptions {
  /** Runs a request in its library's scope (src/db/scope.ts): one connection, set to it. */
  inLibrary: InLibrary;
  libraries: LibrariesService;
  libraryHealth: (role: MemberRole) => Promise<LibraryHealth>;
  auth: AuthOptions;
  library: LibraryApi;
  browse: BrowseApi;
  curation: CurationApi;
  organize: OrganizeApi;
  maintenance: MaintenanceApi;
  share: ShareDeps;
  members: MembersDeps;
  /** Uploading files and folders from the browser (ADR-0014, D14.4). */
  uploads: UploadDeps;
  /** Photo analysis (ADR-0015). */
  analysis: AnalysisApi;
  faces: FacesApi;
  /** Accepting and hiding analysis suggestions (ADR-0015, D15.3). */
  suggestions: SuggestionsApi;
  /** Phone backup (ADR-0011 D11.4, ADR-0012 D12.3); left out in tests that don't need it. */
  devices?: { devicePasswords: DevicePasswordService; dav: DavDeps };
  /** The photos folder's path on the host, for the Empty trash export (D4.6). */
  photosDirHost?: string;
  logger?: FastifyServerOptions['logger'];
  trustProxy?: FastifyServerOptions['trustProxy'];
}

const registered = new WeakMap<object, RouteOptions[]>();

/**
 * Every registered route and the access it ended up with (after defaults), for
 * test/route-roles.test.ts. HEAD routes mirror their GET and are left out.
 */
export function routeTable(app: FastifyInstance): { route: string; access: RouteAccess }[] {
  return (registered.get(app) ?? []).flatMap((r) =>
    (Array.isArray(r.method) ? r.method : [r.method])
      .filter((m) => m !== 'HEAD')
      .map((m) => ({
        route: `${m} ${r.url}`,
        access: (r.config?.access ?? 'account') as RouteAccess,
      })),
  );
}

/**
 * Every route lives under /api so a single reverse proxy (Caddy in compose, an Ingress in k8s)
 * can route by path without rewriting. Share pages (/s/...) are served by the web app.
 * Every route declares who may call it (src/auth/access.ts, src/auth/route-roles.ts).
 */
export async function buildApp(deps: AppDeps) {
  const app = Fastify({
    logger: deps.logger ?? false,
    trustProxy: deps.trustProxy ?? false,
  }).withTypeProvider<ZodTypeProvider>();
  const routes: RouteOptions[] = [];
  registered.set(app, routes);
  app.addHook('onRoute', (route) => void routes.push(route));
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
  await app.register(librariesRoutes, {
    prefix: '/api',
    libraries: deps.libraries,
    accounts: deps.auth.accounts,
  });
  await app.register(redeemRoutes, { prefix: '/api', ...deps.members });
  if (deps.devices) {
    await app.register(devicePasswordRoutes, {
      prefix: '/api',
      devicePasswords: deps.devices.devicePasswords,
      publicUrl: deps.members.publicUrl,
    });
    for (const m of DAV_METHODS) app.addHttpMethod(m, { hasBody: true });
    await app.register(davRoutes, deps.devices.dav);
  }

  // Everything about one library's contents (plan M1, src/routes/scoping.ts).
  await app.register(
    async (lib) => {
      lib.addHook('onRoute', (route) =>
        scopeToLibrary(route, {
          inLibrary: deps.inLibrary,
          libraries: deps.libraries,
          sessions: deps.auth.sessions,
        }),
      );
      await lib.register(libraryInfoRoutes, {
        libraries: deps.libraries,
        health: deps.libraryHealth,
      });
      await lib.register(libraryRoutes, { library: deps.library });
      await lib.register(uploadRoutes, { uploads: deps.uploads });
      await lib.register(analysisRoutes, { analysis: deps.analysis });
      await lib.register(faceRoutes, { faces: deps.faces });
      await lib.register(suggestionRoutes, { suggestions: deps.suggestions });
      await lib.register(browseRoutes, { browse: deps.browse, photosDirHost: deps.photosDirHost });
      await lib.register(mediaRoutes, { browse: deps.browse });
      await lib.register(editRoutes, { curation: deps.curation });
      await lib.register(albumRoutes, { organize: deps.organize });
      await lib.register(inviteRoutes, { share: deps.share });
      await lib.register(memberRoutes, deps.members);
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
