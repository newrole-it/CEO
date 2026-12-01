# Find work: newrole.it searches the jobs lab's offer index

Date: 2026-11-27. Status: approach A chosen by the owner ("A, buduj"); the owner asked to build
without further questions. Replaces the web-search "Find offers" of
`2026-11-27-offer-search-design.md` (PR #39) as the source of candidates.

Paths: `app/` = `apps/resume-engine-optimization/`, `lab/` = `apps/jobs-lab/`,
`engine/` = `apps/jobs-lab/packages/job-index/src/`.

## Intent

The web-search version found postings that were no longer open. The owner wants a search that
finds current IT offers fitted to them: the jobs lab already keeps an index of offers read
straight from employers' ATS APIs and career sites, refreshed daily, closed when a board stops
listing them. newrole.it gets a top-level tab **"Znajdź pracę" / "Find work"** that runs a full
search of that index for the person's filters, checks every candidate live, evaluates it
against their CV, and shows the result as one compact table across the full width.

The owner's words: do not cut functionality; "a well-working system that finds me a job".

## Goals

- A tab "Znajdź pracę" in the main navigation (replacing the button on Applications → To apply;
  `/offers/search` redirects to it).
- Filters proposed from the profile (as today), accepted with "Szukaj".
- A **full** search: the engine's own pipeline (`executeSearch`): query expansion, the whole
  local index scored, boards not yet indexed topped up live, web discovery when configured.
- Every candidate shown is **current**: newrole.it reads the posting live (`readOffer`) before it
  is shown; closed or gone postings are dropped.
- Analysis per offer: the engine's score and fit lines (skills, level, pay, work mode,
  industry), and newrole.it's "Is it worth applying" against the person's CV (decision, score,
  why it fits, the main risk/gap, what the role covers).
- A compact table, full width, one row per offer; a row expands for the details (the screenshot
  the owner gave is the content to show, not the layout).
- One switch: without `JOB_SEARCH_URL` there is no tab, no route answers, and newrole.it works
  as before.

## Non-goals

- newrole.it never imports the engine or the lab's database: `npm run check:boundaries` stays as
  it is. They talk over HTTP only.
- No scheduled searches or alerts in this change.
- No MCP tool for it in this change.

## Anti-goals

- An offer on the list that is closed, or whose facts come from a model's say-so.
- The person's CV, name or e-mail sent to the lab. The lab gets the accepted filters and an
  opaque requester id only.
- newrole.it failing to start, or showing a broken tab, when the lab is off or unreachable.

## Constraints (checked in code for this design)

- Engine search: `executeSearch(searchRunId)` (`engine/search/pipeline.ts:97`) needs a `User`,
  a `SavedSearch` (`phrase`, `locationHint`, …) and a `SearchRun` in the lab DB; it is started by
  `enqueueSearch` (`engine/queue.ts:22`) and run by the lab's worker process. It writes
  `JobMatch` rows (`score`, `scoreBreakdown`, `reason`). With a `CandidateProfile` on the user,
  `publishIndexedMatches` ranks against it (`engine/index/query.ts:131-142`,
  `engine/profile/rank.ts`); `ProfileFit.lines` is computed but not stored.
- Freshness: a board is re-read every 24 h; a missing offer goes ACTIVE → POSSIBLY_CLOSED →
  CLOSED over two complete reads (`engine/index/schedule.ts`, `engine/index/store.ts:293-328`).
  Searches include POSSIBLY_CLOSED. Nothing re-checks one posting at search time.
- The lab's routes answer its own pages only (`lab/src/server/guard.ts`); there is no
  server-to-server auth. The lab's Next server does not bind the engine's DB today
  (`configureJobIndex` only in `lab/scripts/bind.ts`).
- `npm run go` starts the lab (`dev`) and its worker when `APP_JOBS_LAB=on`; `go:prepare`
  creates the lab DB and seeds the catalog of career pages. The index fills as the worker
  crawls; it starts empty.
- newrole.it already has the pipeline after the candidates (`app/src/server/offer-search/run.ts`):
  dedupe against known/dismissed, `readOffer` live, rules screen, `computeEvaluation` against the
  filters, ranking, Add/Dismiss, progressive results, one search per person, recovery on boot.
- AGENTS.md: additive migrations only; codes not sentences; PL+EN copy; no formatted text stored.

## Approaches (owner picked A)

- **A. HTTP API on the lab, newrole.it as client.** Chosen: full engine, clean switch, boundary
  kept, reuses newrole.it's pipeline.
- B. newrole.it imports the engine with a second DB connection: breaks the boundary, switch
  spread through code.
- C. Engine back into newrole.it: reverses the extraction made for legal reasons.

## The design

### Lab side

1. **Engine binding in the lab's Next server**: bind `configureJobIndex({ db })` with the lab's
   Prisma client once per process (as `scripts/bind.ts` does), only for the new API routes.
