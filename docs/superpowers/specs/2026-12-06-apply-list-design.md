# Apply list: pick offers on a board, a tailored CV for each, the right CV in the form

Date: 2026-12-06. Status: design, waiting for the owner's approval. Approach: hybrid (owner,
"zrób hybrydę"); LinkedIn the careful way (owner, "1, ostrożnie").

Paths: `app/` = `apps/resume-engine-optimization/`, `ext/` = `apps/reo-extension/`.

## Intent

The owner's words (2026-12-06, translated): on portals such as LinkedIn, justjoin.it and
theprotocol, mark on the list the offers they want to apply to; each goes on a list and gets a
CV written for it; when they click "Apply", the form fills itself and carries the right CV. The
system should be extensible and split into services.

Why: applying to many offers one by one today means opening each, clicking "Dopasuj CV",
waiting, then filling the form. The owner wants to choose in one pass over a list and have the
writing happen while they do something else.

What success looks like: on a results page, tick 5–10 offers, click once; a few minutes later
each has a tailored CV; opening an offer and applying puts that CV in the file field, and the
owner can download it to check it first.

## What exists (checked in the code, 2026-12-06)

- `POST /api/ext/tailor` (`app/src/app/api/ext/tailor/route.ts`) adds one offer by its link
  (`addOfferByLink`) and starts tailoring the default CV for it
  (`app/src/server/offers/quick-tailor.ts`). The run lives in the Next process's memory, and so
  do its steps (`app/src/server/cv/tailor-progress.ts`). Already tailored offers answer `ready`;
  nothing runs twice.
- A tailored CV is a `CvDocument` with `jobId` set, unique per `(userId, jobId, docType)`. Its
  PDF is in Postgres (`CvDocument.pdf`, `CvVersion.pdf`). The owner keeps it that way: no
  `data/cv` folder (owner, 2026-12-06).
- Form filling (`app/src/server/autofill/fill.ts`, `cvForFill`) gives the CV written for the
  offer whose URL is the page URL (`findJobByUrl`), else the default CV.
  `GET /api/ext/cv?id=` serves a CV's PDF. On a company ATS reached from a board, the page URL is
  not the board's offer URL, so today the tailored CV is usually **not** found there.
- Content scripts (`ext/entrypoints/`): the form filler runs only on known ATS hosts
  (`ATS_MATCHES` in `ext/lib/hosts.js`); on job boards and LinkedIn only the "already applied"
  notice runs.
- Applications → "Do wysłania" (`TO_APPLY_PATH`, `group=todo` in
  `app/src/app/applications/rows.ts`) lists the person's offers (`UserOffer`) with no
  application yet. When the extension records a sent form, an `Application` is made and the
  offer leaves that list.
- The queue: `BackgroundTask` rows, run by `app/src/server/queue/worker.ts`, started inside the
  Next server (`src/instrumentation.ts`). It claims only `APP_TASKS` and claims atomically, so
  another process can share the table.
- Reading offers: `@newrole/offers` marks LinkedIn and the Polish boards `link_only` for crawling
  ("Polish boards and LinkedIn forbid automated downloading", `source-policies.ts`). A single
  read of a link the person gave is allowed for job boards; the app does not read LinkedIn
  offers (`ext/README.md`). Link reads are capped at 60 per person per hour
  (`assertOfferReadLimit`).
- LinkedIn User Agreement (effective 2025-11-03, §8.2, read 2026-12-06) forbids "bots or other
  unauthorized automated methods to access the Services" (item 13) and "browser plugins and
  add-ons … to scrape or copy the Services" (item 2). It says nothing about job applications as
  such. LinkedIn's help page on prohibited software could not be fetched and is unverified.

## Goals

1. On LinkedIn, justjoin.it and theprotocol.it results pages, a checkbox on each offer card and
   a bar "Add selected (n)".
2. Added offers become the person's offers (in "Do wysłania") and each gets a tailored CV,
   in the background, without the person keeping a tab open.
3. The list with each offer's state (waiting, tailoring, CV ready, probably has a CV, needs
   text, failed) in the extension popup, with a link to the offer and to its CV in the editor,
   and a way to take an offer off the list.
4. "Download CV" for an offer on the list: in the popup, in the panel on the offer's page, and
   next to the application form.
5. Clicking "Apply" on an offer from the list and landing on a company ATS fills the form with
   that offer's CV, not the default one.
6. The application forms on justjoin.it and theprotocol.it get filled like an ATS form.
7. Adding a portal later means one list adapter in the extension (and optionally one form
   adapter), nothing else.

