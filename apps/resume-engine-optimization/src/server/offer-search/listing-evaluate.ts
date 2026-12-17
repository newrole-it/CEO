import db, { type Prisma } from "db"
import type { Decision } from "@newrole/cv-core/evaluation"
import type { LlmClient } from "@newrole/llm/common"
import { readOffer, type OfferReading } from "src/server/applications/read-offer"
import { loadTailorJob } from "src/server/cv/tailor"
import type { CvLanguage } from "src/server/cv/service"
import { computeEvaluation, evaluateOffer } from "src/server/evaluation/service"
import type { LabClient, LabMatch } from "src/server/job-search/client"
import { hiringConfidenceOf, hiringSelect } from "src/server/offers/hiring-confidence"
import { ingestOfferPayload } from "src/server/offers/ingest"
import { keepOffer, readOnlyWhenTailoring } from "src/server/offers/service"
import type { HttpClient } from "src/server/security/safe-fetch"
import type { SearchFilters } from "src/shared/offer-search"
import { OfferSearchError } from "./errors"
import { personFromFilters } from "./filters"
import { knownOf } from "./known"
import { currentListing, ensureListing, labOf, listingOf } from "./listing"
import { screenOffer, type ScreenReason } from "./screen"
import { resultSelect, viewOf, type SearchResultView } from "./service"

/**
 * "Find work" as a listing: newrole.it's evaluation of listed offers, and Add and Dismiss, keyed by
 * the lab's url on the person's current listing search (listing.ts). Each offer is read live (a
 * closed or gone posting drops out), screened by rules and evaluated against the listing's filters. The top of the list is evaluated in the background, one person
 * one run, in this server process; any other row on demand. Only codes, numbers and dates are
 * stored, and the lab's fields per link.
 */

/** The background evaluation stops once this many rows of the default list fit (not "skip")… */
export const AUTO_EVALUATE_GOOD = 10
/** …or once this many rows were tried for the listing's filters, whichever comes first. */
export const AUTO_EVALUATE_TRIED = 20

export type ListingEvalDeps = {
  read: (url: string) => Promise<OfferReading>
  llm?: LlmClient | null
  http?: HttpClient
  now: () => Date
  /** The lab's POST /api/browse; the lab client's by default (none with the switch off) */
  lab?: Pick<LabClient, "browse">
}

/** What an evaluation of a listed offer came to. */
export type ListingOutcome = "ok" | "weaker" | "closed" | "screened-out" | "unreadable"

/** Outcomes that stand for the listing search: given back without a read or a model run. */
const SETTLED: ReadonlySet<string> = new Set(["ok", "weaker", "closed", "screened-out"])

const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue

type Full = Omit<ListingEvalDeps, "lab"> & { lab: Pick<LabClient, "browse"> }

/** The deps with their defaults; OfferSearchError("off") with the switch off (no lab). */
function withDefaults(deps: Partial<ListingEvalDeps>): Full {
  const lab = labOf(deps)
  if (!lab) throw new OfferSearchError("off")
  return {
    lab,
    read: deps.read ?? ((url) => readOffer(url)),
    llm: deps.llm,
    http: deps.http,
    now: deps.now ?? (() => new Date()),
  }
}

/** An error's kind for a log line: its name, and its code when it has one. Never its message. */
function kindOf(error: unknown): string {
  if (!(error instanceof Error)) return typeof error
  const code = (error as { code?: unknown }).code
  return typeof code === "string" ? `${error.name} ${code}` : error.name
}

/** A catch for one step that leaves a trace without person data, and gives null. */
function logged(step: "read" | "ingest") {
  return (error: unknown): null => {
    console.error(`[offer-listing] ${step} failed:`, kindOf(error))
    return null
  }
}

/**
 * The person's current listing search; with none yet, the filters the page shows (the profile's)
 * are kept as one first (ensureListing), so Add, Dismiss and "Oceń" work before the page's own
 * first listing request has kept them.
 */
const listingSearch = (userId: number) => ensureListing(userId)

const rowOf = (searchId: string, url: string) =>
  db.offerSearchResult.findUnique({
    where: { searchId_url: { searchId, url } },
    select: { outcome: true, reason: true, jobId: true, dismissedAt: true },
  })

