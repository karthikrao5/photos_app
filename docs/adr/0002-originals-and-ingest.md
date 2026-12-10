# ADR-0002: Originals are read-only; ingest by indexing in place

- **Status:** Accepted (D2.7 superseded by ADR-0012, D2.1 superseded by ADR-0014)
- **Date:** 2026-11-29

## Context

The owner's photos already live on a local disk or network share, where other tools (sync apps, file managers, cameras) also put files. The originals are irreplaceable, so the app must never be able to damage them.

The archive holds up to about 100,000 images. Copying everything into app storage would double the space needed and create two copies that could drift apart.

Files can change on the drive between scans: added, moved, renamed, edited, duplicated or deleted. The app must behave predictably in each case and never lose curation work.

## Decisions

### D2.1 Originals are never modified (Superseded by ADR-0014)

- The source is **read-only**. The app never writes, renames, moves or deletes files there, and never embeds metadata into them.
- The deployment enforces this by giving the app read-only access to the source.
- Everything the app generates (thumbnails, previews, caches) goes to **app-owned storage**, and can be deleted and regenerated.

### D2.2 Index in place

- The app **indexes files where they are** and never copies originals into its own storage.
- The source remains the source of truth for the files. Full-resolution viewing reads from it.

### D2.3 Manual scanning

- New and changed files are picked up only when the owner presses **"Scan now"**.
- A scan shows progress, and the app stays usable while it runs.
- The first scan of a large archive will be slow, so scans can be interrupted and resumed without redoing finished work.
- There is no automatic or scheduled scanning.

### D2.4 File identity and change handling

Each file is identified by its **path**. The **content hash** recognizes the same file after a move.

| On the drive | In the app |
|---|---|
| New file | A new item appears in the **Inbox** (ADR-0004) |
| Changed in place (same path, new content) | **Same item.** Curated metadata carries over. Extracted metadata and previews are refreshed, and the change is logged |
| Moved or renamed (same content, new path) | **Relinked** to the existing item, keeping all metadata, albums and tags |
| No longer found | Marked **missing**, metadata kept. Relinks automatically if the same content reappears |
| Same content at several paths | **One item**, shown in each folder in the Folders view and once elsewhere. Listed in the duplicates report |

- Missing items can be reviewed in one place. **Forgetting** a missing item permanently deletes its curated metadata. This is the only way curated metadata is removed.
- **Known limitation:** a file both moved and edited between scans can't be matched. It appears as a new item, and the old one becomes missing.

### D2.5 Duplicates report

The app lists content found at more than one path, so the owner can clean up the drive with other tools. The app never removes duplicates itself.

### D2.6 Supported formats

- **Still images** only: at least JPEG, HEIC/HEIF and PNG. Video is covered by ADR-0008.
- Other files (video, RAW, documents) are ignored, but counted in the scan summary.
- Images are displayed with their embedded orientation applied.

### D2.7 Other ingest paths (Superseded by ADR-0012)

Browser upload and phone backup (ADR-0001, D1.6) need app-managed or designated storage for originals, with the same guarantees: immutable, and kept separate from metadata. Moving that storage to S3-compatible object storage must remain possible without changing product behavior.

## Alternatives considered

- **Copy into app storage:** rejected for indexed sources. It doubles storage and creates a copy that can drift. App storage is only for originals that arrive by upload (D2.7).
- **Copy, then remove from the drive:** rejected. It needs write access to originals, breaking D2.1.
- **Automatic scanning:** rejected. Network shares don't reliably report changes, so it means frequent full scans.
- **Removing metadata as soon as a file goes missing:** rejected. A temporarily unavailable file (unmounted share, reorganization in progress) would lose its curation.

## Consequences

- The app can't delete photos. Trash only hides them (ADR-0004).
- If the source is unavailable, previews and metadata still work, but full-resolution viewing doesn't. The UI must show this clearly.
- Curated metadata outlives files, so the missing-items review is a core feature.
