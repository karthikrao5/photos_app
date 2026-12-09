# Restoring from a backup

Backups hold everything you can't recreate: curated metadata, albums, edit history, the owner password, and share invites (ADR-0007). Thumbnails and previews aren't in backups, because the app regenerates them from your photos.

A restore lines up with your photos only if **the same photos folder is mounted**. Items are matched to files by path and content hash (ADR-0002).

## What a backup is

- One file per run in `BACKUPS_DIR`, named `photos-<UTC timestamp>.dump`, in PostgreSQL's custom format (`pg_dump --format=custom`). Job-queue state is left out because it's temporary.
- Daily at `BACKUP_SCHEDULE` (default `0 3 * * *`, in `TZ`), plus one right after a fresh install and whenever you click "Back up now".
- Files older than `BACKUP_RETENTION_DAYS` (default 14) are deleted, but the newest 3 are always kept. Retention only touches files that follow this naming pattern.
- Settings → Backups lists every run with its size and SHA-256. A failed or overdue backup puts a banner on every page.

## Restore onto a fresh install

1. **Install** as usual (`.env` with the same `PHOTOS_DIR`, plus `BACKUPS_DIR` pointing at the folder that holds your backups), then start only the database and run migrations:
   ```sh
   docker compose up -d db
   docker compose run --rm migrate
   ```
2. **Restore** the backup you want, using the worker image, which has the backups folder mounted:
   ```sh
   ls "$BACKUPS_DIR"
   docker compose run --rm --no-deps worker node dist/cli.js restore-backup /backups/photos-20261208T030000Z.dump
   ```
   The command refuses to run if the database already holds library data. Pass `--force` only if you really mean to replace it. It restores in a single transaction, so a failed restore changes nothing, and then it applies any migrations newer than the backup.
3. **Start everything:**
   ```sh
   docker compose up -d
   ```
4. **Sign in** with the password you had when the backup was taken. If you've forgotten it, run `docker compose exec api node dist/cli.js reset-owner-password`.
5. **Regenerate previews:** run a scan ("Scan now"). Files are matched to the restored items, and missing thumbnails are generated. Nothing is curated twice, and nothing lands in the Inbox again.

## Restoring over an existing install

Stop the app first so nothing writes during the restore. Then use `--force`:

```sh
docker compose stop api worker web
docker compose run --rm --no-deps worker node dist/cli.js restore-backup /backups/<file> --force
docker compose up -d
```

## Checking a backup file

```sh
sha256sum "$BACKUPS_DIR"/photos-*.dump    # compare with Settings → Backups
docker compose run --rm --no-deps worker pg_restore --list /backups/<file> | head
```

## Tested

- `pnpm test:db` restores a fresh backup onto a new database and compares table contents.
- `scripts/smoke.sh` checks backups end to end in the Docker stack.
- `scripts/restore-drill.sh` runs this page for real: it curates a sample (titles, tags, people, an album, trash, reject, history, an invite), backs up, destroys the stack and its volumes, and follows the steps above on a fresh one. It then checks that curated data, albums, history, invites and settings match, that the old password, undo and the invite still work, and that thumbnails rebuild after a scan without anything returning to the Inbox.

Thumbnails and previews are rebuilt rather than restored: backups leave out the record of generated images, and the restore command clears any it finds, so the first scan regenerates them all.