type Write = {
  outcome: ListingOutcome | "not-evaluated"
  reason?: string | null
  jobId?: string | null
  factsByModel?: boolean
  decision?: string | null
  score?: number | null
  evaluation?: Prisma.InputJsonValue
  rank?: number | null
}

type Writer = (result: Write) => Promise<void>

/**
 * The writer of one url's row on the listing search: the lab's url exactly as it came, with the
 * lab's fields when given. No write touches dismissedAt, so a dismissal made meanwhile stands.
 */
function writerOf(userId: number, searchId: string, url: string, match: LabMatch | null): Writer {
  const lab = match ? labFieldsOf(match) : {}
  return async (result) => {
    const data = { ...lab, ...result }
    await db.offerSearchResult.upsert({
      where: { searchId_url: { searchId, url } },
      create: { searchId, userId, url, ...data },
      update: data,
    })
  }
}

type Live =
  | {
      kind: "job"
      job: Prisma.JobGetPayload<{ select: typeof screenSelect }>
      reading: OfferReading | null
      factsByModel: boolean
    }
  | { kind: "unreadable" | "closed" }

/**
 * The listed offer read live, and stored as an offer when it is not one yet (ingested). One that
 * cannot be read, or that is closed, has its row written so (unreadable, closed) and comes back as
 * that kind.
 */
async function readLive(url: string, deps: Full, write: Writer): Promise<Live> {
  const unread = async (reason: string): Promise<Live> => {
    await write({ outcome: "unreadable", reason, jobId: null })
    return { kind: "unreadable" }
  }
  const reading = await deps.read(url).catch(logged("read"))
  const facts = reading?.facts
  let jobId = facts?.jobId ?? null
  // factsByModel: the company and title on the list are the model's reading of the page
  const factsByModel = !jobId && reading?.byModel === true
  if (!jobId) {
    const readable =
      reading &&
      facts?.company &&
      facts.title &&
      reading.outcome !== "unreadable" &&
      reading.outcome !== "link-only"
    if (!readable) return unread(unreadReason(reading))
    jobId = await ingested(reading).catch(logged("ingest"))
    if (!jobId) return unread("unreadable")
  }
  const job = await db.job.findUnique({ where: { id: jobId }, select: screenSelect })
  if (!job) return unread("unreadable")
  if (job.status === "CLOSED") {
    await write({ outcome: "closed", reason: null, jobId, factsByModel })
    return { kind: "closed" }
  }
  return { kind: "job", job, reading, factsByModel }
}

/**
 * Reads, screens and evaluates one listed offer, and writes its row on the listing search
 * (writerOf). Throws what the evaluation throws, after writing the row as not evaluated.
 */
async function evaluateOn(
  userId: number,
  search: { id: string; filters: SearchFilters },
  url: string,
  match: LabMatch | null,
  locale: CvLanguage,
  deps: Full
): Promise<ListingOutcome> {
  const write = writerOf(userId, search.id, url, match)
  const live = await readLive(url, deps, write)
  if (live.kind !== "job") return live.kind
  const { job, reading, factsByModel } = live
  const jobId = job.id
  // the same posting under another link, one the person already has or dismissed: it leaves the
  // list as the listing leaves out their own links
  const known = await knownOf(userId)
  if (known.jobIds.has(jobId)) {
    await write({ outcome: "screened-out", reason: "known", jobId, factsByModel })
    return "screened-out"
  }
  const person = await searchPerson(userId, search.filters)
  const reason = await screenOf(userId, job, reading, search.filters, person, deps.now())
  if (reason) {
    await write({ outcome: "screened-out", reason, jobId, factsByModel })
    return "screened-out"
  }
  let done: Awaited<ReturnType<typeof evaluateForSearch>>
  try {
    done = await evaluateForSearch(userId, jobId, person, locale, deps)
  } catch (error) {
    await write({ outcome: "not-evaluated", reason: "failed", jobId, factsByModel })
    throw error
  }
  // a "skip" is weaker: the listing shows it only with "Show weaker matches"
  const outcome = done.decision === "skip" ? "weaker" : "ok"
  await write({ outcome, reason: null, jobId, factsByModel, ...done, rank: null })
  return outcome
}

