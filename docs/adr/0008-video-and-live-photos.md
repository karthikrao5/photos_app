# ADR-0008: Video and Live Photos

- **Status:** Proposed (D8.1 Accepted)
- **Date:** 2026-11-29

## Context

Indexing covers still images only (ADR-0002, D2.6). The owner's archive also contains video and moving photos from phones:
- **Apple Live Photos:** a still and a short video stored as **two files**, paired by a shared identifier.
- **Android Motion Photos** (Google, Samsung): **one file**, a still with a short video embedded.

The owner thinks of a Live Photo as **one photo**: one set of tags, one place in albums, one timeline entry.

## Decisions

### D8.1 A library item can have more than one file (Accepted)

- A library item is the unit the owner curates. It may be backed by several files; a Live Photo is one item backed by a still and a video.
- Curated metadata, albums, favorites and rejects belong to the **item**, not its files.
- While only still images are indexed, every item has one file, but nothing may assume an item has exactly one file.

### D8.2 Video (Proposed)

- Common formats (MP4 and MOV, with H.264 or HEVC) are indexed alongside images.
- Grids and the timeline show a poster frame and duration.
- Playback works in all major browsers. Where the original can't play (e.g. HEVC in some browsers), a generated copy plays instead.
- Video files usually store times in UTC, unlike photo EXIF; the app normalizes them so photos and videos from the same moment sort together.
- All curation features work the same for videos.

### D8.3 Apple Live Photos (Proposed)

- The still and video are **paired into one item** by their shared identifier.
- The two files may arrive in either order, in different scans or folders. On pairing, curation already applied to either is merged.
- A video with no matching still stays an ordinary video.

### D8.4 Android Motion Photos (Proposed)

- One file, one item.
- The embedded clip plays from a generated copy; the original is never split or modified.

### D8.5 Live Photo experience (Proposed)

- **Grids:** a small "LIVE" badge; the clip plays muted on hover (desktop) or long-press (mobile).
- **Detail view:** the clip plays once on open, then the still is shown.
- The still is the item's image everywhere else: thumbnails, album covers, share pages.

## Open questions

- Maximum video size and length.
- Which playback qualities to generate (720p, or 720p and 1080p).
- Whether share viewers see Live Photo motion or only the still.
- HDR handling: it looks washed out as standard range unless tone-mapped.

## Consequences

- D8.1 is accepted now even though video isn't. Without it, Live Photos would require restructuring the library.
- Playback copies take significant storage and processing, a cost to weigh when D8.2 is accepted.
