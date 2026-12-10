# ADR-0015: Photo analysis

- **Status:** Accepted
- **Date:** 2026-12-10

## Context

Libraries hold tens of thousands of photos, and most are never tagged by hand. Members want to find photos by what is in them ("the receipt from Lidl", "kids on a beach") without curating each one first. Vision language models can describe a photo, list what it shows and read the text in it.

Those models can run on the deployment's own hardware or at a hosted provider, which differ in privacy, quality and cost per image. A home install may have no model at all. Model output is a guess, while curated metadata (ADR-0003) is what members entered and trust, so the two must not mix.

## Decisions

### D15.1 The analysis model is configured by the deployment, and optional

- The deployment names one model service for the whole installation: a self-hosted model server or a hosted provider, reached through a common chat-completions interface. Libraries can't choose their own.
- Without one, no photo is analyzed by it, and everything else in the app works as before (ADR-0016 covers what still works for search).
- Photos sent to a hosted provider leave the installation; the deployment's documentation says so, and a library's Settings show which kind of model service is in use.

### D15.2 What analysis produces

For each photo, the model produces:

| Output | Notes |
|---|---|
| Tags | Free-form keywords for objects, scenes and activities |
| Categories | One or more from a fixed list: People, Pets, Food, Nature, City, Travel, Events, Documents, Screenshots, Receipts, Art, Other |
| Description | One or two sentences describing the photo |
| Text in the image | Signs, documents and screenshots, as plain text |
| Place guess | A recognized landmark or city, only when the photo shows one |

Each result records the model that produced it and when.

### D15.3 Analysis results are suggestions, kept apart from curated metadata

- Results never change curated metadata (ADR-0003, D3.1): not the title, caption, tags, people or location.
- They are searchable (ADR-0016, D16.4) and shown in the detail panel as **suggestions**, marked as such.
- An editor or admin can **accept** a suggested tag, which adds it to the photo's curated tags through the edit history (D3.4), or **hide** a suggestion, which removes it from the photo's suggestions and from search.
- Categories are a browsing filter; they are never curated tags.
- A suggested description can be copied into the caption; it is never written there by the app.

### D15.4 Every photo is analyzed, including existing ones

- Uploads and newly scanned photos from indexed folders are analyzed after they are processed, without delaying their arrival in the Inbox.
- Photos that were in the library before analysis was available, or before a model was configured, are analyzed in the background at lower priority than new photos.
- Admins see analysis progress in Settings: done, waiting, failed, and waiting for next month's allowance (D15.5).
- A photo whose content is already analyzed in the same library is not analyzed again.
- Rejected and trashed photos are analyzed too, so un-rejecting one needs nothing more. Forgetting a photo deletes its results.
- Videos are not analyzed (ADR-0012, D12.6).

### D15.5 A monthly analysis allowance per library

- Each library has a number of analyses per calendar month. The deployment sets the default, which may be unlimited (as for a self-hosted model); a server command changes it for one library (ADR-0011, D11.2).
- Photos beyond the allowance wait and are analyzed when the next month begins, newest first.
- Admins and editors see the month's use next to storage use in Settings.

### D15.6 A library's admin can switch analysis off

- Analysis is on for a new library. An admin can switch it off in Settings.
- Switched off, no photo of the library is sent for analysis, and the library's analysis results are deleted. Accepted tags are curated and stay.
- Switched back on, the library's photos are analyzed again as in D15.4, counting against the allowance.

### D15.7 Re-analysis is started by an admin

- When the deployment switches to another model, existing results stay as they are.
- An admin can re-analyze the whole library in the background; it counts against the allowance.
- Re-analysis replaces suggestions. Accepted tags are curated and stay; hidden suggestions stay hidden.

### D15.8 Who sees and manages analysis results

| Role | Analysis results |
|---|---|
| Admin | Everything editors can, plus switching analysis off, re-analysis and the progress view |
| Editor | Sees suggestions; accepts and hides them |
| Viewer | Sees suggestions and categories; searches by them |
| Share-code viewer (ADR-0009) | Sees none of them, as with curated tags |

## Alternatives considered

- **Writing results as ordinary tags:** rejected. Guesses would mix with curation, flood the tag list, and couldn't be told apart or undone in bulk.
- **Hidden, search-only results:** rejected. Members couldn't see why a photo matched, or correct a wrong guess.
- **A hosted provider only:** rejected. Home installs would have to send every photo to a third party.
- **Analyzing uploads only:** rejected. Photos from indexed folders and earlier uploads would stay unsearchable by content.
- **Re-analyzing automatically on a model change:** rejected. With a hosted provider, switching models would cost a full library's worth of analyses without anyone deciding to.

## Consequences

- Analysis runs in the background worker; a slow or unavailable model service delays suggestions, never uploads, scans or curation.
- Storage of results grows with the library but holds only text and short lists per photo.
- The allowance, like the storage quota (ADR-0010, D10.4), is managed with server commands, not by library admins.
- Library deletion and member removal need no special handling: results belong to photos.

## Open questions

- Whether accepted-tag patterns should teach the model a library's own vocabulary.
