# ADR-0005: Organization and browsing: albums, folders, timeline, search

- **Status:** Accepted (D5.4 superseded by ADR-0016; D5.5 Proposed, its People view superseded by ADR-0016)
- **Date:** 2026-11-29

## Context

The owner finds and groups photos by what they are (albums, tags, people), when they were taken (timeline), where they sit on the drive (folders), and by direct lookup (search).

The drive's folder tree changes between scans (ADR-0002). Hand-made organization must never be disturbed by those changes.

## Decisions

### D5.1 Albums

- Albums are **made and maintained only by the owner**. Scans never change their contents.
- An item can be in any number of albums.
- Each album has a **custom order** (drag and drop), a title, an optional description and an owner-chosen cover photo.
- Albums are **flat**. Nested browsing is provided by the Folders view (D5.2).
- Trashed or missing members are shown clearly marked, not silently dropped.

### D5.2 Folders view

- A **read-only, nested mirror** of the source's directory tree, as of the last scan.
- The owner browses it with real folder names but can't edit, rename or reorder folders.
- Folders are **not albums** and never become albums automatically.
- An item at several paths appears in each of its folders (ADR-0002, D2.4).

### D5.3 Timeline

- All visible items in order of **effective capture time** (ADR-0003, D3.1), grouped by day.
- A **scrubber** jumps directly to any year and month.
- Approximate dates sit at the start of their range with a marker; undated items have their own section (ADR-0003, D3.3).
- Scrolling stays smooth across 100k items.

### D5.4 Search (Superseded by ADR-0016)

- **One search box.** Plain text matches titles, captions, tags, people, album names and folder names.
- **Typed filters** become removable chips:
  - `tag:beach`, `person:Anna`, `album:"Japan 2024"`, `folder:...`
  - `fav`, `rejected`, `inbox`, `missing`, `undated`
  - date ranges, camera and location
- Filters autocomplete from existing tags, people and albums.
- Results are a normal grid, ready for bulk edit, triage or adding to an album (ADR-0004).
- Results update as the owner types and stay responsive at 100k items.

### D5.5 Planned browsing features (Proposed; People view superseded by ADR-0016)

Smart albums (reusing the D5.4 search language), nested albums, a map view, and a People view (with face detection).

## Alternatives considered

- **Folders as albums:** rejected. Drive changes would conflict with album edits: should moving a file on the drive remove it from an album, and should removing a photo from a folder-album survive the next scan? Separate views remove the conflict.
- **Converting folders to albums once at the first scan:** rejected. The albums would immediately drift from the drive, and long path-based names would clutter the album list.
- **A filter sidebar instead of a search box:** rejected. Typed chips are faster from the keyboard and can double as smart-album definitions (D5.5).

## Consequences

- The owner has two parallel organizations, albums (curated) and folders (physical). The UI must make clear which one is shown.
- The search syntax is part of the product. Filter names should be documented and stay stable once smart albums rely on them.
