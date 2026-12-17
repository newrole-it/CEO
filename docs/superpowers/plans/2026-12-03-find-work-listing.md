# Find work listing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/jobs` opens on a list of well-matched offers from the jobs lab's index, filtered
strictly by country and work mode, with the CV evaluation filling in for the top of the list.

**Architecture:** The lab gets a synchronous `POST /api/browse` that scores its index without the
model and applies location, freshness, level, pay and excluded-word filters. newrole.it renders the
list from it, removes offers the person has or dismissed, and evaluates the top rows in the
background with the existing live-read, screen and evaluation steps. The "Szukaj" run flow goes.

**Tech Stack:** Next.js 16 (webpack), Blitz-style RPC (`src/app/*/queries|mutations`), Prisma,
zod 4, vitest, node:test flow tests on `_test` databases.

**Spec:** `docs/superpowers/specs/2026-12-03-find-work-listing-design.md` (read it first).

## Global Constraints

- AGENTS.md applies in full: the database in `.env` holds real data; no `migrate dev`, `db push`,
  `TRUNCATE`, bulk `deleteMany`, `git checkout/stash/reset`; tests only on `_test` databases.
- No newrole.it migration in this plan. The lab gets none either (the expansion cache is in memory).
- newrole.it never imports the lab (`npm run check:boundaries`); they talk over HTTP only.
- Every string a person reads goes in `app/src/app/i18n/copy-search.ts`, Polish and English, Polish
  informal "Ty"; codes from the server, never sentences (AGENTS.md "Interface text").
- The lab receives filters and locale only on `/api/browse`; it writes nothing about the person.
- `country`: ISO 3166-1 alpha-2 (`/^[A-Z]{2}$/`) or null; null means anywhere.
- Thresholds: default list band ≥ 60 (`bandFor`), "Show weaker matches" adds 40–59; at most 200
  matches per lab reply; page size 25; auto-evaluation: 10 non-skip evaluated rows or 20 tried;
  filters debounce 400 ms; auto-evaluation starts after 2 s of unchanged filters.
- Remote regions that count as remote in a country: those `regionCovers(region, country)` accepts
  (`@newrole/matching/places`); for PL: PL, EU, EMEA, WORLD.
- Other sessions edit this tree: commit only the files your task touched, by path. Commit only
  if the owner asked for commits; otherwise leave changes uncommitted and say so.

## Review Focus

1. Poland + remote with an offer whose `countries` is `["US"]` and `remoteRegions` is `[]`: must not
   be listed (Task 1 test `remote tied to another country is out`).
