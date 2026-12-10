# Implementation plan: multi-user service

This plan takes the app from a single-owner app (chunks 1–12, all committed) to the multi-user service in ADR-0010 to ADR-0013. It is written so that one agent run can work through it top to bottom without stopping to ask.

The ADRs are the source of truth for behavior. `docs/authentication-and-authorization.md` summarizes roles and abilities. This plan decides *how* and *in what order*. If the plan and an ADR ever conflict, the ADR wins: log the conflict (see [Run rules](#run-rules)) and follow the ADR.

## Contents

- [Starting state](#starting-state)
- [Before the run](#before-the-run)
- [Decisions made for this run](#decisions-made-for-this-run)
- [Run rules](#run-rules)
- [Cross-cutting architecture](#cross-cutting-architecture)
- Chunks
  - [13. Libraries and database-enforced isolation](#chunk-13-libraries-and-database-enforced-isolation)
  - [14. Accounts, Auth0 sign-in, roles and server actions](#chunk-14-accounts-auth0-sign-in-roles-and-server-actions)
  - [15. Members, library invites and leaving](#chunk-15-members-library-invites-and-leaving)
  - [16. Object storage, sources and quotas](#chunk-16-object-storage-sources-and-quotas)
  - [17. Device passwords and WebDAV phone backup](#chunk-17-device-passwords-and-webdav-phone-backup)
  - [18. Protecting originals, backup problems and restore](#chunk-18-protecting-originals-backup-problems-and-restore)
  - [19. Isolation audit, scale and deployment guides](#chunk-19-isolation-audit-scale-and-deployment-guides)
- [Not in this plan](#not-in-this-plan)

## Starting state

- Chunks 1–12 of `docs/plan/implementation-plan.md` are committed. Each chunk is deployable on its own, and that stays true for every chunk here.
- The app has **never been deployed and holds no data** (M9).
- What exists:
  - **`apps/api`:** Fastify, Zod → OpenAPI, Drizzle (`src/db/schema.ts`), pg-boss worker, CLI (`src/cli.ts`).
  - **Auth:** `src/auth/plugin.ts`. Routes default to `owner` access, a built-in password method exists, and share codes have viewer sessions.
  - **Backups:** `pg_dump` to a local folder, with a Settings → Backups page and a banner.
  - **`apps/web`:** Next.js App Router. Owner pages live in `app/(owner)/`, and viewer pages in `app/s/`.
  - **Tests:** `pnpm test`, `pnpm test:db`, Playwright, `scripts/check.sh --smoke`, `scripts/restore-drill.sh`, and the 100k benchmarks (`pnpm seed:perf`, `pnpm bench`).

## Before the run

**Required from chunk 14 on** (M3). Without it, the run completes chunk 13, stops, and says so.

1. **The Auth0 application:** a *Regular Web Application* in your Auth0 tenant.
   - Allowed callback URLs: `http://localhost:3000/api/auth/callback, http://localhost:18080/api/auth/callback`.
   - Allowed logout URLs: `http://localhost:3000/, http://localhost:18080/`.
   - The `Username-Password-Authentication` database connection must be enabled for it, with sign-ups allowed.
2. **A management application:** a *Machine to Machine* application authorized for the Auth0 Management API, with the scopes `read:users`, `create:users`, `update:users` and `delete:users`. The tests use it to create verified test users and delete them afterwards.
3. **Bot detection and CAPTCHA turned off** for this tenant (Security → Attack Protection), so Playwright can use the sign-in page. Use a tenant for development, not one with real users.
4. **The file `.env.auth0`** in the repo root. It's ignored by git. It holds:
   ```sh
   OIDC_ISSUER=https://<tenant>.<region>.auth0.com/
   OIDC_CLIENT_ID=...
   OIDC_CLIENT_SECRET=...
   AUTH0_MGMT_CLIENT_ID=...
   AUTH0_MGMT_CLIENT_SECRET=...
   ```

The run also needs internet access from chunk 14 on.

## Decisions made for this run

The owner reviewed these. Rows marked with an ADR are settled there.

| # | Question | Decision |
|---|---|---|
| M1 | How does a request say which library it's for? | **In the URL.** API: `/api/libraries/:libraryId/...`. Web: `/l/:libraryId/...`. |
| M2 | How is isolation enforced by the database (D10.5)? | **Postgres row-level security.** The API and worker connect as a role without `BYPASSRLS`. Each unit of work runs in a transaction that sets `app.library_id` and `app.account_id` with `set_config(..., true)`. Only the CLI, migrations and backups use the table-owner connection. |
| M3 | Identity provider for development and tests | **Real Auth0, always**: in development, in the smoke stack and in Playwright. Test users are created through the Management API and deleted after each run. Unit tests of the callback's validation use an in-process stub of the token endpoint, since Auth0 can't be made to send a bad nonce. |
| M4 | Who changes library settings? | **Admins only.** ADR-0013, D13.1. |
| M5 | Backups | **Server commands only** (ADR-0012, D12.7). Scheduled backups still run, configured by the deployment. The Settings → Backups page and the backup banner are removed. Libraries have no backup settings. |
| M6 | D12.6 (keep videos the app can't show yet) is Proposed | **Build it.** Videos are stored, hidden and counted against the quota. |
| M7 | Where do files live? | **Everything in object storage** (ADR-0012, D12.5): originals, thumbnails, previews and backups. No app container writes to disk. They run with a read-only root filesystem and only an in-memory `/tmp`. MinIO is the S3 store in the dev and smoke stacks, and is bundled in Compose for home installs, overridable like Postgres. |
| M8 | WebDAV details (D12.3, D11.4: upload-only) | GET of file contents is refused, while PROPFIND and HEAD are allowed. LOCK/UNLOCK are accepted as no-ops. The username is the device password's public ID. |
| M9 | Existing installs and data | **None to carry.** Migrations add `NOT NULL` columns with no backfill. Reset dev and smoke databases (and MinIO buckets) when needed. |
| M10 | How the server operator learns of pending work | **A `server_actions` table with a status column** (ADR-0011, D11.2), listed by `cli actions`. |
| M11 | Default quota | `DEFAULT_LIBRARY_QUOTA`, e.g. `200GB`. Empty means unlimited. Applied at approval. Over quota, WebDAV answers `507 Insufficient Storage`. |
| M12 | Downloads | **Every member downloads originals** (ADR-0013, D13.1). Full-resolution viewing uses the original, so there's no extra full-size rendering. Share-code viewers never download (D6.4). |
| M13 | Share codes (D9.3–D9.5 still Proposed) | **Built behind `SHARING_ENABLED=false`.** Editors and admins manage them. |
| M14 | Commit policy | One commit per chunk on `main` after its checks pass. Don't push. |

## Run rules

1. **Before each chunk:** read the ADRs it cites, in full.
2. **Definition of done for every chunk.** Run, in this order:
   ```sh
   pnpm format && pnpm typecheck && pnpm test && pnpm test:db && pnpm build
   ./scripts/check.sh --smoke     # Docker stack end to end: Auth0 from chunk 14, MinIO from chunk 16
   ```
   Everything must pass. Then commit (M14) with a message that names the chunk and the ADR decisions it implements. Chunks 13, 16 and 19 also run `SMOKE_PERF=1 ./scripts/check.sh --smoke`. Chunks 16 and 18 also run `scripts/restore-drill.sh`.
3. **Ambiguity:** pick the option most consistent with the ADRs, record it in `docs/plan/decisions-log.md` (date, chunk, question, choice, why), and keep going. If something truly is a *product* decision the ADRs don't cover, write it as a **Proposed** decision in a new ADR, and build the conservative option.
4. **ADR rules (CLAUDE.md):**
   - At most 1000 words each.
   - No versions or releases.
   - No change-note wording.
   - Supersede an accepted decision rather than rewriting it, and mark the old heading `(Superseded by ADR-NNNN)`.
5. **API changes:** run `pnpm gen:api` and commit the regenerated client. Every new library route declares its role explicitly (see [Roles](#roles-and-route-access)).
6. **Schema changes:** edit `schema.ts`, then run `pnpm db:generate --name <topic>`. Never edit a committed migration. **Every new table that holds library data gets `library_id` and a row-level security policy in the same migration.** The catalog test from chunk 13 fails otherwise.
7. **Originals are never modified (D2.1, D12.2).**
   - No code path writes under `PHOTOS_SOURCE_DIR`.
   - Originals are written once, with put-if-absent, and never overwritten or deleted.
   - A source-scanning test enforces both.
8. **Auth0 hygiene:**
   - Test users are named `photos-test+<run-id>-<name>@example.com`.
   - They're deleted in global teardown. A `pnpm auth0:cleanup` script removes any left behind by a crashed run.
   - Never print secrets in logs or reports.
   - Check `git status` before every commit, so `.env.auth0` and any credentials stay out of git.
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
- **Installation tables** have no row-level security and never hold library contents: `app_meta`, `backup_runs`, `sessions`, `identities` and the pg-boss tables.
- **`server_actions`** is installation-level and holds a library's ID where an action concerns one:
  - `photos_app` gets `INSERT` only, so it can raise actions but never list them. The CLI reads and resolves them as the owner.
  - The catalog test lists it as the one deliberate exception to the `library_id` rule.
- **Database roles:**

  | Role | Used by | Rights |
  |---|---|---|
  | Owner (`DATABASE_ADMIN_URL`) | migrations, CLI, backup job | Owns the tables. Bypasses row-level security only because these connect as it |
  | `photos_app` (`DATABASE_URL`) | API and worker | `NOSUPERUSER NOBYPASSRLS`. DML only, no DDL |

  - The migrate step creates or updates `photos_app` from `APP_DB_PASSWORD`, unless `DATABASE_URL` is given explicitly for a managed database.
  - Postgres superusers bypass row-level security whatever the policy says. A test asserts the app role isn't one.
- **Scoped work:** `withLibrary(libraryId, accountId, fn)` (`src/db/scope.ts`) opens a transaction, sets the settings, and runs `fn(tx)`.
  - Library routes, worker jobs and WebDAV writes all go through it. Services are created per unit of work, e.g. `createBrowse(tx)`.
  - Media routes look up the item inside the scope, then stream the object after the transaction ends.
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
- **A missing library and a library you don't belong to both answer `404 not_found`** (D10.5).
- **`src/auth/route-roles.ts`** holds the expected access of every route. A test compares it with the registered routes, and fails on any route that's missing or different.

| Access | Routes |
|---|---|
| `library:viewer` | browse, timeline, search, folders, albums (read), item detail, thumbnails, previews, originals (view and download), counts, history (read), library health banners |
| `library:editor` | edits, bulk edits, undo, triage, albums (write), trash, restore, empty trash, forget missing, share codes, storage usage |
| `library:admin` | scans, library settings, members, roles, library invites, retrying failed processing |
| `account` | `/api/me`, create library, redeem library invite, leave library, device passwords, sign out everywhere |

There are no backup or installation status routes at all (M5). Library health banners cover only that library: an indexed folder that can't be read, and processing that has stalled.

### Storage

- **Interface:** `BlobStore` (`src/storage/blob-store.ts`), implemented once, as `S3BlobStore`, using `@aws-sdk/client-s3` and `@aws-sdk/lib-storage`. It works with AWS S3, R2, B2 and MinIO.
- **Operations:**
  - `putIfAbsent(key, stream)` uses `IfNoneMatch: '*'`.
  - `putStaged(stream)` uploads to `staging/<uuid>` as multipart while hashing, and returns the hash and size. Callers then `promote(stagingKey, finalKey)`, a server-side copy with `IfNoneMatch: '*'` that deletes the staging object afterwards.
  - `get(key, range?)`, `head(key)` and `list(prefix)`.
  - There's no delete for originals. Only `staging/`, `derived/` and backup retention can be deleted, which the source-scanning test checks.
- **Buckets and keys:**

  | What | Key | Where |
  |---|---|---|
  | Originals | `originals/<libraryId>/<hh>/<sha256>` | `S3_BUCKET` |
  | Generated files | `derived/<libraryId>/<hh>/<sha256>-<kind>.webp` | `S3_BUCKET` |
  | Staging | `staging/<uuid>` | `S3_BUCKET`, with a lifecycle rule expiring objects after a day |
  | Database backups | `db/<timestamp>.dump` | `BACKUP_S3_BUCKET` (a separate bucket, D12.7) |
  | Copied originals | `originals/...`, with the same keys | `BACKUP_S3_BUCKET`, when protection is `copy` |

  Keys are content-addressed per library, so libraries never share storage (D10.5).
- **Config:** `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, and the same for `BACKUP_S3_*`, each defaulting to the main value except the bucket.
- **Nothing on disk:**
  - Metadata extraction and thumbnail generation work from streams and memory buffers.
  - When an extraction tool can only read a file, the object is written to the in-memory `/tmp` (tmpfs, capped at 512 MB) and removed straight away.
  - `pg_dump` streams to S3, and `pg_restore` reads from it.

### Background jobs

- Every library job carries `libraryId`, and its handler runs inside `withLibrary`.
- Singleton keys are per library, e.g. `scan:<libraryId>:<sourceId>`.
- New queues: `ingest.upload` (16), `backup.originals` (18) and `storage.protection-check` (18).

### Web

- **Library pages** move from `app/(owner)/...` to `app/(app)/l/[libraryId]/...`.
- **Library context:** `LibraryProvider` exposes `libraryId` and `role`. URL helpers take the library from it, and controls the role can't use aren't rendered.
- **Account-level pages:**
  - `/welcome`: create or join.
  - `/join/[code]`.
  - `/account`: libraries, leave, device passwords, sign out everywhere.
  - `/` redirects to the last library used, or to `/welcome`.
- **Navigation:** the top bar gains a library switcher and an account menu.

## Chunk 13: Libraries and database-enforced isolation

**ADRs:** D10.1, D10.2 (data model only), D10.5. The single-owner sign-in keeps working until chunk 14, so this chunk is deployable on its own.

**Scope**

- **`libraries` table:** `(id, name, status pending|approved, created_by_account_id null, quota_bytes null, used_bytes default 0, created_at, approved_at)`.
- **Migration:**
  - Adds `library_id NOT NULL` to every tenant table (M9).
  - Makes unique keys composite: tags and people `(library_id, name_key)`, `folders (library_id, path)`, `files (library_id, path)`, derivatives primary key `(library_id, content_hash, kind)`, settings primary key `(library_id, key)`.
  - Rebuilds the listing and count indexes with `library_id` leading.
- **Row-level security** as in [the architecture section](#tenant-tables-and-row-level-security): the `photos_app` role, and `DATABASE_ADMIN_URL` for migrations, CLI and backups. Compose and `.env.example` updated, and `migrate` creates the role.
- **Scoping:**
  - `withLibrary()`.
  - Every service is refactored to take the scoped transaction.
  - Library routes move under `/api/libraries/:libraryId` (M1).
  - The worker and scanner take `libraryId`, and scan singletons are per library.
- **Generated files** are written under `derived/<libraryId>/...`. They're still on local disk until chunk 16.
- **Share codes:** viewer sessions run in the invite's library scope.
- **Interim access:** first-run setup also creates one approved library, and the single owner is treated as its admin. Chunk 14 replaces both.
- **Web:** pages move to `/l/[libraryId]/...` behind `LibraryProvider`, and `/` redirects to the one library.
- **`seed:perf`:** takes `--library`. With `--second-library N` it also seeds another library.

**Tests**

- **Catalog test:**
  - Every table with a `library_id` column, except `server_actions` once it exists, has `relrowsecurity` and `relforcerowsecurity`, and a policy using `app.library_id`.
  - `photos_app` is not a superuser and lacks `BYPASSRLS`.
- **Two-library database test:**
  - Each service, given a transaction scoped to library A, returns only A's rows.
  - A raw `select count(*)` on every tenant table, as `photos_app` with no library set, returns 0.
  - Inserting a row with another library's ID fails the `with check` clause.
- **Existing tests:** all pass, rewritten to the new URLs.
- **Benchmarks:** `SMOKE_PERF=1` with 100k items in library A and 20k in library B. All chunk 12 targets must pass. Record the row-level security overhead in `docs/operations/performance.md`.
- **Restore drill:** passes, using the admin URL.

## Chunk 14: Accounts, Auth0 sign-in, roles and server actions

**ADRs:** D11.1–D11.3, D11.5, D10.2–D10.4, D13.1, D12.7 (backups are server commands).

**Scope**

- **Removed:**
  - The `owner` table, the password login method, setup and login-password pages, `reset-owner-password`, `SETUP_TOKEN` and `AUTH_METHOD`.
  - The Settings → Backups page, the backup banner, and the backup and installation status routes (M5).
- **Schema:**
  - `accounts(id, email, name, created_at, disabled_at, last_library_id)`.
  - `identities(issuer, subject, account_id, created_at)`, unique on `(issuer, subject)`.
  - `memberships(library_id, account_id, role admin|editor|viewer, joined_at)`, primary key `(library_id, account_id)`.
  - `sessions`: `kind` becomes `account | viewer`, with `account_id`.
  - `edit_operations.account_id NOT NULL`.
  - `server_actions(id, kind library_approval|backup_problem, library_id null, summary, status open|done|declined, created_at, resolved_at, resolved_by)` (D11.2).
- **Sign-in with `openid-client`** (authorization code with PKCE), generic OpenID Connect and tested against Auth0 (M3):
  - **Config:**
    - `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `PUBLIC_URL`. The callback is `${PUBLIC_URL}/api/auth/callback`.
    - `OIDC_SCOPES` defaults to `openid profile email`.
    - `OIDC_SIGNUP_PARAMS` defaults to `screen_hint=signup`.
  - **Start:** `GET /api/auth/start?intent=signin|signup&next=` stores state, nonce and the PKCE verifier in a 10-minute, HttpOnly, signed cookie.
  - **Callback:**
    - Validates the response.
    - Requires `email_verified === true`. Otherwise it shows a page explaining that the email must be verified first, with a "Try again" button.
    - Finds the account by `(issuer, subject)`, or creates the account and identity (D11.1). It never matches by email.
    - Creates the app session and redirects to `next`. Only same-origin paths are accepted.
  - **Sign-out:** clears the session, then redirects to the provider's logout endpoint (`end_session_endpoint`, or Auth0's `/v2/logout` with `returnTo`).
  - **Sign out everywhere:** deletes all of the account's sessions.
- **Guard and roles:** the access levels and `route-roles.ts` as in [the architecture section](#roles-and-route-access).
  - A disabled account gets 401 and its cookie cleared.
  - Scans and library settings are admin-only. Originals can be viewed and downloaded by every member, with a "Download" action in the viewer that serves `attachment` (M12).
- **Onboarding:**
  - An account with no memberships lands on `/welcome` and can create a library. It's created **pending**, which raises a `library_approval` server action, and the account sees `/welcome/pending` until approval.
  - Joining by code arrives in chunk 15. The field is shown but disabled.
- **Server commands** (`node dist/cli.js ...`, admin connection, D11.2, D12.7):
  - `actions [--all]` lists open actions oldest first: kind, status, summary, age. `--all` adds resolved ones.
  - `libraries:approve <id>` sets the status, makes the creator admin, applies the default quota (M11), and marks the action done.
  - `libraries:decline <id>` deletes the library and marks the action declined.
  - `libraries:quota <id> <size|unlimited>`.
  - `accounts:disable <email>` and `accounts:enable <email>`. Disabling deletes the account's sessions.
  - `accounts:relink <email> --issuer <url> --subject <sub>`.
  - `backup:run`, `backup:status` and `restore`, the existing backup code exposed as commands.
  - `status`: worker heartbeat, queues and storage reachability. This replaces the status page.
  - No command prints library contents.
- **Auth0 test support:**
  - `apps/web/e2e/auth0.ts` creates verified users through the Management API: alice, bob, carol and dave, plus a fresh one per sign-up test.
  - It signs in through Auth0's Universal Login form and saves storage state per user.
  - Global teardown deletes the users. `pnpm auth0:cleanup` deletes any left behind.
  - Dev and smoke read `.env.auth0`.
- **Web:**
  - `proxy.ts` sends signed-out visitors to `/signin`, which has "Sign in" and "Create account" buttons.
  - The top bar gets an account menu.
  - Role-aware controls.
- **Docs:** the README's sign-in section, with Auth0 setup. Update `docs/authentication-and-authorization.md` only if behavior differs.

**Tests**

- **Callback** (unit, with an in-process token stub per M3): rejects a bad state, a nonce mismatch, an unverified email, and an open redirect in `next`.
- **Identity:** the same subject with a changed email keeps the same account, and a new subject with an existing email creates a new account (D11.1).
- **Account state:** a disabled account is refused on its next request.
- **Roles:**
  - The `route-roles.ts` test.
  - A viewer gets 403 on an editor route and an editor gets 403 on an admin route, for one route of each kind.
  - A viewer can download an original.
- **Server commands and actions:**
  - A test for each command, against the database.
  - Creating a library raises one open action. Approving marks it done, declining marks it declined.
  - `photos_app` can't `SELECT` from `server_actions`.
- **Playwright with Auth0:**
  - Sign up with a new user through "Create account". The app refuses the unverified email; the test verifies it through the Management API and tries again, and the account is created.
  - Create a library, see pending, approve with the CLI, and land in the empty library as admin.
  - Sign out, then sign in again.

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
  - Signed out: redirects to `/api/auth/start?intent=signup&next=/join/<code>`. Auth0's page also offers sign-in.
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
- **History:** shows who made each change.
- **Library switcher** and `last_library_id`.

**Tests**

- **Invite limits:** two concurrent redeems of a single-use invite give exactly one join. Expired, revoked and used-up invites give their reasons. An invite to a pending library is refused. Redeeming as an existing member changes nothing.
- **Access after changes:** a removed member gets 404 on their next request, and a member demoted from editor to viewer gets 403 on their next edit.
- **The last admin rule:** the last admin can't be demoted, removed or leave, including through two concurrent demotions.
- **Leaving:** a member who leaves loses access on their next request, and rejoining needs a new invite.
- **Playwright with Auth0:** Alice creates a viewer invite. Bob opens the link while signed out, signs in, and lands in the library with no curation controls, but can download an original. Alice promotes Bob to editor and Bob can curate. Bob leaves from `/account`.

## Chunk 16: Object storage, sources and quotas

**ADRs:** D12.5, D12.1, D12.2, D12.4, D10.4, D10.5 (storage), D12.6 (M6).

**Scope**

- **Storage:** `S3BlobStore` as in [the architecture section](#storage).
  - Generated files move to S3. `DATA_DIR` is deleted from config and Compose.
  - Database backups stream to `BACKUP_S3_BUCKET`, with retention deleting old dumps there. `BACKUP_DIR` is removed.
  - App containers run with `read_only: true` and a tmpfs `/tmp` (M7).
- **MinIO:**
  - Bundled in Compose with its own volume, overridable by `S3_ENDPOINT`, like Postgres.
  - An init container creates both buckets, turns on versioning, and adds the staging lifecycle rule.
  - It's used by the dev stack, the smoke stack and `test:db`.
- **Sources:** `sources(id, library_id, kind upload|folder, name, root_path null, created_at)`.
  - Approving a library creates its `upload` source.
  - `cli libraries:attach-folder <id> <path>` attaches a folder below `PHOTOS_SOURCE_DIR` to one library (D12.1). A folder can't be attached to two libraries.
  - `files` gets `source_id`, and uniqueness becomes `(source_id, path)`.
- **Folders view:** each source is a top-level folder. The upload source is named "Uploads" (D12.1).
- **Ingest pipeline:**
  - The scanner's per-file work is factored into `ingestFile()`, shared by folder scans and uploads.
  - `ingest.upload` streams the object, extracts metadata, creates the item (or adds a duplicate path when the library already has that content), queues derivatives, and puts the item in the Inbox (D12.4).
  - Processing failures keep the original, show in the library's health banner, and offer Retry (admin).
- **Kept videos (M6):**
  - Video formats (`mov`, `mp4`, `m4v`, `3gp`, `hevc`) are stored as files with `kind = 'unsupported'` and no item. They're counted against the quota and listed as "stored, not yet shown".
  - Files that aren't photos or videos are refused.
- **Quotas:**
  - `used_bytes` counts the distinct objects a library stores. It's updated in the same transaction as the upload commit, under a row lock on `libraries`.
  - `reserveQuota()` refuses an upload that would exceed the quota before it's promoted.
  - Admins and editors see usage in library settings, and get a banner at 90% (D10.4).
- **Trash:** Empty trash lists files only for folder sources (D4.6). Uploaded items are hidden permanently, and their objects are never removed (D12.2).
- **Testing ingest:** uploads arrive in chunk 17. Here, a test helper and `pnpm dev:upload <library> <files>` feed the pipeline.

**Tests**

- **Store contract**, against MinIO:
  - `putIfAbsent` and `promote` never overwrite, and a concurrent second write loses safely.
  - Range reads work, and an abandoned staged upload leaves nothing outside `staging/`.
  - The source-scanning test finds no delete calls on `originals/`.
- **No disk writes:** the full smoke stack passes with read-only containers.
- **Isolation:** the same file uploaded to two libraries is stored twice and counted twice.
- **Quotas:** an upload refused for quota leaves no original and no item. `used_bytes` stays right under concurrent uploads.
- **Ingest:** the item lands in the Inbox, with metadata and thumbnails. A duplicate upload adds a path, not an item. A video is stored and counted, with no item.
- **Folders:** a folder attached to library B is scanned only by B's admins. Anyone else gets 403 or 404.
- **Benchmarks:** the chunk 12 targets still pass with thumbnails served from MinIO.
- **Restore drill:** passes, with the database dump in the backup bucket.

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
  - **Routing:** Caddy routes it to the API, with no request size limit and long timeouts. The API's body parsing is turned off for this prefix, so uploads stream straight to S3 staging.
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
    2. Streams to S3 staging while hashing. An aborted upload leaves only a staging object, which expires.
    3. Refuses files that aren't photos or videos with `415`.
    4. Answers by what the library already has:

       | Already in the library | Answer |
       |---|---|
       | Same path, same content | `204` |
       | Same path, different content | `403` (no overwrite) |
       | Same content elsewhere | Records the path as a duplicate, `201`, no new item |
       | Neither | Promotes the staged object, inserts the file, queues `ingest.upload`, `201` |

- **README:** a "Phone backup" guide.
  - Creating a device password.
  - PhotoSync settings: WebDAV, server, path `/dav/`, username and password, transferring originals, and auto-transfer triggers.
  - iOS background limits, and what happens with videos and Live Photos (D12.6).
  - Other apps that work.

**Tests**

- **Method matrix:** every row of the table above, plus the namespace check: device A can't list device B's folder.
- **Credentials:** a revoked password is refused straight away. A member demoted to viewer, a member removed, and a disabled account are all refused on the next request.
- **Uploads:**
  - Over quota gives `507`, and nothing is promoted.
  - Re-sending a file is idempotent, and an overwrite is refused.
  - A video is kept, and a text file gets `415`.
  - Memory stays flat while a 2 GB upload streams (RSS stays under 50 MB of growth), and nothing is written to disk.
- **Real clients in the smoke stack:**
  - `rclone copy` (WebDAV backend, vendor `other`) of the fixture folder, twice. The second run uploads nothing.
  - `curl` scripts for the refused methods.
  - Playwright: the uploaded photos appear in the Inbox for the library's members.
- **Not automatable:** PhotoSync on a real iPhone. It's listed in the final report as a manual check.

## Chunk 18: Protecting originals, backup problems and restore

**ADRs:** D12.7, D11.2, D7.2, D7.3.

**Scope**

- **Protecting originals.** `ORIGINALS_PROTECTION` chooses how:

  | Value | How |
  |---|---|
  | `versioning` | The default. `storage.protection-check` runs daily, confirming that versioning is `Enabled` on `S3_BUCKET` and the bucket is reachable |
  | `copy` | `backup.originals` copies originals that aren't backed up yet to `BACKUP_S3_BUCKET`, with the same keys. It verifies size and checksum, never deletes, and retention doesn't apply. Runs after each database backup |
  | `external` | The operator states that replication is handled elsewhere, for providers without versioning, such as R2. `backup:status` shows it as not verified by the app |

  The `backup_runs` table gains `originals_copied`, `originals_bytes` and `protection_status`.
- **Backup problems** (D11.2):
  - A failed backup, one overdue by more than 26 hours, a failed copy, or versioning found off, raises a `backup_problem` server action. Repeats of the same problem don't raise another while one is open.
  - The next success resolves it as done.
  - `backup:status` shows the last database backup, the protection mode, and when originals were last protected.
- **Restore:**
  - `cli restore <dump>` restores the database from the backup bucket. With `copy`, `cli restore --originals` copies the backup bucket's originals into an empty `S3_BUCKET`.
  - Either way, it then verifies that every object the database references exists, and reports any that don't.
  - `docs/operations/restore.md` is rewritten for object storage.
- **Restore drill:** add a WebDAV upload to the curated sample, then destroy the stack, including Postgres and the MinIO data bucket (the backup bucket survives). Restore with `copy` protection. Check every object's checksum, and that uploaded items display without re-uploading and thumbnails regenerate.

**Tests**

- **Copy job:** incremental, so a second run copies 0. A failed copy raises one server action, and the next success resolves it.
- **Versioning check:** against MinIO with versioning on, then off. Off raises an action.
- **Restore:** fails loudly if any referenced object is missing.
- **Restore drill:** passes.

## Chunk 19: Isolation audit, scale and deployment guides

**ADRs:** D10.5, D1.2 (per library), D11.5, D10.1, D12.5.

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
- **Docs:**
  - **README deployment guides:**
    - A home server: bundled Postgres and MinIO, and Auth0.
    - A cloud server: managed Postgres, S3, R2 or B2 (with the right `ORIGINALS_PROTECTION` for each), and Auth0.
  - **Auth0 setup:** application type, callback and logout URLs, requiring email verification, enabling a second factor (D11.5) and the sign-up screen.
  - **Configuration:** a reference table of every environment variable.
  - **Server commands:** a page listing every one, `docs/operations/server-commands.md`.
  - **Updates:** `docs/authentication-and-authorization.md` and `docs/operations/restore.md`, wherever the build differs.
- **Security review:** run `/security-review` over the whole change set from chunk 13 on. Fix what it confirms, and log anything deferred.

**Tests:** the audit tests above. Everything from chunks 13–18 still passes, along with the perf smoke run and the restore drill.

**Report to the owner** at the end of the run:
- Each chunk's commit.
- The manual checks left:
  - PhotoSync from an iPhone.
  - Enabling a second factor in Auth0.
  - Turning bot detection back on for any tenant with real users.
- Every new entry in `decisions-log.md`.

## Not in this plan

Each of these needs a decision first, or is out of scope:

- **Open questions in ADR-0010 and ADR-0013:**
  - Deleting a library and its originals.
  - Taking a whole library elsewhere.
  - Who owns share codes after their creator leaves.
  - Download quotas.
- **Open questions in ADR-0011:**
  - Whether library admins can require a second factor of their members.
  - Whether server actions send notifications.
- **Browser upload and importers** (D1.6, D1.7).
- **Showing video and Live Photos** (ADR-0008). Videos are only stored here (M6).
- **Billing, Kubernetes manifests and CI.**
