# ADR-0014: Originals folder and folder upload

- **Status:** Accepted
- **Date:** 2026-12-10

## Context

A self-hosted installation keeps its photos on a disk it controls, and people expect photos they upload to end up there too, next to the photos already on that disk, rather than in a separate object store. A hosted installation has no such disk and keeps originals in object storage. People also want to add a whole folder of photos from a computer, with its subfolders, not only single files or phone backups.

The app may hold the only copy of an uploaded photo, and the photos already on the disk must stay exactly as they are.

## Decisions

### D14.1 Where uploaded originals are stored

Supersedes D12.5.

- An installation stores uploaded originals in **one of two places**, chosen by its deployment:
  - the **originals folder**: the folder of photos on the server's disk, which also holds the folders libraries index (D12.1);
  - **S3-compatible object storage**, such as AWS S3, Cloudflare R2, Backblaze B2 or MinIO.
- The choice holds for the whole installation and every library in it. Object storage is always present for generated files and backups (D14.3), so the deployment names the place for originals explicitly.
- Product behavior is identical with either place: uploads, quotas, duplicates, browsing and downloads work the same.
- Uploads count against the library's quota (ADR-0010, D10.4). Over quota, uploads are refused with an error the uploader or backup app can show, and the library shows a warning.

### D14.2 The originals folder is only added to

Supersedes D2.1.

- The app **never writes, renames, moves or deletes** a file that's in the originals folder, and never embeds metadata into one. This holds for photos that were there before and for photos the app put there.
- The app only **creates new files**, and only inside one **uploads folder** in the originals folder, with a folder per library.
- Everything else in the originals folder is only read. Indexed folders (D12.1) are read where they are and never include the uploads folder.
- Uploaded originals stay immutable as in D12.2, wherever they are stored.

### D14.3 Generated files and backups are in object storage

- Thumbnails, previews and database backups are always kept in **S3-compatible object storage**, also when originals are in the originals folder. A home installation runs an S3-compatible store alongside the app, or uses a hosted one.
- Apart from the originals folder, the app's own servers **keep no files on their disks**.
- Generated files stay separate and disposable (D7.2).

### D14.4 Uploading files and folders

- Editors and admins upload **photos, or whole folders of photos**, from the app in a browser.
- A folder keeps its **structure**: it and its subfolders appear in the Folders view under **Uploads**, as phone backups do (D12.1).
- Each upload is processed as it arrives and appears in the **Inbox** (D12.4).
- A file whose content the library already has **adds no new item**. A file at a path that already holds different content is refused and listed, never overwritten.
- Files that aren't photos are refused and listed. Videos follow D12.6.
- A long upload shows its progress, and an interrupted one can be continued: files already stored aren't sent again.

### D14.5 Protecting originals in the originals folder

- Uploaded originals in the originals folder are protected by **copying them to the backup location** after each database backup (D12.7). Versioning applies only to object storage.
- Restore brings uploaded originals back into the uploads folder without re-uploading.
- Photos that were in the originals folder before the app (indexed folders) remain the owner's to back up, as in ADR-0007.

## Alternatives considered

- **A second, writable mount just for uploads:** strongest protection for existing photos, but people expect one folder of photos on their disk. Confining writes to an uploads folder, never changing a file, keeps existing photos as safe.
- **Uploads anywhere in the originals folder:** would mix files the app created with files it only reads, and invite overwrites.
- **Generated files and backups on disk too:** would make object storage optional everywhere, but put backups on the same disk as the originals, where they protect against little.

## Consequences

- An installation that keeps originals in the originals folder gives the app write access to it. The guarantee that existing photos are never changed is enforced by the app, and must be covered by tests.
- Every installation needs object storage, even when originals are on disk.
- The uploads folder must be excluded from every indexed folder, including one that covers the whole originals folder.
- Restore must cover both places originals can be.

## Open questions

- Whether uploads can move between the originals folder and object storage when an installation changes where it stores them.
