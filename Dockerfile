# syntax=docker/dockerfile:1.7
#
# One Dockerfile, two images:
#   --target api  -> API server; also runs the worker (dist/worker.js) and migrations (dist/migrate.js)
#   --target web  -> Next.js standalone server
# Debian (not Alpine) so libvips/libheif are available for HEIC thumbnails later.

ARG NODE_VERSION=24
ARG PNPM_VERSION=12.28.0

FROM node:${NODE_VERSION}-bookworm-slim AS base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN npm install -g --allow-scripts=pnpm pnpm@${PNPM_VERSION} && npm cache clean --force
WORKDIR /repo

# --- dependencies (cached until a manifest or the lockfile changes) ---
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/api-client/package.json packages/api-client/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

# --- api ---
FROM deps AS api-build
COPY . .
RUN pnpm --filter @photos/api build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @photos/api deploy --prod --legacy --store-dir /pnpm/store /out

FROM node:${NODE_VERSION}-bookworm-slim AS api
ARG APP_VERSION=dev
ENV NODE_ENV=production APP_VERSION=${APP_VERSION} \
    PHOTOS_SOURCE_DIR=/photos DATA_DIR=/data PORT=3001
WORKDIR /app
COPY --from=api-build /out/package.json ./
COPY --from=api-build /out/node_modules ./node_modules
COPY --from=api-build /repo/apps/api/dist ./dist
COPY --from=api-build /repo/apps/api/drizzle ./drizzle
# /data is app-owned storage; /photos is where the originals are mounted read-only.
RUN mkdir -p /data /photos && chown node:node /data
USER node
EXPOSE 3001
CMD ["node", "--enable-source-maps", "dist/server.js"]

# --- web ---
FROM deps AS web-build
COPY . .
RUN pnpm --filter @photos/web build

FROM node:${NODE_VERSION}-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=web-build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=web-build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
