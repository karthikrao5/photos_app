# Implementation plan: multi-user service

This plan takes the app from a single-owner install (chunks 1–12, all committed) to the multi-user service in ADR-0010 to ADR-0013. It is written so that one agent run can work through it top to bottom without stopping to ask.

The ADRs are the source of truth for behavior. `docs/authentication-and-authorization.md` summarizes roles and abilities. This plan decides *how* and *in what order*. If the plan and an ADR ever conflict, the ADR wins: log the conflict (see [Run rules](#run-rules)) and follow the ADR.

## Contents

- [Starting state](#starting-state)
- [Before the run](#before-the-run)
- [Decisions made for this run](#decisions-made-for-this-run)
- [Run rules](#run-rules)
- [Cross-cutting architecture](#cross-cutting-architecture)
- Chunks
  - [13. Libraries and database-enforced isolation](#chunk-13-libraries-and-database-enforced-isolation)
  - [14. Accounts, OpenID Connect sign-in and roles](#chunk-14-accounts-openid-connect-sign-in-and-roles)
  - [15. Members, library invites and leaving](#chunk-15-members-library-invites-and-leaving)
  - [16. Storage backends, sources and quotas](#chunk-16-storage-backends-sources-and-quotas)
  - [17. Device passwords and WebDAV phone backup](#chunk-17-device-passwords-and-webdav-phone-backup)
  - [18. Backups that cover uploaded originals](#chunk-18-backups-that-cover-uploaded-originals)
  - [19. Isolation audit, scale, Auth0 and deployment guides](#chunk-19-isolation-audit-scale-auth0-and-deployment-guides)
- [Not in this plan](#not-in-this-plan)

## Starting state

- Chunks 1–12 of `docs/plan/implementation-plan.md` are committed. Each chunk is deployable on its own, and that stays true for every chunk here.
- ADR-0010 to ADR-0013 are committed (`b54ee2b`).
- What exists:
  - **`apps/api`:** Fastify, Zod → OpenAPI, Drizzle (`src/db/schema.ts`), pg-boss worker, CLI (`src/cli.ts`).
  - **Auth:** `src/auth/plugin.ts`. Routes default to `owner` access, a built-in password method exists, and share codes have viewer sessions.
  - **`apps/web`:** Next.js App Router. Owner pages live in `app/(owner)/`, and viewer pages in `app/s/`.
  - **Tests:** `pnpm test`, `pnpm test:db`, Playwright, `scripts/check.sh --smoke`, `scripts/restore-drill.sh`, and the 100k benchmarks (`pnpm seed:perf`, `pnpm bench`).

## Before the run

The owner provides one thing, needed only in chunk 19:

- **Auth0 test credentials:** a file `.env.auth0` in the repo root, never committed, holding `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` for an Auth0 *Regular Web Application*. Its allowed callback URL must be `http://localhost:3000/api/auth/callback`, and its allowed logout URL `http://localhost:3000/`.
- If the file is missing, chunk 19 skips the Auth0 check and says so in its report.

## Decisions made for this run

These questions came up while planning. Each has a default so the run doesn't stop. The owner can change any of them before the run starts, by editing this table.

| # | Question | Default for this run |
|---|---|---|
| M1 | How does a request say which library it's for? | **In the URL.** API: `/api/libraries/:libraryId/...`. Web: `/l/:libraryId/...`. Bookmarks, several tabs and `<img>` URLs all work without a "current library" cookie. |
| M2 | How is isolation enforced by the database (D10.5)? | **Postgres row-level security.** The API and worker connect as a role without `BYPASSRLS`. Each unit of work runs in a transaction that sets `app.library_id` and `app.account_id` with `set_config(..., true)`. Only the CLI, migrations and backups use the table-owner connection. |
| M3 | Identity provider for development and tests | **Dex** in Docker, with static test users. Automated tests never touch Auth0. Real Auth0 is checked once, in chunk 19. |
| M4 | Who changes library settings (default time zone, hemisphere)? No ADR assigns them. | **Admins only**, the most conservative choice. Recorded as a gap to settle in ADR-0013. |
| M5 | Backups cover every library. Who sees backup status, and who can start a backup? | **Admins of any library see backup and system health, read-only.** It shows nothing about other libraries. "Back up now" becomes a server command. |
| M6 | D12.6 (keep videos the app can't show yet) is Proposed | **Build it.** Refusing videos makes backup apps retry forever, and losing a phone's videos is worse than storing them. They're hidden and counted against the quota. |
| M7 | Where do generated thumbnails and previews live? | **Local `DATA_DIR` by default, in every deployment** (disposable, D7.2). `DERIVED_STORAGE=s3` is optional, for running several API replicas. |
| M8 | WebDAV details (D12.3, D11.4: upload-only) | GET of file contents is refused, while PROPFIND and HEAD are allowed so apps can skip files they've sent. LOCK/UNLOCK are accepted as no-ops for clients that insist on them. The username is the device password's public ID. |
| M9 | Existing single-owner installs | The migration puts all existing data into one approved library named "Photos". The owner signs in once through the identity provider, then runs `cli libraries:assign-admin <library> <email>`. Existing share codes keep working. |
| M10 | How the server operator learns of pending libraries (open in ADR-0010) | **A log line** at creation, plus `cli libraries:pending`. No notifications. |
| M11 | Default quota | `DEFAULT_LIBRARY_QUOTA`, e.g. `200GB`. Empty means unlimited. It's applied when a library is approved. Over quota, WebDAV answers `507 Insufficient Storage`. |
| M12 | "Editors and viewers see full-resolution views but can't download files" (D13.1) | **Non-admins get a generated full-size rendering** (`full` derivative: WebP, metadata stripped, served `inline`), never the original bytes. **Admins get a "Download original" action** (`attachment`). A browser can always save an image on screen; the rule is that no original bytes and no download feature reach non-admins. |
| M13 | Share codes (D9.3–D9.5 still Proposed) | **Still built behind `SHARING_ENABLED=false`.** Editors and admins manage them (D13.1). |
| M14 | Commit policy | Unchanged: one commit per chunk on `main` after its checks pass. Don't push. |

## Run rules

1. **Before each chunk:** read the ADRs it cites, in full.
2. **Definition of done for every chunk.** Run, in this order:
   ```sh
   pnpm format && pnpm typecheck && pnpm test && pnpm test:db && pnpm build
   ./scripts/check.sh --smoke     # Docker stack end to end, including Dex (and MinIO from chunk 16)
   ```
   Everything must pass. Then commit (M14) with a message that names the chunk and the ADR decisions it implements. Chunks 13, 16 and 19 also run `SMOKE_PERF=1 ./scripts/check.sh --smoke`. Chunks 16 and 18 also run `scripts/restore-drill.sh`.
3. **Ambiguity:** pick the option most consistent with the ADRs, record it in `docs/plan/decisions-log.md` (date, chunk, question, choice, why), and keep going. If something truly is a *product* decision the ADRs don't cover, write it as a **Proposed** ADR, or a Proposed decision in a new ADR, and build the conservative option.
4. **ADR rules (CLAUDE.md):**
   - At most 1000 words each.
   - No versions or releases.
   - No change-note wording.
   - Supersede an accepted decision rather than rewriting it, and mark the old heading `(Superseded by ADR-NNNN)`.
5. **API changes:** run `pnpm gen:api` and commit the regenerated client. Every new library route declares its role explicitly (see [Roles](#roles-and-route-access)).
6. **Schema changes:** edit `schema.ts`, then run `pnpm db:generate --name <topic>`. Never edit a committed migration. **Every new table that holds library data gets `library_id` and a row-level security policy in the same migration.** The catalog test from chunk 13 fails otherwise.
7. **Originals are never modified (D2.1, D12.2).**
   - No code path writes under `PHOTOS_SOURCE_DIR`.
   - Uploaded blobs are written once, with put-if-absent, and are never overwritten or deleted.
   - The source-scanning test from chunk 4 is extended to the blob stores.
8. **Secrets:** `.env.auth0` and any real credentials stay out of git. Check `git status` before every commit.
9. **Environment notes for this machine:**
   - Node comes from nvm (`source ~/.nvm/nvm.sh`).
   - Docker needs `sg docker -c "..."` until the user logs in again.
   - Run dev servers as `setsid pnpm dev &` and stop them with `kill -- -<pgid>`.
   - The smoke stack is compose project `photos-test` on port 18080.

## Cross-cutting architecture

### Tenant tables and row-level security

- **Tenant tables** carry `library_id uuid not null references libraries(id) on delete cascade`, directly, even where it could be reached through a join. That keeps every policy a single indexed comparison:
  - Library contents: `items`, `files`, `extracted_metadata`, `folders`, `derivatives`, `file_events`, `settings`, `tags`, `item_tags`, `people`, `item_people`, `edit_operations`, `edit_changes`, `albums`, `album_items`.
  - Scanning and ingest: `scan_runs`, `scan_entries`, `sources` (16).
  - Sharing and membership: `invites`, `invite_albums`, `library_invites` (15), `library_invite_uses` (15).
- **Policy on tenant tables:**
  ```sql
  alter table t enable row level security;
  alter table t force row level security;
  create policy library_isolation on t
    using (library_id = current_setting('app.library_id', true)::uuid)
    with check (library_id = current_setting('app.library_id', true)::uuid);
  ```
  With no library set, every tenant table looks empty.
- **Account-scoped tables** have their own policies:

  | Table | Visible when |
  |---|---|
  | `libraries` | `id = app.library_id`, or the account in `app.account_id` is a member |
  | `memberships` | `library_id = app.library_id` or `account_id = app.account_id` |
  | `accounts` | it is `app.account_id`, or a member of `app.library_id` |
  | `device_passwords` (17) | `account_id = app.account_id` or `id = app.device_id` |

- **Lookups by code:** redeeming a library invite or share code must find a row before the library is known. Their policies also allow `code_hash = current_setting('app.code_hash', true)`, which the redeem handler sets.
- **Installation tables** have no `library_id` and no policy, and never hold library contents: `app_meta`, `backup_runs`, `sessions`, `identities`, `pg-boss` tables.
- **Database roles:**

  | Role | Used by | Rights |
  |---|---|---|
  | Owner (`DATABASE_ADMIN_URL`) | migrations, CLI, backup job | Owns the tables. Bypasses RLS only because the CLI and `pg_dump` connect as it |
  | `photos_app` (`DATABASE_URL`) | API and worker | `NOSUPERUSER NOBYPASSRLS`. DML on all tables, no DDL |

  - The migrate step creates or updates `photos_app` from `APP_DB_PASSWORD`, unless `DATABASE_URL` is given explicitly for a managed database. The README documents the managed-database case.
  - Postgres superusers bypass RLS whatever the policy says, so the app role must never be a superuser. A test asserts it.
- **Scoped work:** `withLibrary(libraryId, accountId, fn)` (`src/db/scope.ts`) opens a transaction, sets the settings, and runs `fn(tx)`.
  - Library routes, worker jobs and WebDAV writes all go through it. Services are created per unit of work, e.g. `createBrowse(tx)`.
  - Media routes look up the item inside the scope, then stream the file after the transaction ends.
- **Indexes:** every index used for listing or counting leads with `library_id`. That includes `(library_id, eff_sort_at desc, id)`, the partial count indexes, the search GIN index (made composite with `btree_gin`), tag and people name keys, and folder and file paths.

### Roles and route access

- **Route `config.access`** is one of:
  - `public`
  - `account`: signed in, with no library needed
  - `library:viewer`, `library:editor` or `library:admin`
  - `viewer-code` (share codes)
  - `device` (WebDAV)
- **Under `/api/libraries/:libraryId`, a missing access value means `library:admin`**, so a forgotten route fails safe.
- **On every request** the guard loads the session, the account (refused if disabled) and the membership (refused if absent or below the required role). No result is cached, so removals and demotions take effect on the next request (D11.3, D13.1).
- **A missing library and a library you don't belong to both answer `404 not_found`.** No response reveals that another library exists (D10.5).
- **`src/auth/route-roles.ts`** holds the expected access of every route. A test compares it with the registered routes, and fails on any route that's missing or different.

| Access | Routes |
|---|---|
| `library:viewer` | browse, timeline, search, folders, albums (read), item detail, thumbnails, previews, `full` rendering, counts, history (read) |
| `library:editor` | edits, bulk edits, undo, triage, albums (write), trash, restore, empty trash, forget missing, share codes, storage usage |
| `library:admin` | scans, download original, library settings (M4), members, roles, library invites, retrying failed processing, backup and system status (M5) |
| `account` | `/api/me`, create library, redeem library invite, leave library, device passwords, sign out everywhere |

### Storage

- **Interface:** `BlobStore` (`src/storage/blob-store.ts`) with `putIfAbsent(key, file, size, type)`, `get(key, range?)`, `head(key)` and `list(prefix)`. There's no delete or overwrite method for originals.
- **Implementations:**
  - `LocalBlobStore(root)`: write to a temp file, `fsync`, then `link()` into place. A link fails if the target exists, so a write can never overwrite.
  - `S3BlobStore`: `@aws-sdk/client-s3` with `IfNoneMatch: '*'`, and `@aws-sdk/lib-storage` multipart above 16 MB. Works with AWS S3, R2, B2 and MinIO.
- **Keys** are content-addressed per library, so a library never shares storage with another (D10.5):
  - Originals: `originals/<libraryId>/<hh>/<sha256>`.
  - Generated files: `derived/<libraryId>/<hh>/<sha256>-<kind>.webp`.
- **Volumes:**
  - Originals: local `ORIGINALS_DIR` (default `/originals`, its own Docker volume, **not** under the disposable `DATA_DIR`), or S3.
  - Generated files: `DATA_DIR`, or S3 (M7).

### Background jobs

- Every job payload carries `libraryId`, and its handler runs inside `withLibrary`.
- Singleton keys are per library, e.g. `scan:<libraryId>:<sourceId>`.
- New queues: `ingest.upload` (16), `backup.originals` (18) and `storage.protection-check` (18).

### Web

- **Library pages** move from `app/(owner)/...` to `app/(app)/l/[libraryId]/...`.
- **Library context:** `LibraryProvider` exposes `libraryId` and `role`. URL helpers in `lib/browser-api.ts` take the library from it, and controls the role can't use aren't rendered.
- **Account-level pages:**
  - `/welcome`: create or join.
  - `/join/[code]`.
  - `/account`: libraries, leave, device passwords, sign out everywhere.
  - `/` redirects to the last library used, or to `/welcome`.
- **Navigation:** the top bar gains a library switcher and an account menu.

## Chunk 13: Libraries and database-enforced isolation

**ADRs:** D10.1, D10.2 (data model only), D10.5. Behavior for the existing owner doesn't change. This chunk is deployable on its own.

**Scope**

- **`libraries` table:** `(id, name, status pending|approved, created_by_account_id null, quota_bytes null, used_bytes default 0, created_at, approved_at)`.
- **Migration:**
  - Creates one approved library named "Photos" (M9).
  - Adds `library_id` to every tenant table and backfills it, then sets `NOT NULL`.
  - Makes unique keys composite: tags and people `(library_id, name_key)`, `folders (library_id, path)`, `files (library_id, path)`, derivatives primary key `(library_id, content_hash, kind)`, settings primary key `(library_id, key)`.
  - Rebuilds the listing and count indexes with `library_id` leading.
- **Row-level security** as in [the architecture section](#tenant-tables-and-row-level-security):
  - The `photos_app` role.
  - `DATABASE_ADMIN_URL` for migrations, CLI and backups.
  - Compose and `.env.example` updated. `migrate` creates the role.
- **Scoping:**
  - `withLibrary()`.
  - Every service is refactored to take the scoped transaction.
  - Library routes move under `/api/libraries/:libraryId` (M1).
  - The worker and scanner take `libraryId`, and scan singletons are per library.
- **Generated files** move to `derived/<libraryId>/...`. An idempotent step in `migrate` moves existing files.
- **Share codes:** viewer sessions run in the invite's library scope.
- **Interim access:** the single owner is treated as admin of every approved library. Chunk 14 replaces this.
- **Web:** pages move to `/l/[libraryId]/...` behind `LibraryProvider`, and `/` redirects to the one library.
- **`seed:perf`:** takes `--library`. With `--second-library N` it also seeds another library.

**Tests**

- **Catalog test:**
  - Every table with a `library_id` column has `relrowsecurity` and `relforcerowsecurity`, and a policy using `app.library_id`.
  - `photos_app` is not a superuser and lacks `BYPASSRLS`.
- **Two-library database test:**
  - Each service, given a transaction scoped to library A, returns only A's rows.
  - A raw `select count(*)` on every tenant table, as `photos_app` with no library set, returns 0.
  - Inserting a row with another library's ID fails the `with check` clause.
- **Existing tests:** all pass, rewritten to the new URLs.
- **Benchmarks:** `SMOKE_PERF=1` with 100k items in library A and 20k in library B. All chunk 12 targets must still pass. Record the row-level security overhead in `docs/operations/performance.md`.
- **Restore drill:** still passes. It now uses the admin URL.

## Chunk 14: Accounts, OpenID Connect sign-in and roles

**ADRs:** D11.1–D11.3, D11.5, D10.2–D10.3, D10.4 (server command for quotas), D13.1 (role checks).

**Scope**

- **Removed:** the `owner` table, the password login method, setup and login-password pages, `reset-owner-password`, `SETUP_TOKEN` and `AUTH_METHOD`.
- **Schema:**
  - `accounts(id, email, name, created_at, disabled_at, last_library_id)`.
  - `identities(issuer, subject, account_id, created_at)`, unique on `(issuer, subject)`.
  - `memberships(library_id, account_id, role admin|editor|viewer, joined_at)`, primary key `(library_id, account_id)`.
  - `sessions`: `kind` becomes `account | viewer`, with `account_id`.
  - `edit_operations.account_id` (null for earlier entries).
- **Sign-in with `openid-client`** (authorization code with PKCE):
  - **Config:**
    - `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `PUBLIC_URL`. The callback is `${PUBLIC_URL}/api/auth/callback`.
    - `OIDC_SCOPES` defaults to `openid profile email`.
    - `OIDC_SIGNUP_PARAMS` defaults to `screen_hint=signup`, which Auth0 understands. Empty sends nothing.
    - `OIDC_BACKCHANNEL_URL` is optional: server-side calls to the issuer's origin go to this base instead, for Docker setups where the browser and the API reach the provider differently.
  - **Start:** `GET /api/auth/start?intent=signin|signup&next=` stores state, nonce and the PKCE verifier in a 10-minute, HttpOnly, signed cookie.
  - **Callback:**
    - Validates the response.
    - Requires `email_verified === true`. Otherwise it shows an error page explaining that the email must be verified at the provider.
    - Finds the account by `(issuer, subject)`, or creates the account and identity (D11.1). It never matches by email.
    - Creates the app session and redirects to `next`. Only same-origin paths are accepted.
  - **Sign-out:** clears the session, then redirects to the provider's `end_session_endpoint` when the provider has one.
  - **Sign out everywhere:** deletes all of the account's sessions.
- **Guard:** the access levels and `route-roles.ts` as in [the architecture section](#roles-and-route-access).
  - A disabled account gets 401 and its cookie cleared.
  - Scans and original downloads become admin-only (D13.1).
  - The `full` rendering for non-admins (M12): a new derivative kind, generated on first request and cached.
- **Onboarding:**
  - An account with no memberships lands on `/welcome` and can create a library. It's created **pending**, logged (M10), and the account sees `/welcome/pending` until approval.
  - Joining by code arrives in chunk 15. The field is shown but disabled.
- **Server commands** (`node dist/cli.js ...`, admin connection, D11.2):
  - `libraries:pending`, listing ID, name, creator email and age.
  - `libraries:approve <id>`: sets the status, makes the creator admin, and applies the default quota (M11).
  - `libraries:decline <id>`: deletes the library.
  - `libraries:quota <id> <size|unlimited>`.
  - `accounts:disable <email>` and `accounts:enable <email>`. Disabling deletes the account's sessions.
  - `accounts:relink <email> --issuer <url> --subject <sub>`.
  - `libraries:assign-admin <id> <email>`, for upgrades (M9).
  - No command prints library contents.
- **Dev and tests:**
  - **Dex** runs in the dev compose project and in the smoke stack. It's served through Caddy at `/dex`, so its issuer matches the browser's origin, and the API uses `OIDC_BACKCHANNEL_URL=http://dex:5556`.
  - Static users: `alice@example.test`, `bob@example.test`, `carol@example.test`, `dave@example.test`.
  - The Playwright login helper fills in Dex's form and saves storage state per user.
- **Web:**
  - `proxy.ts` sends signed-out visitors to `/signin`, which has "Sign in" and "Create account" buttons.
  - The top bar gets an account menu.
  - Role-aware controls.
- **Docs:** the README's sign-in section (Dex for trying the app, Auth0 for hosting) and its upgrade steps (M9). Update `docs/authentication-and-authorization.md` only if behavior differs.

**Tests**

- **Callback:** rejects a bad state, a nonce mismatch, an unverified email, and an open redirect in `next`.
- **Identity:** the same subject with a changed email keeps the same account, and a new subject with an existing email creates a new account (D11.1).
- **Account state:** a disabled account is refused on its next request.
- **Roles:**
  - The `route-roles.ts` test.
  - A viewer gets 403 on an editor route and an editor gets 403 on an admin route, for one route of each kind.
  - Non-admins get `full` but never `original`.
- **Server commands:** a test for each one (approve, decline, quota, disable, relink, assign-admin), against the database.
- **Playwright:** sign up as a new Dex user, create a library, see pending, approve with the CLI from the test, land in the empty library as admin.

## Chunk 15: Members, library invites and leaving

**ADRs:** D13.1–D13.4, D10.2 (join), D11.3.

**Scope**

- **Schema:**
  - `library_invites(id, library_id, role, code_hash unique, expires_at, max_uses null, uses, created_by, created_at, revoked_at)`.
  - `library_invite_uses(invite_id, library_id, account_id, joined_at)`.
  - Row-level security with the `app.code_hash` lookup.
- **Codes:** the share-code generator (12 characters of Crockford base32, shown as `XXXX-XXXX-XXXX`, stored as a SHA-256 hash). The link is `/join/<code>`, distinct from share links at `/s/i/<code>`.
- **Redeem:** `POST /api/library-invites/redeem` (`account` access, rate-limited 10 per minute per IP and per account). In one transaction it:
  - Locks the invite row.
  - Refuses with a specific reason when the invite is revoked, expired, used up, or its library is pending.
  - Returns success with no change when the account is already a member.
  - Otherwise inserts the membership, increments `uses`, and records the use.
- **`/join/[code]`:**
  - Signed out: redirects to `/api/auth/start?intent=signup&next=/join/<code>`. The provider's page also offers sign-in.
  - After the callback it redeems automatically, then redirects to `/l/<id>`.
  - Errors are shown in plain words.
  - `/welcome` gets a working "Join with a code" field.
- **Library settings → Members** (admin):
  - Members list with name, email, role and joined date. Change role, remove.
  - Invites list with role, expiry, uses out of the limit, and who joined. Revoke.
  - Create invite: role, expiry (1 day, 7 days by default, 30 days or custom), and uses (1 by default, a number, or unlimited). The code and link are shown once, with copy buttons.
- **The last admin rule:** every role change, removal and leave runs in a transaction that locks the library's admin memberships, and refuses to leave zero admins. A deferred constraint trigger backs it up.
- **`/account`:**
  - Every library with its role, and a Leave button with a confirmation dialog. For the last admin the button is disabled, with the explanation (D13.3).
  - Sign out everywhere.
  - The device passwords section arrives in chunk 17.
- **History:** shows who made each change. Earlier entries show "Before accounts".
- **Library switcher** and `last_library_id`.

**Tests**

- **Invite limits:** two concurrent redeems of a single-use invite give exactly one join. Expired, revoked and used-up invites give their reasons. An invite to a pending library is refused. Redeeming as an existing member changes nothing.
- **Access after changes:** a removed member gets 404 on their next request, and a member demoted from editor to viewer gets 403 on their next edit.
- **The last admin rule:** the last admin can't be demoted, removed or leave, including through two concurrent demotions.
- **Leaving:** a member who leaves loses access on their next request, and rejoining needs a new invite.
- **Playwright:** an admin creates a viewer invite. Bob opens the link while signed out, signs in through Dex, and lands in the library with no curation controls. The admin promotes Bob to editor and Bob can curate. Bob leaves from `/account`.

## Chunk 16: Storage backends, sources and quotas

**ADRs:** D12.1, D12.2, D12.4, D12.5, D10.4, D10.5 (storage), D12.6 (M6).

**Scope**

- **Sources:** `sources(id, library_id, kind upload|folder, name, root_path null, created_at)`.
  - Approving a library creates its `upload` source.
  - `cli libraries:attach-folder <id> <path>` attaches a folder below `PHOTOS_SOURCE_DIR` to one library (D12.1). A folder can't be attached to two libraries.
  - The migration turns the existing photos folder into a folder source of the "Photos" library.
  - `files` gets `source_id`, and uniqueness becomes `(source_id, path)`.
- **Folders view:** each source is a top-level folder. The upload source is named "Uploads" (D12.1).
- **Blob stores** as in [the architecture section](#storage).
  - **Config:** `ORIGINALS_STORAGE=local|s3`, `ORIGINALS_DIR`, `DERIVED_STORAGE=local|s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and `S3_FORCE_PATH_STYLE`.
  - **Compose:** a new `originals` volume. MinIO, with a versioned bucket, runs in the dev and smoke stacks. The smoke stack uses S3 through MinIO, and the database tests run the store contract against both backends.
- **Ingest pipeline:**
  - The scanner's per-file work is factored into `ingestFile()`, shared by folder scans and uploads.
  - `ingest.upload` reads the blob, extracts metadata, creates the item (or adds a duplicate path when the library already has that content), queues derivatives, and puts the item in the Inbox (D12.4).
  - Processing failures keep the original, show in library status, and offer Retry (admin).
- **Kept videos (M6):**
  - Video formats (`mov`, `mp4`, `m4v`, `3gp`, `hevc`) are stored as files with `kind = 'unsupported'` and no item. They're counted against the quota and listed in library status as "stored, not yet shown".
  - Files that aren't photos or videos are refused.
- **Quotas:**
  - `used_bytes` counts the distinct blobs a library stores. It's updated in the same transaction as the upload commit, under a row lock on `libraries`.
  - `reserveQuota()` refuses an upload that would exceed the quota before any bytes are stored.
  - Admins and editors see usage in library settings, and get a banner at 90% (D10.4).
- **Trash:** Empty trash lists files only for folder sources (D4.6). Uploaded items are hidden permanently, and their blobs are never removed (D12.2).
- **Testing ingest:** uploads arrive in chunk 17. Here, a test helper and `pnpm dev:upload <library> <files>` feed the pipeline.

**Tests**

- **Store contract**, against `LocalBlobStore` and MinIO:
  - `putIfAbsent` never overwrites, and a concurrent second write loses safely.
  - Range reads work.
  - The source-scanning test finds no delete or overwrite calls on originals.
- **Isolation:** the same file uploaded to two libraries is stored twice and counted twice.
- **Quotas:** an upload refused for quota leaves no blob and no item. `used_bytes` stays right under concurrent uploads.
- **Ingest:** the item lands in the Inbox, with metadata and thumbnails. A duplicate upload adds a path, not an item. A video is stored and counted, with no item.
- **Folders:** a folder attached to library B is scanned only by B's admins. A non-admin gets 403.
- **Benchmarks** with S3 (MinIO) for generated files still pass the chunk 12 targets.
- **Restore drill:** passes. It already covers a folder source; uploads join it in chunk 18.

## Chunk 17: Device passwords and WebDAV phone backup

**ADRs:** D11.4, D12.3, D12.5 (over quota), D12.6.

**Scope**

- **Schema:** `device_passwords(id, account_id, library_id, label, folder_name, secret_hash, created_at, last_used_at, revoked_at)`.
  - The `id` is public: `dp_` followed by 10 characters of base32.
  - The secret is 32 random bytes shown as base32. Only its SHA-256 is stored; with that much entropy, a slow hash adds nothing.
- **`/account` → Device passwords:**
  - Create: a label, and a library chosen from those where the account is editor or admin.
  - Shown once: the server address `${PUBLIC_URL}/dav/`, the username (the ID) and the password, each with a copy button.
  - A list with label, library and last use, plus Revoke.
- **WebDAV at `/dav/`:**
  - **Routing:** Caddy routes it to the API, with no request size limit and long timeouts. The API's body parsing is turned off for this prefix, so uploads stream.
  - **Authentication:** Basic, checked on every request (D11.4):
    - The password is looked up by ID and compared in constant time.
    - Refused when revoked, when the account is disabled, or when the account's role in the library is below editor.
    - Failed attempts are rate-limited per IP.
    - `last_used_at` is updated at most once a minute.
  - **Namespace:** each device sees only its own folder, `Uploads/<folder_name>/`, so two phones' identical file names never collide.
  - **Methods** (M8):

    | Method | Behavior |
    |---|---|
    | `OPTIONS` | `DAV: 1, 2` |
    | `PROPFIND` | Depth 0 or 1 lists folders and files with size, etag and modified time. `Depth: infinity` gets 403 |
    | `HEAD` | Size and etag |
    | `MKCOL` | Records a folder; repeating it is harmless |
    | `PUT` | See below |
    | `LOCK` / `UNLOCK` | No-op tokens |
    | `GET` of a file | 403: upload only |
    | `DELETE`, `MOVE`, `COPY`, `PROPPATCH` | 403 (D12.3) |

  - **PUT:**
    1. Checks `Content-Length` against the quota (`507`).
    2. Streams to a temp file in `DATA_DIR/tmp` while hashing. An aborted upload removes the temp file and records nothing.
    3. Refuses files that aren't photos or videos with `415`.
    4. Answers by what the library already has:

       | Already in the library | Answer |
       |---|---|
       | Same path, same content | `204` |
       | Same path, different content | `403` (no overwrite) |
       | Same content elsewhere | Records the path as a duplicate, `201`, no new item |
       | Neither | `putIfAbsent` the blob, insert the file, queue `ingest.upload`, `201` |

- **README:** a "Phone backup" guide.
  - Creating a device password.
  - PhotoSync settings: WebDAV, server, path `/dav/`, username and password, transferring originals, and auto-transfer triggers.
  - iOS background limits, and what happens with videos and Live Photos (D12.6).
  - Other apps that work.

**Tests**

- **Method matrix:** every row of the table above, plus the namespace check: device A can't list device B's folder.
- **Credentials:** a revoked password is refused straight away. A member demoted to viewer, a member removed, and a disabled account are all refused on the next request.
- **Uploads:**
  - Over quota gives `507`, and nothing is stored.
  - Re-sending a file is idempotent, and an overwrite is refused.
  - A video is kept, and a text file gets `415`.
  - Memory stays flat while a 2 GB upload streams (RSS stays under 50 MB of growth).
- **Real clients in the smoke stack:**
  - `rclone copy` (WebDAV backend, vendor `other`) of the fixture folder, twice. The second run uploads nothing.
  - `cadaver` or `curl` scripts for the refused methods.
  - Playwright: the uploaded photos appear in the Inbox for the library's members.
- **Not automatable:** PhotoSync on a real iPhone. It's listed in the chunk 19 report as a manual check for the owner.

## Chunk 18: Backups that cover uploaded originals

**ADRs:** D12.7, D7.2, D7.3.

**Scope**

- **Database backups:** unchanged, through the admin connection. "Back up now" moves to `cli backup:run` (M5).
- **Protecting originals.** `ORIGINALS_PROTECTION` chooses how:

  | Value | How |
  |---|---|
  | `copy` | Default for local storage. `backup.originals` copies blobs that aren't backed up yet to `BACKUP_DIR/originals/`, with the same keys. It verifies size and hash, never deletes, and retention doesn't apply. Runs after each database backup |
  | `versioning` | Default for S3. `storage.protection-check` runs daily, confirming `GetBucketVersioning` is `Enabled` and the bucket is reachable |
  | `external` | The operator states that replication is handled elsewhere, for providers without versioning, such as R2. Status shows it as not verified by the app |

  The `backup_runs` table gains `originals_copied`, `originals_bytes` and `protection_status`.
- **Status:**
  - Library admins see read-only backup status for the installation (M5): the last database backup, when originals were last protected, and the protection mode.
  - A failing or overdue backup, or protection that's off, shows a banner to admins.
  - The status never reveals other libraries.
- **Restore:**
  - `cli restore` restores the database. With `copy`, it also copies `BACKUP_DIR/originals/` back into an empty originals store and verifies every blob the database references.
  - `docs/operations/restore.md` updated for both storage types.
- **Restore drill:** add a WebDAV upload to the curated sample, then destroy every volume, including originals. After restoring, check that every blob's hash matches and that uploaded items display without re-uploading.

**Tests**

- **Copy job:** incremental, so a second run copies 0. A blob that fails to copy gets an error status and a banner.
- **Versioning check:** against MinIO with versioning on, then off.
- **Restore:** fails loudly if any referenced blob is missing.
- **Restore drill** with local storage. The smoke check with MinIO confirms protection status.

## Chunk 19: Isolation audit, scale, Auth0 and deployment guides

**ADRs:** D10.5, D1.2 (per library), D11.1, D11.5, D10.1.

**Scope**

- **Cross-library audit:**
  - A test walks every library route in `route-roles.ts` with seeded IDs from library B while signed in as a member of A only. It expects `404` with a body that doesn't mention B.
  - The same check runs for media URLs, WebDAV paths, share-code viewer routes (a viewer of A can't fetch B's previews by hash), library invites and device passwords.
  - Error messages and logs at `info` level contain no other library's names or paths.
  - A source test: only `src/cli.ts`, `src/db/migrate.ts` and `src/backups/**` may use `DATABASE_ADMIN_URL`.
- **Scale:**
  - `seed:perf` with 100k items in library A and 100k in B. The chunk 12 targets must pass in A.
  - WebDAV: `rclone` sends 1,000 photos. Record the upload and processing throughput.
  - Results go in `docs/operations/performance.md`.
- **Auth0** (if `.env.auth0` exists): `scripts/check-oidc.sh .env.auth0` checks:
  - Discovery.
  - JWKS.
  - The client's credentials: the token endpoint answers `invalid_grant`, not `invalid_client`, to a dummy code.
  - The issuer's `email_verified` claim support.
  An interactive sign-in through Auth0 is left to the owner, because Auth0's bot protection blocks automated browsers. Its steps go in the report.
- **Docs:**
  - **README deployment guides:**
    - A home server: local storage, bundled Postgres, and an identity provider. Auth0's free tier, or a self-hosted one; Dex config shown.
    - A cloud server: S3, R2 or B2, managed Postgres, and Auth0.
  - **Auth0 setup:** application type, callback and logout URLs, requiring email verification, enabling a second factor (D11.5) and the sign-up screen.
  - **Configuration:** a reference table of every environment variable.
  - **Updates:** `docs/authentication-and-authorization.md` and `docs/operations/restore.md`, wherever the build differs.
- **Security review:** run `/security-review` over the whole change set from chunk 13 on. Fix what it confirms, and log anything deferred.

**Tests:** the audit tests above. Everything from chunks 13–18 still passes, along with the perf smoke run and the restore drill.

**Report to the owner** at the end of the run:
- Each chunk's commit.
- The manual checks left:
  - Auth0 sign-in.
  - PhotoSync from an iPhone.
  - Enabling a second factor in the provider.
- Every M-default that was relied on.
- Every new entry in `decisions-log.md`.

## Not in this plan

Each of these needs a decision first, or is out of scope:

- **Open questions in ADR-0010 and ADR-0013:**
  - Notifications of pending libraries, beyond the log line (M10).
  - Deleting a library and its originals.
  - Taking a whole library elsewhere.
  - Who owns share codes after their creator leaves.
- **Open question in ADR-0011:** whether library admins can require a second factor of their members.
- **Library settings for editors**, if M4 should be relaxed. The decision belongs in ADR-0013.
- **Browser upload and importers** (D1.6, D1.7).
- **Showing video and Live Photos** (ADR-0008). Videos are only stored here (M6).
- **Billing, Kubernetes manifests and CI.**
