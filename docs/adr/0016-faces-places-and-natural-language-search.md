# ADR-0016: Faces, places and natural-language search

- **Status:** Accepted
- **Date:** 2026-12-10

## Context

Members want to type what they remember, such as "Photos in Paris from 2024 with David", and get those photos. That sentence mixes a place, a date and a person; others describe the picture ("dog on a beach").

Each part needs its own source. Photos carry GPS coordinates, not place names. A vision model can describe "a man with a beard" but can't know he is David: that needs faces grouped and named by people who know him. Face data is biometric and regulated in some places, so it must never leave the installation and must be easy to switch off and erase.

## Decisions

### D16.1 Face recognition is switched on per library, by its admin

- Face recognition is off for a new library. An admin turns it on in Settings, which explains what it does and that face data stays on the server.
- When it is on, faces are detected in every photo, including existing ones (in the background, like analysis in ADR-0015, D15.4), and similar faces are grouped.
- Face detection and grouping run on the installation itself, never at an outside service, whatever model service analysis uses (ADR-0015, D15.1). They don't count against the analysis allowance (D15.5).
- Turning it off deletes all of the library's face data: detected faces, groups and their names. Curated People entries (ADR-0003, D3.2) stay.

### D16.2 People are named once per face group

Supersedes face detection and the People view in D1.6, and the People view in D5.5.

- Editors and admins name a face group ("David"), merge two groups of the same person, move a wrongly grouped face to another group or remove it, and mark a group as not to be shown.
- A named group stands for that person in the library's People field: naming a group "David" links it to the person David, and searching for David finds photos where he is in the curated People field or recognized in a named group.
- Recognized people appear in the detail panel apart from curated people, as recognized. An editor can confirm one (adding the person to the photo's curated People through the edit history) or remove the face from the group.
- A **People view** lists named groups and curated people with a cover face and photo count, and opens each person's photos. Unnamed groups are offered for naming, largest first.
- Viewers see named people and the People view. Share-code viewers see neither faces nor recognized people.

### D16.3 Places are named on the installation

- Place names come from a bundled open dataset of cities, regions and countries, matched against each photo's effective location (ADR-0003, D3.1). No coordinates are sent to an outside service.
- Each photo's place reads as city, region and country, in the detail panel and in search.
- Photos without a location can match a place by the analysis model's place guess (ADR-0015, D15.2), marked as a guess and never used as the photo's location.

### D16.4 Search understands sentences

Supersedes D5.4.

- **One search box.** Typed filters work as before, as removable chips:
  - `tag:beach`, `person:Anna`, `album:"Japan 2024"`, `folder:...`, `place:Paris`, `category:Food`
  - `fav`, `rejected`, `inbox`, `missing`, `undated`
  - date ranges, camera and location
- **A sentence is interpreted.** "Photos in Paris from 2024 with David" becomes the chips Paris · 2024 · David. Whatever doesn't map to a filter ("near the water", "birthday cake") becomes a **description chip**, matched against what photos show.
- The chips show what was understood. Removing or editing one changes the results; nothing is hidden behind the interpretation.
- Plain words match titles, captions, curated and suggested tags, people, album and folder names, descriptions and text in images.
- Description chips rank photos by how well they match, using image and text similarity computed on the installation; filter chips narrow without ranking.
- Filters autocomplete from tags, people, albums, places and categories.
- Results are a normal grid, ready for bulk edit, triage or adding to an album (ADR-0004), and stay responsive at 100k items.
- Sentences are interpreted by the deployment's model service (ADR-0015, D15.1); what is typed goes where photos go. Without a model service, sentences match as plain words plus description chips, still using people, places and image similarity.
- The same sentence in the same library is not interpreted twice.

### D16.5 More like this

- From a photo in the viewer or the detail panel, **More like this** searches for photos that look similar, ranked by image similarity computed on the installation.
- It appears as a chip naming the photo, combinable with other chips ("more like this, 2024, with David"), and works without a model service.

### D16.6 Who searches what

- Every member searches the whole library with every filter (ADR-0013, D13.1).
- Share-code viewers have no search beyond what an album page shows (ADR-0009).

## Alternatives considered

- **Embeddings only, no interpretation:** rejected. Dates, places and people match poorly by similarity.
- **Interpretation into filters only:** rejected. Anything not tagged couldn't be found.
- **A separate "Ask" box:** rejected. Chips already make the interpretation visible and correctable.
- **Face recognition through the analysis model service:** rejected. Faces would go to a third party with a hosted provider.
- **Face recognition on by default:** rejected. Biometric data should be a library's explicit choice.
- **A geocoding service:** rejected. It sends every location out.

## Consequences

- The worker image includes local models for faces and image similarity, and the place dataset.
- People search covers two sources, curated and recognized, which every person filter and the People view must combine.
- Removing a curated person doesn't remove a recognition, so the detail panel offers both.

## Open questions

- Whether recognized people may be suggested across libraries an account belongs to. Each library's face data is its own (ADR-0010, D10.5).
- Neighborhood- or venue-level place names.
