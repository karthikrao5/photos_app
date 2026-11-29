# ADR-0004: Curation workflows: Inbox, triage, bulk edit, reject and trash

- **Status:** Accepted
- **Date:** 2026-11-29

## Context

Fast curation is the app's main value. The owner works in three ways:
- **Broad strokes:** applying the same tags, people, album, date or place to many photos.
- **Triage:** stepping through new photos one at a time, deciding quickly.
- **Spot fixes:** correcting one photo's caption or date.

Each needs its own interface, and new photos need a place to wait until reviewed. Since originals can't be deleted (ADR-0002), "delete" and "reject" must be defined by what the app shows.

## Decisions

### D4.1 Inbox

- Every newly indexed item lands in the **Inbox**.
- It leaves automatically once it gets **any curated metadata** (tag, person, album, favorite, reject, date, location, title or caption).
- It can also be marked **reviewed** without changes (D4.2).
- The Inbox always shows its item count.

### D4.2 Keyboard triage

- A full-screen mode stepping through items one at a time, by default the Inbox in capture order.
- Shortcuts for every common action: next/previous, favorite, reject, add tag, add person, add to album, edit caption.
- **Spacebar marks the current item reviewed** and moves to the next.
- Moving between items must feel instant.
- Triage can run on any set: a search result, an album or a folder.

### D4.3 Bulk editing

- Every grid (timeline, album, folder, search, Inbox) supports selecting many items: click, shift-click ranges, select all, keyboard.
- From a selection, the owner can:
  - add or remove tags and people
  - add to or remove from albums
  - favorite, unfavorite, reject or unreject
  - set the date, shift the time, set the time zone
  - set the location
  - mark reviewed
  - move to or restore from Trash
- A bulk change applies all at once, reports how many items it affected, and can be undone (ADR-0003, D3.4).
- Selecting thousands of items must stay responsive.

### D4.4 Detail panel

- Shows the image, all curated fields and the extracted metadata. Every curated field is editable in place.
- Overridden values show the extracted original and can be reverted (ADR-0003, D3.1).
- Also shows the file path(s), missing status and edit history.

### D4.5 Reject

- **Reject** marks an item unwanted without removing it.
- Rejected items are **hidden everywhere by default**: timeline, albums, folders, search and triage.
- A global "show rejected" toggle reveals them, clearly marked.
- Rejected items never appear on share pages (ADR-0006).

### D4.6 Trash

- **Trash** hides an item from every view except the Trash view. Metadata and album memberships are kept; it can be restored at any time.
- **"Empty trash"** produces an exportable list of file paths for the owner to delete from the drive with other tools. The next scan marks those items missing, and the owner can forget them (ADR-0002, D2.4).
- Nothing leaves the Trash automatically.

## Alternatives considered

- **An Inbox cleared manually:** rejected. Marking every edited photo reviewed is busywork; auto-clear plus spacebar covers both cases.
- **Reject = Trash:** rejected. Reject is a curation verdict ("not a keeper"); trash means "shouldn't be here". They behave differently.
- **Trash with auto-purge:** rejected. The app has nothing on the drive to purge, and auto-discarding metadata conflicts with ADR-0007.

## Consequences

- Hiding rejected and trashed items applies consistently in every view, search and count.
- Keyboard shortcuts are part of the spec: documented in the app and kept stable.
- Undoing bulk operations requires the edit history from ADR-0003.