/**
 * "Oceń" on a listed offer: read live, ingested when it is not an offer yet, a closed one dropped,
 * screened (screenOf) and evaluated (evaluateForSearch against searchPerson of the listing's
 * filters); its row on the current listing search keeps the outcome and the lab's fields. One
 * already evaluated for this search is given back as it is, without a read or a model run; an
 * unreadable one is read again. Only a link the lab lists for the current filters is read; any
 * other is OfferSearchError("not-listed"), a dismissed one "not-found"; with the switch off, "off".
 * With no listing search yet, the filters the page shows are kept as one first (listingSearch). A
 * LabError (the lab down) and what the evaluation throws pass through.
 */
export async function evaluateListingUrl(
  userId: number,
  url: string,
  locale: CvLanguage,
  deps: Partial<ListingEvalDeps> = {}
): Promise<ListingOutcome> {
  const full = withDefaults(deps)
  const search = await listingSearch(userId)
  const row = await rowOf(search.id, url)
  if (row?.dismissedAt) throw new OfferSearchError("not-found")
  if (row && SETTLED.has(row.outcome)) return row.outcome as ListingOutcome
  const match = await listedMatch(search.filters, url, locale, full)
  if (!match) throw new OfferSearchError("not-listed")
  return evaluateOn(userId, search, url, match, locale, full)
}

/** The lab's match for the url among its matches for the filters (exact url), or null. */
async function listedMatch(
  filters: SearchFilters,
  url: string,
  locale: CvLanguage,
  deps: Full
): Promise<LabMatch | null> {
  if (filters.roles.length === 0 && filters.skills.length === 0) return null
  const reply = await deps.lab.browse(locale, filters)
  return reply.matches.find((match) => match.url === url) ?? null
}

// one background evaluation per person, in this server process; on globalThis so that a hot reload
// in development keeps the one map
const RUNS_KEY = "__newroleListingEvaluations"
const store = globalThis as typeof globalThis & { [RUNS_KEY]?: Map<number, Promise<void>> }
const runs: Map<number, Promise<void>> = (store[RUNS_KEY] ??= new Map())

/**
 * Starts evaluating the top of the person's current listing in the background, unless a run of
 * theirs is still going ({ started: false }). The run lists the current filters, then evaluates
 * the default list's rows that have no evaluation, in list order, until AUTO_EVALUATE_GOOD rows
 * hold an evaluation that is not "skip" or AUTO_EVALUATE_TRIED rows were tried for these filters
 * (rows evaluated earlier count). It stops when the current listing search or its filters change,
 * or the search is erased. It never rejects: an error is logged with its kind only.
 * OfferSearchError("off") with the switch off.
 */
export function startListingEvaluation(
  userId: number,
  locale: CvLanguage,
  deps: Partial<ListingEvalDeps> = {}
): { started: boolean } {
  const full = withDefaults(deps)
  if (runs.has(userId)) return { started: false }
  const run = evaluateTop(userId, locale, full)
    .catch((error: unknown) => {
      console.error("[offer-listing] background evaluation failed:", kindOf(error))
    })
    .finally(() => {
      runs.delete(userId)
    })
  runs.set(userId, run)
  return { started: true }
}

/** A row on the listing search that an evaluation was tried on (a dismissal alone was not). */
const triedRow = (row: { outcome: string; reason: string | null }) =>
  row.outcome !== "not-evaluated" || row.reason !== null

async function evaluateTop(userId: number, locale: CvLanguage, deps: Full): Promise<void> {
  const search = await currentListing(userId)
  if (!search) return
  const { result, urls } = await listingOf(userId, search.id, search.filters, locale, deps.lab)
  if (result.kind !== "list") return
  const rows = await db.offerSearchResult.findMany({
    where: { searchId: search.id, userId },
    select: { url: true, outcome: true, reason: true },
  })
  let tried = rows.filter((row) => urls.has(row.url) && triedRow(row)).length
  let good = result.rows.filter(
    (row) => row.evaluation?.outcome === "ok" && row.evaluation.decision !== "skip"
  ).length
  const filtersKey = JSON.stringify(search.filters)
  const stillCurrent = async () => {
    const now = await currentListing(userId)
    return now?.id === search.id && JSON.stringify(now.filters) === filtersKey
  }
  for (const row of result.rows) {
    if (good >= AUTO_EVALUATE_GOOD || tried >= AUTO_EVALUATE_TRIED) return
    // tried already (an evaluation, unreadable, or failed): "Oceń" tries it again
    if (row.evaluation) continue
    if (!(await stillCurrent())) return
    // dismissed since the list was read; or evaluated on demand meanwhile, which counts
    const now = await rowOf(search.id, row.url)
    if (now?.dismissedAt) continue
    if (now && triedRow(now)) {
      tried += 1
      if (now.outcome === "ok") good += 1
      continue
    }
    let outcome: ListingOutcome | null = null
    try {
      outcome = await evaluateOn(userId, search, row.url, row, locale, deps)
    } catch (error) {
      console.error("[offer-listing] evaluation failed:", kindOf(error))
    }
    tried += 1
    if (outcome === "ok") good += 1
  }
}

