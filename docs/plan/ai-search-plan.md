# Implementation plan: photo analysis, faces, places and natural-language search

This plan builds ADR-0015 (photo analysis) and ADR-0016 (faces, places and natural-language search) on top of the multi-user service (chunks 13–19 and ADR-0014, all committed). It is written so that one agent run can work through it top to bottom without stopping to ask.

The ADRs are the source of truth for behavior. This plan decides *how* and *in what order*. If the plan and an ADR conflict, the ADR wins: log the conflict (see [Run rules](#run-rules)) and follow the ADR.

## Contents

- [Starting state](#starting-state)
- [Before the run](#before-the-run)
- [Decisions made for this run](#decisions-made-for-this-run)
- [Run rules](#run-rules)
- [Cross-cutting architecture](#cross-cutting-architecture)
- Chunks
  - [20. Analysis pipeline, allowance and the library switch](#chunk-20-analysis-pipeline-allowance-and-the-library-switch)
  - [21. Suggestions in the app, categories and searching analysis text](#chunk-21-suggestions-in-the-app-categories-and-searching-analysis-text)
  - [22. Place names](#chunk-22-place-names)
  - [23. Image similarity: description chips and More like this](#chunk-23-image-similarity-description-chips-and-more-like-this)
  - [24. Sentences in the search box](#chunk-24-sentences-in-the-search-box)
  - [25. Faces, people and the People view](#chunk-25-faces-people-and-the-people-view)
  - [26. Audit, scale and documentation](#chunk-26-audit-scale-and-documentation)
- [Not in this plan](#not-in-this-plan)

## Starting state

- Everything up to ADR-0014 is committed: libraries with row-level security, Auth0 sign-in, roles, uploads to S3 or the originals folder, WebDAV, backups, the 100k benchmarks.
- The app has **never been deployed and holds no data**: no upgrade paths, no backfill migrations. Reset dev and smoke databases when needed.
- Relevant pieces:
  - **Items** carry effective values (`eff_lat`, `eff_lon`, `eff_place`, dates) refreshed by `refreshEffective`, and a `search_text` column with a trigram index built by `photos_search_texts()`.
  - **Search:** the query language in `packages/shared/src/search/query.ts` (`parseSearch`), executed by `src/library/search.ts`; chips in `apps/web/components/search-box.tsx`.
  - **People:** `people` and `item_people` tables, curated through the edit service (`src/library/edits.ts`).
  - **Derivatives:** a 2048 px preview per content hash in object storage (`src/library/derive.ts`).
  - **Jobs:** pg-boss queues in `src/jobs/queues.ts`; library jobs run in the library's scope (`src/jobs/library-jobs.ts`).

## Before the run

**Optional:** a real model service for one end-to-end check in chunk 24. Without it, the run uses only the built-in stand-in (A2) and reports the real check as skipped.

Create `.env.analysis` in the repo root (ignored by git through `.env.*`):

```sh
ANALYSIS_BASE_URL=https://api.example.com/v1   # any OpenAI-compatible chat-completions endpoint
ANALYSIS_API_KEY=...
ANALYSIS_MODEL=...                              # a vision-capable model
```

Either a hosted provider with an OpenAI-compatible endpoint, or a local server (vLLM or Ollama) running a vision model such as Qwen2.5-VL.

The run downloads the local face and image-similarity models and the GeoNames data while building the Docker image, so it needs internet access.

## Decisions made for this run

Defaults for the owner to review before the run. Rows marked with an ADR are settled there.

| # | Question | Decision |
|---|---|---|
| A1 | How is the model service reached? | **OpenAI-compatible chat completions** at `ANALYSIS_BASE_URL` with `ANALYSIS_API_KEY` and `ANALYSIS_MODEL`. `ANALYSIS_HOSTING=self-hosted\|hosted` says which kind it is, for the Settings disclosure (D15.1). Unset base URL: no model service. The photo is sent as the 2048 px preview, downscaled to 1024 px JPEG, never the original. Output is requested as JSON against a schema and validated with Zod; invalid output is retried once, then the photo is marked failed. |
| A2 | What do tests and the smoke stack use? | **A built-in stand-in** (`apps/api/test/fake-model.ts`, also runnable as a container for the smoke stack): deterministic tags, categories, description and OCR derived from the image's dominant color and an embedded marker, and deterministic sentence interpretations. Real models only in the optional chunk 24 check. |
| A3 | Which local models? | **Faces:** YuNet (detection) and SFace (128-dimension embeddings) from the OpenCV model zoo, both permissively licensed. **Image similarity:** OpenAI CLIP ViT-B/32 (MIT), image and text encoders, 512 dimensions. All run with `onnxruntime-node` on the CPU in the worker; the API loads only the CLIP text encoder, for queries. Models are downloaded at image build time from pinned URLs and checked against pinned SHA-256s. |
| A4 | Vector storage | **pgvector** (`vector(512)` for images, `vector(128)` for faces). Compose switches to the `pgvector/pgvector:pg18` image; the docs require pgvector for managed Postgres (RDS, Cloud SQL, Azure, Neon, Supabase all offer it). HNSW indexes with `hnsw.iterative_scan = relaxed_order`, so the library filter from row-level security doesn't starve results. If the 2×100k benchmark misses its target, switch to exact search per library and log it. |
| A5 | Results by content | Analysis, embeddings and faces are stored **per library and content hash**, like derivatives: the same photo twice is analyzed once. Hidden suggestions and face assignments are per library too. |
| A6 | Allowance | `DEFAULT_ANALYSIS_ALLOWANCE` (analyses per library per calendar month, UTC; empty means unlimited), applied when a library is approved; `libraries:analysis-allowance <id> <n\|unlimited>`. Usage counts successful analyses only. Embeddings, faces and places never count. |
| A7 | Scheduling | Queue `analysis.photo`, singleton per library and content hash. New photos are queued at priority 10, backfill and re-analysis at 0. A per-library sweep job (hourly, and when a library's switch, allowance or month changes) queues photos with no current result. `ANALYSIS_CONCURRENCY` (default 2) caps parallel model calls installation-wide. Model errors retry 3 times with backoff; HTTP 429 waits for `retry-after`. |
| A8 | Categories | The fixed list in D15.2, as a Postgres enum, so `category:` autocompletes from it. |
| A9 | Place data | **GeoNames `cities1000`** plus `admin1CodesASCII` and `countryInfo` (CC BY 4.0, attribution in the README and the app's About text), baked into the API image and loaded into a global `places` table by the migrate step (`places:load`, idempotent). Nearest place by the built-in `point` type with a GiST index (`<->`), within 50 km; beyond that, only region or country from the nearest point. No extension needed. |
| A10 | Sentence detection | The search box treats input as a sentence when it has **three or more words that aren't typed filters**. Typed filters and short input search immediately as today. Sentences are interpreted after a 700 ms pause or on Enter; until then, plain-word results show. |
| A11 | Interpretation cache | Table `query_interpretations` (library, normalized sentence, model, result, created), with row-level security. Entries expire after 30 days or when the library's people, albums or tags change (a version counter per library). |
| A12 | Ranking | Without a description or More like this chip: the usual date order. With one: rank by `0.7 × image similarity + 0.3 × text match` (trigram over descriptions, OCR and suggested tags), filters as plain `WHERE` clauses. The grid shows "Best matches" instead of date headers. |
| A13 | Face grouping | Online: each new face joins the nearest group whose centroid is within cosine distance 0.35 (tuned on a labeled sample in chunk 25 and logged); otherwise it starts a new group. A nightly job proposes merges of groups closer than 0.30, shown to editors as "Same person?" rather than merged automatically. Faces smaller than 40 px are ignored. |
| A14 | People in search | `person:David` matches curated `item_people` **or** a face in a group linked to David that isn't removed. One SQL view (`item_people_effective`) is the single place both are combined; every person filter, count and the People view uses it. |
| A15 | Commit policy | One commit per chunk on `main` after its checks pass. Don't push. |

## Run rules

1. **Before each chunk:** read the ADRs it cites, in full.
2. **Definition of done for every chunk.** Run, in this order:
   ```sh
   pnpm format && pnpm typecheck && pnpm test && pnpm test:db && pnpm build
   ./scripts/smoke.sh
   ```
   Everything must pass. Then commit (A15) with a message naming the chunk and the ADR decisions it implements. Chunks 23, 25 and 26 also run `SMOKE_PERF=1 ./scripts/smoke.sh`. Chunk 26 also runs `scripts/restore-drill.sh`.
3. **Ambiguity:** pick the option most consistent with the ADRs, record it in `docs/plan/decisions-log.md` (date, chunk, question, choice, why), and keep going. A product question the ADRs don't cover becomes a **Proposed** decision in a new ADR, and the conservative option is built.
4. **ADR rules (CLAUDE.md):** at most 1000 words each, no versions or releases, no change-note wording, supersede rather than rewrite.
5. **API changes:** run `pnpm gen:api` and commit the regenerated client. Every new route gets an entry in `src/auth/route-roles.ts`.
6. **Schema changes:** edit `schema.ts`, then `pnpm db:generate --name <topic>`. Never edit a committed migration. **Every new table holding library data gets `library_id` and a row-level security policy in the same migration**; the catalog test fails otherwise. The global `places` table is the one exception, listed in that test as reference data.
7. **Curated data is changed only through the edit service** (`src/library/edits.ts`), so accepting a suggestion or confirming a face lands in history and can be undone (D3.4). Analysis code never writes curated tables; a source test enforces it.
8. **Privacy:**
   - Faces and face embeddings never leave the installation (D16.1): the face module may not import the model-service client; a source test enforces it.
   - Nothing is sent to the model service for a library whose analysis is off, or before its allowance allows.
   - Share-code viewer responses never include analysis results, faces or recognized people; the share audit test from chunk 19 is extended.
9. **Secrets:** never print `ANALYSIS_API_KEY` or `.env.analysis` contents. Check `git status` before each commit.
10. **Environment notes for this machine:** Node from nvm (`source ~/.nvm/nvm.sh`); Docker through `sg docker -c "..."`; the smoke stack is compose project `photos-test` on port 18080.

## Cross-cutting architecture

### Tables

| Table | Key | Holds |
|---|---|---|
| `analysis_results` | library, content hash | model, analyzed at, status (`done`, `failed`), error, description, OCR text, place guess (name and kind), categories (enum array) |
| `analysis_tags` | library, content hash, tag (normalized) | suggested tags, with `hidden_at` |
| `analysis_usage` | library, month | count |
| `image_embeddings` | library, content hash | `vector(512)`, model |
| `places` | id (GeoNames) | name, region, country, point, population; global, no row-level security |
| `faces` | id | library, content hash, box, `vector(128)`, group, `removed_at`, `confirmed_item_people_id` |
| `face_groups` | id | library, person (nullable), centroid, hidden, cover face |
| `face_merge_proposals` | library, group pair | distance, dismissed |
| `query_interpretations` | library, normalized sentence | model, result JSON, library version, created |

Libraries get `analysis_enabled` (default true), `analysis_allowance` (nullable = unlimited), `faces_enabled` (default false) and `search_version`.

Items get `eff_city`, `eff_region`, `eff_country` (from `places`, refreshed by `refreshEffective`) and an `analysis_text` column (lower-cased description, OCR text and non-hidden suggested tags) with a trigram index, kept apart from curated `search_text`.

### Modules

- `src/analysis/model-client.ts`: the only code that calls the model service. Image analysis and sentence interpretation, both returning Zod-validated JSON.
- `src/analysis/analyze.ts`: one photo → results, usage counted in the same transaction.
- `src/local-models/`: ONNX sessions for YuNet, SFace and CLIP, loaded lazily, one per process.
- `src/library/places.ts`, `src/library/faces.ts`, `src/library/similarity.ts`.
- `src/library/search.ts` grows description, similar-to, `place:`, `category:` and combined person filters; `packages/shared/src/search/query.ts` grows the chip kinds `description`, `similar`, `place`, `category`.

### Web

- Detail panel: a **Suggested** section (tags with Accept and Hide, categories, description with "Use as caption", text in the image, place guess) and a **Recognized people** section.
- Settings: Analysis (switch, model kind, this month's use, progress, Re-analyze) and Faces (switch, explanation).
- People view at `/l/:id/people`.
- Search box: chips for the new kinds; a "Understood as" row for interpreted sentences.

## Chunk 20: Analysis pipeline, allowance and the library switch

**ADRs:** D15.1, D15.2, D15.4–D15.7.

**Scope**
- Configuration (A1), the model client, the stand-in model (A2) and a `fake-model` service in `docker-compose.dev.yml` and the smoke stack.
- Tables `analysis_results`, `analysis_tags`, `analysis_usage`; library columns `analysis_enabled`, `analysis_allowance`.
- Queue, priorities, sweep and concurrency (A7). After an upload is processed or a scan adds a file, its content hash is queued at priority 10.
- Allowance (A6): counting, waiting photos when it's used up, resuming on the 1st, `libraries:analysis-allowance`, the default at approval.
- The library switch (D15.6): off deletes the library's results and suggestions (not accepted tags) and drops queued jobs; on queues everything.
- Re-analysis (D15.7): an admin route that queues every content hash at priority 0, keeping hidden suggestions hidden (matched by normalized tag).
- Forgetting a photo deletes its results when no other file in the library has that content.
- Settings → Analysis for admins: switch, model kind, month's use, progress (done, waiting, waiting for allowance, failed), Re-analyze. Editors see the month's use next to storage.
- `cli status` shows the model service as reachable or not.

**Tests**
- Unit: the client against the stand-in, schema validation and one retry, 429 handling, sentence-free image prompt.
- Database: priorities (new before backfill), allowance stop and resume across a month boundary, switch off deletes and stops sending, re-analysis keeps hidden suggestions, dedupe by content, no request for a library with analysis off.
- Smoke: uploads get results from the stand-in container; the month's use appears in Settings.

## Chunk 21: Suggestions in the app, categories and searching analysis text

**ADRs:** D15.3, D15.8, D16.4 (plain words, `category:`).

**Scope**
- Detail panel Suggested section. Accept a tag goes through the edit service as an ordinary tag edit (undoable); Hide sets `hidden_at`; "Use as caption" fills the caption editor without saving.
- Bulk: accept a suggested tag for every selected photo that has it.
- `items.analysis_text` maintained when results or hidden states change; plain words match `search_text` or `analysis_text`.
- `category:` filter and chip, autocomplete from the enum; suggested tags join tag autocomplete, marked as suggested.
- Viewers see suggestions without Accept or Hide. Share-code viewer responses omit them.

**Tests:** accepting appears in history and undo removes the tag but leaves the suggestion; hidden suggestions don't match; viewer and share-code responses; Playwright: accept, hide, search by OCR text and by category.

## Chunk 22: Place names

**ADRs:** D16.3, D16.4 (`place:`).

**Scope**
- GeoNames download and checksum in the Dockerfile, `places:load` in the migrate step (A9), a small fixture subset for tests.
- `eff_city`, `eff_region`, `eff_country` set by `refreshEffective` from the effective location; curated location changes refresh them.
- Photos without a location match `place:` through the analysis place guess, flagged as a guess in the detail panel and never shown as the photo's location.
- `place:` matches city, region or country names (case- and accent-insensitive), with autocomplete from places present in the library.
- Detail panel shows "City, Region, Country".

**Tests:** nearest-place cases (city centre, outskirts, sea, poles, antimeridian), curated location overriding, guess-only matches, accent folding ("Zurich" finds Zürich).

## Chunk 23: Image similarity: description chips and More like this

**ADRs:** D16.4 (description chips), D16.5.

**Scope**
- CLIP image and text encoders (A3) in the worker; embedding job per content hash, queued after derivatives, backfilled for every library regardless of the analysis switch (it's local and free).
- pgvector image and table, HNSW index (A4).
- Description chip: the CLIP text embedding of the chip text, computed in the API; ranking per A12.
- More like this: a button in the viewer and detail panel opening search with a `similar:<item>` chip; combinable with filters.
- Search results with a ranking chip show "Best matches".

**Tests:** ranking with fixture photos (a red square ranks first for "red"), filters still narrow, More like this excludes the photo itself, works with analysis off. Perf: description search at 100k under 500 ms in the perf smoke run (seeded random vectors).

## Chunk 24: Sentences in the search box

**ADRs:** D16.4 (interpretation), D15.1.

**Scope**
- Sentence detection (A10) and interpretation through the model client: the prompt includes today's date, the library's time zone, and the library's people, album, tag, category and place names (top 500 each by use), and asks for typed filters plus at most one description.
- The result maps onto ordinary chips; unknown names become description text, never invented filters.
- Cache (A11).
- Without a model service: sentence words become plain-word matching plus one description chip of the whole sentence.
- Search box UI: "Understood as" chips, each removable or editable; editing one stops reinterpretation of that search.

**Tests:** the stand-in returns fixed interpretations; mapping, invented-name protection, cache hits and invalidation on a new person, fallback without a model; Playwright: "Photos in Paris from 2024 with David" against fixture data gives the three chips and the right photos. With `.env.analysis` present, one real interpretation of the same sentence must produce at least the place and year chips.

## Chunk 25: Faces, people and the People view

**ADRs:** D16.1, D16.2, D16.4 (people), A13, A14.

**Scope**
- Settings → Faces for admins: off by default, explanation, on queues detection for every photo, off deletes faces, groups and proposals in one transaction.
- YuNet and SFace in the worker; face job per content hash after derivatives; online grouping and nightly merge proposals (A13); tune the threshold on a small labeled fixture set and log it.
- Naming a group links or creates a person; merge, move a face, remove a face, hide a group.
- `item_people_effective` (A14) used by every person filter, count, autocomplete and the People view.
- Detail panel Recognized people: confirm (edit service adds the curated person) or remove the face.
- People view: named people with cover face and count, then unnamed groups largest first for naming, then "Same person?" proposals.
- Viewers see names and the People view; share-code viewers see nothing face-related.
- The face module never imports the model client (rule 8).

**Tests:** switch-off deletion, grouping on fixtures of two synthetic people, naming makes `person:` match, removed faces don't match, confirming lands in history, cross-library isolation of groups, the import rule. Perf: face detection throughput per CPU core recorded.

## Chunk 26: Audit, scale and documentation

**ADRs:** D10.5 for every new table and route, D15.1, D16.1.

**Scope**
- Extend the cross-library audit to every new route, media URL and table; extend the share-code audit to analysis and face fields.
- Scale: 2×100k items with seeded embeddings, faces and results. Targets in library A: plain search under 300 ms, description and More like this under 500 ms, person search combining both sources under 300 ms, People view under 500 ms. Results in `docs/operations/performance.md`.
- Docs: configuration (every new variable), deployment (self-hosted vLLM or Ollama with a suggested model and hardware, hosted providers, pgvector on managed Postgres, what leaves the server in each setup), GeoNames attribution and model licenses, server commands, `docs/authentication-and-authorization.md` (who manages suggestions and faces), restore notes (analysis and faces come back with the database; embeddings and faces can be regenerated).
- Restore drill: analysis results, named people and hidden suggestions survive a restore.
- `/security-review` over chunks 20–26; fix what it confirms, log the rest.

**Report to the owner:** each chunk's commit, the chosen face threshold, perf results, whether the real-model check ran, and every new `decisions-log.md` entry.

## Not in this plan

- Open questions in ADR-0015 and ADR-0016: teaching the model a library's vocabulary, people across libraries, neighborhood- and venue-level place names.
- Analyzing video (D15.4).
- GPU inference for local models; the worker runs them on the CPU.
