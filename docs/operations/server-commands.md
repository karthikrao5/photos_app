# Server commands

Whoever runs the server manages the installation with these commands (ADR-0011, D11.2). They use the database's table owner (`DATABASE_ADMIN_URL`) and run in the API image:

```sh
docker compose exec api node dist/cli.js <command>      # a running stack
docker compose run --rm --no-deps worker node dist/cli.js <command>   # e.g. during a restore
pnpm --filter @photos/api cli <command>                 # development
```

`node dist/cli.js help` lists them. No command shows what's in a library: photos, names, tags or albums.

## Server actions

Things waiting for whoever runs the server are recorded as **server actions** (`server_actions`), each open, done or declined. Two kinds exist:

| Kind | Raised when | Resolved by |
|---|---|---|
| `library_approval` | Someone asks for a new library (ADR-0010, D10.3) | `libraries:approve` (done) or `libraries:decline` (declined) |
| `backup_problem` | A database backup fails or is more than 26 hours old; uploaded originals couldn't be copied, or versioning is off (ADR-0012, D12.7) | The next success, automatically. One open action per problem: repeats don't add more |

`status` shows how many are open, so a monitoring check can run it.

## Commands

| Command | What it does |
|---|---|
| `actions [--all]` | Server actions waiting on you, oldest first. `--all` adds resolved ones |
| `libraries:approve <library-id>` | Approves a pending library: its creator becomes its admin, it gets `DEFAULT_LIBRARY_QUOTA` and an Uploads folder |
| `libraries:decline <library-id>` | Declines a pending library: the request is removed, and its creator can ask again |
| `libraries:quota <library-id> <size\|unlimited>` | Changes a library's storage quota (`200GB`, `1TiB`, `unlimited`). Storage use counts uploaded originals, once per content |
| `libraries:analysis-allowance <library-id> <count\|unlimited>` | Changes a library's photo analyses per calendar month (ADR-0015, D15.5). Waiting photos are queued within the hour |
| `places:load [--force]` | Loads the GeoNames place files and names every photo's location again (ADR-0016, D16.3). The migrate step runs it; files already loaded are skipped unless `--force` |
| `libraries:attach-folder <library-id> <folder>` | Indexes a folder under the photos root (`/photos` in Docker; `/` for the whole root) in one library, read-only (ADR-0012, D12.1). A library has at most one folder, and a folder belongs to one library |
| `accounts:disable <email\|account-id>` | Disables an account: it's signed out everywhere, its device passwords stop working, and it can't sign in |
| `accounts:enable <email\|account-id>` | Lets a disabled account in again |
| `accounts:relink <email\|account-id> --issuer <url> --subject <sub>` | Moves an account to another identity at the provider: a new provider, or a person who lost access to their login (ADR-0011, D11.1) |
| `backup:run` | Backs up the database now, then protects uploaded originals (`ORIGINALS_PROTECTION`). The worker runs it; the command waits for the result |
| `backup:status` | Backup health, the originals protection mode and when originals were last protected, and recent runs |
| `backup:list` | The database dumps in the backup bucket, newest first: the names `restore` takes |
| `backup:verify <name>` | Reads a dump back from the backup bucket and checks its SHA-256 against the one recorded when it was made |
| `restore <name> [--force] [--originals]` | Restores a database backup, then applies migrations. Refuses over existing library data unless `--force`. `--originals` copies uploaded originals back from the backup bucket. Then checks that every uploaded original exists, and fails if any is missing. See [restore.md](restore.md) |
| `storage:init` | Creates the buckets if needed, with versioning and the clean-up rules (ADR-0012, D12.5). The migrate step runs it |
| `status` | Database, worker, photos root, object storage, backups and open server actions |

## Development only

These aren't in the image; they run from a checkout against the dev database (`pnpm …`):

| Command | What it does |
|---|---|
| `pnpm dev:upload [--library <id>] <file>…` | Feeds files through the upload pipeline, as an upload would |
| `pnpm seed:perf [--library <id>] [--count N] [--reset]` | Adds (or removes) 100,000 seeded photos for scale checks |
| `pnpm bench [--library <id>]` | Server benchmarks against the dev database |
| `pnpm auth0:cleanup` | Deletes Auth0 test users left by crashed test runs |
