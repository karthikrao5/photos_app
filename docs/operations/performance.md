# Performance at 100,000 photos

ADR-0001 (D1.2) sets the scale: one person's library of up to 100,000 photos, which must stay fast to browse, search and curate. This page records how that's measured and the latest results.

## How to measure

| Command | What it does |
| --- | --- |
| `pnpm seed:perf` | Adds 100,000 items to the dev database (about 15 s), reusing real files that already have previews so the grid displays. `--reset` removes them. Don't scan while the seed is loaded: its files aren't on disk. |
| `pnpm bench` | Server benchmarks against the dev database, through the real HTTP app with an owner session. Exits non-zero if a target is missed. `--json out.json` saves the results. |
| `SMOKE_PERF=1 scripts/smoke.sh` | The full Docker smoke test, then the seed, the benchmarks and the browser checks below, all against the production containers. |

The seed spreads dates over 2004–2025, skewed toward recent years. It makes 25% of items Inbox, 5% undated, 2.5% approximate, 3% rejected and 1% trashed. 40% get tags, 20% get people, and there are 60 albums of 20 to 2,000 photos in a `perf-seed/YYYY/MM` folder tree.

## Server targets

p95 over 20 runs (10 for each search, 5 for bulk edits), at 100,242 items, on the production stack's database (Postgres 18, default settings: 128 MB shared buffers). The machine was a 12-thread x86-64 desktop with 14 GB RAM. A NAS or a Raspberry Pi will be slower; the margins below are what's left for that.

| Operation | Target | p50 | p95 |
| --- | --- | --- | --- |
| Timeline index (days and counts) | < 150 ms | 34 ms | 35 ms |
| Timeline first page (~300 photos) | < 150 ms | 5 ms | 6 ms |
| Timeline: jump to a month | < 150 ms | 5 ms | 8 ms |
| Search `beach` | < 300 ms | 23 ms | 25 ms |
| Search `tag:beach` | < 300 ms | 104 ms | 106 ms |
| Search `person:Anna date:2019` | < 300 ms | 114 ms | 116 ms |
| Search `album:"Album 3: christmas"` | < 300 ms | 108 ms | 109 ms |
| Search `morning walk` | < 300 ms | 12 ms | 13 ms |
| Search `camera:iphone has:location` | < 300 ms | 138 ms | 149 ms |
| Search `folder:perf-seed/2020` | < 300 ms | 151 ms | 153 ms |
| Search `fav -tag:work` | < 300 ms | 99 ms | 104 ms |
| Search `lisbon` | < 300 ms | 15 ms | 17 ms |
| Search `caption` | < 300 ms | 26 ms | 28 ms |
| Counts (Inbox, Trash, rejected, missing) | < 50 ms | 19 ms | 20 ms |
| Bulk edit: add a tag to 10,000 items | < 2 s | 876 ms | 954 ms |
| Undo of that edit | < 2 s | 654 ms | 793 ms |
| Bulk edit: favorite + date shift on 10,000 items | < 2 s | 1,354 ms | 1,494 ms |
| Select all (~96,000) → add a tag | responsive UI (server guard < 15 s) | 8,989 ms | 9,309 ms |

What the rows mean:

- **Timeline index** is the day-by-day counts the web app lays out the whole timeline and scrubber from. **First page** is the first chunk of whole days (about 300 photos). **Jump to a month** loads a whole month, as the scrubber does.
- **Search** returns the first 500 results and the total. Plain words use the trigram index on `search_text`. Filters on tags, people, albums, folders and cameras use `exists` subqueries.
- **Counts** are the navigation badges (Inbox, Trash, rejected, missing), loaded on every page. Each has its own partial index.
- **Bulk edit and undo** go through the edit service, which records every change for undo (D3.4), takes items out of the Inbox and refreshes search text.

## Select all, then a bulk action

The plan's target is that the UI stays responsive. Selecting all is instant, because the selection is a query, not a list of ids. The edit itself takes the server about 9 s to tag about 96,000 items. Postgres needs about 2 s just to rewrite 100,000 rows of `items` on this machine, and recording the history and refreshing search text costs about as much again. While it runs, the page shows "Updating the selection…", stays scrollable, and replaces the notice with the result and Undo. The benchmark keeps a 15 s regression guard on the server time.

## Browser checks

Run by `SMOKE_PERF=1 scripts/smoke.sh` (`apps/web/e2e/perf/scale.spec.ts`), against the production web build:

| Check | Target | Result |
| --- | --- | --- |
| Scroll the timeline top to bottom (400 steps) | no long task over 200 ms | 0 long tasks; longest gap between frames 17 ms |
| Triage: next photo shown, previews prefetched | < 100 ms (90th percentile) | 1–3 ms |
| Select all | responsive | selected in 33 ms; "Updating…" shown; grid scrolls during the edit; longest frame gap 17 ms; result after about 10 s |

Each check records two measures: long tasks reported by `PerformanceObserver`, and the longest gap between animation frames. The second catches freezes even where a browser doesn't report long tasks. Long tasks are checked against the 200 ms limit and frame gaps against the same limit.

## What made the difference

- **Effective values stored on `items`** (date, sort key, place), so every list sorts and filters without joins. The timeline index uses a partial index in timeline order.
- **Set-based search text:** one SQL function call per 10,000 items instead of one per item cut a 10k bulk edit from over 2 s to about 1 s.
- **Ids as `= any(uuid[])`:** the edit service once filtered with `in (select unnest(...))`. For a just-created tag, Postgres estimated one membership row and chose a nested loop over the id list, so undoing a 10k tag edit took 3.5–5 s. With `= any`, Postgres hashes the array, and the same undo takes about 0.9 s whatever the statistics say.
- **One UPDATE per edit:** every changed field (favorite, date, Inbox, …) is written in a single pass over the items, since each row rewrite pays for all of the table's indexes. Favorite plus a date shift on 10,000 items went from about 1.7 s to about 1.4 s.
- **Partial indexes for the badge counts:** from about 37 ms (one scan of every item) to about 4 ms in isolation (about 20 ms through the HTTP app).

Tried and dropped: a lower `fillfactor` on `items` (no measurable gain), and turning off the trigram index's pending list (slower edits).
