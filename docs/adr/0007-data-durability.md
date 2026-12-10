# ADR-0007: Data durability and portability

- **Status:** Accepted (D7.1 superseded by ADR-0012)
- **Date:** 2026-11-29

## Context

The app holds three kinds of data:

| Data | Where it lives | Cost of losing it |
|---|---|---|
| Originals | The owner's drive (ADR-0002) | Irreplaceable, but covered by the owner's own backups |
| Previews and caches | App-owned storage | None; regenerated from originals |
| Curated metadata, albums, edit history | The app's database | **Hours of curation work**, with no other copy |

There is no metadata export (ADR-0001, D1.7), so the database is the only record of the owner's work.

## Decisions

### D7.1 Backups are required (Superseded by ADR-0012)

- The deployment includes **automatic, scheduled database backups** to an owner-configured location, separate from the database's own storage.
- Backups roll; the default keeps daily backups for at least two weeks.
- The app shows when the last backup succeeded, and flags a failed or overdue backup prominently.
- **Restore is documented and tested:** restoring onto a fresh install with the same source mounted brings back all curated metadata, albums and history. Previews are then regenerated.

### D7.2 Generated data can be thrown away

Nothing the owner can't recreate is kept only in generated storage. Deleting all generated data means, at worst, regenerating previews.

### D7.3 Curated metadata is never removed silently

It is removed only by explicit owner action: forgetting missing items (ADR-0002) or editing a field. Scans, missing files, trash and upgrades never delete it.

### D7.4 No metadata export

No embedded XMP in copies and no sidecar files. Backups are the protection against loss.

## Alternatives considered

- **XMP sidecar export as the safety net:** not adopted; the owner judged backups sufficient. It can be added by a superseding ADR.
- **Writing metadata into the originals:** rejected. It breaks ADR-0002.

## Consequences

- Backup and restore must work before the app holds real curation work.
- Metadata is keyed to files by path and content hash (ADR-0002), so a restore only lines up with the photos if the same source is mounted.
