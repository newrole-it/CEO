# Find work as a listing of well-matched offers

Date: 2026-12-03. Status: approach A chosen by the owner ("A, buduj"); build without further
questions. Changes the page from `2026-11-27-find-work-design.md` (PR #40); the lab's index,
its token-protected API and newrole.it's evaluation stay.

Paths: `app/` = `apps/resume-engine-optimization/`, `lab/` = `apps/jobs-lab/`,
`engine/` = `apps/jobs-lab/packages/job-index/src/`.

## Intent

The owner's words (2026-12-02): the tab "is unintuitive, it should be a page with a classic
listing of offers, except very well matched ones". And: "when I set Poland, remote, I mean
remote work within Poland. It cannot be the USA and remote within the USA."

Today the page is a filter form, a "Szukaj" button, minutes of waiting while the lab runs a full
search (one run on 2026-12-02 took 1 min 50 s: 20 s phrase expansion by the model, 80 s scoring
the index of which most is 20 model calls for industries), then newrole.it reads up to 60 links
live and evaluates up to 30, and the result is a table. Location is only a scoring factor in the
lab (`engine/matching/scoring.ts` `locationMatch`): a remote offer whose region is not stated
scores 0.7 of 1, so "Remote" at a US company ranks high for someone in Poland.

## Goals

- `/jobs` opens straight on a list of offers from the lab's index, best fit first. No "Szukaj"
  button and no waiting screen: the list is there when the page renders.
- Filters in a panel beside the list (above it on a phone). Changing one updates the list in
  about a second (measured 2026-12-03 on 7379 active offers, without the model: titles 181 ms,
  rows 146 ms, matching 492 ms).
- **Location is a filter, not a weight.** A country plus a work mode means exactly that (rules
  below). Poland + remote never shows a remote offer tied to the USA or any other country.
- "Very well matched": by default only offers whose fit is good or strong (`bandFor` ≥ 60);
  "Show weaker matches" adds the 40–59 ones. Below 40 never shows.
- Each offer is a row in the list: title, company, place and work mode, pay (marked when the
  posting states it), publication date, the fit (band and score) and its best line and main
  risk. A row opens to the details: the engine's fit lines, what the role covers, the link to the
  posting, and newrole.it's "Is it worth applying" evaluation when there is one.
- The evaluation against the CV ("Is it worth applying") runs by itself for the top 10 offers of
  the list once the filters stay unchanged, and on demand ("Oceń") for any other. It is kept, so
  reopening the page does not evaluate again.
- Add puts the offer into Offers; Dismiss hides it from the list for good. Offers the person
  already has (Offers, Applications) or dismissed do not show.

## Non-goals

- Alerts, saved searches, an MCP tool.
- Reading companies that are not in the index on demand (the engine's top-up and web discovery).
  The lab's worker keeps crawling its catalog; the list is the index.
- Changing the lab's own test bench pages.

## Anti-goals

- An offer outside the chosen country, or remote for another country, on the list.
- A spinner instead of a list. The model never stands between opening the page and seeing offers.
- An offer known to be closed on the list. `POSSIBLY_CLOSED` offers stay off the list (the index
  re-reads boards every 24 h); the live read on evaluation or Add still drops a closed one.
- The person's CV, name or e-mail sent to the lab. A listing request carries the filters and the
  locale only, and the lab stores nothing about the person for it.

## Location rules (the fix the owner asked for)

The filters get an explicit `country` (ISO 3166-1 alpha-2, or null for anywhere) next to
`workMode` and `places` (cities). The lab decides with the offer's stored `countries`,
`remoteRegions` and `workplaceType` (columns on `Job`), using `engine/jobs/offer-facts.ts`:

| workMode | An offer is on the list when                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| remote   | it is remote, and either its countries include the country or one of its remote regions covers the country (PL → PL, EU, EMEA, WORLD: `regionCovers`) |
| hybrid   | it is hybrid and in the country; with cities chosen, in one of them (relocation on: any city in the country)                                          |
| onsite   | the same as hybrid, on-site                                                                                                                           |
| any      | any of the three above, and an offer with an unknown work mode that is in the country                                                                 |

- Country null: the work mode alone filters.
- A remote offer with no country and no region is left out when a country is set (there are none
  in the index today: all 926 remote offers without a region have a country, checked
  2026-12-03; the rule keeps it that way if one appears).
- Data checked 2026-12-03: 157 active remote offers in Poland, 109 with region PL, 15 EU, 23 EMEA,
  45 WORLD; 733 remote offers are US-only.

`country: null` always means anywhere. The default is set by **newrole.it** when it proposes
filters from the profile (`filtersFromProfile`): the country of the first of the home city and
locations that names one (`countryFromText` from `@newrole/matching/places`, a newrole.it
package the lab also uses), else `"PL"`. Once the person changes any filter, the filters they
see, country included, are what is kept on their listing row; the country does not follow later
changes to the places. The lab uses the country it is sent and does not guess one.

## Approaches (owner picked A)

- **A. A listing on open.** The lab answers a synchronous listing request from its index; the
  page shows it at once; the model's evaluation fills in afterwards for the top of the list.
  Chosen: no waiting, which is what made the page unintuitive.
- B. Keep "Szukaj" and the wait, show the result as a listing instead of a table. Rejected: keeps
  the wait.

## The design

### Lab

1. **`POST /api/browse`** (the same Bearer token and 404-without-token as `/api/search`), body
   `{ filters, locale }`. Synchronous. No requester, nothing written about the person.
   - Phrase expansion: never blocks. A model expansion for the same phrase that the lab already
     has is used; otherwise the checked example or the minimal fallback (`resolveExpansion` with
     `llm = null`), and a model expansion for that phrase is started in the background and kept
     for the next request. The reply says which one it used (`expansion: "llm" | "example" |
"minimal"`). Where it is kept (a table, or the latest `SearchRun.expansion`) is the
     builder's call; the kept expansion must be the full `QueryExpansion`.
   - Candidates: every `ACTIVE` job whose title is relevant (`titleIsRelevant`), scored with
     `runMatching` and `liveProfile(expansion, { country })`, then `rankAgainstProfile` against
     signals built in memory from the filters (as `filtersToProfile` + `toSignals` do, without a
     database row) and with industry by rules only (no model).
   - Filters applied as filters: location (rules above), freshness, excluded words in the title
     (`titleExcluded`), seniority when set (same or adjacent level), pay floor when the offer
     states pay and it is below the floor.
   - Reply: `{ country, expansion, total, matches[] }`, best fit first, at most 200, each with
     the fields `LabMatch` has today plus the job's `id` (the lab's) and `remoteRegions`.
     `total` counts every offer that passed the filters at band ≥ 40.
2. `/api/search`, `/api/search/:runId`, `/api/status`, `DELETE /api/requester/:id` stay as they
   are.

### newrole.it

1. **Filters** (`app/src/shared/offer-search.ts` `SearchFilters`): add `country: string | null`
   (two capital letters or null). Old stored filters without it read as null. The "Also save to
   my profile" checkbox becomes a "Zapisz w profilu" button, shown when the filters differ from
   what the profile proposes (`profileDiff`); it writes `profilePatch` once per click, never on a
   filter change. It does not write the country (the profile has no country field).
   - **No role and no skill** (a new person, an empty profile): the lab cannot rank without a
     phrase, so the page shows the filter panel and, in place of the list, one sentence asking
     for a role or a skill, with the role field focused. The list appears as soon as one is
     typed. This is the only state without a list.
2. **Page `/jobs`**: server-rendered with the last filters the person used (kept on their latest
   listing row, below) or the ones proposed from the profile, and the lab's listing for them. On
   the left, the filters; on the right, the list. A header line: how many offers match, and the
   index status line as today. Filter changes refetch the listing (debounced, about 400 ms); the
   list keeps showing the previous result, dimmed, until the new one arrives. "Show more" pages
   through the reply 25 at a time.
3. **Rows**: one row per offer, as described in Goals. Already-known and dismissed offers are
   removed (`knownOf` with the lab's url and job id; the lab's id is not newrole.it's `Job.id`, so
   the match is by `urlKey`).
4. **Evaluation**: one `OfferSearch` row per person with `source = "listing"` holds the filters
   last used (the form's state) and its `OfferSearchResult` rows hold evaluations, dismissals and
   adds by url, as today. After the filters stay unchanged for 2 s, newrole.it evaluates the top 10
   rows that have no evaluation yet, one at a time, in the background (the same steps as the run
   today: `readOffer` live, closed dropped, `screenOf`, `evaluateForSearch` against
   `searchPerson(filters)`), and the page polls those rows. "Oceń" evaluates one row now. An
   evaluation is reused while the filters that weigh it (`personFromFilters`) are the same.
   - A row whose live read finds the offer closed disappears from the list.
   - A row the rules screen drops after the live read (`screenOf`: pay-below, work-mode, place,
     level, excluded-word, too-old) disappears from the list too: the posting itself says it does
     not fit. A row the evaluation marks "skip" leaves the default list and shows only with "Show
     weaker matches", marked "Nie warto". A row that could not be read live stays, marked as not
     checked, with "Oceń" to try again.
   - The automatic evaluation keeps going until 10 rows of the default list carry an evaluation
     that is not "skip", or 20 rows have been tried for these filters, whichever comes first.
   - The header count is of the rows currently on the list (what the person can scroll through),
     not the lab's total before the live checks.
5. **Add / Dismiss**: as today (`addSearchResult`, `dismissSearchResult`), keyed by url on the
   listing's `OfferSearch`. Add without an evaluation first reads the offer live (ingest), then
   keeps it.
6. **Removed**: the "Szukaj" flow in newrole.it: `startOfferSearch`, `runSteps`, the lab polling,
   the phases on the page, the results table, `recoverInterruptedSearches` for lab runs. Old
   `OfferSearch` rows and their results stay in the database (nothing dropped); erase and export
   keep covering them.
7. **Copy**: every new string in `app/src/app/i18n/copy-search.ts`, Polish and English. Strings
   only the removed flow used go.
8. **Privacy page**: the listing sends the filters and locale to the job index; nothing about the
   person is stored there for it.

## Calls made without the owner (for review)

- Default threshold "good or strong" (≥ 60), weaker ones behind a toggle.
- Top 10 evaluated automatically, after 2 s of unchanged filters.
- `POSSIBLY_CLOSED` offers left off the list.
- Remote EU / EMEA / WORLD offers count as remote in Poland.
- With workMode any, an offer of unknown work mode in the country shows; with remote it does not.
- Already-known offers are hidden, not marked.
- Default country from the profile's places in newrole.it, else PL; null is "anywhere".
- Screened-out rows disappear, "skip" rows go behind "Show weaker matches", unreadable rows stay
  marked; auto-evaluation stops at 10 good rows or 20 tried.
- No role and no skill: a prompt for a role in place of the list.
- "Also save to my profile" becomes a button.

## Left to the builder

- Where the lab keeps model expansions; the exact reply shape beyond the fields above.
- Seniority adjacency rule and the pay comparison (reuse the engine's monthly conversion).
- The layout details within the description above, following the app's existing styles.