2. Old `OfferSearch.filters` without `country` (stored by PR #40): must parse, with `country` null,
   and the page must not crash (Task 4 test `old filters read country as null`).
3. The lab unreachable or answering 401: the page shows the filters and a translated error line,
   never a 500 (Task 6 test `lab down gives a code, not a throw`).
4. Two filter changes in quick succession: the slower first reply must not replace the second's
   list (Task 9 test `a stale reply is ignored`).
5. Dismiss or Add while the background evaluation runs on the same url: the dismissal stands and
   the row is not re-shown (Task 7 test `dismissed during evaluation stays dismissed`).

---

### Task 1: Lab location filter

**Files:**

- Create: `apps/jobs-lab/src/server/browse-place.ts`
- Test: `apps/jobs-lab/src/server/browse-place.test.ts`

**Interfaces:**

- Produces: `placeAllowed(job: { workplaceType: "REMOTE" | "HYBRID" | "ONSITE" | "UNKNOWN"; countries: string[]; remoteRegions: string[]; locationText: string | null }, where: { country: string | null; workMode: "remote" | "hybrid" | "onsite" | "any"; places: string[]; relocation: boolean }): boolean`

The rules are the spec's table "Location rules". Cities: canonicalise both the offer's city
(`placeFacts` or `canonicalCity` from `@newrole/job-index/jobs/offer-facts`) and each of
`where.places` with `canonicalCity`; places that are countries (`countryFromText` non-null and
`canonicalCity` null) are not cities. "In the country" = `countries` includes it.

- [ ] **Step 1: Write the failing tests** (vitest), one `it` each:
  - `remote in PL region is in`: REMOTE, countries `[]`, regions `["PL"]`, PL+remote → true
  - `remote EU is in for PL`: regions `["EU"]` → true; `["EMEA"]` → true; `["WORLD"]` → true
  - `remote tied to another country is out`: REMOTE, countries `["US"]`, regions `[]`, PL+remote → false; regions `["US"]` → false
  - `remote with a PL country is in`: REMOTE, countries `["PL"]`, regions `[]` → true
  - `remote with no country and no region is out when a country is set`: → false; with country null → true
  - `hybrid in another city is out when cities are chosen`: HYBRID, PL, locationText `"Kraków"`, places `["Warszawa"]` → false; relocation true → true
  - `hybrid in the country with no cities chosen is in`: places `[]` → true; places `["Polska"]` (a country, not a city) → true
  - `remote filter drops hybrid and unknown`: HYBRID or UNKNOWN in PL, workMode remote → false
  - `any keeps unknown mode in the country`: UNKNOWN, countries `["PL"]`, any → true; countries `["DE"]` → false
  - `country null filters by mode only`: REMOTE, countries `["US"]`, country null, remote → true
- [ ] **Step 2:** `npx vitest run --root apps/jobs-lab src/server/browse-place.test.ts` → FAIL (module missing)
- [ ] **Step 3:** Implement `placeAllowed` in `browse-place.ts`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit (if asked): `feat(jobs-lab): strict place filter for the listing`

### Task 2: Lab expansion cache

**Files:**

- Create: `apps/jobs-lab/src/server/expansion-cache.ts`
- Test: `apps/jobs-lab/src/server/expansion-cache.test.ts`

**Interfaces:**

- Produces: `createExpansionCache(deps: { resolve: (input: QueryExpansionInput, llm: LlmClient | null) => ReturnType<typeof resolveExpansion>; llm: () => LlmClient | null; max?: number }): { get(input: QueryExpansionInput): Promise<{ expansion: QueryExpansion; source: "llm" | "example" | "minimal" }> }`
  and a process-wide `expansionCache` built with `resolveExpansion` and `createLlmClient` (on
  `globalThis`, like `labDb` in `src/server/engine.ts`).

`get` never waits for the model: a cached model expansion for the key (phrase and locationHint,
trimmed and lower-cased) is returned; otherwise `resolve(input, null)` is returned and one
background `resolve(input, llm())` per key is started, whose result is cached only when its source
is `"llm"`. At most `max` (default 200) keys, oldest dropped. A failing background call is
swallowed (logged with no person data) and may be tried again by a later `get`.

- [ ] **Step 1: Failing tests:** `first get answers without the model` (resolve called with llm null, source "example"); `second get uses the model expansion once it resolved` (await the background promise via a deferred, then source "llm"); `one background call per key` (two gets → one llm call); `failure is not cached` (llm resolve rejects → next get starts another); `oldest key is dropped past max`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS. **Step 5:** commit (if asked).

### Task 3: Lab browse and its route

**Files:**

- Create: `apps/jobs-lab/src/server/browse.ts`, `apps/jobs-lab/src/app/api/browse/route.ts`
- Modify: `apps/jobs-lab/src/server/search-api.ts` (`LabFilters`: add `country: z.string().regex(/^[A-Z]{2}$/).nullable().optional()`; `/api/search` keeps working without it)
- Test: `apps/jobs-lab/test/browse.test.ts` (flow test on the lab test DB; import `./only-test-db` first, as `test/search-api.test.ts` does), `apps/jobs-lab/test/search-routes.test.ts` (add the route cases)

**Interfaces:**

- Consumes: `placeAllowed` (Task 1), `expansionCache` (Task 2)
- Produces:
  - `BrowseBody = z.object({ locale, filters: LabFilters }).strict()`
  - `type BrowseMatch = LabMatch & { id: string; remoteRegions: string[] }` (`LabMatch` from search-api.ts)
  - `type BrowseReply = { country: string | null; expansion: "llm" | "example" | "minimal"; total: number; matches: BrowseMatch[] }`
  - `browseIndex(db: PrismaClient, body: BrowseBody, now?: Date): Promise<BrowseReply>`
  - `POST /api/browse` → 200 `BrowseReply`; 404 without `JOB_SEARCH_TOKEN`; 401 without the token; 400 `{ code: "bad-request" }` on a bad body (same guards as `src/app/api/search/route.ts`)

`browseIndex` follows `publishIndexedMatches` (`engine/index/query.ts`) without writing anything
and without the model: phrase = `phraseOf(filters)`, expansion from `expansionCache.get({ phrase,
locationHint: filters.places[0] })`, ACTIVE jobs only, `titleIsRelevant`, `runMatching` with
`liveProfile(expansion, { country: filters.country ?? null })`, then `rankAgainstProfile` with
`toSignals` built from `filtersToProfile(filters)` in memory (no `CandidateProfile` row; locale from
the body) and `extractJobIndustry(..., null)`. Then drop: `placeAllowed` false; published (or,
undated, first seen) more than `freshnessDays` ago; `titleExcluded`; level two or more steps from
`filters.level` when both are known; stated pay whose monthly top is below the floor (reuse the
conversions `toSignals`/`rankAgainstProfile` already do); fit score < 40. Sort by fit score,
then `publishedAt` desc; `total` = all that passed; `matches` = first 200. Fields as `readSearch`
builds `LabMatch`, `band` = `bandFor(score)`, `lines` = the fit's lines, `reason` = the fit's `why`.
Refactor shared row→`LabMatch` mapping out of `readSearch` rather than copying it.

- [ ] **Step 1: Failing flow tests** (seed jobs directly in the lab test DB):
  - `lists a PL remote offer and leaves out a US remote one` (same title "Head of Engineering"; country PL, remote)
  - `drops offers below 40 and sorts by score`
  - `freshness and excluded words apply`
  - `writes nothing` (counts of User, CandidateProfile, SavedSearch, SearchRun, JobMatch unchanged)
  - `country null lists both`
  - route cases in `search-routes.test.ts`: 404 without token env, 401 wrong token, 400 bad body, 200 shape
- [ ] **Step 2:** `npm run test:db -w @newrole/jobs-lab` once, then `npm run test:flow -w @newrole/jobs-lab` → the new tests FAIL.
- [ ] **Step 3:** implement `browse.ts`, the route, the `LabFilters` change.
- [ ] **Step 4:** `npm run test:flow -w @newrole/jobs-lab` and `npm test -w @newrole/jobs-lab` → PASS.
- [ ] **Step 5:** Against the running lab (it hot-reloads): `curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"locale":"pl","filters":{…roles:["Head of Engineering"],country:"PL",workMode:"remote",…}}' http://127.0.0.1:43125/api/browse | jq '.total, [.matches[].countries]'` → no match whose countries exclude PL without a covering region; reply under 3 s (`curl -w %{time_total}`).
- [ ] **Step 6:** commit (if asked): `feat(jobs-lab): POST /api/browse, a synchronous listing of the index`

### Task 4: Filters get a country

**Files:**

- Modify: `apps/resume-engine-optimization/src/shared/offer-search.ts`, `apps/resume-engine-optimization/src/server/offer-search/filters.ts`
- Test: `apps/resume-engine-optimization/src/server/offer-search/filters.test.ts` (exists? extend it; else create), `src/shared/offer-search.test.ts` if it exists

**Interfaces:**

- Produces: `SearchFilters.country: string | null` — schema `z.string().regex(/^[A-Z]{2}$/).nullable().default(null)` so old stored filters parse; `filtersDiffer` unchanged (country is not a profile field); `filtersFromProfile(profile)` sets `country` = `countryFromText` (from `@newrole/matching/places`) of the first of `[homeCity, ...locations]` that yields one, else `"PL"`; with no profile, `"PL"`.

- [ ] **Step 1: Failing tests:** `old filters read country as null` (parse a PR #40 filters object without `country` → `country === null`); `profile in Warszawa proposes PL`; `profile in Berlin proposes DE`; `profile "Remote" only proposes PL`; `profilePatch does not carry country`.
- [ ] **Step 2:** `npm test -w @newrole/app -- src/server/offer-search/filters.test.ts` → FAIL.
- [ ] **Step 3:** implement. **Step 4:** → PASS; `npm run typecheck` passes (fix every `SearchFilters` literal the compiler flags, e.g. in tests and `JobSearchScreen` until Task 9 replaces it).
- [ ] **Step 5:** commit (if asked).

### Task 5: Lab client `browse`

**Files:**

- Modify: `apps/resume-engine-optimization/src/server/job-search/client.ts`
- Test: `apps/resume-engine-optimization/src/server/job-search/client.test.ts`

**Interfaces:**

- Produces: `type BrowseMatch = LabMatch & { id: string; remoteRegions: string[] }`, `type BrowseReply = { country: string | null; expansion: "llm" | "example" | "minimal"; total: number; matches: BrowseMatch[] }`, client method `browse(locale: string, filters: SearchFilters): Promise<BrowseReply>` (POST `/api/browse`, body `{ locale, filters }`, the same `LabError` codes as `start`). Timeout for browse: 15 s as the others.

- [ ] **Step 1: Failing tests** with a fake fetch: `browse posts filters and locale only` (body keys exactly `locale`, `filters`); `browse parses the reply`; `browse rejects a javascript: url` (`lab-bad-reply`); `401 is lab-auth`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** commit (if asked).

### Task 6: The listing service

**Files:**

- Create: `apps/resume-engine-optimization/src/server/offer-search/listing.ts`
- Create: `apps/resume-engine-optimization/src/server/offer-search/known.ts` (move `knownOf` here from `run.ts`, exported)
- Test: `apps/resume-engine-optimization/test/offer-listing.test.ts` (flow test; import `./only-test-db` first)

**Interfaces:**

- Consumes: `createLabClient(...).browse` (Task 5), `SearchFilters.country` (Task 4), `filtersFromProfile`, `profileDiff`, `personFromFilters`, `knownOf`
- Produces:
  - `type ListingRow = BrowseMatch & { evaluation: SearchResultView | null }` (`SearchResultView` from `service.ts`, its `viewOf` exported for reuse)
  - `type ListingView = { enabled: boolean; index: LabStatus | null; filters: SearchFilters; profileFilters: SearchFilters; differsFromProfile: boolean; result: { kind: "list"; country: string | null; expansion: string; rows: ListingRow[]; weaker: ListingRow[] } | { kind: "needs-role" } | { kind: "error"; code: LabErrorCode } }`
  - `getListingView(userId: number, locale: CvLanguage, deps?: { lab?: Pick<LabClient, "browse">; index?: IndexSource }): Promise<ListingView>` — filters = the person's current listing search's filters, else `filtersFromProfile`
  - `browseListing(userId: number, filters: SearchFilters, locale: CvLanguage, deps?): Promise<ListingView>` — saves the filters (below), then lists
  - `currentListing(userId: number): Promise<{ id: string; filters: SearchFilters } | null>`

Storage, no migration: listing searches are `OfferSearch` rows with `source = "listing"`,
`status = "done"`, `counts = { personKey }` where `personKey` = `JSON.stringify(personFromFilters(filters, null))`,
and `finishedAt` = last used. `browseListing` finds the person's listing search with the same
`personKey` (reuse: update `filters`, `finishedAt = now`) or creates one. The current one = latest
`finishedAt`. Rows: lab matches minus `knownOf(userId)` (by `urlKey`), each joined to the current
listing search's `OfferSearchResult` by `url` (dismissed ones dropped; outcome `closed` or
`screened-out` dropped). `rows` = band ≥ 60 and not decision "skip"; `weaker` = band 40–59 plus
decision "skip". No role and no skill → `{ kind: "needs-role" }` without calling the lab. A
`LabError` → `{ kind: "error", code }`. `getOfferSearchView`'s index-status cache is reused (move
`indexStatus`/`labIndexSource` into `listing.ts` or a small shared module).

