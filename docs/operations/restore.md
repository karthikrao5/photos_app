# Restoring from a backup

Backups hold everything you can't recreate: curated metadata, albums, edit history, accounts, library memberships, and share invites (ADR-0007). Passwords aren't in them: people sign in through your identity provider (ADR-0011). Thumbnails and previews aren't in backups, because the app regenerates them from the originals.

A restore lines up with your photos only if **the same object storage and the same photos root are available** (or the uploaded originals copied back from the backup bucket). Uploaded originals live in the main bucket or in the photos root's uploads folder (`ORIGINALS_STORE`, ADR-0014) and are not in the database dump; items are matched to files by source, path and content hash (ADR-0002, ADR-0012).

## What a backup is

- One object per run in the backup bucket (`BACKUP_S3_BUCKET`, default `photos-backups`), named `db/photos-<UTC timestamp>.dump`, in PostgreSQL's custom format (`pg_dump --format=custom`). Job-queue state is left out because it's temporary.
- Daily at `BACKUP_SCHEDULE` (default `0 3 * * *`, in `TZ`), plus one right after a fresh install and whenever you run `docker compose exec api node dist/cli.js backup:run`.
- Dumps older than `BACKUP_RETENTION_DAYS` (default 14) are deleted, but the newest 3 are always kept. Retention only touches objects under `db/` that follow this naming pattern. The bucket is versioned, so a deleted dump can still be recovered for 7 days.
- **Uploaded originals** aren't in the dump. After each backup they're protected by `ORIGINALS_PROTECTION`: `versioning` keeps earlier versions in the main bucket (the app checks it's on), `copy` copies new originals to the backup bucket under the same keys, and `external` leaves replication to you. `backup:status` shows the mode and when originals were last protected.
- A failed or overdue backup, a failed copy, or versioning switched off raises a server action (`actions`); the next success resolves it.
- Backups are managed only with server commands (ADR-0012, D12.7): `backup:status` lists every run with its size and SHA-256, `backup:list` the dumps in the bucket, `backup:verify <name>` reads one back and checks its SHA-256, and `status` reports a failed or overdue backup.

## Restore onto a fresh install

1. **Install** as usual (`.env` with the same `PHOTOS_DIR`, `ORIGINALS_STORE` and object storage settings), then start only the database and storage and run migrations:
   ```sh
   docker compose up -d db storage
   docker compose run --rm migrate
   ```
2. **Restore** the backup you want, by name:
   ```sh
   docker compose run --rm --no-deps worker node dist/cli.js backup:list
   docker compose run --rm --no-deps worker node dist/cli.js restore photos-20261208T030000Z.dump
   ```
   The command refuses to run if the database already holds library data. Pass `--force` only if you really mean to replace it. It restores in a single transaction, so a failed restore changes nothing, and then it applies any migrations newer than the backup. A dump file on disk works too: mount it into the container and pass its path.

   **If uploaded originals were lost** (the main bucket, or the uploads folder with `ORIGINALS_STORE=folder`) and you use `ORIGINALS_PROTECTION=copy`, add `--originals`: it copies the missing ones back from the backup bucket, checking each against its SHA-256, and never replaces a file that's there. With `versioning`, restore the objects' earlier versions with your provider's tools first.

   Either way, the command then checks that **every uploaded original the database refers to exists** where uploads are kept, lists any that don't, and fails if so.
3. **Start everything:**
   ```sh
   docker compose up -d
   ```
4. **Sign in** as before, through the same identity provider: accounts are tied to the provider's identities, so everyone gets back their own account and libraries. If the provider changed, link each account to its new identity with `docker compose exec api node dist/cli.js accounts:relink`.
5. **Previews regenerate by themselves:** when the worker starts it queues every missing thumbnail and preview, for uploads and indexed folders alike. An admin can also run a scan (Settings → Library folder), which matches files to the restored items. Nothing is curated twice, and nothing lands in the Inbox again.

## Restoring over an existing install

Stop the app first so nothing writes during the restore. Then use `--force`:

```sh
docker compose stop api worker web
docker compose run --rm --no-deps worker node dist/cli.js restore <name> --force   # add --originals if needed
docker compose up -d
```

## Analysis, faces and places

Photo analysis results, accepted and hidden suggestions, face groups and their names, and the interpretation cache are in the database, so a restore brings them back. Image embeddings and detected faces are also in the database; if they were ever lost they are made again from the previews (image embeddings for every photo, faces in libraries with face recognition on), as the worker sweeps hourly. Place names are recomputed from the bundled GeoNames data by the migrate step. Models and place data come with the API image, not the backup.

## Checking a backup

```sh
docker compose exec api node dist/cli.js backup:verify photos-20261208T030000Z.dump
```

## Tested

- `pnpm test:db` restores a fresh backup onto a new database and compares table contents.
- `scripts/smoke.sh` checks backups end to end in the Docker stack.
- `scripts/restore-drill.sh` runs this page for real: it curates a sample (titles, tags, people, an album, trash, reject, history, an invite), uploads a photo over WebDAV, backs up with `ORIGINALS_PROTECTION=copy`, destroys the stack, its database and every object in the main bucket (the backup bucket survives, as a backup kept elsewhere would), and follows the steps above on a fresh one. It then checks that curated data, albums, history, accounts, invites and settings match, that the same Auth0 user signs back in to the same library, that undo and the invite still work, that the uploaded photo is back byte for byte without re-uploading, and that thumbnails rebuild without anything returning to the Inbox.

Thumbnails and previews are rebuilt rather than restored: backups leave out the record of generated images, and the restore command clears any it finds, so the worker regenerates them all when it starts.
