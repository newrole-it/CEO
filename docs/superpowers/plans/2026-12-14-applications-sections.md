# Applications list sections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The "Aktywne" tab of `/applications` shows four sections (in progress, remind, waiting, silent for 21 days), so that live applications are on top and silent ones sink without a status change.

**Architecture:** A pure function places each active application in a section from its status and the existing follow-up rule (`followupFor`). The page loads one extra date per application (the last note or mail) because list rows carry no timeline. The table renders one `<tbody>` per section; the default order of every other list changes in one shared ranking function.

**Tech Stack:** Next.js (app router), React client components, Prisma, vitest (unit), `tsx --test` flow tests on the `*_test` database.

**Spec:** `docs/superpowers/specs/2026-12-14-applications-sections-design.md`

All paths below are relative to `apps/resume-engine-optimization/` unless they start with `docs/`.

## Global Constraints

- The database in `.env` is the owner's real data. No migration in this plan. Tests touch only the `*_test` database (`AGENTS.md`).
- Commit only if the owner asked for commits in this session; otherwise skip every "Commit" step and leave the files in the working tree. Never `git stash`, `git checkout` or `git reset`: the tree holds other sessions' changes. Stage only the files a task names.
- Every string a person reads goes to `src/app/i18n/copy-applications.ts`, in Polish and English in the same change. One key is one whole sentence; counts that change the words get `.one`, `.few`, `.many` keys chosen with `pluralKind(n, locale)`. Polish uses the capitalised "Ty".
- The threshold is `COLD_AFTER_DAYS` (21) from `src/server/applications/followups.ts`. Do not add another constant or a setting.
- No automatic status change anywhere.
- Before finishing, from the repository root: `npm run lint`, `npm run check:boundaries`, `npm run check:i18n`, `npm run typecheck`, `npm test`.

## Review Focus