- [ ] **Step 1: Failing flow tests** (fake `lab.browse`):
  - `lists lab matches minus the person's offers and dismissed ones`
  - `keeps the filters and reuses the search for the same person key` (two calls, roles differ → one row, filters updated; pay differs → two rows)
  - `old filters read country as null` (an old `source: "lab"` search is not the listing; page uses profile filters)
  - `needs-role without roles or skills` (fake lab not called)
  - `lab down gives a code, not a throw` (`LabError("lab-unreachable")` → `{ kind: "error", code: "lab-unreachable" }`)
  - `weaker holds band 40–59 and skip decisions`
  - `another person's evaluations are not joined`
- [ ] **Step 2:** `cd apps/resume-engine-optimization && node scripts/test-db.mjs run npx tsx --test test/offer-listing.test.ts` → FAIL.
- [ ] **Step 3–4:** implement → PASS. **Step 5:** commit (if asked).

### Task 7: Evaluation, Add and Dismiss by url

**Files:**

- Create: `apps/resume-engine-optimization/src/server/offer-search/listing-evaluate.ts`
- Modify: `apps/resume-engine-optimization/src/server/offer-search/run.ts` (move out `ingested`, `screenOf`, `screenSelect`, `unreadReason`, `evaluateForSearch`, `searchPerson` into `listing-evaluate.ts`; Task 10 deletes the rest)
- Test: `apps/resume-engine-optimization/test/offer-listing-evaluate.test.ts`

