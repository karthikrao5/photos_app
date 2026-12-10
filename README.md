# Photos

A self-hosted app for curating a personal photo archive. Originals are indexed in place and never modified. Curated metadata lives in PostgreSQL. Product decisions are in [`docs/adr/`](docs/adr/README.md).

## Layout

```
apps/api              Fastify API, the pg-boss worker and the migration runner (one image, three commands)
apps/web              Next.js app: owner UI, and the share pages under /s/
packages/shared       Zod schemas shared by the API and the OpenAPI spec
packages/api-client   Typed fetch client generated from the API's OpenAPI spec
docker/Caddyfile      Reverse proxy: /api/* -> api, everything else -> web
docs/                 ADRs, operations (restore, performance), search language, keyboard shortcuts
```

## Run with Docker Compose

```sh
cp .env.example .env     # set PHOTOS_DIR, BACKUPS_DIR, POSTGRES_PASSWORD and APP_DB_PASSWORD
docker compose up -d --build
```

Open http://localhost:8080. On first run it asks you to create the owner password. After you sign in, the API docs are at http://localhost:8080/api/docs.

| Service   | Image         | Role                                                  |
| --------- | ------------- | ----------------------------------------------------- |
| `caddy`   | `caddy:2`     | Single entry point, optional automatic HTTPS          |
| `web`     | `photos-web`  | Next.js standalone server                             |
| `api`     | `photos-api`  | HTTP API (`node dist/server.js`)                      |
| `worker`  | `photos-api`  | Background jobs (`node dist/worker.js`)               |
| `migrate` | `photos-api`  | One-shot schema migration; api and worker wait for it |
| `db`      | `postgres:18` | Bundled database (profile `db`)                       |

