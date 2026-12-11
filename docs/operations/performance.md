# Performance at 100,000 photos

ADR-0001 (D1.2) sets the scale: one person's library of up to 100,000 photos, which must stay fast to browse, search and curate. This page records how that's measured and the latest results.

## How to measure

| Command | What it does |
| --- | --- |
| `pnpm seed:perf [--library <id>]` | Adds 100,000 items to a library in the dev database (about 20–30 s), reusing real files that already have previews so the grid displays. `--reset` removes them. Don't scan while the seed is loaded: its files aren't on disk. |
| `pnpm bench` | Server benchmarks against the dev database, through the real HTTP app with an owner session. Exits non-zero if a target is missed. `--json out.json` saves the results. |
| `SMOKE_PERF=1 scripts/smoke.sh` | The full Docker smoke test, then a second library backed up over WebDAV, 100,000 seeded items in each library, the benchmarks and the browser checks below, all against the production containers. |

The seed spreads dates over 2004–2025, skewed toward recent years. It makes 25% of items Inbox, 5% undated, 2.5% approximate, 3% rejected and 1% trashed. 40% get tags, 20% get people, and there are 60 albums of 20 to 2,000 photos in a `perf-seed/YYYY/MM` folder tree.

## Server targets

p95 over 20 runs (10 for each search, 5 for bulk edits), in library A at 100,242 items, **with library B beside it holding another 101,000** (row-level security keeps every query to one library, ADR-0010 D10.5). On the production stack's database (Postgres 18, 128 MB shared buffers, `max_wal_size=4GB`). The machine was a 12-thread x86-64 desktop with 14 GB RAM. A NAS or a Raspberry Pi will be slower; the margins below are what's left for that.

| Operation | Target | p50 | p95 |
| --- | --- | --- | --- |
| Timeline index (days and counts) | < 150 ms | 59 ms | 64 ms |
| Timeline first page (~300 photos) | < 150 ms | 8 ms | 8 ms |
| Timeline: jump to a month | < 150 ms | 8 ms | 15 ms |
| Search `beach` | < 300 ms | 55 ms | 69 ms |
| Search `tag:beach` | < 300 ms | 39 ms | 41 ms |
| Search `person:Anna date:2019` | < 300 ms | 217 ms | 226 ms |
| Search `album:"Album 3: christmas"` | < 300 ms | 209 ms | 218 ms |
| Search `morning walk` | < 300 ms | 46 ms | 50 ms |
| Search `camera:iphone has:location` | < 300 ms | 42 ms | 44 ms |
| Search `folder:perf-seed/2020` | < 300 ms | 244 ms | 262 ms |
| Search `fav -tag:work` | < 300 ms | 48 ms | 50 ms |
| Search `lisbon` | < 300 ms | 48 ms | 58 ms |
| Search `caption` | < 300 ms | 45 ms | 47 ms |
| Search `place:lisbon` | < 300 ms | 277 ms | 285 ms |
| Search `category:food` | < 300 ms | 102 ms | 109 ms |
| Ranked `shows:"dog on a beach"` | < 500 ms | 131 ms | 147 ms |
| Ranked `shows:"birthday cake" date:2019` | < 500 ms | 64 ms | 73 ms |
| Ranked `similar:<photo>` (More like this) | < 500 ms | 87 ms | 96 ms |
| Ranked `similar:<photo> tag:beach` | < 500 ms | 74 ms | 83 ms |
| Ranking 100k distinct embeddings, exact (alone) | < 300 ms | 75 ms | 83 ms |
| Counts (Inbox, Trash, rejected, missing) | < 50 ms | 16 ms | 17 ms |
| Bulk edit: add a tag to 10,000 items | < 2 s | 1,218 ms | 1,242 ms |
| Undo of that edit | < 2 s | 1,040 ms | 1,179 ms |
| Bulk edit: favorite + date shift on 10,000 items | < 2 s | 1,705 ms | 1,714 ms |
| Select all (~100,000) → add a tag | responsive UI (server guard < 15 s) | 13,577 ms | 14,062 ms |

The tightest margins are `place:lisbon` (about 285 ms against 300: it has no index, see below), the 10,000-item favorite plus date shift (about 1.7 s against 2 s), and the select-all server guard (about 14 s against 15).

What the rows mean:

- **Timeline index** is the day-by-day counts the web app lays out the whole timeline and scrubber from. **First page** is the first chunk of whole days (about 300 photos). **Jump to a month** loads a whole month, as the scrubber does.
- **Search** returns the first 500 results and the total. Plain words use the trigram index on `search_text`. Filters on tags, people, albums and folders use `exists` subqueries; the camera is stored on each item.
- **Counts** are the navigation badges (Inbox, Trash, rejected, missing), loaded on every page. Each has its own partial index.
- **Ranked** searches (ADR-0016) order by how well photos match: the image embeddings (half precision, pgvector) are joined in and scored exactly, without an index. The seed's photos share a few contents, so the separate row times ranking 100k distinct embeddings.
- **Bulk edit and undo** go through the edit service, which records every change for undo (D3.4), takes items out of the Inbox and refreshes search text.