**Interfaces:**

- Consumes: `currentListing`, `browseListing` internals (Task 6)
- Produces:
  - `type ListingEvalDeps = { read: (url: string) => Promise<OfferReading>; llm?: LlmClient | null; http?: HttpClient; now: () => Date; lab?: Pick<LabClient, "browse"> }`
  - `evaluateListingUrl(userId, url, locale, deps?): Promise<"ok" | "weaker" | "closed" | "screened-out" | "unreadable">` — reads live, ingests when needed, drops closed, screens (`screenOf`), evaluates (`evaluateForSearch` against `searchPerson(userId, filters)`), upserts the `OfferSearchResult` (`searchId_url`) on the current listing search with the lab's fields, as `runSteps` writes them today. Already evaluated for this search → returns its outcome without a model run. Dismissed → `OfferSearchError("not-found")`.
  - `startListingEvaluation(userId, locale, deps?): { started: boolean }` — background, one per person (an in-process `Map<userId, Promise>`; a second call while one runs returns `started: false`). Lists with the current filters, then evaluates rows in list order until 10 rows hold a non-skip evaluation or 20 rows were tried for this listing search (rows already evaluated count). Stops when the person's current listing search changes or is erased.
  - `listingEvaluations(userId): Promise<{ running: boolean; byUrl: Record<string, SearchResultView> }>`
  - `addListingOffer(userId, url, locale, deps?): Promise<{ jobId: string }>` — evaluates first when there is no row with a `jobId`, then as `addSearchResult` (keepOffer, evaluateOffer, `addedAt`).
  - `dismissListingOffer(userId, url): Promise<void>` — upserts the row with `outcome: "not-evaluated"` when missing and sets `dismissedAt`.
  - All throw `OfferSearchError("off")` with the switch off (move `OfferSearchError` to `listing-evaluate.ts` or a small `errors.ts`).

