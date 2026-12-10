# ADR-0001: Product scope and audience

- **Status:** Accepted (D1.1 superseded by ADR-0010; D1.6 Proposed, its phone backup superseded by ADR-0012, its face detection and People view by ADR-0016)
- **Date:** 2026-11-29

## Context

The app manages a personal photo archive: organizing photos into albums and quickly adding or correcting metadata. The archive already exists on a drive, and the owner wants to curate it without the app ever changing the files.

Many features are desirable (faces, maps, sharing, video, smart albums). Pursuing all of them at once would dilute the core value: fast, safe metadata curation.

## Decisions

### D1.1 Audience (Superseded by ADR-0010)

- The app has a **single owner** who curates the library.
- Outside viewers without accounts may see shared albums, only through view-only share links (ADR-0006).
- No multi-user libraries, roles or collaborative editing.

### D1.2 Scale target

The app must stay fast with **10,000 to 100,000 images**. Browsing, selecting, searching and bulk-editing must not degrade noticeably at the top of that range.

### D1.3 Platform

- The app is **web-based**, and the server side is deployable as **Docker containers**.
- Curation is **desktop-first**: optimized for a large screen, mouse and keyboard.
- Browsing must work on mobile. Mobile editing is not a goal.

### D1.4 Core promise

1. **Originals are never modified** (ADR-0002).
2. **Curated metadata lives in the app's database** (PostgreSQL), separate from the files (ADR-0003).
3. **Curating many photos is fast**: bulk edits, keyboard triage and quick search are first-class (ADR-0004).

### D1.5 Core capabilities

- Read-only indexing of a configured folder or network share, with manual scans (ADR-0002)
- Still images (ADR-0002)
- Curated metadata: title, caption, flat tags, people (manual), favorite, reject, date fixes, location (ADR-0003)
- Inbox, keyboard triage, bulk edit and a detail panel (ADR-0004)
- Manual flat albums, a read-only Folders view, a timeline, search (ADR-0005)
- A private, owner-only interface (ADR-0006)
- Database backups (ADR-0007)

### D1.6 Planned capabilities (Proposed; phone backup superseded by ADR-0012; face detection and People view superseded by ADR-0016)

The direction is agreed, but each needs its own accepted decision before it's part of the product. Accepted decisions must not make any of them impractical.

| Capability | Notes |
|---|---|
| Public view-only share links | ADR-0006, D6.3–D6.4 |
| Browser upload and phone backup | ADR-0002, D2.7. Phone backup via a third-party sync app, not a native app |
| Video and Live Photos | ADR-0008 |
| Face detection and a People view | Builds on the manual People field (ADR-0003) |
| Smart albums, nested albums, map view | ADR-0005, D5.5 |

### D1.7 Out of scope

Not part of the product. Adding any of them requires a new ADR.

| Capability | Instead |
|---|---|
| Visual edits (rotate, crop, adjustments) | Done in other tools |
| Importers (Takeout, Apple Photos/iCloud, Lightroom/XMP) | Plain folder trees only |
| Metadata export | Database backups (ADR-0007) |
| Star ratings | Favorite + reject (ADR-0003) |

## Alternatives considered

- **Multi-user libraries:** rejected. Accounts, permissions and conflicting edits, for no current need.
- **Mobile-first curation:** rejected. Bulk curation of tens of thousands of photos is a desktop task.
- **Including faces and a map in the core:** rejected. Each is a large feature, and neither is needed to curate.

## Consequences

- With a single owner, access control stays simple, while leaving room for a public, view-only audience.
- Moving a capability from D1.6 or D1.7 into the product requires a new ADR.