## Non-goals

- Filling LinkedIn Easy Apply. In its window the person gets "Download CV" for that offer and
  uploads it themselves.
- Reading LinkedIn offers in the background or opening them for the person.
- Sending any form. The person always sends it, as today.
- CV files on disk (`data/cv`).
- No Fluff Jobs, pracuj.pl, Bulldogjob list adapters in this round (the adapter interface must
  allow them).
- Cover letters in bulk. The form's existing letter flow stays as it is.

## Anti-goals (a failure even if it works)

- The extension clicks, types or fetches anything on LinkedIn by itself.
- A second CV is written for an offer that already has one, or tailoring runs the model for
  offers the person did not tick.
- Anything lost or rewritten in the real database: migrations only add (AGENTS.md).
- The form gets the default CV while a tailored one exists for the offer the person came from.

## Approaches considered

1. **Modules in the app.** Each step a module with its own task type; one process. Simplest, but
   a long batch of model calls shares the process that serves the UI.
2. **Separate services.** Intake, tailoring and the extension API as processes with their own
   ports. Independent restarts, but more to run on one laptop, and they share one database
   anyway, so the split is nominal.
3. **Hybrid (chosen by the owner).** Modules with hard edges: they talk only through queue tasks
   and the HTTP API, and the tailoring worker can run as its own process. Any module can move
   out later without a rewrite.

## Design

### Parts and their edges

```
 Chrome extension                         newrole.it (Next, 43123)          tailor worker
 ───────────────                          ────────────────────────          ─────────────
 list adapters (per portal) ──POST /api/ext/apply-list──▶ intake ──CV_TAILOR task──▶ claims, tailors,
 popup: the list   ◀────GET /api/ext/apply-list──────── list state ◀── task row + CvDocument ──┘
 form filler (+ portal form adapters) ──POST /api/ext/fill (jobHint)──▶ autofill
 "Download CV" ────────────GET /api/ext/cv?id=────────▶ cv
```

- **Intake** (`app/src/server/apply-list/`, new): turns ticked cards into the person's offers and
  queues one `CV_TAILOR` task per offer that has no tailored CV and is not waiting for LinkedIn
  text. It reads no page itself.
