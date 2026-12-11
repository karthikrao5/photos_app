# Photos

A photo archive service for one household or many, self-hosted or run in the cloud. Originals are indexed in place and never modified. Curated metadata lives in PostgreSQL. Product decisions are in [`docs/adr/`](docs/adr/README.md).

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

Guides for a home server and a cloud server (managed Postgres, S3/R2/B2): [docs/operations/deployment.md](docs/operations/deployment.md). Every setting: [docs/operations/configuration.md](docs/operations/configuration.md).

```sh
cp .env.example .env     # set PHOTOS_DIR, the passwords, the S3_* keys and the OIDC_* sign-in settings
docker compose up -d --build
```

Open http://localhost:8080 and create an account (see [Sign-in](#sign-in) for the identity provider settings). Ask for a library, then approve it with `docker compose exec api node dist/cli.js libraries:approve <id>`: `actions` lists waiting requests. To index photos already on the server, attach a folder under the photos root to the library: `libraries:attach-folder <id> <folder>` (`/` for the whole root). After you sign in, the API docs are at http://localhost:8080/api/docs.

| Service   | Image         | Role                                                     |
| --------- | ------------- | -------------------------------------------------------- |
| `caddy`   | `caddy:2`     | Single entry point, optional automatic HTTPS             |
| `web`     | `photos-web`  | Next.js standalone server                                |
| `api`     | `photos-api`  | HTTP API (`node dist/server.js`)                         |
| `worker`  | `photos-api`  | Background jobs (`node dist/worker.js`)                  |
| `migrate` | `photos-api`  | One-shot schema migration; api and worker wait for it    |
| `db`      | `postgres:18` | Bundled database (profile `db`)                          |
| `storage` | `seaweedfs`   | Bundled S3-compatible object storage (profile `storage`) |