- **Originals** are bind-mounted read-only at `/photos` (ADR-0002, D2.1). The status page warns if the mount is writable or unreachable. Files must be readable by uid 1000.
- **Scanning** (ADR-0002): "Scan now" on the Status page indexes the photos folder. Scans are resumable (pause, resume, survive restarts), skip unchanged files, and handle moves, edits, duplicates and missing files without losing curation. JPEG, HEIC and PNG are indexed; other files are counted and ignored. If the folder looks unmounted (empty or unreadable), the scan refuses to run instead of marking everything missing.
- **Browsing** (ADR-0005, D5.3): the home page is a timeline of the whole library by capture day, newest first, with undated photos last, a month/year scrubber, and a thumbnail size slider. The viewer steps with ← →, closes with Esc, shows info with `i`, swipes on phones, and loads the original only when asked. HEIC originals are shown as a converted JPEG.
- **Curation** (ADR-0003, D4.4): press `i` in the viewer for the detail panel. Title, caption, tags, people, favorite, reject, date (exact or approximate: day, month, season, year, decade), time zone and location are editable in place. Overridden values show what the file says and can be reverted. Every change is recorded; recent changes can be undone from the toast or the item's history. Settings → Library sets the default time zone and which hemisphere's seasons to use.
- **Inbox, triage, bulk edits, Trash** (ADR-0004): new photos land in the Inbox (count in the navigation) until curated or marked reviewed. _Start triage_ steps through them full screen: Space marks reviewed and moves on; F, X, T, P, C, U and `?` for the rest. Every grid supports selection (click the checkbox, Shift-click ranges, Ctrl/Cmd-click, Ctrl/Cmd-A, arrows) and a bulk action bar; large edits show progress while they run. All shortcuts: [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md). Rejected photos are hidden everywhere unless _Show rejected_ is on. _Empty trash_ downloads the list of files to delete from your drive (set `PHOTOS_DIR_HOST` if your host path differs); the app never deletes originals.
- **Albums and folders** (ADR-0005): albums are yours to make and order (select photos anywhere → _Add to album_; _Reorder_ to drag them; _Set as cover_). Adding, removing and moving photos can be undone. _Folders_ is a read-only mirror of your photos folder as of the last scan; a photo stored in two places shows in both folders but once in the timeline.
- **Search** (ADR-0005, D5.4): one box in the top bar. Plain words match titles, captions, tags, people, albums and folders; filters like `tag:beach`, `album:"Japan 2024"`, `date:2024-06`, `fav`, `-person:Anna` become chips. Results are a normal grid for bulk edits, triage and albums. The full language is in [docs/search.md](docs/search.md).
- **Missing items and duplicates** (D2.4, D2.5, D7.3): _Missing_ (in the navigation when anything is missing) lists photos no longer found on the drive, with their curated data; they relink if the files come back. _Forget_ permanently deletes them and is the only way curated data is removed. _Duplicates_ (linked from Status) lists content stored at several paths, with Copy paths and Download list; the app never deletes files.
- **Problems are flagged on every page:** a banner appears while backups are failing or overdue, the worker isn't running, or the photos folder can't be read. An empty library shows _Scan now_ on the home page.
- **Scale** (ADR-0001, D1.2): built and measured for 100,000 photos. Results and how to rerun them: [docs/operations/performance.md](docs/operations/performance.md).
- **Generated data** (thumbnails, previews) goes in the `appdata` volume at `/data`, which is safe to delete (ADR-0007, D7.2).
- **Backups** (ADR-0007): the worker writes a `pg_dump` to `BACKUPS_DIR` daily, and once right after a fresh install. It keeps 14 days, plus always the newest 3. Settings → Backups shows the history and has "Back up now", and every page shows a banner if backups are failing or overdue. Restore steps: [docs/operations/restore.md](docs/operations/restore.md).
- **External Postgres:** remove `db` from `COMPOSE_PROFILES` and set `DATABASE_ADMIN_URL` (the table owner: migrations, server commands, backups) and `DATABASE_URL` (the app's own role, which row-level security applies to). The migrate step creates that role when `APP_DB_PASSWORD` is set; if you create it yourself, it must be `NOSUPERUSER NOBYPASSRLS`. Set `max_wal_size` to about 4 GB: bulk edits write a lot of WAL at once.
- **Deploying the backend separately:** the `photos-api` image needs `DATABASE_URL` and `DATABASE_ADMIN_URL` (the API itself only uses `DATABASE_URL`), a read-only `/photos` mount and a writable `/data`. The worker also needs a writable `/backups`. Run `dist/migrate.js` once per release (a k8s Job or init container), then any number of `api` and `worker` replicas. Route `/api/*` to the API (port 3001) and everything else to `web` (port 3000), with `API_INTERNAL_URL` pointing at the API.
- **Probes:** `GET /api/health` (liveness) and `GET /api/ready` (database reachable) are public. `GET /api/status` and every other route require the owner's session.

## Owner sign-in

Decisions are in [ADR-0009](docs/adr/0009-owner-sign-in-and-share-invites.md).

- **First run:** the first visit shows a setup screen for creating the owner password. Run first-time setup on a trusted network before exposing the app.
- **Forgotten password:** run `docker compose exec api node dist/cli.js reset-owner-password`. It clears the password and signs out every device, and the next visit shows setup again.
- **Sessions** are stored in Postgres. A device stays signed in until it signs out, or after 30 days without use. Settings has "Change password" (signs out other devices) and "Sign out all devices".
- **Behind a proxy:** `TRUST_PROXY` (default: private networks) decides whose `X-Forwarded-*` headers are trusted. Those headers supply the client IP for login rate limits and HTTPS detection for `Secure` cookies.
- **External identity provider:** sign-in goes through a swappable login method (`apps/api/src/auth/methods/`), chosen by `AUTH_METHOD`. Only `password` exists today. An OIDC method plugs into the same interface without route changes.

## Sharing

Decisions are in [ADR-0009](docs/adr/0009-owner-sign-in-and-share-invites.md) (D9.3–D9.5, still Proposed) and [ADR-0006](docs/adr/0006-access-and-sharing.md).

- **Off by default.** Set `SHARING_ENABLED=true` in `.env`. While it's off, `/s` pages and every `/api/public` route return 404, and Settings → Sharing says so.
- **Invites:** Settings → Sharing creates one invite per person, with a label, the albums it opens and an optional expiry. The code (`XXXX-XXXX-XXXX`) and link (`/s/i/<code>`) are shown once; only a hash is stored. Deleting an invite, or its expiry passing, ends that person's access on their next request.
- **Viewers** open the link, or type the code at `/s` (case and dashes don't matter; 10 tries a minute per IP). They see the invite's albums: previews, titles, captions, dates and people's names. Never tags, locations, file names, camera details, originals, or rejected or trashed photos. Previews are generated images with metadata stripped.
- **Separate from the owner:** viewers get their own `photos_viewer` cookie. Owner routes never accept it, and the share pages never use the owner's session.
- **Exposing it** (still an open question, D6.5). Either:
  1. **Keep everything private** (LAN/VPN), and give viewers VPN access. Nothing changes in the proxy.
  2. **Expose only the share pages:** add an internet-facing site that routes just `/s/*`, `/api/public/*` and the web app's `/_next/*` bundles, and 404s everything else. See [docker/Caddyfile.public-share.example](docker/Caddyfile.public-share.example). The owner interface stays on the private site.

## Development

Requires Node 24 and pnpm (`corepack enable pnpm`), plus Docker for Postgres.

```sh
pnpm install
pnpm db:up          # Postgres on localhost:5432 (compose project "photos-dev")
pnpm db:migrate
pnpm dev            # api :3001, worker, web :3000 (web proxies /api to the api)
```

Dev settings live in `apps/api/.env.development`. Override them in `apps/api/.env.local`. The host doesn't need the Postgres client tools: in dev and in `pnpm test:db`, `pg_dump` and `pg_restore` run inside the dev database container (`apps/api/test/db/pg-bin/`).

| Command                                    | What it does                                                       |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `pnpm typecheck` / `pnpm test`             | Typecheck all packages / run tests                                 |
| `pnpm build`                               | Production builds                                                  |
| `pnpm db:generate`                         | Generate a SQL migration from `apps/api/src/db/schema.ts`          |
| `pnpm gen:api`                             | Re-export the OpenAPI spec and regenerate `@photos/api-client`     |
| `pnpm db:down`                             | Stop and remove the dev database container (data volume is kept)   |
| `scripts/check.sh [--smoke]`               | Everything a chunk must pass; `--smoke` adds the Docker smoke test |
| `SMOKE_PERF=1 scripts/smoke.sh`            | Smoke test plus the 100k seed, benchmarks and browser checks       |
| `scripts/restore-drill.sh`                 | Back up, destroy the stack, restore on a fresh one, compare        |
| `pnpm seed:perf [--reset]`                 | Add (or remove) 100,000 seeded items in the dev database           |
| `pnpm bench`                               | Server benchmarks against the dev database (after `seed:perf`)     |
| `pnpm --filter @photos/web docs:shortcuts` | Regenerate `docs/keyboard-shortcuts.md` from the registry          |

After changing an API route or schema, run `pnpm gen:api` and commit the regenerated client.
