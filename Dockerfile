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

# Place names (ADR-0016, D16.3): GeoNames cities with 1,000+ people, their regions and
# countries (CC BY 4.0, https://www.geonames.org). GeoNames regenerates these files daily, so
# they're checked for shape here and fingerprinted when loaded (places:load), not pinned.
FROM base AS geonames
ARG GEONAMES_URL=https://download.geonames.org/export/dump
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /geonames
RUN curl -fsSLO ${GEONAMES_URL}/cities1000.zip \
 && curl -fsSLO ${GEONAMES_URL}/admin1CodesASCII.txt \
 && curl -fsSLO ${GEONAMES_URL}/countryInfo.txt \
 && unzip -q cities1000.zip && rm cities1000.zip \
 && test "$(wc -l < cities1000.txt)" -gt 100000 \
 && test "$(wc -l < admin1CodesASCII.txt)" -gt 3000 \
 && test "$(grep -vc '^#' countryInfo.txt)" -gt 200 \
 && sha256sum *.txt

# CLIP (MIT) for image similarity (ADR-0016, D16.4; plan A3): pinned revision and checksums.
FROM base AS models
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
COPY apps/api/scripts/fetch-models.sh apps/api/scripts/clip-models.sha256 apps/api/scripts/face-models.sha256 /scripts/
RUN bash /scripts/fetch-models.sh /models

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
    PHOTOS_SOURCE_DIR=/photos PORT=3001
WORKDIR /app
COPY --from=api-build /out/package.json ./
COPY --from=api-build /out/node_modules ./node_modules
COPY --from=api-build /repo/apps/api/dist ./dist
COPY --from=api-build /repo/apps/api/drizzle ./drizzle
COPY --from=geonames /geonames ./geonames
COPY --from=models /models ./models
# /photos is where the photos root is mounted read-only. Everything the app keeps is in the
# database or object storage (ADR-0012, D12.5): the container runs with a read-only filesystem.
RUN mkdir -p /photos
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