2. **Auth**: the new routes require `Authorization: Bearer <JOB_SEARCH_TOKEN>` (constant-time
   compare). Without a configured token they answer 404. The origin guard stays for the lab's
   own pages.
3. **`POST /api/search`**: body `{ requester, filters, locale }`. `requester` is an opaque id
   (newrole.it sends a hash of its user id and a secret). The lab upserts a requester `User`
   (synthetic e-mail `<requester>@requester.invalid`), upserts its `CandidateProfile` from the
   filters (level, skills, places/home city, work mode, pay floor/currency/period/contract,
   contracts, industries + mode, languages, relocation), upserts one `SavedSearch` per
   requester (`phrase` = roles joined, `locationHint` = first place/country, `excludedKeywords`),
   creates a `SearchRun`, `enqueueSearch`. Returns `{ runId }`. One running search per
   requester (a second returns the running one).
4. **`GET /api/search/:runId`**: `{ status, phase, progress, matches[] }` once SUCCEEDED (and
   the matches so far while RUNNING): every JobMatch at or above `RELEVANCE_FLOOR`, best first,
   at most 100, each with: url (original/canonical), title, company, intermediary flag, place,
   work mode, countries, seniority, salary min/max/currency, whether the pay is listed by the
   posting itself (`payFromOther`/`paySourceUrl` as `OfferView` defines it), publishedAt,
   firstSeenAt, job status (ACTIVE/POSSIBLY_CLOSED), score, band, `reason`, and the profile fit
   lines. The engine stores `ProfileFit.lines` in `scoreBreakdown.profile.lines` (small engine
   change) so they can be returned.
5. **`GET /api/status`**: index size (active offers, boards indexed vs in catalog, last crawl) so
   newrole.it can say how complete the index is.
6. Requester data is erasable: `DELETE /api/requester/:id` removes the requester's user,
   profile, searches and matches (called by newrole.it's erase).

### newrole.it side

1. **Switch**: `JOB_SEARCH_URL` (e.g. `http://127.0.0.1:43125`) and `JOB_SEARCH_TOKEN`. Without
   both: no nav tab, `/jobs` 404s, `/offers/search` redirects to Applications as before PR #39.
   `.env.example` documents both; `npm run go` with `APP_JOBS_LAB=on` is how the owner runs it.
2. **Tab** "Znajdź pracę" / "Find work" in the main nav → `/jobs`. The button on
   Applications → To apply is removed; `/offers/search` redirects to `/jobs`.
3. **Pipeline**: `run.ts`'s web step is replaced by the lab step: start a lab search with the
   accepted filters, poll it (status shown on the page as the engine's phases), take its
   matches. The web-search step (`web-step.ts`) and its prompt are removed. Everything after
   stays: known/dismissed dedupe, live `readOffer` (current check), rules screen, evaluation
   against the filters, ranking, Add/Dismiss, progressive results, erase/export, one search per
   person, boot recovery.
4. **Limits** (my call, constants): read up to 60 lab matches (best lab score first), evaluate up
   to 30 with the model, show every evaluated non-skip offer (no cap at 15) and the rest of the
   readable matches as "not evaluated yet" rows with an "Oceń" button that evaluates that one
   on demand. Skip decisions in a collapsed "weaker" section, unreadable/closed counted.
5. **Data** (additive migration on `OfferSearchResult`): `labScore Int?`, `labBand String?`,
   `labLines Json?`, `payListed Boolean?` (pay stated by the posting itself), `labStatus String?`;
   on `OfferSearch`: `source String @default("web")` ("lab" for new ones) and `labRunId String?`.
6. **Table** (full width, compact; one line per row, expandable):

   | Ocena                                                    | Stanowisko · Firma                                    | Widełki                                                              | Miejsce · tryb  | Dodano        | Dopasowanie / ryzyko           |                |
   | -------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- | --------------- | ------------- | ------------------------------ | -------------- |
   | badge decision + score (or lab score when not evaluated) | title (link to posting ↗), company, intermediary mark | min–max currency/period, "oficjalne" mark when listed by the posting | city, work mode | relative date | first fit line ✓ / first gap ✗ | Dodaj · Odrzuć |

   The expanded row: what the role covers (the evaluation's requirements), why it fits (strengths
   with evidence), risks (gaps), the engine's fit lines, link to the posting. Sorting by column
   (score, pay, date) on the client.

7. **Index status line** above the table: "Indeks: N aktywnych ofert z M firm, odświeżony …"
   from `/api/status`; when the index is small, a sentence that the first searches also read
   boards live and the index fills over the coming days.
8. **Privacy page**: the sentence about the web step is replaced: the filters go to the job
   index (the lab), not to a web search; nothing else about the person.

## Left to the builder

- Exact route shapes beyond the fields above, polling interval, timeouts.
- How the lab maps filters to `CandidateProfile`/`SavedSearch` field by field.
- Component structure of the table and the expanded row; client-side sorting.
- Tests: lab route tests on the lab's test DB with an injected worker step; newrole.it flow tests
  with a fake lab client.