- [ ] **Step 1: Failing flow tests** (fake `read`, `llm`):
  - `evaluates the top until 10 good or 20 tried` (fake list of 25 rows; 15 evaluate as skip in order → stops after 20 tried)
  - `a closed offer becomes closed and leaves the list`
  - `screened-out leaves the list`
  - `unreadable stays and can be evaluated again`
  - `one background run per person`
  - `dismissed during evaluation stays dismissed` (dismiss between the read and the write; the row keeps `dismissedAt` and is not in `byUrl`)
  - `add without an evaluation reads, keeps and marks added`
  - `off when the switch is off`
- [ ] **Step 2–4:** `node scripts/test-db.mjs run npx tsx --test test/offer-listing-evaluate.test.ts`: FAIL → implement → PASS. **Step 5:** commit (if asked).

### Task 8: RPC

**Files:**

- Create in `apps/resume-engine-optimization/src/app/jobs/`: `queries/getListing.ts`, `queries/getListingEvaluations.ts`, `mutations/browseListing.ts`, `mutations/evaluateListingTop.ts`, `mutations/evaluateListingOffer.ts`, `mutations/addListingOffer.ts`, `mutations/dismissListingOffer.ts`, `mutations/saveFiltersToProfile.ts`
- Test: next to each where the existing mutations have tests; at least `mutations/listing-codes.test.ts`

**Interfaces:** each follows `mutations/evaluateSearchResult.ts` (`resolver.zod`, `resolver.authorize`, `requireMember`, `getLocale`); input urls `z.string().url().max(2048)`; `OfferSearchError` "off" → `{ code: "off" }`, "not-found" → `NotFoundError`. `browseListing` input `{ filters: SearchFilters }` → `ListingView`. `evaluateListingTop` → `{ started }`. `saveFiltersToProfile` `{ filters }` → upserts `profilePatch(filters)` (as `startSearchFromForm` did) → `{ ok: true }`.

- [ ] Steps: failing test for `{ code: "off" }` mapping and url validation → implement → PASS → commit (if asked).

### Task 9: The page

**Files:**