/**
 * The evaluations on the person's current listing search, by the lab's url, dismissed ones left
 * out; and whether their background evaluation is running. OfferSearchError("off") with the switch
 * off.
 */
export async function listingEvaluations(
  userId: number,
  deps: Pick<ListingEvalDeps, "lab"> = {}
): Promise<{ running: boolean; byUrl: Record<string, SearchResultView> }> {
  withDefaults(deps)
  const running = runs.has(userId)
  const search = await currentListing(userId)
  if (!search) return { running, byUrl: {} }
  const rows = await db.offerSearchResult.findMany({
    where: { searchId: search.id, userId, dismissedAt: null },
    select: resultSelect,
  })
  return { running, byUrl: Object.fromEntries(rows.map((row) => [row.url, viewOf(row)])) }
}

/**
 * Add on a listed offer. One whose row has no offer yet is read live first (readLive: stored as an
 * offer when it is not one; a closed one or one that cannot be read is not added), with no
 * evaluation against the listing's filters; then it is kept, evaluated against the profile and
 * marked added. Idempotent. With no listing search yet, the filters the page shows are kept as one
 * first (listingSearch). A link the lab no longer lists for the current filters (when it has to be
 * read) is OfferSearchError("not-listed"); a closed, unreadable or dismissed one "not-found"; "off"
 * with the switch off.
 */
export async function addListingOffer(
  userId: number,
  url: string,
  locale: CvLanguage,
  deps: Partial<ListingEvalDeps> = {}
): Promise<{ jobId: string }> {
  const full = withDefaults(deps)
  const search = await listingSearch(userId)
  const row = await rowOf(search.id, url)
  if (row?.dismissedAt || row?.outcome === "closed") throw new OfferSearchError("not-found")
  let jobId = row?.jobId ?? null
  if (!jobId) {
    const match = await listedMatch(search.filters, url, locale, full)
    if (!match) throw new OfferSearchError("not-listed")
    const write = writerOf(userId, search.id, url, match)
    const live = await readLive(url, full, write)
    if (live.kind !== "job") throw new OfferSearchError("not-found")
    jobId = live.job.id
    // read, not evaluated against the filters: only the offer and the lab's fields are written
    await write({ outcome: "not-evaluated", reason: null, jobId, factsByModel: live.factsByModel })
    if ((await rowOf(search.id, url))?.dismissedAt) throw new OfferSearchError("not-found")
  }
  await keepOffer(userId, jobId)
  await evaluateOffer(userId, jobId, { locale, llm: full.llm, http: full.http })
  await db.offerSearchResult.updateMany({
    where: { searchId: search.id, url, userId, addedAt: null },
    data: { addedAt: full.now() },
  })
  return { jobId }
}

/**
 * "Not interested" on a listed offer: its row on the current listing search (one that only says
 * so when there was none) is marked dismissed, which hides the link from every listing of the
 * person. Idempotent. With no listing search yet, the filters the page shows are kept as one first
 * (listingSearch); "off" with the switch off.
 */
export async function dismissListingOffer(
  userId: number,
  url: string,
  deps: Pick<ListingEvalDeps, "lab"> = {}
): Promise<void> {
  withDefaults(deps)
  const search = await listingSearch(userId)
  const now = new Date()
  await db.offerSearchResult.upsert({
    where: { searchId_url: { searchId: search.id, url } },
    create: { searchId: search.id, userId, url, outcome: "not-evaluated", dismissedAt: now },
    update: {},
  })
  await db.offerSearchResult.updateMany({
    where: { searchId: search.id, url, userId, dismissedAt: null },
    data: { dismissedAt: now },
  })
}

// ——— the steps of one offer's evaluation ———

