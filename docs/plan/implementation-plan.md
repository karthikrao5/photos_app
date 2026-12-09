# Implementation plan: remaining chunks

This plan takes the app from where it is now (foundation and owner sign-in) to every **Accepted** capability in the ADRs, plus the share invite codes the owner asked to build alongside albums. It is written so that one agent run can work through it top to bottom without stopping to ask.

The ADRs are the source of truth for behavior. This plan decides *how* and *in what order*. If the two ever conflict, the ADR wins: log the conflict (see [Run rules](#run-rules)) and follow the ADR.

## Contents

- [Starting state](#starting-state)
- [Decisions made for this run](#decisions-made-for-this-run)
- [Run rules](#run-rules)
- [Cross-cutting architecture](#cross-cutting-architecture)
- Chunks
  - [3. Backups and restore](#chunk-3-backups-and-restore)
  - [4. Library model, scanner, extraction and thumbnails](#chunk-4-library-model-scanner-extraction-and-thumbnails)
  - [5. Media serving, timeline, grid and viewer](#chunk-5-media-serving-timeline-grid-and-viewer)
  - [6. Curated metadata, effective values, history and undo](#chunk-6-curated-metadata-effective-values-history-and-undo)
  - [7. Selection, bulk edit, Inbox, triage, reject and Trash](#chunk-7-selection-bulk-edit-inbox-triage-reject-and-trash)
  - [8. Albums and the Folders view](#chunk-8-albums-and-the-folders-view)
  - [9. Search](#chunk-9-search)
  - [10. Missing items, forgetting and the duplicates report](#chunk-10-missing-items-forgetting-and-the-duplicates-report)
  - [11. Share invite codes and viewer pages](#chunk-11-share-invite-codes-and-viewer-pages)
  - [12. Scale verification and finishing](#chunk-12-scale-verification-and-finishing)
- [Not in this plan](#not-in-this-plan)

## Starting state

| Chunk | Status |
|---|---|
| 1. Foundation (monorepo, API, worker, web, Compose, Caddy) | Committed (`62db559`) |
| 2. Owner sign-in (ADR-0009 D9.1–D9.2) | Built and verified. **Commit it before starting chunk 3.** |

What exists, and what the remaining chunks build on:

- `apps/api`: Fastify with Zod schemas → OpenAPI. Every route requires the owner unless it sets `config: { access: 'public' }` (`src/auth/plugin.ts`). Drizzle schema lives in `src/db/schema.ts`, migrations in `drizzle/`. pg-boss worker (`src/worker.ts`), migration runner, and admin CLI (`src/cli.ts`).
- `apps/web`: Next.js 16 App Router. Owner pages live under `app/(owner)/`, guarded by `requireOwner()`. `proxy.ts` sends visitors with no session cookie to `/login`. `serverApi()` forwards cookies; client code uses `createApiClient('')`.
- `packages/shared` (Zod schemas), `packages/api-client` (generated, run `pnpm gen:api`).
- Tests: `pnpm test` (unit, in-memory fakes in `apps/api/test/helpers.ts`) and `pnpm test:db` (real Postgres, `test/db/`).

## Decisions made for this run

These questions came up while planning. Each has a default so the run doesn't stop. The owner can change any of them before the run starts, by editing this section.

| # | Question | Default for this run |
|---|---|---|
| R1 | ADR-0009 D9.3–D9.5 (invite codes) are Proposed, and D6.5 (internet exposure) is open. Build invite codes anyway? | **Build them (chunk 11), off by default** behind `SHARING_ENABLED=false`. Leave the ADR statuses alone; accepting them is the owner's call. |
| R2 | Location "set by place" (D3.2) needs a geocoder, which means an outside service. | **No geocoder by default.** Location is coordinates plus a free-text place name. An optional `GEOCODER_URL` (Nominatim-compatible) enables place search and reverse geocoding. |
| R3 | Timezone for photos whose EXIF has no offset | Library setting `defaultTimeZone`, first set from the `TZ` environment variable, falling back to `UTC`. Editable in Settings. |
| R4 | Season ranges for approximate dates ("Summer 1985") | Northern-hemisphere meteorological seasons by default; a library setting can switch to Southern. Winter *Y* = Dec *Y* to end of Feb *Y+1*. |
| R5 | Until a password exists, anyone who reaches first-run setup can set it | Add an optional `SETUP_TOKEN` (chunk 3). When it's set, setup requires it. |
| R6 | Commit policy | Commit each chunk to `main` after its checks pass, with one commit per chunk. Don't push. |
| R7 | Grid layout | Uniform square thumbnails (cover crop), with an adjustable size. A justified layout isn't required by any ADR. |

## Run rules

1. **Before each chunk:** read the ADRs it cites, in full.
2. **Definition of done for every chunk.** Run, in this order:
   ```sh
   pnpm format && pnpm typecheck && pnpm test && pnpm test:db && pnpm build
   scripts/smoke.sh        # created in chunk 3; Docker stack end to end
   ```
   Everything must pass. Then commit (R6) with a message that names the chunk and the ADR decisions it implements.
3. **Ambiguity:** pick the option most consistent with the ADRs, record it in `docs/plan/decisions-log.md` (date, chunk, question, choice, why), and keep going. Never edit an accepted ADR. If something truly is a *product* decision the ADRs don't cover, write it as a **Proposed** ADR from `docs/adr/template.md`, add it to the index, and build the conservative option.
4. **ADR rules still apply:** max 1000 words per ADR (`wc -w docs/adr/*.md`), no mention of versions or releases.
5. **API changes:** after changing any route or schema, run `pnpm gen:api` and commit the regenerated client. New routes require the owner by default. Mark routes public only on purpose, and add a test for each one that does.
6. **Schema changes:** edit `apps/api/src/db/schema.ts`, then run `pnpm db:generate --name <chunk-topic>`. Never edit a migration that's already committed.
7. **Originals are read-only (D2.1).** No code path may open a file under the photos folder for writing. Chunk 4 adds a test that scans the source code for writes to that path.
8. **Environment notes for this machine:**
   - Node comes from nvm: start shell commands with `source ~/.nvm/nvm.sh`.
   - Docker needs `sg docker -c "..."` until the user logs in again.
   - Run dev servers as `setsid pnpm dev &` and stop them with `kill -- -<pgid>`. `timeout` leaves child processes running.
   - The dev database: `pnpm db:up` / `pnpm db:down` (compose project `photos-dev`). The smoke stack uses project `photos-test` on port 18080.

## Cross-cutting architecture

Every chunk builds on these. Later chunks add to them; they don't redesign them.

### Data model

All IDs are `uuid` (`gen_random_uuid()`), and every timestamp is `timestamptz`. The table shows which chunk adds what.

| Table | Chunk | Purpose |
|---|---|---|
| `backup_runs` | 3 | One row per backup attempt: status, file, size, checksum, error |
| `settings` | 3 | Key/value library settings (`defaultTimeZone`, `hemisphere`, backup schedule overrides) |
| `items` | 4 | The unit of curation (D8.1). Holds state plus denormalized effective values (see below) |
| `files` | 4 | One row per path: `item_id`, `role` (`primary` \| `duplicate`; later `live_video`), `path` (unique, relative to the photos folder), `folder_id`, `size`, `mtime`, `content_hash`, `format`, `missing_since`, `last_seen_scan_id` |
| `extracted_metadata` | 4 | Per file, read from EXIF: local capture time, offset, GPS, camera make/model, lens, width, height, orientation, raw JSON |
| `folders` | 4 | Mirror of the directory tree as of the last scan: `path` (unique), `parent_id`, `name`, `depth` |
| `scan_runs`, `scan_entries` | 4 | Resumable scan state (see chunk 4) |
| `file_events` | 4 | Per-file change log: added, changed, moved, missing, reappeared |
| `derivatives` | 4 | Which thumbnails and previews exist for each content hash (`content_hash`, `kind`, `status`, `error`) |
| `curated` columns on `items` | 6 | `title`, `caption`, `favorite`, `rejected`, date override, timezone override, location override |
| `tags`, `item_tags`, `people`, `item_people` | 6 | Flat tags and people. Names are unique ignoring case (`name_key = lower(name)`) |
| `edit_operations`, `edit_changes` | 6 | Edit history (D3.4) |
| `albums`, `album_items` | 8 | Albums with a custom order |
| `invites`, `invite_albums` | 11 | Share invite codes. Viewer sessions point to an invite |

**Item state columns** (chunk 4, extended later): `inbox` (bool), `reviewed_at`, `trashed_at`, `trash_emptied_at`, `missing` (true when every file is missing), `primary_file_id`, `created_at`.

**Effective values are stored on `items`, not computed when queried.** This is what keeps browsing fast at 100k items (D1.2). The edit service (chunk 6) and the scanner (chunk 4) recompute them in the same transaction as any change. The columns:

- `eff_sort_at` (`timestamptz`, nullable): the moment used for sorting. Approximate dates use the start of their range (D3.3). Null means undated.
- `eff_local_date` (`date`): the day the photo belongs to in the timeline, from local capture time, not UTC.
- `eff_date_precision`: `exact` \| `day` \| `month` \| `season` \| `year` \| `decade` \| null.
- `eff_date_label` (text): approximate dates displayed exactly as entered, e.g. "Summer 1985" or "1990s".
- `eff_range_start` and `eff_range_end` (`timestamptz`): used so date searches include approximate dates whose range overlaps the search range.
- `eff_lat`, `eff_lon`, `eff_place` (text).
- `search_text` (text) and `search_tsv` (`tsvector`): chunk 9.

### Dates and timezones (D3.1, D3.3)

- **Extraction** keeps EXIF `DateTimeOriginal` as a *local* time with no timezone. It also keeps `OffsetTimeOriginal`, if present.
- **The moment a photo was taken** is its local time combined with an offset. The offset is, in order: the curated timezone, then the extracted offset, then the library's `defaultTimeZone` (R3).
- **Batch time shift** moves the local time and keeps the offset. **Timezone correction** changes the zone and keeps the local time.
- **Sorting** uses the moment, so trip photos land in the right order. **Grouping by day** uses the local date (what the photo's own clock said).
- **Approximate dates:** the owner enters a year, a season (R4), a month, or a decade. These are stored as precision + label + range, and they sort at the start of the range.

### The edit service: the only way curated data is written

From chunk 6 on, every change to curated data goes through `applyEdit()` (`apps/api/src/library/edits.ts`). Curated data means metadata fields, tags, people, album membership, favorite, reject, reviewed and trash. In a single transaction, `applyEdit()`:

1. Reads the current values for the affected items and fields.
2. Writes the new values.
3. Writes one `edit_operations` row (kind, summary, `item_count`, `created_at`, `undo_of`) and one `edit_changes` row per item and field that actually changed (`old` and `new` as JSON).
4. Updates `inbox`: it becomes false on any curated change (D4.1). The old `inbox` value is recorded as an ordinary change, so undo restores it.
5. Recomputes the effective-value columns and `search_text` for the touched items.

Bulk actions also accept a **query-based selection**: `{ query, exclude: [ids] }` instead of a list of IDs. The server resolves the query inside the transaction. This lets "select all 40,000 results" stay quick (D4.3).

### Which items are visible

A single function, `visibleItems(opts)` in `apps/api/src/library/visibility.ts`, applies the visibility rules every list, count and search must follow (D4.5, D4.6):

- Trashed items appear only in the Trash view.
- Rejected items are hidden unless the request sets `showRejected=true`. When shown, they come back flagged.
- Missing items stay visible, flagged (D2.4).
- Forgotten items are deleted, so there's nothing to filter.

Every query that lists or counts items must call this function. Chunk 7 adds a test that checks every list route against it.

### Generated files

- **Stored under** `DATA_DIR/derived/<first 2 hash chars>/<content_hash>-<kind>.<ext>`. Because they're named by content hash, they survive moves and are shared by duplicate files. All of it can be deleted and rebuilt (D2.1, D7.2).
- **Two kinds:**
  - `thumb`: 512px on the long edge, WebP quality 75.
  - `preview`: 2048px on the long edge, WebP quality 82.
- **Processing:**
  - Embedded orientation is applied (D2.6).
  - All metadata is stripped. That includes GPS, which covers D6.4 for anything shown to share viewers.

### Background jobs

Queue names live in `apps/api/src/jobs/queues.ts`, and the worker registers them.

| Queue | Chunk | What it does |
|---|---|---|
| `system.heartbeat`, `auth.purge-expired-sessions` | 1–2 | Exist already |
| `backup.run` | 3 | Scheduled backup (and "Back up now") |
| `scan.run` | 4 | One active scan at a time (pg-boss `singletonKey`) |
| `scan.hash-batch` | 4 | Hash and extract metadata for batches of 50 entries |
| `derive.generate` | 4 | Thumbnail and preview for one content hash, with retries |

The `WORKER_CONCURRENCY` setting (default 4) controls `derive.generate` and `scan.hash-batch`.

### Web conventions

- **Server components** load data for page shells. **Client components** use TanStack Query (`@tanstack/react-query`) for interactive data, with grids virtualized by `@tanstack/react-virtual`.
- **One selection store** (Zustand) per grid. It holds IDs or a query plus exclusions.
- **Keyboard shortcuts** are declared in one registry (`apps/web/lib/shortcuts.ts`). An in-app help overlay on `?` reads from it, and so does `docs/keyboard-shortcuts.md`. Shortcuts must stay stable (D4.2 consequences).
- **Desktop-first layout** that still works for browsing on a phone (D1.3). Editing controls can be hidden on narrow screens.
- **Owner navigation:** Timeline, Inbox (with a count), Albums, Folders, Search, Trash, Missing, Duplicates, Settings, Status.

## Chunk 3: Backups and restore

**ADRs:** D7.1–D7.3, plus R5 for the setup token.

**Goal:** Daily automatic backups that roll, warnings the owner can't miss when backups fail or fall behind, and a restore procedure that is documented and tested. ADR-0007 requires this before real curation work exists.

**Scope**

- **Image:** install `postgresql-client-18` from the PGDG apt repository in the `api` image. `pg_dump` 18 can back up any older server too.
- **Configuration:**

  | Variable | Default | Meaning |
  |---|---|---|
  | `BACKUP_DIR` | `/backups` | Where backups are written inside the container |
  | `BACKUP_SCHEDULE` | `0 3 * * *` | Cron schedule |
  | `BACKUP_RETENTION_DAYS` | `14` | Days of backups to keep |
  | `BACKUPS_DIR` | none, required | Host path in `.env`, mounted read-write into the worker only, at `/backups` |

  Don't make the backups folder a subfolder of the database volume (D7.1 says the location must be separate).
- **Backup job** (`backup.run` in the worker):
  - Runs `pg_dump --format=custom --exclude-schema=pgboss` against `DATABASE_URL`. Job state is temporary and isn't backed up.
  - Writes to `photos-<UTC timestamp>.dump.partial`, then fsyncs, computes a SHA-256, and renames the file to `.dump`.
  - Records a `backup_runs` row.
  - **Retention:** keeps every backup newer than the retention window. It always keeps the newest 3 successful backups, whatever their age.
  - Deletes only files that match its own naming pattern.
- **API:**
  - `GET /api/backups` returns the runs, plus `lastSuccessAt`, `overdue` (no success in 26 hours) and `failing` (the most recent run failed).
  - `POST /api/backups` runs a backup now.
  - `/api/status` gains a `backup` check: degraded when overdue, error when failing, and degraded with "No backups yet" when none have ever run.
- **Web:**
  - A Settings → Backups page with a "Back up now" button.
  - A banner across all owner pages when a backup is overdue or failing. It can't be dismissed, and it links to Settings → Backups (D7.1: "flags … prominently").
- **Restore:**
  - CLI command `restore-backup <file>`. It refuses to run unless the target database is empty or `--force` is given. It runs `pg_restore --clean --if-exists --no-owner`, then migrations.
  - Document it in `docs/operations/restore.md` as step-by-step instructions for a fresh install with the same photos folder mounted. Then generated thumbnails and previews rebuild (chunk 4 adds a "Rebuild thumbnails" button).
- **Setup token (R5):** when `SETUP_TOKEN` is set, `POST /api/auth/password/setup` requires a matching `token` field, compared in constant time. The setup page shows a token field when `/api/auth/config` reports `setupTokenRequired`.
- **`scripts/smoke.sh`:**
  1. Builds and starts the `photos-test` stack with a fixtures folder.
  2. Waits until it's healthy.
  3. Runs first-run setup and logs in.
  4. Calls `/api/status`.
  5. Triggers a backup and checks that it succeeds.
  6. Tears the stack down with `down -v`.

  Later chunks add steps to it. It exits non-zero on any failure.

**Tests**

- Unit tests:
  - Retention selection: window, minimum of 3, ignores files it didn't name.
  - Overdue and failing logic.
  - The setup-token check.
- DB integration (`test:db`): create data, run the backup function against the test database, restore into a second, newly created database, and compare row counts and checksums for every table outside `pgboss`.
- Smoke: a backup runs and the file appears in the mounted folder.

**Out of scope:** off-site or S3 backup targets. Any mounted folder works, so the owner can point `BACKUPS_DIR` at a NAS share.

## Chunk 4: Library model, scanner, extraction and thumbnails

**ADRs:** D2.1–D2.6, D8.1, D3.1 (the extracted layer), D7.2–D7.3.

**Goal:** "Scan now" indexes the photos folder correctly: it handles every case in the D2.4 table, can be paused and resumed, keeps the app usable, and generates thumbnails.

**Scope**

- **Schema:** `items`, `files`, `extracted_metadata`, `folders`, `scan_runs`, `scan_entries`, `file_events` and `derivatives`, as listed in [Data model](#data-model).
  - Indexes on `files(content_hash)`, `files(item_id)`, `files(folder_id)` and `items(eff_sort_at DESC, id DESC) WHERE trashed_at IS NULL`.
  - Effective-value columns are computed from extracted data only, until chunk 6 adds curated values.
- **Which files are scanned** (D2.6):
  - Still images by extension and magic bytes: JPEG, HEIC/HEIF, PNG.
  - Everything else is counted by category (video, RAW, other) and otherwise ignored.
  - Skipped: hidden files and folders, `@eaDir`, `#recycle`, `.thumbnails` and `$RECYCLE.BIN`.
  - Symlinks are not followed.
- **The scan runs in phases.** Progress is saved in `scan_runs.phase` and the counters (JSON), so a scan can be interrupted and resumed (D2.3):
  1. **Safety check.** The photos folder must be readable and must not be empty while the database already has files. If it fails, the scan ends as `failed` with "Source unavailable", and nothing is marked missing. This keeps an unmounted share from turning into 100k missing items.
  2. **Discover.** Walk the tree and upsert `scan_entries(run_id, path, size, mtime)`. Rebuild `folders`.
  3. **Hash.**
     - **Skipped** when an entry's path, size and mtime match a known file with a hash. That file is just marked seen, and this is what lets a resumed scan skip finished work.
     - **Everything else** is queued as `scan.hash-batch` jobs, which do a streaming SHA-256 and extract metadata with `exifr`.
  4. **Reconcile.** Done in one transaction per batch, in this order:
     - **Same path, same hash:** marked seen.
     - **Same path, new hash:** the same item is kept (D2.4 "changed in place"). Its extracted metadata is refreshed, a `changed` event is logged, the new hash's derivatives are queued, and curated data is untouched.
     - **New path, hash matches an item whose files were all unseen this scan, or are already missing:** **relinked**, so the file moves to that item (a `moved` or `reappeared` event).
     - **New path, hash matches an item that still has a present file:** added to that item as a `duplicate` file (D2.4 "same content at several paths").
     - **New path, unknown hash:** a new item with `inbox = true` and a `primary` file.
     - **Known file not seen this scan:** `missing_since = now()` and a `missing` event. The item's `missing` flag becomes true when all of its files are missing. Curated data is always kept (D7.3).
  5. **Derive.** Queue `derive.generate` for each content hash with no thumbnail yet. The scan finishes without waiting for thumbnails, which have their own progress counter.
- **Controls:**
  - `POST /api/scans` starts a scan; only one can run at a time.
  - `POST /api/scans/:id/pause` and `/resume`. Pausing stops new batches; batches already running finish.
  - `POST /api/scans/:id/cancel`.
  - `GET /api/scans/current`, polled every 2 seconds, returns the phase, counters (discovered, hashed, new, changed, moved, missing, duplicate, ignored by category, errors) and thumbnail progress.
  - If the worker restarts, a `running` scan carries on from its saved phase.
- **Known limitation:** a file that was both moved and edited between scans shows up as a new item, and the old one becomes missing (D2.4). Note this in the UI help text.
- **Thumbnails** with `sharp`:
  - Switch the base image to `node:24-trixie-slim`, with libvips and libheif (with the `libde265` plugin) from apt, and build sharp against the system libvips.
  - Fallback if that fails: decode HEIC with `heif-dec` (from `libheif-examples`) into a temporary PNG in `DATA_DIR/tmp`, then pass it to sharp.
  - Either way, the acceptance test below must pass inside the container.
- **Web:**
  - A Scan panel on the Status page (or Settings → Library) with "Scan now", pause/resume/cancel, live counters, and a summary of the last scan.
  - A "Rebuild thumbnails" button, which clears the `derivatives` table and the `derived/` folder and requeues everything.
- **Read-only guard test:** a unit test that searches `apps/api/src` for write-mode `fs` calls (`writeFile`, `createWriteStream`, `rename`, `unlink`, `rm`, `mkdir`, `open(…, 'w'…)`) and fails if any can take a path built from `PHOTOS_SOURCE_DIR`. All filesystem access to the photos folder goes through one read-only module, `library/source.ts`, which offers `stat`, `readdir`, `createReadStream` and nothing else.

**Tests**

- **Fixtures:** generated at test time in a temporary folder.
  - Use sharp to make JPEGs and PNGs with EXIF (capture time, offset, GPS, orientation 6).
  - Commit one small HEIC fixture under `apps/api/test/fixtures/`, made with `heif-enc` and described in a README next to it.
- **DB integration for every D2.4 row:** new, changed in place, moved, renamed, missing, reappeared, duplicate at two paths, and moved-and-edited (new item plus missing item). For each case, check that curated data survives (set a raw `title` value in the test until chunk 6 provides the edit service).
- **Resume:** start a scan, pause it after the first batch, resume it, and check that no entry is hashed twice (count hash calls).
- **Safety check:** an unreadable or empty photos folder with existing files means nothing gets marked missing.
- **Derivatives:** orientation is applied (the output's width and height are swapped) and no EXIF or GPS remains in the output.
- **Smoke:** the stack starts with the fixtures mounted, a scan runs to completion, the expected counts appear, and the HEIC thumbnail exists.

## Chunk 5: Media serving, timeline, grid and viewer

**ADRs:** D5.3, D2.2, D2.6, D1.2, D1.3, plus the "source unavailable" consequence of ADR-0002.

**Goal:** Browse the whole library smoothly: a virtualized timeline with a scrubber, and a full-screen viewer that shows extracted metadata.

**Scope**

- **Media routes (owner):**
  - `GET /api/media/:itemId/thumb` and `/preview` serve the generated files. They send an immutable `Cache-Control` and an `ETag` based on the content hash, and return 202 with a placeholder while a file isn't generated yet.
  - `GET /api/media/:itemId/original` streams the primary file from the photos folder with the correct `Content-Type` and range support. Browsers can't show HEIC, so HEIC returns a full-size JPEG converted on demand and cached in `DATA_DIR/derived` as kind `full`. If the photos folder is unavailable, it returns 503 with `source_unavailable`, and the viewer says so clearly while still showing the preview.
- **Timeline API:**
  - `GET /api/timeline/index` returns `[ { month, count } ]` plus an `undatedCount`, which together give the scrubber and the virtual scroll height.
  - `GET /api/timeline/items?cursor=&limit=` pages by `(eff_sort_at DESC, id DESC)`, so pages stay fast however far in.
  - `GET /api/timeline/items?at=YYYY-MM` jumps straight to a month.
  - Undated items come last, in their own section.
  - Each item comes with its day group and an approximate-date marker.
  - All through `visibleItems()`.
- **Item API:** `GET /api/items/:id` returns the files (paths, missing status), extracted metadata, effective values and state.
- **Web:**
  - **Timeline page:**
    - Day headers, with approximate-date items at the start of their range, marked.
    - An "Undated" section.
    - A month/year scrubber on the right edge.
    - A thumbnail size slider.
  - **Viewer:**
    - Full-screen preview, ←/→ to step, Esc to close, `i` for the info panel.
    - Loads the original on demand with a "View original" button.
    - Prefetches the previews on either side.
    - Missing items show a badge and explain the situation.
  - The grid component is reused by the Inbox, albums, folders, search and Trash.
  - Mobile: a responsive grid, a swipeable viewer, and no editing controls.

**Tests**

- API: keyset paging is stable across inserts, `at=` jumps to the right month, and undated items come last.
- Unit: day grouping uses the local date, and approximate dates sort at the start of their range.
- HEIC original conversion, and the 503 when the photos folder isn't mounted.
- Playwright (add `@playwright/test` and run it against the smoke stack): log in, open the timeline, scroll, jump with the scrubber, open the viewer, and step with the arrow keys.

## Chunk 6: Curated metadata, effective values, history and undo

**ADRs:** D3.1–D3.5, D4.1 (leaving the Inbox automatically), D4.4.

**Goal:** Every curated field can be edited in the detail panel. Overridden values show the original extracted value and can be reverted. Every change is recorded, and recent operations can be undone.

**Scope**

- **Schema:**
  - **Curated columns** on `items`:
    - `title`, `caption`, `favorite`, `rejected`.
    - Date override: `cur_local_time` (timestamp without timezone), `cur_date_precision`, `cur_date_label`, `cur_range_start`, `cur_range_end`.
    - `cur_time_zone` (an IANA name or a fixed offset).
    - Location override: `cur_lat`, `cur_lon`, `cur_place`.
  - **Tags and people:** `tags`/`item_tags` and `people`/`item_people`, with names unique ignoring case and the first-entered spelling kept.
  - **History:** `edit_operations` and `edit_changes`, deleted together with the item when it's forgotten.
- **Edit service**, as in [The edit service](#the-edit-service-the-only-way-curated-data-is-written). Its operations:
  - `setFields`: title, caption, favorite, reject.
  - `addTags` and `removeTags`, `addPeople` and `removePeople`.
  - `setDate`: exact, or approximate with a precision.
  - `shiftTime` by a signed offset, keeping the relative spacing between photos (D3.3).
  - `setTimeZone`.
  - `setLocation`.
  - `revertField`, which clears an override.
  - `markReviewed`.
  - `trash` and `restore` are added in chunk 7, album membership in chunk 8.
- **Undo** (D3.4):
  - `POST /api/edits/:opId/undo` reverses an operation. It refuses with 409 and lists the conflicts if any item and field it touched has been changed by a later operation.
  - An undo is itself a new operation, with `undo_of` set.
  - Operations from the last 30 days, or the last 200, can be undone; whichever covers more.
- **API:**
  - `PATCH /api/items/:id` for single edits and `POST /api/edits` for bulk edits. Both return the operation and the number of affected items.
  - `GET /api/items/:id/history` returns the edit history merged with `file_events`.
  - `GET /api/edits/recent` lists recent operations.
  - Autocomplete: `GET /api/tags?prefix=` and `GET /api/people?prefix=`, sorted by usage.
- **Web, detail panel** (D4.4):
  - A side panel in the viewer and on grid selection, with every field editable in place.
  - Tag and people inputs with autocomplete; Enter adds and Backspace removes.
  - A date editor offering exact, year, season, month or decade, with the label shown exactly as entered.
  - Timezone selection.
  - Location by coordinates, or by place search when `GEOCODER_URL` is set (R2).
  - Overridden values are marked and show "From file: …" with a revert button.
  - Extracted metadata, file paths, missing status, and the history list with an undo button on recent operations.
- **Toasts:** every bulk-capable change shows "Updated N items · Undo".

**Tests**

- Unit: effective-value calculation in every override combination; approximate-date ranges (including Winter crossing the year boundary, R4); a time shift keeps the spacing; a timezone change keeps the local time and moves the sort moment.
- DB integration:
  - A bulk edit of 10,000 items is a single operation, takes under 2 seconds, and can be undone.
  - Undo conflict detection.
  - Inbox leave and restore through undo.
  - Tag uniqueness ignoring case.
  - A scan after curation leaves every curated field untouched (D3.1).
- Playwright: edit the caption, tags and date in the panel; revert an override; undo from a toast.

## Chunk 7: Selection, bulk edit, Inbox, triage, reject and Trash

**ADRs:** D4.1–D4.6.

**Goal:** All three ways of working from ADR-0004: bulk changes, keyboard triage, and quick single fixes. Reject and Trash behave the same way everywhere.

**Scope**

- **Selection**, in every grid:
  - Click, Shift-click for a range, Ctrl/Cmd-click to toggle, Ctrl/Cmd-A to select all (which becomes a query selection), arrow keys with Shift, and Esc to clear.
  - The selection count is always visible.
  - Responsive with tens of thousands selected.
- **Bulk action bar** (D4.3):
  - Add or remove tags and people.
  - Add to or remove from an album (enabled in chunk 8).
  - Favorite, unfavorite, reject, unreject.
  - Set the date, shift the time, set the timezone, set the location.
  - Mark reviewed.
  - Move to Trash, or restore from it.
  - Each action reports how many items it affected and offers an undo.
- **Inbox** (D4.1):
  - A page listing `inbox = true` items in capture order.
  - The count shows in the navigation.
  - "Mark reviewed" on a selection.
- **Triage** (D4.2):
  - A full-screen route, `/triage?set=<inbox|search:...|album:id|folder:id>`, defaulting to the Inbox in capture order.
  - Shortcuts, registered in the shortcut registry:

    | Key | Action |
    |---|---|
    | ←/→ or J/K | Previous / next |
    | F | Favorite |
    | X | Reject |
    | T | Add tag |
    | P | Add person |
    | A | Add to album |
    | C | Edit caption |
    | **Space** | Mark reviewed and go to the next item |
    | U | Undo the last action |
    | Esc | Exit |

  - The next 5 and previous 2 previews are kept decoded in memory, and edits update the screen immediately (optimistically), so stepping feels instant.
- **Reject** (D4.5): hidden everywhere through `visibleItems()`. A global "Show rejected" switch in the top bar is saved per browser, and rejected items get a clear marker when shown.
- **Trash** (D4.6):
  - The Trash view, with restore available.
  - **"Empty trash"** downloads `trash-paths-<date>.txt`, one absolute host path per line. The `PHOTOS_DIR_HOST` setting maps container paths to host paths; without it, paths are relative to the photos folder.
  - It also marks those items `trash_emptied_at`, and the Trash view then shows them as "Waiting for deletion from drive".
  - Nothing leaves the Trash automatically.
- **Visibility test:** build a library containing rejected, trashed and missing items, call every list and count route, and check that the results match `visibleItems()`.

**Tests**

- The selection store: ranges, query selection with exclusions.
- Bulk routes with a query selection.
- Triage keyboard flow in Playwright: Space marks reviewed and moves on, F and X work, and the Inbox count goes down.
- The Empty trash export's contents.

## Chunk 8: Albums and the Folders view

**ADRs:** D5.1, D5.2, D2.4 (an item at several paths).

**Scope**

- **Schema:**
  - `albums(id, title, description, cover_item_id, created_at, updated_at)`.
  - `album_items(album_id, item_id, position text, added_at)`, where `position` is a fractional index (the `fractional-indexing` package), so reordering touches only the row that moved.
- **Album membership changes go through `applyEdit()`**, so they can be undone. Scans never change albums.
- **API:**
  - Album create/read/update/delete, plus add, remove and reorder members.
  - Setting the cover.
  - `GET /api/albums` returns counts and covers.
  - Album members are listed in custom order. Trashed and missing members are included but flagged (D5.1), and rejected ones follow the "show rejected" switch.
- **Folders API:**
  - `GET /api/folders?parent=` returns child folders with item counts.
  - `GET /api/folders/:id/items` lists items. An item with files at several paths appears in each of those folders.
  - Read-only: there are no write routes for folders.
- **Web:**
  - An albums list (cards with covers) and an album page with drag-to-reorder (`@dnd-kit`), a title and description, "Set as cover", and bulk add/remove from any grid.
  - Albums and folders always say which is which: an "Album" or "Folder" label in the header, and different icons (ADR-0005 consequences).
  - The Folders page is a nested tree with breadcrumbs.

**Tests**

- Reordering keeps the order stable across many moves.
- Album edits can be undone.
- A scan moving files on the drive leaves albums unchanged.
- An item with two paths shows in both folders and once in the timeline.
- Trashed members are flagged in albums.

## Chunk 9: Search

**ADRs:** D5.4, plus D4.3 (results can be bulk-edited).

**Scope**

- **Search language**, documented in `docs/search.md` and kept stable from then on, because smart albums will reuse it (D5.5):
  - Plain words match titles, captions, tags, people, album names and folder names.
  - Filters: `tag:x`, `person:x`, `album:"x y"`, `folder:path`, `fav`, `rejected`, `inbox`, `missing`, `undated`, `date:2024`, `date:2024-06`, `date:2024-01..2024-03`, `camera:"iPhone 15"`, `place:kyoto`, `has:location`, `-tag:x` to exclude.
  - Quoted values allowed.
  - A date filter includes approximate dates whose range overlaps it (D3.3).
- **Parser:** `packages/shared/src/search/` turns a query into a typed AST, so the API and the web chips share one implementation. It ignores input it can't parse instead of failing, and always returns the plain-text remainder.
- **Index:**
  - `items.search_text` concatenates title, caption, tag names, people names, album titles and folder names. It's kept up to date by the edit service, by album changes and by the scan.
  - Indexed with `pg_trgm` GIN (for partial matches) and a `tsvector` with the `simple` configuration (for whole words).
  - Renaming a tag, person or album triggers a background job that reindexes its items.
- **API:**
  - `GET /api/search?q=&cursor=` uses the same paging as the timeline and goes through `visibleItems()`. The `rejected` filter shows rejected items even when "show rejected" is off.
  - `GET /api/search/suggest?prefix=&field=` provides autocomplete for tags, people and albums.
- **Web:**
  - One search box in the top bar.
  - Filters turn into removable chips as they're typed.
  - Autocomplete after `tag:`, `person:` and `album:`.
  - Results update as you type (150 ms debounce, earlier requests cancelled).
  - Results use the standard grid, so selection, bulk edit, "Triage these" and "Add to album" all work.

**Tests**

- Parser unit tests for every filter, quoting, exclusion and garbage input.
- DB integration: each filter is correct; approximate dates are found by overlapping date ranges; rejected and trashed items follow the visibility rules.
- At 100k seeded items (from chunk 12's seed script, which this chunk may pull forward), a typical query returns its first page in under 300 ms.

## Chunk 10: Missing items, forgetting and the duplicates report

**ADRs:** D2.4 (missing review, forgetting), D2.5, D7.3.

**Scope**

- **Missing page:**
  - Lists missing items with their thumbnail (generated files survive), last known paths, when they went missing, and a summary of their curated data.
  - **Forget**, for one item or in bulk, is the only way curated data is permanently deleted (D2.4, D7.3).
  - Before forgetting, a confirmation dialog shows how many items have curated data. In bulk, the owner must type the number of items to confirm.
  - Forgetting deletes the item, its files, tags and people links, album memberships and history.
  - It is not undoable, so a backup should exist: if the last successful backup is more than 26 hours old, a warning comes first.
- **Duplicates report** (D2.5):
  - Groups of paths that share content, with their sizes and folders, sortable by wasted space.
  - "Copy paths" and "Download list" buttons.
  - The app never removes anything itself.
- **Audit:** every forget is logged with its count and a timestamp in `edit_operations` (kind `forget`, no item rows).

**Tests**

- Forgetting removes exactly the intended rows and nothing else.
- Forgetting is impossible for items that aren't missing (409).
- The duplicates query is correct across items and roles.
- A missing item that reappears before being forgotten is relinked with all of its curated data.

## Chunk 11: Share invite codes and viewer pages

**ADRs:** D9.3–D9.5 (Proposed), D6.2, D6.4. **Built per R1:** off unless `SHARING_ENABLED=true`. While it's off, every `/s` page and `/api/public` route returns 404.

**Scope**

- **Schema:**
  - `invites(id, label, code_hash, expires_at, created_at, last_used_at)` and `invite_albums(invite_id, album_id)`.
  - Add `invite_id` to `sessions`, with `ON DELETE CASCADE`, so deleting an invite ends its viewer sessions straight away (D9.3).
- **Codes:**
  - A typeable code: 12 characters of Crockford base32 (about 60 bits), shown as `XXXX-XXXX-XXXX`. Matching ignores case and dashes.
  - The database stores only a SHA-256 of the normalized code.
  - The link form is `/s/i/<code>`.
  - Typed entry at `/s/` is rate-limited to 10 attempts per minute per IP (D9.4).
- **Viewer access:**
  - A separate cookie, `photos_viewer` (HttpOnly, SameSite=Lax).
  - A new route access level, `'viewer'`, used only by routes under `/api/public/s/`.
  - Every request checks that the invite still exists and hasn't expired.
  - Owner routes never accept a viewer session, and viewer routes never require the owner (D9.5). Test both directions.
- **What viewers can see** (D6.4), enforced by the viewer API's response schemas, which list exactly the allowed fields:
  - **Allowed:** previews (generated, metadata stripped), titles, captions, dates (approximate dates as entered), people's names.
  - **Never:** tags, location, paths, camera details, originals, downloads, or rejected or trashed items.
  - Viewer image responses send `Content-Disposition: inline` and no original route exists.
- **Owner UI:** Settings → Sharing.
  - Create an invite: label, albums, optional expiry. The code and link are shown once, with copy buttons.
  - A list showing each invite's label, albums, expiry and last use, with edit-albums and delete actions.
- **Viewer UI:**
  - `/s/` (code entry), then the list of granted albums, then an album grid with a lightbox.
  - Mobile-first.
  - No owner navigation, and no owner calls anywhere in the viewer bundle.
- **Deployment:**
  - A commented Caddyfile example that exposes only `/s/*` and `/api/public/*` publicly (D6.2).
  - `README.md` explains both exposure options and links to D6.5.

**Tests**

- Deleting an invite revokes the viewer's access on their next request.
- An expired code is refused.
- A viewer can't reach any owner route (403/401) or any album that wasn't granted.
- Response schemas contain no forbidden fields.
- Rejected and trashed members are excluded.
- No EXIF in served previews.
- With `SHARING_ENABLED=false`, everything under `/s` and `/api/public` returns 404.
- Playwright: redeem a code by link and by typing, browse, then the owner deletes the code and the viewer is shut out.

## Chunk 12: Scale verification and finishing

**ADRs:** D1.2, D1.3, D4.2 (shortcuts documented), D7.1 (restore tested).

**Scope**

- **`pnpm seed:perf`:** generates 100,000 items in the dev database, with realistic spreads of dates (including approximate and undated items), tags, people, albums and folders. They reuse a handful of real generated files so they display properly.
- **Benchmarks** (`apps/api/bench/`, run with `pnpm bench`). At 100k items, the 95th percentile must be:

  | Operation | Target |
  |---|---|
  | Timeline first page and jumping to a month | < 150 ms |
  | Search first page | < 300 ms |
  | Bulk edit of 10,000 items | < 2 s |
  | Undo of that edit | < 2 s |
  | Selecting all 100,000 and starting a bulk action | Responsive in the UI |
  | Inbox count | < 50 ms |

  Fix indexes and queries until they pass, and record the results in `docs/operations/performance.md`.
- **Web performance:**
  - Playwright scrolls the timeline from top to bottom at 100k items. Check that no long task over 200 ms happens during steady scrolling (use the `PerformanceObserver` API).
  - Stepping through triage shows the next image in under 100 ms once previews are prefetched.
- **Restore drill**, automated in `scripts/restore-drill.sh`:
  1. Seed the database and curate a sample.
  2. Back up.
  3. Destroy the stack, including its volumes.
  4. Start a fresh stack with the same photos folder.
  5. Restore.
  6. Check that curated data, albums, history and invites match, and that thumbnails rebuild (D7.1).
- **Finishing:**
  - `docs/keyboard-shortcuts.md` generated from the shortcut registry.
  - Pass through each mobile browsing view.
  - Empty states (an empty library on first run links to "Scan now").
  - A pass over error states (source unavailable, worker down, backup failing).
  - README updated.

## Not in this plan

These are Proposed or out of scope in the ADRs. Each needs an accepted decision first:

- Video and Live Photos (ADR-0008, D8.2–D8.5). The data model already supports multiple files per item (D8.1).
- Face detection and a People view; smart albums, nested albums and a map view (D1.6, D5.5).
- Browser upload and phone backup (D2.7).
- Visual edits, importers, metadata export, star ratings (D1.7).
- OIDC sign-in: the interface exists (D9.2), but there's no implementation until the owner chooses a provider.
- Kubernetes manifests or a Helm chart, and CI. Both were deferred by the owner; the containers are already set up to run on k8s.