- **Object storage** (ADR-0014, D14.3) holds thumbnails and previews, database backups (in their own bucket), and uploaded originals unless they're kept in the originals folder (below). The app containers have read-only filesystems and an in-memory `/tmp`. By default it's the bundled SeaweedFS, in the `storagedata` volume: **uploaded originals may exist nowhere else, so keep that volume on reliable disks and back it up.** For another S3-compatible service (AWS S3, Cloudflare R2, Backblaze B2, …), remove `storage` from `COMPOSE_PROFILES` and set `S3_ENDPOINT` (empty for AWS), `S3_REGION`, `S3_BUCKET`, the keys and `S3_FORCE_PATH_STYLE`; `BACKUP_S3_*` default to the same service with bucket `photos-backups`, and can point at another one. The migrate step creates the buckets with versioning on (`storage:init`).
- **The originals folder** (ADR-0014) is `PHOTOS_DIR`, bind-mounted at `/photos`. Folders in it are indexed in place: each is attached to one library with `libraries:attach-folder`, and its admins scan it from Settings. With `ORIGINALS_STORE=folder`, uploads are kept there too, in `Uploads/<library id>/` at the paths they were uploaded with; mount it writable (`PHOTOS_MOUNT=rw`, writable by uid 1000). The app never changes, moves or deletes a file there: it only creates new uploads, never replaces one, and never indexes the uploads folder. Otherwise (`ORIGINALS_STORE=s3`, the default) uploads go to the main bucket and the folder stays read-only; point `PHOTOS_DIR` at an empty folder if you only upload. `cli status` warns if the mount's mode doesn't match, and the library shows a banner if its folder is unreachable. Files must be readable by uid 1000.
- **Uploads** (ADR-0012, ADR-0014) come from the browser (_Upload_ in the sidebar, for editors and admins: photos, or whole folders with their structure kept) or from phones over WebDAV. They're stored in the bucket or the originals folder (`ORIGINALS_STORE`), then processed into the Inbox, and show under _Uploads_ in Folders. A file already at its path is skipped, so choosing the same folder again continues an interrupted upload; a different file at a taken path is refused and listed, never replaced. Videos are kept and counted but not shown yet; other files are refused. Uploads that fail processing keep their original, show a banner, and can be retried in Settings. Storage use counts each uploaded original once per library, against the library's quota (`DEFAULT_LIBRARY_QUOTA`, `libraries:quota`); admins and editors see it in Settings, with a banner at 90%. Phone backup is described in [Phone backup](#phone-backup).
- **Scanning** (ADR-0002): admins start a scan from Settings → Photos folder (or the empty library's home page). Scans are resumable (pause, resume, survive restarts), skip unchanged files, and handle moves, edits, duplicates and missing files without losing curation. JPEG, HEIC and PNG are indexed; other files are counted and ignored. If the folder looks unmounted (empty or unreadable), the scan refuses to run instead of marking everything missing.
- **Browsing** (ADR-0005, D5.3): the home page is a timeline of the whole library by capture day, newest first, with undated photos last, a month/year scrubber, and a thumbnail size slider. The viewer steps with ← →, closes with Esc, shows info with `i`, swipes on phones, and loads the original only when asked. HEIC originals are shown as a converted JPEG.
- **Curation** (ADR-0003, D4.4): press `i` in the viewer for the detail panel. Title, caption, tags, people, favorite, reject, date (exact or approximate: day, month, season, year, decade), time zone and location are editable in place. Overridden values show what the file says and can be reverted. Every change is recorded; recent changes can be undone from the toast or the item's history. Settings → Library sets the default time zone and which hemisphere's seasons to use.
- **Inbox, triage, bulk edits, Trash** (ADR-0004): new photos land in the Inbox (count in the navigation) until curated or marked reviewed. _Start triage_ steps through them full screen: Space marks reviewed and moves on; F, X, T, P, C, U and `?` for the rest. Every grid supports selection (click the checkbox, Shift-click ranges, Ctrl/Cmd-click, Ctrl/Cmd-A, arrows) and a bulk action bar; large edits show progress while they run. All shortcuts: [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md). Rejected photos are hidden everywhere unless _Show rejected_ is on. _Empty trash_ downloads the list of files to delete from your drive (set `PHOTOS_DIR_HOST` if your host path differs); the app never deletes originals.
- **Albums and folders** (ADR-0005): albums are yours to make and order (select photos anywhere → _Add to album_; _Reorder_ to drag them; _Set as cover_). Adding, removing and moving photos can be undone. _Folders_ is read-only: _Uploads_ and the library's folder (as of its last scan) at the top, real folder names below; a photo stored in two places shows in both folders but once in the timeline.
- **Search** (ADR-0005, D5.4): one box in the top bar. Plain words match titles, captions, tags, people, albums and folders; filters like `tag:beach`, `album:"Japan 2024"`, `date:2024-06`, `fav`, `-person:Anna` become chips. Results are a normal grid for bulk edits, triage and albums. The full language is in [docs/search.md](docs/search.md).
- **Missing items and duplicates** (D2.4, D2.5, D7.3): _Missing_ (in the navigation when anything is missing) lists photos no longer found on the drive, with their curated data; they relink if the files come back. _Forget_ permanently deletes them and is the only way curated data is removed. _Duplicates_ (at `/l/<library>/duplicates`) lists content stored at several paths, with Copy paths and Download list; the app never deletes files.
- **Problems are flagged on every page:** a banner appears while the worker isn't running, the library's folder can't be read, uploads failed processing, or storage is nearly full. An empty library with a folder shows _Scan now_ on the home page.
- **Scale** (ADR-0001, D1.2): built and measured for 100,000 photos. Results and how to rerun them: [docs/operations/performance.md](docs/operations/performance.md).
- **Generated images** (thumbnails, previews) are under `derived/` in the main bucket, and can be deleted and rebuilt (ADR-0007, D7.2; Settings → Rebuild thumbnails).
- **Backups** (ADR-0012, D12.7): the worker streams a `pg_dump` into the backup bucket daily, and once right after a fresh install. It keeps 14 days, plus always the newest 3. After each one, **uploaded originals are protected** by `ORIGINALS_PROTECTION`: `versioning` (the default with uploads in the bucket: checks that versioning is on for the main bucket, and hourly too), `copy` (the default with uploads in the originals folder: copies new originals to the backup bucket, checked by SHA-256, never deleting anything there), or `external` (you replicate the bucket yourself, e.g. on R2, which has no versioning; the app can't verify it). A failed or overdue backup, a failed copy, or versioning switched off raises a server action (`actions`), resolved by the next success. Backups are server commands only: `backup:status` shows the history, `backup:list` the dumps in the bucket, `backup:verify` checks one, `backup:run` backs up now, and `status` reports failures. Restore steps: [docs/operations/restore.md](docs/operations/restore.md).
- **External Postgres:** remove `db` from `COMPOSE_PROFILES` and set `DATABASE_ADMIN_URL` (the table owner: migrations, server commands, backups) and `DATABASE_URL` (the app's own role, which row-level security applies to). The migrate step creates that role when `APP_DB_PASSWORD` is set; if you create it yourself, it must be `NOSUPERUSER NOBYPASSRLS`. Set `max_wal_size` to about 4 GB: bulk edits write a lot of WAL at once.
- **Deploying the backend separately:** the `photos-api` image needs `DATABASE_URL` and `DATABASE_ADMIN_URL` (the API itself only uses `DATABASE_URL`), the `S3_*` settings, and a `/photos` mount if any folder is indexed (read-only) or uploads are kept there (writable, `ORIGINALS_STORE=folder`, shared by every api and worker replica). It writes nothing to its filesystem: run it read-only, with an in-memory `/tmp` (512 MB). Run `dist/migrate.js` and `dist/cli.js storage:init` once per release (a k8s Job or init container), then any number of `api` and `worker` replicas. Route `/api/*` to the API (port 3001) and everything else to `web` (port 3000), with `API_INTERNAL_URL` pointing at the API.
- **Probes:** `GET /api/health` (liveness) and `GET /api/ready` (database reachable) are public. Every other route needs a signed-in account, and library routes a role in that library.

## Sign-in

Decisions are in [ADR-0010](docs/adr/0010-multi-user-service-and-library-tenancy.md), [ADR-0011](docs/adr/0011-sign-in-and-device-passwords.md) and [ADR-0013](docs/adr/0013-library-members-and-invites.md); roles are summed up in [docs/authentication-and-authorization.md](docs/authentication-and-authorization.md).

- **Identity provider:** people sign in and sign up through an OpenID Connect provider (Auth0, or any other such as Authentik or Keycloak). The app never handles passwords. Setting up Auth0, including sign-up, email verification and a second factor: [docs/operations/deployment.md#auth0](docs/operations/deployment.md#auth0).
- **Verified emails only:** an account is created on the first sign-in with a verified email. It's tied to the provider's identity, not the email, so changing your email keeps your account.
- **Libraries:** a new account asks for a library, which waits for approval by a server command. Whoever asked becomes its admin. Each library gets `DEFAULT_LIBRARY_QUOTA` (empty: unlimited).
- **Members** (ADR-0013): admins invite people from Settings → Members with a code or a `/join/<code>` link, choosing the role (viewer, editor or admin), how long it lasts (7 days by default) and how many times it can be used (once by default). Opening the link signs the person up or in and joins them. Admins change roles and remove members; a library always keeps at least one admin. Anyone can leave a library from their account page.
- **Server commands** (`docker compose exec api node dist/cli.js <command>`) are for whoever runs the server: approving libraries, quotas, accounts, backups and restore. None of them shows a library's contents. All of them, and the server actions they resolve: [docs/operations/server-commands.md](docs/operations/server-commands.md).
- **Sessions** are stored in Postgres. A device stays signed in until it signs out, or after 30 days without use. The account menu has "Sign out all devices".
- **Behind a proxy:** `TRUST_PROXY` (default: private networks) decides whose `X-Forwarded-*` headers are trusted. Those headers supply the client IP for rate limits and HTTPS detection for `Secure` cookies.

## Phone backup

Phones back up over WebDAV (ADR-0012, D12.3) with a backup app, signing in with a **device password** (ADR-0011, D11.4). A device password can only add photos to one library: it can't browse, download, change or delete anything, and it can't sign in to the web app.

1. **Create a device password:** Account → Phone backup. Give it the device's name and pick the library (one where you're an editor or admin). The server address, username and password are shown **once**; if you lose the password, revoke it and create another.
2. **Set up the app.** With [PhotoSync](https://www.photosync-app.com/) on iOS or Android:
   - Settings → Configure → **WebDAV** → add a server: the host from the server address (with HTTPS on if your address starts with `https`), path `/dav/`, and the username and password.
   - Under the transfer settings, send **originals** (not "most compatible" JPEG conversions), keep the directory structure as you like, and choose what to do with videos.
   - Turn on **Autotransfer** with the triggers you want (when the app opens, at a location, when charging, or in the background on iOS's schedule).
3. **Photos arrive in the Inbox.** Each device uploads into its own folder (Folders → Uploads → the device's name). Re-sent files are accepted without change, and a file whose content the library already has adds no new photo (D12.3).

**What to expect**

- **Deleting photos on the phone never deletes them here.** Deletes, overwrites, moves and renames are refused, so a backup app set to mirror or sync can't remove anything. Reading files back is refused too (upload only).
- **iOS limits background work**: backups run when iOS lets the app run. Opening the app, or a charging trigger, catches up.
- **Videos** and the video half of Live Photos are stored and count against the library's storage, but aren't shown yet (D12.6). HEIC photos are kept as they are.
- **Storage:** when a library is full, uploads get `507 Insufficient Storage`; the app retries later.
- **Uploads are streamed** to object storage, so file size is limited only by storage (up to 50 GB a file). A dropped connection restarts that file.
- **Other apps** that upload over WebDAV work too: PhotoSync, Documents by Readdle, FolderSync and Autosync on Android, and `rclone` (`type = webdav`, `vendor = other`). Apps must be able to upload without reading files back.
- **Revoking** a device password (Account → Phone backup) stops it at once. It also stops working when the account is disabled or is no longer an editor or admin of the library.

## Image similarity

The worker computes what every photo looks like with CLIP ViT-B/32 (MIT), on the CPU, from its preview: nothing leaves the server, and it runs whether or not photo analysis is on (ADR-0016, D16.4). `shows:"dog on a beach"` in search puts the best matches first; **More like this** in the viewer finds similar-looking photos (D16.5). The model files (about 150 MB, pinned by checksum) are in the API image; for development, `pnpm --filter @photos/api models:fetch`. Postgres needs the [pgvector](https://github.com/pgvector/pgvector) extension: the bundled database has it.

## Face recognition

Off for a new library. An admin switches it on in Settings → Faces: the worker then finds faces in every photo with YuNet and SFace (OpenCV model zoo, MIT and Apache 2.0, bundled in the image, run on the CPU) and groups faces that look alike. Editors name each group once in the People view, merge "Same person?" groups and take wrong faces out; `person:` and plain-word searches then find the person's photos. Faces never leave the server, whatever model service photo analysis uses, and switching it off deletes all face data. `FACE_CONCURRENCY` sets how many photos each worker checks at once.

## Place names

Photos with a location are named offline from [GeoNames](https://www.geonames.org) data (cities with 1,000+ people, their regions and countries; CC BY 4.0), baked into the API image and loaded by the migrate step: no coordinates leave the server (ADR-0016, D16.3). A city within 50 km names the photo; up to 200 km, only its region and country. `place:` searches them, ignoring accents. For development, `pnpm --filter @photos/api places:fetch` downloads the files, and `pnpm db:migrate` loads them.

## Photo analysis

With a vision model configured, every photo is described in the background: suggested tags, categories, a short description and text found in the photo (ADR-0015). Point `ANALYSIS_BASE_URL` and `ANALYSIS_MODEL` at any OpenAI-compatible service, such as a self-hosted vLLM or Ollama, or a hosted API; set `ANALYSIS_HOSTING=hosted` if photos leave your infrastructure. Each library's admin can switch analysis off in Settings, and `DEFAULT_ANALYSIS_ALLOWANCE` limits analyses per library per month. Without a model service, everything else works as usual. Settings are in [configuration.md](docs/operations/configuration.md#photo-analysis-adr-0015).

## Sharing

Decisions are in [ADR-0009](docs/adr/0009-owner-sign-in-and-share-invites.md) (D9.3–D9.5, still Proposed) and [ADR-0006](docs/adr/0006-access-and-sharing.md).

- **Off by default.** Set `SHARING_ENABLED=true` in `.env`. While it's off, `/s` pages and every `/api/public` route return 404, and Settings → Sharing says so.
- **Invites:** editors and admins use Settings → Sharing, which creates one invite per person, with a label, the albums it opens and an optional expiry. The code (`XXXX-XXXX-XXXX`) and link (`/s/i/<code>`) are shown once; only a hash is stored. Deleting an invite, or its expiry passing, ends that person's access on their next request.
- **Viewers** open the link, or type the code at `/s` (case and dashes don't matter; 10 tries a minute per IP). They see the invite's albums: previews, titles, captions, dates and people's names. Never tags, locations, file names, camera details, originals, or rejected or trashed photos. Previews are generated images with metadata stripped.
- **Separate from accounts:** viewers get their own `photos_viewer` cookie. Account routes never accept it, and the share pages never use an account's session.
- **Exposing it** (still an open question, D6.5). Either:
  1. **Keep everything private** (LAN/VPN), and give viewers VPN access. Nothing changes in the proxy.
  2. **Expose only the share pages:** add an internet-facing site that routes just `/s/*`, `/api/public/*` and the web app's `/_next/*` bundles, and 404s everything else. See [docker/Caddyfile.public-share.example](docker/Caddyfile.public-share.example). The owner interface stays on the private site.

## Third-party data and models

Bundled in the API image, each pinned by SHA-256:

- [GeoNames](https://www.geonames.org) cities1000, admin1 codes and country info: CC BY 4.0 (attribution in Settings).
- CLIP ViT-B/32 (OpenAI; ONNX export by Xenova): MIT.
- YuNet face detection (Shiqi Yu, OpenCV model zoo): MIT.
- SFace face recognition (OpenCV model zoo): Apache 2.0.

The face test portraits fetched by `models:fetch` are US government works in the public domain, from Wikimedia Commons; they're for tests only and not in the image.

## Development

Requires Node 24 and pnpm (`corepack enable pnpm`), plus Docker for Postgres and object storage.

```sh
pnpm install
pnpm db:up          # Postgres on localhost:5432, SeaweedFS on :8333 (compose project "photos-dev")
pnpm db:migrate
pnpm dev            # api :3001, worker, web :3000 (web proxies /api to the api)
```

Dev settings live in `apps/api/.env.development`. Override them in `apps/api/.env.local`. Sign-in uses a real Auth0 tenant, in development and in tests (plan M3): put its settings in `.env.auth0` at the repo root (never committed; see "Before the run" in [docs/plan/multi-user-plan.md](docs/plan/multi-user-plan.md)). Use a development tenant: tests create and delete users named `photos-test+…@example.com`, and `pnpm auth0:cleanup` deletes any a crashed run left behind. The host doesn't need the Postgres client tools: in dev and in `pnpm test:db`, `pg_dump` and `pg_restore` run inside the dev database container (`apps/api/test/db/pg-bin/`).

| Command                                    | What it does                                                       |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `pnpm typecheck` / `pnpm test`             | Typecheck all packages / run tests                                 |
| `pnpm build`                               | Production builds                                                  |
| `pnpm db:generate`                         | Generate a SQL migration from `apps/api/src/db/schema.ts`          |
| `pnpm gen:api`                             | Re-export the OpenAPI spec and regenerate `@photos/api-client`     |
| `pnpm db:down`                             | Stop and remove the dev containers (data volumes are kept)         |
| `pnpm dev:upload [--library <id>] <file>…` | Feed files to the upload pipeline, as an upload would              |
| `scripts/check.sh [--smoke]`               | Everything a chunk must pass; `--smoke` adds the Docker smoke test |
| `SMOKE_PERF=1 scripts/smoke.sh`            | Smoke test plus the 100k seed, benchmarks and browser checks       |
| `scripts/restore-drill.sh`                 | Back up, destroy the stack, restore on a fresh one, compare        |
| `pnpm auth0:cleanup`                       | Delete Auth0 test users left by crashed test runs                  |
| `pnpm seed:perf [--reset]`                 | Add (or remove) 100,000 seeded items in the dev database           |
| `pnpm bench`                               | Server benchmarks against the dev database (after `seed:perf`)     |
| `pnpm --filter @photos/web docs:shortcuts` | Regenerate `docs/keyboard-shortcuts.md` from the registry          |

After changing an API route or schema, run `pnpm gen:api` and commit the regenerated client.
