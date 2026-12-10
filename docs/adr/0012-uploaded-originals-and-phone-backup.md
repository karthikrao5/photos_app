# ADR-0012: Uploaded originals and phone backup

- **Status:** Accepted (D12.6 Proposed, D12.5 superseded by ADR-0014)
- **Date:** 2026-12-09

## Context

Indexing in place (ADR-0002) needs the originals on a drive the installation can reach. A cloud installation has no such drive, so photos must arrive by upload, and people want their iPhones to back up automatically. Third-party iPhone backup apps upload over WebDAV, a widely supported file protocol, whenever iOS lets them run.

Once uploaded, the app's copy may be the **only** copy of a photo, so its storage must be as trustworthy as a person's own drive.

## Decisions

### D12.1 Two kinds of source

Supersedes D2.7.

- **Uploads** go to **app-managed storage** for originals. Every library can receive uploads.
- **Indexed folders** stay as in ADR-0002 (D2.1–D2.6). The deployment may configure folders, each assigned to **one library**. A library can have both.
- Items from either source behave the same in curation, browsing and search. Uploaded items appear in the Folders view under an **Uploads** folder, in the folders their backup app created.

### D12.2 Uploaded originals are immutable

- Once an upload completes, its original is **never modified, overwritten, moved or deleted** by curation, scans, trash or upgrades. Trash only hides it (ADR-0004).
- Generated files stay separate and disposable (D7.2).
- An unfinished or failed upload never becomes an item.
- Uploaded originals can't go missing, so the missing-items review (D2.4) doesn't apply to them.
- Uploaded originals are removed only by deleting their library (ADR-0010, open question).

### D12.3 Phone backup over WebDAV

Supersedes the phone backup part of D1.6.

- Each library offers a **WebDAV address** for backup apps, which sign in with a device password (ADR-0011, D11.4).
- The address accepts **new files** and lets the app **list what's already there**, so it can skip files it has sent.
- It **refuses deletes, overwrites, moves and renames**. Deleting photos on the phone, or a backup app set to mirror, can never remove an original.
- Sending a file whose content the library already has **adds no new item**, and reports success, so retries and re-sent files are harmless.

### D12.4 Uploads are processed as they arrive

- Each completed upload is processed **automatically** and appears in the **Inbox** (ADR-0004), without pressing "Scan now".
- D2.3 (manual scanning) still applies to indexed folders.
- The upload is safely stored before processing begins. If processing fails, the original is kept, and the failure shows in the library's status, with a way to retry.

### D12.5 Everything is stored in object storage (Superseded by ADR-0014)

- Uploaded originals, generated files and backups are all kept in **S3-compatible object storage**, such as AWS S3, Cloudflare R2, Backblaze B2 or MinIO.
- The app's own servers **keep no files on their disks**, so replacing a server loses nothing. A home installation runs an S3-compatible store alongside the app, or uses a hosted one.
- Indexed folders (D12.1) are still read where they're mounted, read-only.
- Product behavior is identical with any provider. Moving to another provider means copying the stored objects, with no change to any library.
- Uploads count against the library's quota (ADR-0010, D10.4). Over quota, the WebDAV address refuses new files with an error the backup app can show, and the library shows a warning.

### D12.6 Files the app can't show yet are kept (Proposed)

- Phones send videos and the video halves of Live Photos alongside still images. Uploads of these are **accepted, stored and counted** against the quota, even though the app can't show them yet (ADR-0008).
- They're listed in the library's status as "stored, not yet shown", and appear as items when video support is accepted.
- Files that aren't photos or videos at all are refused.

### D12.7 Backups are run by the server

Supersedes D7.1.

- The deployment includes **automatic, scheduled backups** of the database, to an object storage location separate from the data's own storage. Backups roll; the default keeps daily backups for at least two weeks.
- **Uploaded originals are protected too**, since the app may hold the only copy: by versioning or replication in the object store, or by copying them to the backup location.
- Backups are managed **only with server commands** (ADR-0011, D11.2). Libraries have no backup settings, and no screen in the app shows backups.
- A failed or overdue backup, or originals without protection, raises a server action.
- **Restore is documented and tested:** restoring into a fresh installation, using the same object storage and indexed folders, brings back curated metadata, albums, history and uploaded originals without re-uploading. Missing generated files are regenerated.

## Alternatives considered

- **A native iPhone app:** rejected. A separate project needing App Store distribution, while WebDAV works with existing apps.
- **Uploading into the indexed folder:** rejected. The app must never write to indexed folders (D2.1).
- **Treating deletes from the backup app as a request to delete:** rejected. Freeing space on the phone must never remove the backup.
- **Refusing videos until they're supported:** rejected. Phone backup must not lose anything, and backup apps keep retrying refused files.
- **Files on the server's disk:** rejected. A server holding files can't be replaced or scaled freely, and losing its disk loses data.
- **Backup settings or status in the app:** rejected. Backups cover the whole installation, and no account in the app manages it (ADR-0010, D10.5).

## Consequences

- Every installation needs object storage, so a home installation runs one more service.
- Uploads and backups stream to object storage, so their size isn't limited by a server's disk.
- Backup and restore cover two kinds of data, which must be restored together.
- Live Photo pairing becomes more pressing once the halves arrive as separate uploads (ADR-0008).
- WebDAV uploads can't resume after a dropped connection, so a large video restarts from the beginning.

## Open questions

- Whether browser upload joins phone backup, using the same storage and processing.
