# syntax=docker/dockerfile:1.7
#
# One Dockerfile, two images:
#   --target api  -> API server; also runs the worker (dist/worker.js) and migrations (dist/migrate.js)
#   --target web  -> Next.js standalone server
# Debian (not Alpine) so libvips/libheif are available for HEIC thumbnails.

ARG NODE_VERSION=24
ARG PNPM_VERSION=12.28.0

FROM node:${NODE_VERSION}-trixie-slim AS base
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

FROM node:${NODE_VERSION}-trixie-slim AS api
# pg_dump/pg_restore for backups (ADR-0007, D7.1), from the PostgreSQL apt repository so the
# client is at least as new as the server (18).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
      https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
      # HEIC decoding for thumbnails (sharp's bundled libvips has no HEVC decoder) and perl for
      # ExifTool (EXIF extraction).
      libheif-examples libheif-plugin-libde265 perl \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
ARG APP_VERSION=dev
ENV NODE_ENV=production APP_VERSION=${APP_VERSION} \
    PHOTOS_SOURCE_DIR=/photos DATA_DIR=/data BACKUP_DIR=/backups PORT=3001
WORKDIR /app
COPY --from=api-build /out/package.json ./
COPY --from=api-build /out/node_modules ./node_modules
COPY --from=api-build /repo/apps/api/dist ./dist
COPY --from=api-build /repo/apps/api/drizzle ./drizzle
# /data is app-owned storage; /photos is where the originals are mounted read-only;
# /backups is where the worker writes database backups.
RUN mkdir -p /data /photos /backups && chown node:node /data /backups
USER node
EXPOSE 3001
CMD ["node", "--enable-source-maps", "dist/server.js"]

# --- web ---
FROM deps AS web-build
COPY . .
RUN pnpm --filter @photos/web build

FROM node:${NODE_VERSION}-trixie-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=web-build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=web-build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
