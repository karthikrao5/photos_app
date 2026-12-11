# Search language

The search box (ADR-0016, D16.4) takes plain words and typed filters. The same language will be used by smart albums (D5.5), so it stays backwards compatible: filters may be added, but existing ones keep their meaning.

Parsing never fails. Anything that isn't a valid filter is treated as plain text, so a typo narrows the search instead of returning an error.

## Sentences

Three or more words that aren't typed filters are a sentence: "Photos in Paris from 2024 with David". After a short pause, or on Enter, it is interpreted and replaced by chips, shown as **Understood as** `person: David` `place: Paris` `date: 2024`. Until then, the words search as plain text.

- The deployment's model service interprets sentences (what you type is sent where photos are sent for analysis, ADR-0015). It is told today's date, the library's time zone, and the library's people, albums, tags, categories and places; filters only ever use those names. Anything else becomes a `shows:` description chip.
- Without a model service, or if it fails, local rules do the same: the library's names, years and "favorites" become filters, other words (less common ones like "the" and "photos") one description chip.
- Remove a chip with ×, or click it to edit it as text. Edited searches aren't interpreted again.
- The same sentence in the same library on the same day reuses its interpretation (for 30 days at most); a new person, album or tag makes a fresh one.

## Plain text

- A word matches when it appears anywhere (partial, case-insensitive) in an item's title, caption, place name, tags, people, album titles or folder path, or in what photo analysis found (ADR-0015): its description, text in the photo and suggested tags that aren't hidden.
- Every word must match: `beach sunset` finds items matching both.
- Use quotes for a phrase: `"new year"`.
- Put `-` in front to exclude: `beach -blurry`.

## Filters

| Filter | Matches |
| --- | --- |
| `tag:beach` | Items tagged exactly "beach" (case-insensitive), or with "beach" as a suggested tag that isn't hidden. Autocomplete marks suggested tags. |
| `person:Anna` (or `people:`) | Items with that person: in the curated People, or recognized by face in a group named Anna (ADR-0016, D16.2). Plain words match recognized people too. |
| `album:"Japan 2024"` | Items in the album with that exact title. |
| `folder:2024/Trips` | Items with a file in that folder or any folder under it. `folder:Trips` also matches any folder named "Trips". |
| `camera:iphone` | Camera make or model contains the text. |
| `shows:"dog on a beach"` | Describes what the photo shows. Doesn't narrow: puts the best matches first ("Best matches"), by what the photo looks like (computed on the server) and what photo analysis says about it. Combine with filters. |
| `similar:<photo>` | More like this: photos that look like that one, best first, without the photo itself. Added by the **More like this** button. |
| `place:kyoto` | The photo's city, region or country (named offline from its location), or a place typed by hand, contains the text; accents and case are ignored (`place:zurich` finds Zürich). A photo without a location matches by the place photo analysis recognized. Autocompletes from the library's places. |
| `category:food` | Photos analysis put in that category: People, Pets, Food, Nature, City, Travel, Events, Documents, Screenshots, Receipts, Art or Other (ADR-0015, D15.2). Autocompletes. |
| `date:2024`, `date:2024-06`, `date:2024-06-15` | Items whose date falls in that year, month or day. |
| `date:2024-01..2024-03`, `date:2020..`, `date:..2019` | A range; either end may be left open. |
| `fav` (or `is:fav`) | Favorites. |
| `rejected` | Rejected items. They are shown even when "Show rejected" is off. |
| `inbox` | Items in the Inbox. |
| `missing` | Items whose files are no longer found on the drive. |
| `undated` | Items with no date. |
| `has:location` | Items with coordinates. |

Notes:

- Values with spaces need quotes: `album:"Japan 2024"`, `camera:"Pixel 8"`.
- Any filter can be negated with `-`: `-tag:screenshot`, `-fav`, `-date:2024`.
- Dates are local calendar dates. An approximate date ("Summer 2024", "the 1990s", ADR-0003) matches when its range overlaps the filter's range.
- Filter names are case-insensitive. Quoting a flag word (`"fav"`) searches for it as text.
- Trashed items never appear in search results; rejected items only with `rejected` or when "Show rejected" is on.

## Examples

- `tag:beach date:2023 -person:Anna`
- `album:"Japan 2024" -fav`
- `folder:Scans undated`
- `camera:iphone has:location date:2024-06..2024-08`