## Select all, then a bulk action

The plan's target is that the UI stays responsive. Selecting all is instant, because the selection is a query, not a list of ids. The edit itself takes the server about 11 s to tag about 100,000 items. Postgres needs about 2 s just to rewrite 100,000 rows of `items` on this machine, and recording the history and refreshing search text costs about as much again. While it runs, the page shows "Updating the selection…", stays scrollable, and replaces the notice with the result and Undo. The benchmark keeps a 15 s regression guard on the server time.

## Phone backup throughput

The perf run backs up 1,000 small JPEGs (about 30 KB each) to library B over WebDAV with rclone, 4 transfers at a time, through Caddy:

| Step | Time |
| --- | --- |
| Upload (WebDAV `PUT`, stored in object storage) | 32 s (31 photos/s) |
| Processed into the Inbox (hash, metadata, item) | 34 s after the first byte |
| Thumbnails and previews generated | 123 s after the first byte |

Upload processing and thumbnails run in the worker (`WORKER_CONCURRENCY=4`). While more than 4 jobs are waiting, workers fetch continuously instead of polling every 2 s. Real phone photos are 2–10 MB each, so uploads are limited by the network, and thumbnails by the CPU decoding full-size images.

## Face detection throughput

Face detection and embeddings (ADR-0016, D16.1) on 2048 px previews of the public-domain test portraits (`models:fetch`), pinned to one CPU core of the 12-thread desktop: **131 ms per photo, about 7.6 photos per second per core** (30 previews, 39 faces). A library of 100,000 photos takes roughly 3.7 hours on one core; `FACE_CONCURRENCY` runs more at once. Photos without faces are faster: only detection runs.

## Browser checks

Run by `SMOKE_PERF=1 scripts/smoke.sh` (`apps/web/e2e/perf/scale.spec.ts`), against the production web build:

| Check | Target | Result |
| --- | --- | --- |
| Scroll the timeline top to bottom (400 steps) | no long task over 200 ms | 0 long tasks; longest gap between frames 17 ms |
| Triage: next photo shown, previews prefetched | < 100 ms (90th percentile) | 1–2 ms |
| Select all | responsive | selected in 75 ms; "Updating…" shown; grid scrolls during the edit; longest frame gap 33 ms; result after about 12 s |

Each check records two measures: long tasks reported by `PerformanceObserver`, and the longest gap between animation frames. The second catches freezes even where a browser doesn't report long tasks. Long tasks are checked against the 200 ms limit and frame gaps against the same limit.

## What made the difference

- **Effective values stored on `items`** (date, sort key, place, camera), so every list sorts and filters without joins. With a second 100k library beside it, the camera filter's join over every library's metadata took 317 ms; read from `items`, 40 ms. The timeline index uses a partial index in timeline order.
- **Set-based search text:** one SQL function call per 10,000 items instead of one per item cut a 10k bulk edit from over 2 s to about 1 s.
- **Ids as `= any(uuid[])`:** the edit service once filtered with `in (select unnest(...))`. For a just-created tag, Postgres estimated one membership row and chose a nested loop over the id list, so undoing a 10k tag edit took 3.5–5 s. With `= any`, Postgres hashes the array, and the same undo takes about 0.9 s whatever the statistics say.
- **One UPDATE per edit:** every changed field (favorite, date, Inbox, …) is written in a single pass over the items, since each row rewrite pays for all of the table's indexes. Favorite plus a date shift on 10,000 items went from about 1.7 s to about 1.4 s.
- **Thumbnails queued per upload, and burst fetching:** processing an upload once queued thumbnails with a pass over every photo in the library, and workers took one job per 2 s poll. Queuing only the new photo, and fetching continuously while jobs wait, took 1,000 uploads from 500 s to 34 s.
- **Partial indexes for the badge counts:** from about 37 ms (one scan of every item) to about 4 ms in isolation (about 20 ms through the HTTP app).

- **No indexes on analysis text, categories and place names:** each bulk edit rewrites every index on `items`; dropping these three saved about 150 ms on a 10,000-photo edit, and their filters still answer in under 300 ms by scanning.
- **Ranked search by join, in half precision:** from about 1.1 s to 130 ms.

Tried and dropped: a lower `fillfactor` on `items` (no measurable gain), and turning off the trigram index's pending list (slower edits).