- Create: `apps/resume-engine-optimization/src/app/jobs/ListingScreen.tsx`, `FiltersPanel.tsx`, `OfferRow.tsx`, `listing.css` (or extend `jobs.css`), `listing-state.ts` (pure client state: debounce, stale-reply guard, paging)
- Modify: `apps/resume-engine-optimization/src/app/jobs/page.tsx` (render `ListingScreen` with `getListing`), `src/app/i18n/copy-search.ts` (new keys PL+EN; remove keys only the old flow used), `src/app/privacy/page.tsx` and `src/app/i18n/copy-privacy.ts` (the listing sentence, spec item 8)
- Test: `apps/resume-engine-optimization/src/app/jobs/listing-state.test.ts`

**Interfaces:**

- Consumes: Task 8's queries and mutations, `ListingView`, `ListingRow`.
- Produces: `createListingState()` in `listing-state.ts` with `request(filters): number` (a sequence id) and `accept(id): boolean` (false for any id older than the latest request), and `page(rows, shown)` (25 per step).

Layout (spec "newrole.it" 2–5): filters left (`FiltersPanel`: roles, skills, country select with "Cała Polska"/"Anywhere" style options from a short list of country codes plus "Anywhere" = null, work mode, cities, level, min pay, freshness, excluded words, "Pokaż słabsze dopasowania"), list right; on a phone the filters collapse above. Header: count of rows on the list + the index status line. `OfferRow`: title (link to the posting ↗), company, place · mode, pay (official mark when `payListed`), relative date, fit band + score, first fit line ✓ and first gap ✗, evaluation badge when there is one ("Warto aplikować"/"Do rozważenia"/"Nie warto"), actions Dodaj · Odrzuć · Oceń; click expands details (fit lines, role, requirements, strengths, gaps). Needs-role state: one sentence and the role field focused. Error state: translated `jobs.err.<code>` line above the list. Filter change → `browseListing` debounced 400 ms, previous list dimmed until the reply; after 2 s unchanged → `evaluateListingTop`; while `running`, poll `getListingEvaluations` every 4 s. "Zapisz w profilu" shown when `differsFromProfile`. Reuse existing components and styles from `ResultsTable.tsx`/`jobs.css` where they fit (decision badge, pay formatting, relative dates via `Intl` and `intlLocale`).

- [ ] **Step 1:** failing tests for `listing-state.ts`: `a stale reply is ignored`, `paging shows 25 more each time`.
- [ ] **Step 2–4:** FAIL → implement state, components, copy → PASS.
- [ ] **Step 5:** `npm run check:i18n` and `npm run typecheck` pass.
- [ ] **Step 6:** In Chrome, signed in by the owner (do not sign in for them): `/jobs` renders a list without pressing anything; switching to remote + PL shows no offer whose place is outside Poland; Dismiss removes a row and it stays gone after reload. If no signed-in browser is available, say so and stop at Step 5.
- [ ] **Step 7:** commit (if asked).

### Task 10: Remove the run flow and verify

**Files:**

- Delete: `src/app/jobs/JobSearchScreen.tsx`, `ResultsTable.tsx`, `results.ts`, `focus.ts` (and their tests) if nothing else imports them; `mutations/startOfferSearch.ts`, `mutations/addSearchResult.ts`, `mutations/dismissSearchResult.ts`, `mutations/evaluateSearchResult.ts`, `queries/getOfferSearch.ts`
- Modify: `src/server/offer-search/run.ts` (delete what nothing imports any more; `READ_LIMIT`/`EVALUATION_LIMIT` users in `privacy/page.tsx` move to the listing's constants), `service.ts` (delete what nothing imports), `src/instrumentation.ts` (drop `recoverInterruptedSearches`), `CHANGELOG.md` (one Unreleased entry in the style of the existing ones)
- Keep: `eraseProfile`/`eraseAccount` lab erase, `OfferSearch` rows, the lab's `/api/search`.

- [ ] **Step 1:** delete and fix imports until `npm run typecheck` passes.
- [ ] **Step 2:** from the repo root: `npm run lint`, `npm run check:boundaries`, `npm run check:i18n`, `npm run typecheck`, `npm test` → all pass (flow tests need `npm run test:db` once).
- [ ] **Step 3:** row counts of the real `jobscanner` database unchanged against `~/Backups/newrole.it/counts-jobscanner-20261202-222035-after2.txt` except tables the owner's own use changed (report any difference, do not "fix" data).
- [ ] **Step 4:** commit (if asked): `feat: Find work is a listing of well-matched offers`