/** Who a search weighs offers for: its filters, with the profile's pay target (filters have none). */
async function searchPerson(
  userId: number,
  filters: SearchFilters
): Promise<ReturnType<typeof personFromFilters>> {
  const profile = await db.candidateProfile.findUnique({
    where: { userId },
    select: { salaryTarget: true },
  })
  return personFromFilters(filters, profile?.salaryTarget ?? null)
}

/**
 * One offer evaluated as a search evaluates it: against the search's person (searchPerson), not
 * the profile, and kept only on the result row (computeEvaluation stores nothing). Throws what
 * computeEvaluation throws.
 */
async function evaluateForSearch(
  userId: number,
  jobId: string,
  person: ReturnType<typeof personFromFilters>,
  locale: CvLanguage,
  deps: { llm?: LlmClient | null; http?: HttpClient }
): Promise<{ decision: Decision; score: number | null; evaluation: Prisma.InputJsonValue }> {
  const { stored } = await computeEvaluation(userId, jobId, {
    locale,
    person,
    llm: deps.llm,
    http: deps.http,
  })
  return { decision: stored.decision, score: stored.score, evaluation: stored.result }
}

/** The facts the screen reads, from the same Job columns the evaluation reads (evaluation/service.ts jobSelect). */
const screenSelect = {
  ...hiringSelect,
  title: true,
  locationText: true,
  workplaceType: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
} as const

/** What a result row keeps of the lab's match: numbers, codes and the lab's own fit lines. */
function labFieldsOf(match: LabMatch) {
  return {
    labScore: Math.round(match.score),
    labBand: match.band,
    labLines: asJson(match.lines),
    labReason: match.reason,
    payListed: match.payListed,
    labStatus: match.jobStatus,
    labFirstSeenAt: dateOf(match.firstSeenAt),
    viaIntermediary: match.viaIntermediary,
  }
}

/** An ISO date the lab sent, or null when it does not read as one. */
function dateOf(value: string): Date | null {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Why a link could not be read into an offer: unreadable | link-only | partial (no company or title). */
function unreadReason(reading: OfferReading | null): "unreadable" | "link-only" | "partial" {
  if (!reading || reading.outcome === "unreadable") return "unreadable"
  return reading.outcome === "link-only" ? "link-only" : "partial"
}

/**
 * A page or job board reading with a company and a title, stored as a WEB_SEARCH offer as
 * confirmOffer stores it, without keepOffer: nothing enters the person's Offers until they add it.
 * A job board's or LinkedIn's text is not stored (readOnlyWhenTailoring).
 */
async function ingested(reading: OfferReading): Promise<string | null> {
  const { url, facts } = reading
  if (!facts?.company || !facts.title) return null
  // the posting itself (normalizePostingUrl: an /apply page or an embed), as addOfferByLink stores it
  const description = readOnlyWhenTailoring(url) ? undefined : reading.text?.trim() || undefined
  const result = await ingestOfferPayload({
    url,
    company: facts.company,
    title: facts.title,
    location: facts.location?.trim() || undefined,
    salaryText: facts.salaryText?.trim() || undefined,
    description,
    channel: "web",
  })
  return result.jobId ?? null
}

/**
 * The screen's verdict, from the facts the evaluation reads: the Job's columns, its hiring facts,
 * and the text read just now (else the person's copy or the index's excerpt; no second fetch).
 */
async function screenOf(
  userId: number,
  job: Prisma.JobGetPayload<{ select: typeof screenSelect }>,
  reading: OfferReading | null,
  filters: SearchFilters,
  person: ReturnType<typeof personFromFilters>,
  now: Date
): Promise<ScreenReason | null> {
  const [application, stored] = await Promise.all([
    db.application.findFirst({
      where: { userId, jobId: job.id },
      orderBy: { createdAt: "desc" },
      select: { status: true },
    }),
    reading?.text?.trim() ? null : loadTailorJob(job.id, undefined, userId),
  ])
  const text = reading?.withheld ? "" : reading?.text?.trim() || stored?.text || ""
  return screenOffer(
    {
      title: job.title,
      text,
      workplace: job.workplaceType,
      location: job.locationText,
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      salaryCurrency: job.salaryCurrency,
      hiring: await hiringConfidenceOf(job, application?.status ?? null, now),
      publishedAt: job.publishedAt,
    },
    filters,
    person,
    now
  )
}