1. An APPLIED row whose `nextStepAt` is in the future and that is older than 21 days: expected in "Czekam na odpowiedź", not in the silent section (the person's own date wins). Test in Task 2.
2. An imported row with a status past APPLIED and `statusChangedAt` = import time: expected in "W toku" regardless of dates. Test in Task 2.
3. A status the code does not know (a hand-edited sheet value): expected last in every order, and no crash in the sections. Test in Task 1 and Task 2.
4. Search that matches only rows in the collapsed section: expected the section opens and the rows are visible. Test in Task 4 (pure helper) and checked by hand in Task 5.
5. The bulk action when one of the updates fails: expected the rows that failed go back to APPLIED on screen, the others stay GHOSTED, and the toast says how many were changed. Checked by hand in Task 5; the helper that splits results is tested in Task 4.

---

### Task 1: One list order, later stages first

**Files:**

- Modify: `src/shared/applications.ts` (add `listRank`)
- Modify: `src/server/applications/logic.ts:498-508` (`compareApplications`)
- Modify: `src/app/applications/ApplicationTable.tsx:24-29` (`defaultOrder`)
- Test: `src/server/applications/logic.test.ts:256-264`, `src/server/applications/sheet-table.test.ts` (only if it pins the old order)

**Interfaces:**

- Produces: `listRank(status: string): number` in `src/shared/applications.ts`. Values: OFFER 0, FINAL 1, TASK 2, INTERVIEW 3, SCREENING 4, APPLIED 5, ACCEPTED 6, REJECTED 7, WITHDRAWN 8, GHOSTED 9, DELETED 10, anything else 11.

- [ ] **Step 1: Replace the existing order test in `logic.test.ts`**

```ts
it("puts later stages first, then applied, then closed; newest first inside", () => {
  const rows = [
    { id: "rej", status: "REJECTED", appliedAt: new Date("2026-10-10") },
    { id: "int", status: "INTERVIEW", appliedAt: new Date("2026-10-01") },
    { id: "old", status: "APPLIED", appliedAt: new Date("2026-10-02") },
    { id: "new", status: "APPLIED", appliedAt: new Date("2026-10-05") },
    { id: "offer", status: "OFFER", appliedAt: new Date("2026-09-01") },
    { id: "odd", status: "SOMETHING", appliedAt: new Date("2026-10-20") },
  ]
  expect([...rows].sort(compareApplications).map((row) => row.id)).toEqual([
    "offer",
    "int",
    "new",
    "old",
    "rej",
    "odd",
  ])
})
```

- [ ] **Step 2: Run it and see it fail**

Run (repository root): `npm test -w @newrole/app -- src/server/applications/logic.test.ts`
Expected: FAIL, the received order starts with `"new"`.

- [ ] **Step 3: Add `listRank` and use it in `compareApplications` and `defaultOrder`**

Both comparators become `listRank(a.status) - listRank(b.status) || <newest appliedAt first>`. Update their doc comments ("Later stages first, then applied, then closed").

- [ ] **Step 4: Run the unit tests of the folder**

Run: `npm test -w @newrole/app -- src/server/applications`
Expected: PASS. If `sheet-table.test.ts` fails because it pinned the old order, change its expected order to the new one; the sheet is meant to follow (spec, "Other tabs, the sheet and MCP").

- [ ] **Step 5: Commit** (see Global Constraints)

`feat(applications): list later stages first`

---

### Task 2: The section rule

**Files:**

- Create: `src/server/applications/sections.ts`
- Test: `src/server/applications/sections.test.ts`

**Interfaces:**

- Consumes: `followupFor`, `FollowupRow`, `FollowupApplication` from `./followups`; `listRank` from Task 1.
- Produces:

```ts
export const SECTIONS = ["progress", "nudge", "waiting", "cold"] as const
export type Section = (typeof SECTIONS)[number]

export type SectionInput = Pick<
  FollowupApplication,
  | "id"
  | "company"
  | "title"
  | "status"
  | "appliedAt"
  | "statusChangedAt"
  | "nextStep"
  | "nextStepAt"
>
export type Placed<T> = { row: T; section: Section; followup: FollowupRow }

/** null when the application is not active. lastContactAt: ISO of the latest note or mail. */
export function placeApplication<T extends SectionInput>(
  row: T,
  lastContactAt: string | null,
  now: Date
): Placed<T> | null

/** The spec's order inside a section. */
export function compareInSection(
  section: Section
): (a: Placed<SectionInput>, b: Placed<SectionInput>) => number

/** Active rows grouped by section, each group in its order; empty sections are present as []. */
export function sectionRows<T extends SectionInput>(
  rows: T[],
  contacts: Record<string, string>,
  now: Date
): Record<Section, Placed<T>[]>
```

Rule: status past APPLIED → `progress`. APPLIED: follow-up state `cold` → `cold`; `due` or `overdue` → `nudge`; `waiting` → `waiting`. `placeApplication` calls `followupFor` with `events` = one `{ type: "note", toStatus: null, at: lastContactAt, channel: "web" }` when `lastContactAt` is set, else `[]`. That gives the same answer as the full timeline, because `statusChangedAt` already holds the latest status move.

Order inside: `progress` by `listRank` ascending, then `statusChangedAt` newest first; `nudge` by `followup.daysOverdue` descending, then `daysSinceApplied` descending; `waiting` by `appliedAt` newest first; `cold` by `followup.daysQuiet` descending. Ties break on `id`.

- [ ] **Step 1: Write the failing tests**

With `NOW = new Date("2026-12-14T12:00:00")` and a helper `app(over)` that builds an APPLIED `SectionInput` applied `daysAgo(n)`:

```ts
it("places by status and silence", () => {
  const section = (over, contact = null) => placeApplication(app(over), contact, NOW)?.section
  expect(section({ status: "SCREENING" })).toBe("progress")
  expect(section({ appliedAt: daysAgo(3) })).toBe("waiting")
  expect(section({ appliedAt: daysAgo(7) })).toBe("nudge")
  expect(section({ appliedAt: daysAgo(20) })).toBe("nudge")
  expect(section({ appliedAt: daysAgo(21) })).toBe("cold")
  expect(section({ status: "REJECTED" })).toBeUndefined()
  expect(section({ status: "SOMETHING" })).toBeUndefined()
})
it("a contact restarts the wait", () => {
  expect(placeApplication(app({ appliedAt: daysAgo(30) }), daysAgo(2), NOW)?.section).toBe(
    "waiting"
  )
})
it("the person's own date wins over the 21 days", () => {
  expect(
    placeApplication(app({ appliedAt: daysAgo(40), nextStepAt: daysAgo(-5) }), null, NOW)?.section
  ).toBe("waiting")
  expect(
    placeApplication(app({ appliedAt: daysAgo(40), nextStepAt: daysAgo(1) }), null, NOW)?.section
  ).toBe("nudge")
})
it("an imported row past APPLIED is in progress whatever its dates", () => {
  expect(
    placeApplication(
      app({ status: "INTERVIEW", appliedAt: daysAgo(60), statusChangedAt: daysAgo(0) }),
      null,
      NOW
    )?.section
  ).toBe("progress")
})
it("orders each section", () => {
  const out = sectionRows(
    [
      app({ id: "scr", status: "SCREENING" }),
      app({ id: "off", status: "OFFER" }),
      app({ id: "c30", appliedAt: daysAgo(30) }),
      app({ id: "c45", appliedAt: daysAgo(45) }),
      app({ id: "w1", appliedAt: daysAgo(1) }),
      app({ id: "w5", appliedAt: daysAgo(5) }),
      app({ id: "n8", appliedAt: daysAgo(8) }),
      app({ id: "n15", appliedAt: daysAgo(15) }),
      app({ id: "rej", status: "REJECTED" }),
    ],
    {},
    NOW
  )
  const ids = (s) => out[s].map((p) => p.row.id)
  expect(ids("progress")).toEqual(["off", "scr"])
  expect(ids("nudge")).toEqual(["n15", "n8"])
  expect(ids("waiting")).toEqual(["w1", "w5"])
  expect(ids("cold")).toEqual(["c45", "c30"])
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npm test -w @newrole/app -- src/server/applications/sections.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `sections.ts` to the interface above**

The file must stay pure: imports only from `./followups` and `src/shared/applications`.

- [ ] **Step 4: Run and see them pass**

Same command. Expected: PASS.

- [ ] **Step 5: Commit**

`feat(applications): section rule for the active list`

---

### Task 3: The last contact date for the list

**Files:**

- Modify: `src/server/applications/service.ts` (new export next to `listApplications`)
- Test: create `test/applications-contacts.test.ts` (flow test; copy the setup of `test/apply-list.test.ts`, which imports `./only-test-db` first)

**Interfaces:**

- Produces: `lastContacts(userId: number): Promise<Record<string, string>>` — application id → ISO time of its latest `ApplicationEvent` of type `note` or `mail`. Applications with no such event are absent. Only the given user's applications.
- The page starts calling it in Task 5; this task ends at the tested function.

- [ ] **Step 1: Write the failing flow test**

Create two users. For user A: one application with no note, one with two notes added through `addApplicationNote` (the later one is the expected value), one application of user B with a note. Assert: `lastContacts(A)` has exactly one key (the noted application), its value equals the later note's `at.toISOString()`, and user B's application id is not in it.

- [ ] **Step 2: Run and see it fail**

Run: `cd apps/resume-engine-optimization && node scripts/test-db.mjs run npx tsx --test test/applications-contacts.test.ts`
Expected: FAIL, `lastContacts` is not exported. (`npm run test:db` once first if the test database does not exist.)

- [ ] **Step 3: Implement `lastContacts`**

One `db.applicationEvent.groupBy({ by: ["applicationId"], where: { type: { in: ["note", "mail"] }, application: { userId } }, _max: { at: true } })`. If Prisma rejects the relation filter inside `groupBy`, read the user's application ids first and filter by `applicationId: { in: ids }`.

- [ ] **Step 4: Run and see it pass**

Same command. Expected: PASS.

- [ ] **Step 5: Commit**

`feat(applications): last contact date per application`

---

### Task 4: Copy and screen helpers

**Files:**

- Modify: `src/app/i18n/copy-applications.ts` (Polish block near line 23-75, English block near line 328-375)
- Modify: `src/app/applications/rows.ts`
- Test: `src/server/applications/sections.test.ts` (helpers below live in `sections.ts` so they are covered by vitest)

**Interfaces:**

- Produces copy keys (Polish source; write the English ones in the same change):
  - `app.sec.progress` "W toku", `app.sec.nudge` "Przypomnij się", `app.sec.waiting` "Czekam na odpowiedź", `app.sec.cold` "Bez odpowiedzi od {n} dni" (`n` = `COLD_AFTER_DAYS`)
  - `app.sec.show` "Pokaż", `app.sec.hide` "Zwiń"
  - `app.sec.closeAll` "Oznacz wszystkie jako Brak odpowiedzi"
  - `app.sec.closeAll.confirm.one|few|many` "Oznaczyć {n} aplikację jako „Brak odpowiedzi”?" (and the plural forms)
  - `app.sec.closeAll.done.one|few|many` "Oznaczono {n} aplikację jako „Brak odpowiedzi”." (and the plural forms)
  - `app.sec.closeAll.partial` "Oznaczono {done} z {all}. Reszty nie udało się zapisać."
  - `app.badge.quiet.one|few|many` "cisza od {n} dnia" / "cisza od {n} dni"
- Produces in `sections.ts`:

```ts
/** Is the collapsed section shown open: the person opened it, or a search matches a row in it. */
export function coldOpen(opened: boolean, query: string, coldCount: number): boolean
// true when opened, or when query.trim() is not empty and coldCount > 0

/** Splits the results of the bulk close into rows saved and rows to put back. */
export function splitSettled<T>(
  rows: T[],
  results: PromiseSettledResult<unknown>[]
): { done: T[]; failed: T[] }
```

- [ ] **Step 1: Write the failing tests for `coldOpen` and `splitSettled`**

```ts
expect(coldOpen(false, "", 3)).toBe(false)
expect(coldOpen(true, "", 3)).toBe(true)
expect(coldOpen(false, " allegro ", 2)).toBe(true)
expect(coldOpen(false, "allegro", 0)).toBe(false)
expect(
  splitSettled(
    ["a", "b"],
    [
      { status: "fulfilled", value: 1 },
      { status: "rejected", reason: new Error("x") },
    ]
  )
).toEqual({ done: ["a"], failed: ["b"] })
```

- [ ] **Step 2: Run and see them fail**

Run: `npm test -w @newrole/app -- src/server/applications/sections.test.ts`
Expected: FAIL, not exported.

- [ ] **Step 3: Implement both helpers and add every copy key in both languages**

- [ ] **Step 4: Run the tests and the copy checks**

Run: `npm test -w @newrole/app -- src/server/applications/sections.test.ts && npm run typecheck && npm run check:i18n`
Expected: PASS; typecheck fails if a key is missing in English.

- [ ] **Step 5: Commit**

`feat(applications): copy and helpers for list sections`

---

### Task 5: Sections on the screen and "close all silent"

**Files:**

- Modify: `src/app/applications/page.tsx` (load `lastContacts(user.id)` in the existing `Promise.all`, pass `contacts`)
- Modify: `src/app/applications/ApplicationsScreen.tsx` (prop `contacts: Record<string, string>`; `visible` at lines 231-235; the table call at lines 451-462; new `closeCold`)
- Modify: `src/app/applications/ApplicationTable.tsx` (sections)
- Modify: the stylesheet that defines `.apps-table` (find it with `grep -rn "apps-table" --include="*.css" .`)

**Interfaces:**

- Consumes: `sectionRows`, `SECTIONS`, `Section`, `Placed`, `coldOpen`, `splitSettled` (Tasks 2 and 4); `lastContacts` (Task 3); copy keys (Task 4); `compareBy` and `Sort` already in `ApplicationTable.tsx`.
- Produces: `ApplicationTable` gains optional props:

```ts
sections?: Record<Section, Placed<AppRow>[]>   // when set, render one <tbody> per non-empty section
coldOpen?: boolean
onToggleCold?: () => void
onCloseCold?: () => void
```

Without `sections` the table renders exactly as today (tabs "Wszystkie", "Zakończone", "Odrzucone").

Behaviour to build:

1. In `ApplicationsScreen`, for `group === "active"`: filter rows with `inGroup` and `matchesQuery` as today, then `sectionRows(filtered, contacts, new Date())`. When the person picked a column sort, re-sort each section's rows with the existing `compareBy` instead of the section's own order.
2. Each non-empty section renders a header row (`<tr>` with one `<th scope="rowgroup" colSpan={9}>`) holding the name and the count. The `cold` section's header also holds the show/hide button (`aria-expanded`) and the "close all" button; its rows render only when `coldOpen(opened, q, count)` is true. `opened` is React state, false on mount.
3. "W etapie od" cell: for `nudge`, `waiting` and `cold` rows show `daysLabel` computed from `followup.daysQuiet`; for `progress` rows keep today's value. A `progress` row whose `followup.state` is `due` or `overdue` and whose `followup.kind` is `after-reply` gets the badge `app.badge.quiet.*` with `followup.daysQuiet`; an `own-date` overdue step is already shown by the "Następny krok" cell.
4. `closeCold`: `window.confirm(t("app.sec.closeAll.confirm.*", { n }))`; on yes, set the rows to GHOSTED on screen, run `invoke(updateApplication, { id, status: "GHOSTED", stageNote: null })` for each with `Promise.allSettled`, `splitSettled` the results, put `failed` rows back, `replace` the saved ones with the returned views, and show one toast: `done` text with an undo action that calls `updateApplication` with `status: "APPLIED"` for each saved row, or the `partial` text when any failed.
5. The mobile layout of the table (the block after `.apps-desktop`) gets the same section headers; read that block before changing it.

- [ ] **Step 1: Wire `contacts` from `page.tsx` to the screen and build the sections in `ApplicationsScreen`**

- [ ] **Step 2: Render sections, the collapsed state and the days-of-silence cell in `ApplicationTable`**

- [ ] **Step 3: Add `closeCold` and its buttons**

- [ ] **Step 4: Run the static checks**

Run (repository root): `npm run lint && npm run check:boundaries && npm run check:i18n && npm run typecheck && npm test`
Expected: all pass.

- [ ] **Step 5: Check it in the running app on a copy of the data, not the real database**

The app on port 43123 runs from this worktree against the real database, so do not press "close all" there. Open `http://localhost:43123/applications` and check by eye only: four sections with counts, the silent one collapsed, a search for a company in the silent section opens it, a column sort keeps the sections, "Wszystkie" lists later stages first. Report the counts seen. The bulk action itself is checked by the owner, or on a database whose name ends in `_test`.

- [ ] **Step 6: Commit**

`feat(applications): sections in the active list, close all silent`

---

### Task 6: Product notes

**Files:**

- Modify: `docs/product/plan-aplikacje.md` (E2.1, line 56: the filters and the default order)
- Modify: `CHANGELOG.md` at the repository root (it has uncommitted changes from another session: add one entry, touch nothing else)

- [ ] **Step 1: Describe the sections, the 21-day rule and the new default order in E2.1; add the changelog entry in the file's existing style**

- [ ] **Step 2: Commit**

`docs: applications list sections`
