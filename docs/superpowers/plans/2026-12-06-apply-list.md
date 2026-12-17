# Apply List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tick offers on LinkedIn, justjoin.it and theprotocol.it result lists; each gets a tailored CV in the background; the apply form gets that CV, and the person can download it first.

**Architecture:** Hybrid. Server modules talk only through `BackgroundTask` rows and `/api/ext/*` routes: intake (`src/server/apply-list/`) queues `CV_TAILOR` tasks; a tailoring loop runs them in the Next server or in its own process (`npm run worker`). The extension gets per-portal list adapters behind one interface, a list view in the popup, and a `jobHint` that carries the chosen offer into the form fill.

**Tech Stack:** Next 16 + Prisma/Postgres (`apps/resume-engine-optimization`, `@newrole/app`), node:test flow tests via tsx on the `_test` database, vitest; Chrome MV3 extension on WXT 0.21 with plain ES modules (`apps/reo-extension`), vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-06-apply-list-design.md`

Paths: `app/` = `apps/resume-engine-optimization/`, `ext/` = `apps/reo-extension/`.

## Global Constraints

- Work on a branch (`feat/apply-list`) in a worktree (superpowers:using-git-worktrees): `main` holds other sessions' uncommitted changes. No `git checkout`, `git stash`, `git reset` in the main tree. Commit only files this plan touches.
- The `.env` database is real data. Never `prisma migrate dev`, `db push`, `migrate reset`. The one migration only adds. Before it reaches the real database: `pg_dump` to `~/Backups/newrole.it` and row counts before/after; note that `npm run go` runs `prisma migrate deploy` at start.
- Tests touch only the `_test` database: flow tests import `./only-test-db` first; `npm run test:db` after the new migration.
- Every string a person reads goes in copy files: app `app/src/app/i18n/copy-apply-list.ts` (merged in `copy.ts`, Polish source, English typed from it); extension `ext/lib/copy.js`. No `locale === "pl" ? …`. Server returns codes, the UI translates them.
- The extension never clicks, types, scrolls or fetches on linkedin.com. It reads only what the open page shows.
- No form is ever submitted by the extension.
- A tailored CV is never written twice for one `jobId`; no tailoring for an offer the person did not add or confirm.
- `POST /api/ext/apply-list` takes at most 25 items. Board link reads count against `assertOfferReadLimit` (60 an hour) and only inside the `CV_TAILOR` task.
- Two `CV_TAILOR` tasks run at once at most (`TAILOR_SLOTS = 2`).
- Selectors for the three portals are unverified. Each adapter is written against a fixture saved from the live page in the owner's browser (Claude in Chrome, read-only: `get_page_text`/`read_page`/`javascript_tool` returning `document.documentElement.outerHTML`), with personal data removed from the fixture.
- Before finishing: `npm run lint`, `npm run check:boundaries`, `npm run check:i18n`, `npm run typecheck`, `npm test` from the repo root.

## Review Focus

1. **The same offer ticked twice** (two clicks, two tabs, or ticked again after its CV is ready): one `UserOffer`, one task, one CV; the second answer is `queued` or `ready`. Test in Task 4.
2. **The server restarts while a tailoring task is RUNNING**: the task goes back to PENDING (existing stale recovery) and runs once more; it must not write a second CV if the first run finished writing. Test in Task 2 (`runCvTailor` returns early when a CV exists).
3. **The hourly read cap is hit mid-batch**: the rest wait (`runAt` +1 h) without burning attempts, and the list shows "waiting", not "failed". Test in Task 2.
4. **A results page that loads more cards as you scroll, or LinkedIn's SPA navigation**: new cards get checkboxes, old ticks survive, no duplicate checkboxes. Test in Task 6.
5. **A `jobHint` naming an offer of another person or an unknown id**: ignored, falls back to the URL lookup, never serves someone else's CV. Test in Task 5.

---

### Task 1: Queue: typed loops, deferral, a worker process of its own

**Files:**

- Modify: `app/src/server/queue/enqueue.ts` (add `CV_TAILOR`, `TAILOR_SLOTS`)
- Modify: `app/src/server/queue/worker.ts` (types per loop, `TaskDeferred`, task handler registry, several in-flight tasks)
- Create: `app/scripts/worker.ts`; Modify: `app/package.json` (`"worker": "tsx scripts/worker.ts"`), root `package.json` (`"worker": "npm run worker -w @newrole/app"`)
- Test: `app/test/queue-worker.test.ts` (new flow test)

**Interfaces:**

- Produces:
  - `export const CV_TAILOR = "CV_TAILOR"`, `export const TAILOR_SLOTS = 2`; `APP_TASKS` gains `CV_TAILOR`.
  - `export class TaskDeferred extends Error { constructor(readonly until: Date) }`: a handler throws it to put the task back to PENDING with `runAt = until`, `attempts` decremented by one (a deferral is not a try), `lastError: "deferred"`.
  - `export type TaskHandler = (payload: Prisma.JsonValue) => Promise<void>`; `export function registerTaskHandler(type: string, handler: TaskHandler): void`. `workOnce` calls the registered handler for any type not handled inline; unknown type still throws.
  - `claimTask(types: readonly string[])`, `workOnce(signal, deps, types)`, `workerLoop(signal, types)`; `recoverStaleTasks()` unchanged.
  - In-flight tracking becomes `const inFlight = new Set<string>()`; `requeueInFlight()` requeues all of them.
  - `startInServer()` starts one loop for `APP_TASKS` minus `CV_TAILOR`, and `TAILOR_SLOTS` loops for `[CV_TAILOR]`, unless `process.env.TAILOR_WORKER === "external"`.
  - `scripts/worker.ts`: `import "../mcp/env"` (the same env loading the MCP server uses; check `mcp/env.ts` exists, else use `src/server/load-env`), registers handlers (Task 2's `registerCvTailor()`), runs `TAILOR_SLOTS` loops for `[CV_TAILOR]`, stops on SIGINT/SIGTERM via the same `signal` object.

- [ ] **Step 1: Write the failing tests** in `app/test/queue-worker.test.ts` (pattern: `test/quick-tailor.test.ts`; stamp all rows, delete them in `after`):
  - `claims only the given types`: create PENDING `SHEET_SYNC` and `CV_TAILOR` rows; `claimTask([CV_TAILOR])` returns the CV_TAILOR row, status RUNNING.
  - `a registered handler runs and the task succeeds`: `registerTaskHandler("TEST_OK_<stamp>", async () => {})`; with that type in `types`, `workOnce(undefined, {}, [type])` → row status `SUCCEEDED`.
  - `TaskDeferred puts the task back without spending a try`: handler throws `new TaskDeferred(until)`; after `workOnce` the row has `status: "PENDING"`, `attempts: 0`, `runAt` equal to `until`, `lastError: "deferred"`.
  - `a failing handler records the error`: handler throws `new Error("llm-failed")`, `maxAttempts: 1` → `status: "DEAD"`, `lastError: "llm-failed"`.

- [ ] **Step 2: Run to see them fail**
      Run: `cd apps/resume-engine-optimization && node scripts/test-db.mjs run npx tsx --test test/queue-worker.test.ts`
      Expected: FAIL (`registerTaskHandler` / `TaskDeferred` not exported).

- [ ] **Step 3: Implement** the Interfaces above in `enqueue.ts` and `worker.ts`. Keep `SHEET_SYNC`, `LAB_ERASE`, `GMAIL_SYNC` handled as they are. `TaskDeferred` is caught before `recordFailure`.

- [ ] **Step 4: Add `scripts/worker.ts` and the npm scripts.** `app/tsconfig.json` must cover `scripts/*.ts` for typecheck; add it if not.

- [ ] **Step 5: Run the tests and typecheck**
      Run: the Step 2 command, then `npm run typecheck -w @newrole/app`
      Expected: PASS, no type errors.

- [ ] **Step 6: Commit**
      `git commit -m "feat(queue): task handlers, deferral, CV_TAILOR loops and npm run worker"`

### Task 2: The CV_TAILOR task, with its steps in the database

**Files:**

- Create: `app/src/server/apply-list/tailor-task.ts`
- Test: `app/test/apply-list-tailor.test.ts`

**Interfaces:**

- Consumes: Task 1 (`CV_TAILOR`, `registerTaskHandler`, `TaskDeferred`); `tailorCvForJob` (`src/server/cv/tailor.ts:629`), `CvError` (`src/server/cv/service.ts:76`), `assertOfferReadLimit` (`src/server/auth/magic-link.ts:49`), `readOnlyWhenTailoring` (`src/server/offers/service.ts:81`).
- Produces:
  - `export type TailorPayload = { userId: number; jobId: string; locale: CvLanguage; steps?: StepUpdate[] }`
  - `export async function enqueueCvTailor(input: { userId: number; jobId: string; locale: CvLanguage }, client?: Writer): Promise<{ taskId: string; reused: boolean }>`: reuses a PENDING or RUNNING task with the same `userId` and `jobId` (JSON path filters as `enqueueSheetSync`). New tasks get `maxAttempts: 2`.
  - `export async function runCvTailor(payload: Prisma.JsonValue, deps?: { llm?: LlmClient | null; http?: HttpClient; taskId?: string }): Promise<void>`
  - `export function registerCvTailor(deps?: …): void` (calls `registerTaskHandler(CV_TAILOR, …)`); called from `startInServer` and `scripts/worker.ts`.
  - `export type TailorTaskState = { state: "waiting" | "running" | "failed"; steps: StepUpdate[]; error: string | null; taskId: string }`
  - `export async function tailorTaskState(userId: number, jobId: string): Promise<TailorTaskState | null>`: the newest task for that offer; PENDING → `waiting`, RUNNING → `running`, DEAD → `failed` with `error` = `lastError`; SUCCEEDED → `null`.

`runCvTailor` order: parse payload (throw `Error("bad-payload")` if invalid) → if a `CvDocument` with `{ userId, jobId, docType: "CV" }` exists, return → if the job's `originalUrl` is a board (`readOnlyWhenTailoring`) and the person has no saved `UserOffer.text`, call `assertOfferReadLimit(userId)`; on its throw, `throw new TaskDeferred(new Date(Date.now() + 60 * 60_000))` → `tailorCvForJob({ userId, jobId, locale, llm, http, onStep })` where `onStep` merges the update into `payload.steps` of the task row (same merge and order as `progressReporter` in `src/server/cv/tailor-progress.ts`; reuse its `ORDER`) → a `CvError` becomes `throw new Error(error.code)`.

- [ ] **Step 1: Write the failing tests** in `app/test/apply-list-tailor.test.ts` (fixtures: `makeUser`, `makeJob`, `syntheticCv`, a fake `LlmClient` as in `test/quick-tailor.test.ts`):
  - `enqueue twice reuses the task`: two `enqueueCvTailor` calls → same `taskId`, second `reused: true`, one row.
  - `runs and writes one CV`: `runCvTailor(payload, { llm })` → one `CvDocument` with `jobId`; the task payload has `steps` with at least one entry (when run through `workOnce`).
  - `does nothing when the CV exists`: second `runCvTailor` → still one `CvDocument`, `llm.calls` unchanged.
  - `defers when the read cap is spent`: board job (`originalUrl: https://justjoin.it/job-offer/<stamp>`), no saved text, take 60 slots first (call `assertOfferReadLimit` 60 times) → `runCvTailor` rejects with `TaskDeferred` and `until` ≈ now + 1 h (±5 s).
  - `failure keeps the code`: no default CV for the user → rejects with `Error` whose message is `"no-base"`; `tailorTaskState` after a `workOnce` with `maxAttempts: 1` → `{ state: "failed", error: "no-base" }`.

- [ ] **Step 2: Run to see them fail**
      Run: `cd apps/resume-engine-optimization && node scripts/test-db.mjs run npx tsx --test test/apply-list-tailor.test.ts`
      Expected: FAIL (module not found).

- [ ] **Step 3: Implement `tailor-task.ts`** per the Interfaces; call `registerCvTailor()` in `startInServer`.

- [ ] **Step 4: Run tests**: same command. Expected: PASS.

- [ ] **Step 5: Commit**: `git commit -m "feat(apply-list): CV_TAILOR task with steps kept on the task row"`

### Task 3: "Dopasuj CV" runs on the same task

**Files:**

- Modify: `app/src/server/offers/quick-tailor.ts` (drop the in-memory `runs()` map; start = `enqueueCvTailor`; `offerFit` reads `tailorTaskState`)
- Modify: `app/test/quick-tailor.test.ts`

**Interfaces:**

- Consumes: Task 2 `enqueueCvTailor`, `tailorTaskState`, `runCvTailor`.
- Produces: `startQuickTailor` keeps its signature and return type `QuickTailorStart`; `OfferFit.run` keeps its shape `{ state: "running" | "failed"; steps; error } | null`, with `waiting` reported as `running` (the extension's panel already handles `running`). `quickTailorSettled` is removed; tests drive the task with `workOnce(undefined, {}, [CV_TAILOR])`.

- [ ] **Step 1: Change the tests first**: replace `quickTailorSettled(...)` waits with a helper `runQueuedTailor()` that calls `workOnce` until it returns false; keep every existing assertion on `offerFit` (steps, then the CV with its match). Add `a second start while queued answers running` (`startQuickTailor` twice before any `workOnce` → second `{ kind: "running" }`).
- [ ] **Step 2: Run**: `cd apps/resume-engine-optimization && node scripts/test-db.mjs run npx tsx --test test/quick-tailor.test.ts` → FAIL.
- [ ] **Step 3: Implement** in `quick-tailor.ts`. `src/server/cv/tailor-progress.ts` stays for the editor's own tailoring page (`TailorStart`), untouched.
- [ ] **Step 4: Run** the same command and `npx vitest run --root apps/reo-extension test/offer-notice.test.ts` → PASS.
- [ ] **Step 5: Commit**: `git commit -m "refactor(tailor): Dopasuj CV runs as a CV_TAILOR task"`

### Task 4: Intake and the list (server)

**Files:**

- Modify: `app/db/schema.prisma` (`UserOffer.applyListAt DateTime?`, `@@index([userId, applyListAt])`)
- Create: `app/db/migrations/20261206120000_apply_list/migration.sql` (ADD COLUMN, CREATE INDEX only)
- Create: `app/src/server/apply-list/service.ts`
- Test: `app/test/apply-list.test.ts`

**Interfaces:**

- Consumes: `findJobByUrl`, `postingUrlCandidates`, `offerLink`, `confirmOffer`, `keepOffer`, `readOnlyWhenTailoring` (`src/server/offers/service.ts`); `matchOffer` (`src/server/applications/offer-status.ts:155`, rows = the person's tailored `CvDocument`s mapped to `{ jobId, company: targetCompany, title: targetTitle, url: job.originalUrl, appliedAt: createdAt }`); `companyMapFor` as `offerStatus` uses it; Task 2 `enqueueCvTailor`, `tailorTaskState`.
- Produces:
  - `export type ApplyItem = { url: string; title?: string; company?: string; text?: string }`
  - `export type ApplyCode = "queued" | "ready" | "maybe-ready" | "needs-text" | "applied" | "invalid"`
  - `export async function addToApplyList(userId: number, items: ApplyItem[], locale: CvLanguage): Promise<{ url: string; code: ApplyCode; jobId?: string; cvId?: string }[]>`
  - `export async function setApplyText(userId: number, url: string, text: string, locale: CvLanguage): Promise<{ code: "queued" | "ready" | "not-on-list" | "too-short"; jobId?: string }>` (text under 200 chars → `too-short`; stored with `keepOffer(..., { text, origin: "pasted" })`)
  - `export async function tailorAnyway(userId: number, jobId: string, locale: CvLanguage): Promise<{ code: "queued" | "ready" | "not-on-list" }>` (the button on `maybe-ready`)
  - `export async function removeFromApplyList(userId: number, jobId: string): Promise<void>`: sets `applyListAt: null`, deletes a PENDING `CV_TAILOR` task of that offer; never deletes the `UserOffer`.
  - `export type ApplyRow = { jobId: string; company: string; title: string; url: string; state: "waiting" | "running" | "ready" | "maybe-ready" | "needs-text" | "failed"; error: string | null; cvId: string | null; maybeCvId: string | null; addedAt: string }`
  - `export async function listApplyList(userId: number): Promise<ApplyRow[]>`: offers with `applyListAt` set and no `Application` for the same `jobId`; newest first.

Per item in `addToApplyList`: `offerLink(url)` null → `invalid`. Known job (any `postingUrlCandidates` match) else `confirmOffer({ url, company, title, text, textOrigin: "pasted" })` when `company` and `title` are given, else `invalid`. An `Application` with that `jobId` → `applied`. Set `applyListAt = now` (keep an earlier value). A tailored CV for that `jobId` → `ready` + `cvId`. Else `matchOffer` over other tailored CVs finds a role match → `maybe-ready` + `cvId` of that CV, no task. Else a LinkedIn URL (`linkedin.com`) without saved text → `needs-text`. Else `enqueueCvTailor` → `queued`. No item reads a page.

- [ ] **Step 1: Write the migration and schema change**; run `npm run test:db` (test database only). Expected: migration applies.
- [ ] **Step 2: Write the failing tests** in `app/test/apply-list.test.ts`:
  - `a board link with card data becomes an offer and a queued task`: `{ url: "https://justjoin.it/job-offer/<stamp>-x", company: "Acme <stamp>", title: "Backend Developer" }` → `queued`; one `UserOffer` with `applyListAt` set; one `CV_TAILOR` row; no HTTP call (pass no http and assert nothing was fetched by giving a `findJobByUrl` miss only).
  - `the same item twice` (Review Focus 1) → second answer `queued`, still one `UserOffer`, one task; after a CV exists → `ready` with `cvId`.
  - `linkedin without text needs text, with text is queued`: `https://www.linkedin.com/jobs/view/<n>/` → `needs-text`; `setApplyText` with 300 chars → `queued`; 50 chars → `too-short`.
  - `same company and role elsewhere is maybe-ready`: a tailored CV for "Acme <stamp>" / "Senior Backend Developer" on another job; add a theprotocol item with the same company and "Senior Backend Developer" → `maybe-ready`, no task created; `tailorAnyway` → `queued`.
  - `applied offer`: an `Application` with that `jobId` → `applied`; `listApplyList` does not show it.
  - `remove keeps the offer`: `removeFromApplyList` → `applyListAt` null, PENDING task gone, `UserOffer` still there.
  - `missing company or title on an unknown link is invalid`; `26 items` is the route's job (Task 5), not tested here.
  - `listApplyList states`: one each of waiting (PENDING task), failed (DEAD task, `error` = code), ready (CV exists), needs-text.
- [ ] **Step 3: Run**: `cd apps/resume-engine-optimization && node scripts/test-db.mjs run npx tsx --test test/apply-list.test.ts` → FAIL.
- [ ] **Step 4: Implement `service.ts`** per the Interfaces.
- [ ] **Step 5: Run** the same command → PASS; `npm run typecheck -w @newrole/app` → no errors.
- [ ] **Step 6: Commit** (schema, migration, service, test): `git commit -m "feat(apply-list): intake, list states and removal"`

### Task 5: The routes and the CV hint for the form

**Files:**

- Create: `app/src/app/api/ext/apply-list/route.ts` (GET, POST, DELETE, OPTIONS), `app/src/app/api/ext/apply-list/text/route.ts` (POST, OPTIONS), `app/src/app/api/ext/apply-list/anyway/route.ts` (POST, OPTIONS)
- Modify: `app/src/server/autofill/http.ts` (`FillBodySchema.jobHint`), `app/src/server/autofill/fill.ts` (`cvForFill`, `fillForm`, `FillResult.cv`), `app/src/app/api/ext/fill/route.ts` (pass `jobHint`)
- Test: `app/src/server/autofill/fill.test.ts` (extend), `app/test/apply-list.test.ts` (extend)

**Interfaces:**

- Consumes: Task 4 service functions; `withToken`, `readJson`, `jsonResponse`, `preflight` (`src/server/autofill/http.ts`), as `api/ext/tailor/route.ts` uses them.
- Produces (HTTP, all behind `withToken`):
  - `POST /api/ext/apply-list` body `{ items: ApplyItem[] (1..25; url ≤ 2000, title ≤ 200, company ≤ 120, text ≤ 60000), locale: "pl" | "en" }` → `{ results: [...] }`. More than 25 → 400.
  - `GET /api/ext/apply-list` → `{ rows: ApplyRow[] }`
  - `DELETE /api/ext/apply-list?jobId=` → `{ ok: true }`
  - `POST /api/ext/apply-list/text` `{ url, text, locale }` → `{ code, jobId? }`
  - `POST /api/ext/apply-list/anyway` `{ jobId, locale }` → `{ code }`
  - `FillBodySchema` gains `jobHint: z.string().trim().max(64).optional()`.
  - `cvForFill(userId: number, url: string, jobHint?: string | null): Promise<{ id: string; title: string; offer: { company: string; title: string } | null } | null>`: order: (1) `jobHint` → `tailoredCv(userId, jobHint)` only if the person has a `UserOffer` for it; (2) URL lookup as today; (3) no match: `matchOffer` of the page's rule-extracted company/title (`extractJobByRules(page)`) against offers on the person's apply list that have a tailored CV; (4) default CV with `offer: null`. `offer` is set whenever a tailored CV is chosen, for the panel to name it.

- [ ] **Step 1: Write the failing tests**
  - `fill.test.ts` (or a flow test if `cvForFill` needs the DB; follow where its current tests live): `jobHint of own offer gives its CV`; `jobHint of another person's offer is ignored` (Review Focus 5) → URL/default CV; `unknown jobHint is ignored`; `no hint, ATS page of a listed offer by company and title gives that CV`, with `offer` named.
  - `apply-list.test.ts`: call the route handlers with a `Request` and a test token (pattern: an existing ext route test, e.g. `src/server/autofill/http.test.ts` / `test/auth.test.ts` for tokens): 26 items → 400; GET returns rows; DELETE removes.
- [ ] **Step 2: Run** the two test commands → FAIL.
- [ ] **Step 3: Implement** the routes and the `cvForFill` change.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(apply-list): ext routes and the offer's CV in the form by jobHint"`

### Task 6: Extension: the list-adapter frame and justjoin.it

**Files:**

- Create: `ext/lib/boards/index.js` (registry), `ext/lib/boards/justjoin.js`, `ext/lib/pick.js` (checkboxes, bar, ticks, observer)
- Create: `ext/entrypoints/pick.content.ts` (matches `JOB_BOARD_MATCHES` + `LINKEDIN_MATCHES`, calls `startPick()`)
- Modify: `ext/lib/background.js` (messages `applyAdd`, `applyText`, `applyList`, `applyRemove`, `applyAnyway` → the Task 5 routes; `applyAdd` passes `locale: localeOf(navigator.language)`)
- Modify: `ext/lib/copy.js` (keys under `pick.*`, both languages)
- Create: `ext/test/fixtures/justjoin-list.html` (saved from the live page, personal data removed), `ext/test/pick.test.ts`

**Interfaces:**

- Produces:
  - Adapter shape (JSDoc typedef in `boards/index.js`): `{ id: string, matches(url: URL): boolean, cards(root: ParentNode): Array<{ el: Element, url: string, title: string | null, company: string | null }>, openOffer?(doc: Document): { url: string, title: string | null, company: string | null, text: string, whole: boolean } | null, applyButton?(doc: Document): Element | null }`
  - `export function adapterFor(url: URL): Adapter | null`; `export const ADAPTERS = [justjoin]` (Tasks 7–8 append).
  - `startPick({ doc = document, send } = {})` in `pick.js`: for the adapter of `location`, adds one checkbox per card (marker attribute `data-nr-pick` so a card is never handled twice), a fixed bar "Add selected (n)" shown when n > 0, sends `applyAdd` with the ticked cards' `{ url, title, company }` in chunks of 25, then marks each card with the result code's label. Ticks live in a `Map` by URL for the tab's life; a `MutationObserver` on `doc.body` (debounced 300 ms) handles cards added on scroll and SPA route changes.
  - Every label from `copy.js`: `pick.add.one|few|many` with `{n}`, `pick.code.queued|ready|maybe-ready|needs-text|applied|invalid`, `pick.limited`.

- [ ] **Step 1: Save the fixture.** With the owner present, open a justjoin.it results page in their Chrome (Claude in Chrome, new tab), save the list's HTML to `ext/test/fixtures/justjoin-list.html`. Record in the fixture's first line a comment with the date and URL it came from. Remove anything personal.
- [ ] **Step 2: Write the failing tests** in `ext/test/pick.test.ts` (jsdom; chrome stub as in `test/popup.test.ts`):
  - `justjoin adapter finds the cards`: on the fixture, `cards()` returns ≥ 5 entries, each `url` matches `^https://justjoin\.it/job-offer/`, `title` non-empty.
  - `one checkbox per card, also for cards added later` (Review Focus 4): `startPick` on the fixture; count `[data-nr-pick]` = card count; append a cloned card + flush the observer → count + 1; call the observer again → no duplicates.
  - `ticks survive a re-render`: tick 2, replace the list's DOM with a clone, flush → the 2 cards' checkboxes are checked.
  - `the bar sends the ticked cards`: tick 3, click the bar → one `applyAdd` message with 3 items `{url,title,company}` and `locale`; cards show the label for each returned code.
  - `copy`: `pick.*` keys exist in `pl` and `en` (extend `test/copy.test.ts` if it checks key parity; it is the existing pattern).
- [ ] **Step 3: Run**: `npx vitest run --root apps/reo-extension test/pick.test.ts` → FAIL.
- [ ] **Step 4: Implement** the files above.
- [ ] **Step 5: Run** that file, then `npx vitest run --root apps/reo-extension` (all, incl. `i18n.test.ts`) and `npm run ext:build` → PASS, build succeeds.
- [ ] **Step 6: Commit**: `git commit -m "feat(ext): pick offers on a results list; justjoin.it adapter"`

### Task 7: theprotocol.it adapter and the portal forms

**Files:**

- Create: `ext/lib/boards/theprotocol.js`; fixtures `ext/test/fixtures/theprotocol-list.html`, `ext/test/fixtures/justjoin-form.html`, `ext/test/fixtures/theprotocol-form.html`
- Modify: `ext/lib/boards/index.js` (append), `ext/entrypoints/content.ts` (matches `[...ATS_MATCHES, ...FORM_BOARD_MATCHES]`), `ext/lib/hosts.js` (`export const FORM_BOARD_MATCHES = ["https://*.justjoin.it/*", "https://*.theprotocol.it/*"]`), `ext/lib/content.js` (send `jobHint`; show `offer` from the fill result)
- Modify: `ext/lib/background.js`: `applyFrom` message stores `{ jobId, at }` for the sender tab in `chrome.storage.session` under `hint:<tabId>`; `chrome.tabs.onCreated` copies the opener's hint to the new tab when `openerTabId` has one; `fill` adds `jobHint` from `hint:<tabId>` (hints older than 2 h are dropped); `chrome.tabs.onRemoved` deletes it.
- Modify: `ext/lib/offer-notice.js`: on an offer page that is on the apply list (its `offerFit` answer has a `jobId`), clicking the adapter's `applyButton()` (listener only; it does not click) sends `applyFrom`.
- Test: `ext/test/pick.test.ts` (extend), `ext/test/form-dom.test.ts` (extend), `ext/test/extension-runtime.test.ts` (extend)

**Interfaces:**

- Consumes: Task 6 adapter shape; Task 5 `jobHint` and `cv.offer`.
- Produces: `applyFrom` message `{ jobId: string }`; `FORM_BOARD_MATCHES`.

Verify before relying on it: that `Tab.openerTabId` is given to `tabs.onCreated` with the current permissions (`storage`, `activeTab`, `scripting`) — check Chrome's `chrome.tabs` reference and record the finding in a code comment with its URL. If it needs the `tabs` permission, stop and ask the owner before adding a permission.

- [ ] **Step 1: Save the three fixtures** (theprotocol list; the apply form on one justjoin.it and one theprotocol.it offer, opened by the owner; no form submitted).
- [ ] **Step 2: Write the failing tests**:
  - `theprotocol adapter finds the cards` (as in Task 6).
  - `form-dom.test.ts`: on each form fixture, the existing filler finds the name, e-mail and file fields and attaches the CV file; if a field is missed, the test names it and a portal form adapter (`ext/lib/boards/<id>.js` `formRoot(doc)`) is added in Step 4.
  - `extension-runtime.test.ts`: `applyFrom` from tab 1, `onCreated({ id: 2, openerTabId: 1 })`, then a `fill` from tab 2 posts `jobHint`; a hint older than 2 h is not sent; `onRemoved(2)` clears it.
- [ ] **Step 3: Run**: `npx vitest run --root apps/reo-extension test/pick.test.ts test/form-dom.test.ts test/extension-runtime.test.ts` → FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** all extension tests and `npm run ext:build` → PASS.
- [ ] **Step 6: Commit**: `git commit -m "feat(ext): theprotocol.it list, forms on both boards, the offer's CV after Apply"`

### Task 8: LinkedIn, the careful way

**Files:**

- Create: `ext/lib/boards/linkedin.js` (`cards`, `openOffer`), fixture `ext/test/fixtures/linkedin-list.html` (list with an open detail pane)
- Modify: `ext/lib/pick.js` (on LinkedIn: when `openOffer()` returns an offer whose URL is ticked and `whole` is true, send `applyText`; if `whole` is false, label the card `pick.expand`), `ext/lib/boards/index.js`
- Modify: `ext/lib/offer-notice.js`: when an Easy Apply dialog is open (`[role='dialog']` containing the Easy Apply form — selector from the fixture) on an offer whose `offerFit` has a CV, show a small panel next to it with "Download CV" (Task 9's `downloadCv`). Nothing inside the dialog is touched.
- Test: `ext/test/pick.test.ts`, `ext/test/linkedin-panel.test.ts` (extend)

**Interfaces:**

- Consumes: Task 6 frame; `linkedInJobId(href)` (`ext/lib/offer.js:18`) to build canonical `https://www.linkedin.com/jobs/view/<id>/` URLs.
- Produces: LinkedIn `openOffer(doc)` returns `whole: true` only when the description container has no collapsed "show more" control (selector from the fixture) and its text does not end in "…"; `text` capped at 60 000 chars.

- [ ] **Step 1: Save the fixture** on a LinkedIn jobs search with one offer open in the pane, read-only, by the owner. Also one with the description collapsed, if LinkedIn shows it so (record which).
- [ ] **Step 2: Write the failing tests**:
  - `linkedin cards carry canonical URLs`: every `url` matches `^https://www\.linkedin\.com/jobs/view/\d+/$`.
  - `the open offer's text goes to the app when whole`: tick the card of the open offer → `applyAdd` gives `needs-text` → `applyText` sent once with the pane's text.
  - `a collapsed description is not sent`: `whole: false` → no `applyText`, card label `pick.expand`.
  - `nothing on linkedin is clicked`: spy on `HTMLElement.prototype.click` and `dispatchEvent` for the page's own elements during `startPick` → never called on LinkedIn nodes (only on the extension's own checkbox and bar).
  - `Easy Apply panel offers the CV`: dialog fixture + `offerFit` with a CV → panel with the download button; the dialog's DOM is unchanged (compare `outerHTML` before/after).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** all extension tests + `npm run ext:build` → PASS.
- [ ] **Step 6: Commit**: `git commit -m "feat(ext): LinkedIn list, offer text from the open pane, CV next to Easy Apply"`

### Task 9: Popup list, "Download CV", app copy and docs

**Files:**

- Modify: `ext/entrypoints/popup/index.html`, `ext/lib/popup.js` (an "Apply list" section: rows from `applyList`, state label, link to the offer, "Download CV", "Open in editor", "Remove", on `maybe-ready` "Tailor anyway"; refreshes every 5 s while any row is `waiting`/`running`)
- Create: `ext/lib/download.js`: `export async function downloadCv(id, send, doc = document)` asks the background `cv` message (existing, returns `{ base64, name, type }`) and saves it with a temporary `<a download>` and an object URL. No new permission.
- Modify: `ext/lib/offer-notice.js` (panel: "Download CV" when the offer has a CV), `ext/lib/content.js` (form panel: "Download CV" for the CV the fill chose)
- Create: `app/src/app/i18n/copy-apply-list.ts` only if the app shows any of this; the error codes the popup shows are translated in `ext/lib/copy.js` (`apply.err.<code>` for every `CvErrorCode` plus `bad-payload`).
- Modify: `ext/README.md` (section "Lista do aplikowania"; lines in "Co wysyła": ticked cards' URL, title, company; on LinkedIn the text of the offer the person opened), `README.md` root if it lists extension features, `CHANGELOG.md` (Unreleased).
- Test: `ext/test/popup.test.ts` (extend), `ext/test/download.test.ts`

- [ ] **Step 1: Write the failing tests**:
  - `popup.test.ts`: `applyList` reply with one row per state → each row shows its translated label in `pl` and `en`; "Remove" sends `applyRemove` with `jobId`; "Tailor anyway" sends `applyAnyway`; a `failed` row with `error: "no-base"` shows `apply.err.no-base`.
  - `download.test.ts`: `downloadCv("cv1", send)` → `send` called with `{ type: "cv", id: "cv1" }`, an anchor with `download` = the returned name was clicked, the object URL revoked.
- [ ] **Step 2: Run**: `npx vitest run --root apps/reo-extension test/popup.test.ts test/download.test.ts` → FAIL.
- [ ] **Step 3: Implement**; write the README sections in Polish (the extension README is Polish) and the CHANGELOG line.
- [ ] **Step 4: Run** everything CI runs, from the repo root: `npm run lint && npm run check:boundaries && npm run check:i18n && npm run typecheck && npm test` → all pass.
- [ ] **Step 5: Manual check with the owner** (`superpowers:verification-before-completion`): back up the real DB (pg_dump to `~/Backups/newrole.it`, row counts), `npm run db:deploy`, restart the dev server on 43123, `npm run ext:build`, reload the extension; tick 3 offers on justjoin.it, watch them reach "CV ready" in the popup, download one CV, open one offer → Apply → the form gets that CV. Report what was and was not checked.
- [ ] **Step 6: Commit**: `git commit -m "feat(ext): apply list in the popup, Download CV, docs"`
