# Decisions log

Implementation choices made while executing [the plan](implementation-plan.md), as its run rules require. Product behavior stays in the ADRs.

| Date | Chunk | Question | Choice | Why |
|---|---|---|---|---|
| 2026-12-09 | 3 | When to switch the base image to Debian trixie (planned for chunk 4) | Switched in chunk 3 | The PostgreSQL apt repository setup is per distribution; doing it once avoids redoing it in chunk 4. |
| 2026-12-09 | 3 | `settings` table (planned for chunk 3) | Deferred to chunk 6 | Nothing in chunk 3 reads a library setting; backup schedule and retention come from the environment. |
| 2026-12-09 | 3 | Which containers mount `BACKUPS_DIR` | Worker only | Only the worker writes backups. The API reads backup history from `backup_runs`, so a compromised API can't touch backup files. |
| 2026-12-09 | 3 | Fresh install has no backup until the first scheduled run | Worker queues an `initial` backup at startup when none has ever succeeded | Keeps D7.1's "flag missing backups" from showing for up to a day on every new install, and protects curation from the first day. |
| 2026-12-09 | 3 | Running `pg_dump` in tests and dev on a host without Postgres tools | Stream archives through stdin/stdout. `PG_BIN_DIR` can point at wrappers that `docker exec` into the dev database | The production code path is unchanged (real binaries in the image), and the round-trip test runs against real Postgres tools. |
| 2026-12-09 | 3 | Backup banner when no backup has completed yet | Shown, as "running…" (neutral) while the first backup is in progress | D7.1 says to flag backups prominently. A neutral wording avoids alarming a brand-new install. |
| 2026-12-09 | 4 | HEIC decoding: build sharp against Debian's libvips? | No. Decode HEIC with libheif's `heif-dec` to a temporary JPEG, then sharp | sharp 0.35 needs libvips ≥ 8.18.8 and trixie ships 8.16. This was the plan's documented fallback. `heif-dec` applies HEIF rotation itself. |
| 2026-12-09 | 4 | EXIF library | ExifTool (`exiftool-vendored`, needs perl in the image) instead of exifr | exifr rejects EXIF in HEIC files written by libheif (exiftool reads them fine). HEIC comes from many vendors, so the reference implementation is safer. `-fast` keeps reads small on network shares. |
| 2026-12-09 | 4 | Hashing as `scan.hash-batch` jobs (plan) | Hashing runs inside the scan job with a concurrency pool (`WORKER_CONCURRENCY`) | Same resumability (state is in `scan_entries`) with less machinery. A single-owner library doesn't need hashing spread across workers. |
| 2026-12-09 | 4 | Staging rows after a scan | `scan_entries` for a run are deleted once it completes or is cancelled | They're only needed to resume. Keeping 100k rows per scan would grow without bound. |
| 2026-12-09 | 4 | A file whose content doesn't match its image extension | Counted as unreadable (scan error), not as "ignored" | It claims to be a photo, so the owner should see it in the scan's error count. |
| 2026-12-09 | 4 | Which time zone to use for photos without an offset, before the settings table exists | `TZ` environment variable (default UTC) | Plan R3's starting value. The library setting arrives with chunk 6. |
