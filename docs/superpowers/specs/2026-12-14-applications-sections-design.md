# Applications list: what is moving on top, silence sinks by itself

Date: 2026-12-14. Status: design, waiting for the owner's approval. Size: a small change (one
screen, one shared rule, no schema change).

Paths: `app/` = `apps/resume-engine-optimization/`.

## Intent

The owner's words (2026-12-14, translated): tracking is hard because a lot of applications show
as current, and the ones that reached a next stage are at the end of the list. Plan a smart way
to show and track them, perhaps with a state that depends on the time since applying ("no reply
for longer than..."), so that the real ones can be tracked.

Why: the "Aktywne" tab is the default view and the place the owner works from. Today it is led by
applications nobody answered, and the few that are alive are below them.

## What happens today

- `compareApplications` (`app/src/server/applications/logic.ts:498`) and `defaultOrder`
  (`app/src/app/applications/ApplicationTable.tsx:26`) sort by the index of the status in
  `APPLICATION_STATUSES`, then by `appliedAt`, newest first. APPLIED has index 0, so it is always
  first.
- The owner's database on 2026-12-14: 36 active applications, 31 APPLIED, 4 SCREENING,
  1 INTERVIEW. Of the 31 APPLIED, 11 were sent 21 or more days ago, 1 was sent 14 to 20 days ago,
  14 were sent 7 to 13 days ago and 5 less than 7 days ago. No application has the status GHOSTED.
- A time rule already exists in `app/src/server/applications/followups.ts`: `followupFor` gives
  each active application a state (`waiting`, `due`, `overdue`, `cold`). An APPLIED application
  is `cold` after `COLD_AFTER_DAYS` = 21 days. A note or a mail on the timeline restarts the
  wait. A date the person set in `nextStepAt` wins over the computed one. Only the statistics
  page and the MCP patterns tool use this rule. The main list does not.
- `listApplications` (`app/src/server/applications/service.ts:544`) and the Google Sheet
  (`app/src/server/applications/sheet-table.ts:401`) use `compareApplications`.

## Goals

1. In "Aktywne", applications past APPLIED are the first thing on the screen.
2. An APPLIED application moves down by itself as the silence grows, and after 21 days it lands
   in a collapsed section. Its status does not change.
3. Closing the silent ones takes one action, and it is the owner's decision.

## Non-goals

- No automatic status change. (Owner, 2026-12-14: "wersja 1".)
- No setting for the threshold. It is 21 days, the existing `COLD_AFTER_DAYS`. (Owner: "próg 21
  dni".)
- No e-mail or push reminders, no kanban board, no new status, no database migration.
- No change to the statistics page.

## Anti-goals

- An application disappears from "Aktywne" without the owner doing anything.
- Two rules for "how long is too long": the list and the statistics page must give the same
  answer for the same application.

## Approaches

1. **Sections in "Aktywne", computed from the existing rule (picked).** The tab shows four
   sections. Which section an application is in comes from its status and from `followupFor`.
   Nothing is stored. Cost: the rule has to be reachable from the client.
2. **Only a new sort order.** One flat table, later stages first, then APPLIED by silence. It is
   the smallest change, but 11 cold rows still take the same space as live ones and there is no
   place for "close all silent".
3. **A new tab "Bez odpowiedzi" next to "Aktywne".** Cold applications leave "Aktywne" for their
   own tab. It hides them well, but the count on "Aktywne" would no longer match the status
   group used by the statistics, the sheet and MCP.

The owner chose the view-only behaviour and left the way of building it to the builder. Approach
1 is the builder's pick: it is the only one that meets all three goals.

## Design

### Sections of "Aktywne"

| #   | Section (Polish label)   | Who is in it                                      | Order inside                                                  | Default   |
| --- | ------------------------ | ------------------------------------------------- | ------------------------------------------------------------- | --------- |
| 1   | W toku                   | status SCREENING, INTERVIEW, TASK, FINAL or OFFER | furthest stage first, then the latest `statusChangedAt` first | open      |
| 2   | Przypomnij się           | APPLIED, follow-up state `due` or `overdue`       | longest overdue first                                         | open      |
| 3   | Czekam na odpowiedź      | APPLIED, state `waiting`                          | newest application first                                      | open      |
| 4   | Bez odpowiedzi od 21 dni | APPLIED, state `cold`                             | longest silence first                                         | collapsed |

- Section 4 also needs 21 days with no contact at all. The follow-up rule alone calls an
  application `cold` by the day it was sent, so one sent 30 days ago with a mail 8 days ago would
  be `cold`; in the list it stays in section 2. (Added on 2026-12-14 after the final review: the
  heading says "21 days" and one button closes the whole section.)
- Each section header shows its name and its count. An empty section is not shown.
- Section 4 is one line when collapsed: name, count, a control to expand it and the button
  "Oznacz wszystkie jako Brak odpowiedzi".
- An application in section 1 whose follow-up state is `due` or `overdue` stays in section 1 and
  gets a badge with the reason (a step past its date, or quiet for N days).
- Rows in sections 2 to 4 show the days of silence (`daysQuiet`) in the "W etapie od" column,
  which then reads the same as the rule. Section 1 keeps the days in the stage.
- The search box filters inside the sections. Section 4 opens while a search matches a row in
  it.
- A click on a column header sorts inside each section. The sections stay.
- When the status changes on the screen, the row moves to its new section at once. A reply
  logged as a note or a mail restarts the wait, so the row moves from section 4 or 2 back to
  section 3 without a status change; the screen reads the contact dates when the page loads, so
  this shows after a reload.

### Closing the silent ones

- "Oznacz wszystkie jako Brak odpowiedzi" changes every row in section 4 to GHOSTED through the
  existing `updateApplication` path, so each gets its timeline event and the sheet follows.
- It asks for confirmation with the count (`window.confirm`, as
  `app/src/app/answers/ComposeDialog.tsx:176` does), and shows one toast with undo for the whole
  batch.
- One row can still be closed alone with the status select.

### Other tabs, the sheet and MCP

- "Wszystkie", the sheet and everything else that calls `listApplications` get one new default
  order: active past APPLIED first (furthest stage first), then APPLIED newest first, then the
  closed statuses as today. No sections there.
- "Zakończone" and "Odrzucone" do not change.

### Where the rule lives

- `followupFor` stays in `app/src/server/applications/followups.ts`. The file is pure (its only
  imports are `src/shared/applications` and a type), and the screen already imports pure code
  from `app/src/server/applications/logic.ts`, so the client can compute the section after an
  optimistic status change.
- The list rows (`ApplicationView`) carry no timeline; only `ApplicationDetail` does
  (`app/src/server/applications/types.ts:49`). The rule needs the date of the last contact (a
  `note` or `mail` event), so the page loads that one date per application and passes it to the
  screen. (Corrected on 2026-12-14: the first version of this document said the list already had
  the timeline.)

### Text

New strings go to `app/src/app/i18n/copy-applications.ts` in Polish and English in the same
change, as `AGENTS.md` requires.

## Calls made by the builder, not by the owner

1. Four sections, with "Przypomnij się" separate from "Czekam na odpowiedź". With today's data
   that is roughly 5, 15, 5 and 11 rows. The split of the 31 APPLIED rows is counted from
   `appliedAt` only, so a note or a mail on a timeline can move a row to a later section.
2. In-progress applications never leave section 1, even when they are overdue.
3. The Google Sheet and MCP get the new order. The sheet's rows will be reordered on the next
   sync.
4. Column sort works inside the sections.
5. Section 4 is collapsed on every visit; the choice is not remembered.
6. The "W etapie od" column shows days of silence for APPLIED rows.
7. A note added in the drawer moves the row only after the page is loaded again.

## Left to the builder

- Component structure and styling of the section headers, within the existing design system.
- Exact wording of the new strings.
- Tests: the section rule and the new order as unit tests next to `followups` and `logic`; the
  last-contact query as a flow test against the `*_test` database. The bulk action adds no
  server code: it calls the existing `updateApplication` once per row.

## Not checked

- Which MCP tool calls `listApplications` was not opened for this design; the order change
  applies to any caller of that function.
- Whether Gmail sync ever changes a status without asking was not checked. It does not affect
  this design: any status change moves the row by the same rule.
