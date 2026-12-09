import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { systemRoutes, type SystemRoutesOptions } from './routes/system.ts';

export interface AppDeps extends SystemRoutesOptions {
  logger?: FastifyServerOptions['logger'];
}

/**
 * Every route lives under /api so a single reverse proxy (Caddy in compose, an Ingress in k8s)
 * can route by path without rewriting. Share pages (/s/...) are served by the web app.
 */
export async function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.logger ?? false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(swagger, {
    openapi: {
      info: { title: 'Photos API', version: deps.config.APP_VERSION },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/api/docs' });

  await app.register(systemRoutes, { prefix: '/api', ...deps });

  return app;
}