- **Tailor worker**: a handler for `CV_TAILOR` that calls the existing `tailorCvForJob`. It runs
  in the in-server loop by default. `npm run worker -w @newrole/app` starts the same loop as a
  process of its own; an env setting (name is the builder's call) tells the in-server loop to
  leave given task types to it. Two tailoring tasks at most at once (owner may change).
- **List state**: read from the database only (`UserOffer`, `BackgroundTask`, `CvDocument`,
  `Application`), so it is right no matter which process did the work.
- **Extension**: list adapters and form adapters behind small interfaces in `ext/lib/`; the
  popup shows the list.

### Extension: list adapters

One file per portal under `ext/lib/boards/` (name is the builder's call), each exporting:

- `matches(url)`: whether this page is a results list of that portal.
- `cards(root)`: the offer cards on the page, each with its element, offer URL, and title and
  company when the card shows them.
- `openOffer()` (LinkedIn only): the offer shown in the detail pane the person opened, with its
  text.

A shared module draws the checkboxes and the bar, keeps the ticks for the tab, watches the page
for new cards (lists load as you scroll), and marks cards already on the list or applied to,
reusing the "already applied" check. The selectors of all three portals are not verified on
live pages; the builder checks them on the real sites with the owner's browser before relying
on them and keeps a saved copy of each list page as a test fixture.

**LinkedIn, the careful way.** A ticked card goes on the list with the title, company and URL
its card shows, and the state "needs text". When the person opens that offer themselves (the
detail pane, or the offer page), the extension reads the text shown there and sends it; the
offer then gets its CV. Nothing is opened, scrolled or clicked for the person. The popup says
which offers wait for text.

If the pane keeps part of the description behind "show more" (the extension may not click it),
the extension sends what the page holds only when it looks whole: no visible "show more" control
left collapsed and no cut-off ending. Otherwise the offer stays "needs text" and the popup asks
the person to expand the description. The exact test is checked on the live page. (Designer's
call.)

**justjoin.it, theprotocol.it.** The extension sends the URL with the card's title and company.
The intake does **not** read the page: today a board offer's text is read when it is tailored
and never kept (`offers/service.ts`: "its text is read when they tailor, not kept";
`ensureText` skips board hosts; `loadTailorJob` reads it with `readOfferText`). Reading at
intake would read every offer twice. So intake makes the offer from the card's title and
company (the person ticked it with those in view, which stands in for the check a draft gets
in "Dodaj ofertę"), and the `CV_TAILOR` task does the only read. The 60-an-hour cap is checked
in the task; over the cap the task waits for the next hour (`runAt`), and the list shows
"waiting". (Designer's call.)

### App: the endpoints

- `POST /api/ext/apply-list`: `{ items: [{ url, title?, company?, text? }], locale }`, at most
  25 items a request. Answers at once with one code per item: `queued`, `ready` (already has a
  CV), `maybe-ready`, `needs-text`, `applied`, `invalid`. Token-protected like the other
  `/api/ext/` routes.
- `maybe-ready`: another offer of the person's with the same company and the same role (the
  matching the "already applied" check uses, `@newrole/matching`) already has a tailored CV,
  e.g. the same posting seen on LinkedIn and justjoin.it. No task is queued. The popup shows
  that CV with "Download CV" and a button to tailor anyway. (Designer's call: the model is not
  run for a likely duplicate without the person asking.)
- `DELETE /api/ext/apply-list?jobId=`: takes the offer off the list. It cancels a pending
  `CV_TAILOR` task (a running one finishes) and clears the list marker. It never deletes the
  `UserOffer`: the offer stays in "Do wysłania". (Designer's call.)
- `POST /api/ext/apply-list/text`: `{ url, text }` for a LinkedIn offer on the list; stores the
  text as pasted (`textOrigin: "pasted"`) and queues tailoring.
- `GET /api/ext/apply-list`: the person's offers without an application that were added through
  this list or have a tailored CV, each with its state, the tailored CV's id, and links to the
  offer and the editor.
- `POST /api/ext/fill` takes an optional `jobHint` (an offer id). `cvForFill` uses the tailored
  CV of that offer when the person owns it, before the URL lookup.

Whether an offer is on this list needs a marker. Every item has a `Job` and a `UserOffer` from
the moment it is added (boards and LinkedIn from the card), so a nullable column on `UserOffer`
(e.g. the time it was put on the list) is enough; the migration only adds. An offer leaves the
list when the person applies (an `Application` exists; it is then in the tracker) or removes
it.

### Tailoring as a queue task

- `CV_TAILOR` with payload `{ userId, jobId, locale }`, added to `APP_TASKS`. A pending or
  running task for the same offer is reused, as `enqueueSheetSync` does.
- The steps of a run go to the database (the task's row), not to the in-memory
  `tailor-progress` store, so a worker in another process can report them. `quick-tailor.ts`
  ("Dopasuj CV" on one offer) moves onto the same task so there is one path for tailoring.
- Failures keep a code (`CvError.code`), shown translated. Retries: the builder sets
  `maxAttempts` so a model outage does not burn many calls.

### The right CV in the form

- When the person is on an offer that is on the list and clicks the portal's "Apply", the
  extension remembers that offer for the tab that opens (same tab or a new one). The form
  filler on the ATS sends it as `jobHint`. How the extension links the tabs (e.g.
  `openerTabId`) and whether it needs a new permission is the builder's call; adding a
  permission needs a line in the README's "Co wysyła".
- Without a hint, the existing matching by company and title against offers on the list picks
  the CV, as the "already applied" check does today, and the panel names the offer it chose.
- justjoin.it and theprotocol.it forms: the form filler runs there too (`content.ts` matches
  them); a form adapter per portal finds the form and its file field when the generic filler
  does not. Their form markup is unverified; the builder checks it live.
- LinkedIn Easy Apply: a panel next to the window with "Download CV" for that offer. No field is
  touched.

### "Download CV"

Downloads the PDF from `GET /api/ext/cv?id=<tailored CV id>`, named as the CV is named. In the
popup row, in the offer panel, and in the form panel. The mechanism (a `downloads` permission,
or a link in the page) is the builder's call.

### Text, privacy, docs

- Every string in `ext/lib/copy.js`, Polish and English; app strings in a new
  `copy-apply-list.ts` (AGENTS.md).
- `ext/README.md` gets a section on the list and lines in "Co wysyła": card titles, companies and
  URLs of ticked offers; on LinkedIn the text of an offer the person opened.

## Left to the builder

The file layout, names, the env setting for the worker, the marker column, the download
mechanism, tab linking, concurrency default, and the test plan (fixtures of the three list
pages and two forms; flow tests on the test database for intake, the task and `jobHint`).
