# ADR-0003: Metadata model: extracted vs curated

- **Status:** Accepted
- **Date:** 2026-11-29

## Context

Photos carry metadata embedded by the camera or software (capture time, camera, GPS). The owner wants to add their own metadata and **correct** wrong embedded values: a camera clock set wrong, an undated scan, a photo with no location.

Originals are never modified (ADR-0002), so corrections can't be written to the files. The app must keep what the file says separate from what the owner says, and still show one clear answer.

## Decisions

### D3.1 Two layers of metadata

- **Extracted metadata** is read from the file during a scan. The owner never edits it, and it's refreshed when the file changes.
- **Curated metadata** is everything the owner enters. It lives only in the app's database and is never overwritten by a scan.
- For fields in both layers (capture time, time zone, location), the app shows the **effective value**: the curated value if set, otherwise the extracted one.
- The detail view marks overridden values, shows the original extracted value, and lets the owner revert to it.

### D3.2 Curated fields

| Field | Notes |
|---|---|
| Title | Short free text |
| Caption | Longer free text |
| Tags | **Flat**, no hierarchy or categories. Unique regardless of case. Autocomplete |
| People | A dedicated field, separate from tags, with autocomplete. Tagged manually; planned face detection (ADR-0001, D1.6) would suggest people for this same field |
| Favorite | On or off |
| Reject | On or off (ADR-0004) |
| Capture date and time | Override (D3.3) |
| Time zone | Override (D3.3) |
| Location | Override, set by place or coordinates |

### D3.3 Dates and times

- **Batch time shift:** shift a selection by a fixed offset (e.g. a camera clock two hours off), keeping each photo's relative spacing.
- **Set exact date:** set a date and time on one or many photos.
- **Time zone correction:** so trip photos sort correctly against photos taken at home.
- **Approximate dates:** for scans and old photos: a year, a season ("Summer 1985"), a month or a decade ("1990s").
  - Displayed as entered.
  - Sorted at the **start of their range**, with a marker showing they're approximate.
  - A date-range search includes them if their range overlaps.
- Photos with no date are grouped as **undated**, not given an invented date.

### D3.4 Metadata edit history

- Every change to curated metadata is recorded. A bulk change is one operation.
- The owner can see an item's history and **undo a recent bulk operation**: a mistaken bulk edit across thousands of photos is the most damaging mistake the app allows.

### D3.5 Not curated

No star ratings, hierarchical keywords or custom fields. Visual properties (orientation, crop) aren't editable (ADR-0001, D1.7).

## Alternatives considered

- **Writing corrections into the files (EXIF/XMP):** rejected. It breaks the promise that originals are never modified.
- **Hierarchical tags or categories:** rejected. Flat tags are faster to enter.
- **People as ordinary tags:** rejected. A separate field is what face detection would build on, and share pages show people but never tags (ADR-0006).
- **Star ratings:** rejected. Favorite + reject is faster for triage.

## Consequences

- Every view showing a date, time zone or location uses the effective value.
- Approximate dates affect timeline layout, sorting and search, not just display.
- With no metadata export, the database is the only copy of curated metadata (ADR-0007).
