import db from "db"
import { z } from "zod"
import { parseEvaluation, type Decision, type OfferEvaluation } from "@newrole/cv-core/evaluation"
import type { GapLevel, MatchStatus, RequirementImportance } from "@newrole/cv-core/match"
import type { LlmClient } from "@newrole/llm/common"
import type { CvLanguage } from "src/server/cv/service"
import { evaluateOffer } from "src/server/evaluation/service"
import {
  createLabClient,
  jobSearchConfig,
  type LabConfig,
  type LabStatus,
} from "src/server/job-search/client"
import { keepOffer } from "src/server/offers/service"
import type { HttpClient } from "src/server/security/safe-fetch"
import { filtersDiffer, SearchFilters } from "src/shared/offer-search"
import { filtersFromProfile, profilePatch } from "./filters"
import {
  evaluateForSearch,
  OfferSearchError,
  searchPerson,
  startOfferSearch,
  type SearchCounts,
  type SearchDeps,
} from "./run"
import { rankResults } from "./screen"

/**
 * "Find work": what the page shows of the person's latest search, and Add, Dismiss and Evaluate on
 * one result. Only the person's own rows are read; a result of another person is "not-found".
 * Texts that come from the lab or the evaluation (fit lines, reasons, strengths, gaps,
 * requirements) are content and pass through; everything else is a number, a date or a code.
 */

export type SearchResultView = {
  id: string
  jobId: string | null
  url: string
  outcome: string
  reason: string | null
  factsByModel: boolean
  company: string | null
  title: string | null
  location: string | null
  /** The offer's pay as stored on the Job; salaryCurrency may carry a period ("PLN/month") */
  salaryMin: number | null
  salaryMax: number | null
  salaryCurrency: string | null
  publishedAt: Date | null
  /** When the jobs lab first saw the posting (LabMatch.firstSeenAt) */
  firstSeenAt: Date | null
  /** The company is a recruiter or job platform publishing for an employer it does not name */
  viaIntermediary: boolean | null
  /** The Job's workplaceType: REMOTE | HYBRID | ONSITE | UNKNOWN, null when unknown or unread */
  workplace: string | null
  decision: Decision | null
  score: number | null
  /** The required items the person's data does not fully show, the most serious first */
  gaps: { text: string; level: GapLevel }[]
  topGap: string | null
  met: number | null
  required: number | null
  addedAt: Date | null
  /** Set by the search when it ends; null for one evaluated on demand or still running */
  rank: number | null
  /** The jobs lab's match (LabMatch): score rounded, band, its fit lines and reason as it gave them */
  labScore: number | null
  labBand: string | null
  labLines: { kind: string; text: string }[]
  labReason: string | null
  /** The pay is stated by the posting itself, not taken from elsewhere */
  payListed: boolean | null
  /** The lab's job status when it matched: ACTIVE | POSSIBLY_CLOSED */
  labStatus: string | null
  /** The expanded row. What the role is (the offer's analysis), null when no model read it */
  role: string | null
  /** Why it fits: from the match, each with evidence found in the person's data */
  strengths: { title: string; why: string; evidence: string }[]
  /**
   * What the role asks for, required first: the match's items with their status, else the
   * analysis' items with status null (requirements not checked)
   */
  requirements: { text: string; importance: RequirementImportance; status: MatchStatus | null }[]
}

export type OfferSearchView = {
  /** The switch: JOB_SEARCH_URL and JOB_SEARCH_TOKEN are both set */
  enabled: boolean
  /** How complete the lab's index is (GET /api/status); null with the switch off or the lab unreachable */
  index: LabStatus | null
  proposed: SearchFilters
  /** What the profile alone would propose, to compare an edited form with */
  profileFilters: SearchFilters
  differsFromProfile: boolean
  search: null | {
    id: string
    status: string
    errorCode: string | null
    filters: SearchFilters
    counts: SearchCounts
    createdAt: Date
    finishedAt: Date | null
    /** Evaluated and not a skip: by rank, then (evaluated on demand) by decision and score */
    shown: SearchResultView[]
    /** Not evaluated yet (past EVALUATION_LIMIT, or the evaluation failed): best lab score first */
    pending: SearchResultView[]
    weaker: SearchResultView[]
    unreadable: SearchResultView[]
  }
}

const resultSelect = {
  id: true,
  jobId: true,
  url: true,
  outcome: true,
  reason: true,
  factsByModel: true,
  decision: true,
  score: true,
  evaluation: true,
  addedAt: true,
  rank: true,
  labScore: true,
  labBand: true,
  labLines: true,
  labReason: true,
  payListed: true,
  labStatus: true,
  labFirstSeenAt: true,
  viaIntermediary: true,
  job: {
    select: {
      title: true,
      locationText: true,
      workplaceType: true,
      salaryMin: true,
      salaryMax: true,
      salaryCurrency: true,
      publishedAt: true,
      company: { select: { name: true } },
    },
  },
} as const

type ResultRow = Awaited<ReturnType<typeof loadResults>>[number]

const loadResults = (searchId: string, userId: number) =>
  db.offerSearchResult.findMany({
    where: {
      searchId,
      userId,
      dismissedAt: null,
      outcome: { in: ["ok", "not-evaluated", "weaker", "unreadable"] },
    },
    select: resultSelect,
  })

const DECISIONS: Decision[] = ["apply", "consider", "skip", "unknown"]
/** A search's statuses once it ended (run.ts); any other is still running */
const FINISHED = ["done", "failed"]

const LabLines = z.array(z.object({ kind: z.string(), text: z.string() }))

function requirementsOf(evaluation: OfferEvaluation | null): SearchResultView["requirements"] {
  if (evaluation?.report) {
    return evaluation.report.requirements.map(({ text, importance, status }) => ({
      text,
      importance,
      status,
    }))
  }
  return (evaluation?.analysis?.requirements ?? []).map(({ text, importance }) => ({
    text,
    importance,
    status: null,
  }))
}

function viewOf(row: ResultRow): SearchResultView {
  const evaluation = row.evaluation == null ? null : parseEvaluation(row.evaluation)
  const required = evaluation?.dimensions.requirements.required ?? null
  const labLines = LabLines.safeParse(row.labLines)
  const job = row.job
  return {
    id: row.id,
    jobId: row.jobId,
    url: row.url,
    outcome: row.outcome,
    reason: row.reason,
    factsByModel: row.factsByModel,
    company: job?.company.name ?? null,
    title: job?.title ?? null,
    location: job?.locationText ?? null,
    salaryMin: job?.salaryMin ?? null,
    salaryMax: job?.salaryMax ?? null,
    salaryCurrency: job?.salaryCurrency ?? null,
    publishedAt: job?.publishedAt ?? null,
    firstSeenAt: row.labFirstSeenAt,
    viaIntermediary: row.viaIntermediary,
    workplace: job?.workplaceType ?? null,
    decision: DECISIONS.find((decision) => decision === row.decision) ?? null,
    score: row.score,
    gaps: (evaluation?.gaps ?? []).map(({ text, level }) => ({ text, level })),
    topGap: evaluation?.gaps[0]?.text ?? null,
    met: required?.met ?? null,
    required: required?.total ?? null,
    addedAt: row.addedAt,
    rank: row.rank,
    labScore: row.labScore,
    labBand: row.labBand,
    labLines: labLines.success ? labLines.data : [],
    labReason: row.labReason,
    payListed: row.payListed,
    labStatus: row.labStatus,
    role: evaluation?.analysis?.role || null,
    strengths: (evaluation?.lead.strengths ?? []).map(({ title, why, evidence }) => ({
      title,
      why,
      evidence,
    })),
    requirements: requirementsOf(evaluation),
  }
}

/** Ranked ones by their rank first, the rest (no rank) after them in the order they came. */
const byRank = (a: SearchResultView, b: SearchResultView) =>
  (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER)

/** How long the view waits for the lab's index status; past it the view shows none. */
export const INDEX_BUDGET_MS = 2_000
/** How long one answer of the lab's index status, or its absence, is reused (per process). */
export const INDEX_TTL_MS = 60_000

type IndexSource = () => Promise<LabStatus>

// per source: when it was asked and its answer (shared by the views asking meanwhile)
const indexAnswers = new WeakMap<IndexSource, { at: number; status: Promise<LabStatus | null> }>()
// the lab client's source, one per config, so its answers are reused across views
let labSource: { key: string; source: IndexSource } | null = null

function labIndexSource(config: LabConfig): IndexSource {
  const key = `${config.url} ${config.token}`
  if (labSource?.key !== key) {
    const client = createLabClient(config)
    labSource = { key, source: () => client.status() }
  }
  return labSource.source
}

/** The source's answer within INDEX_BUDGET_MS, or null (never throws). */
async function askIndex(source: IndexSource): Promise<LabStatus | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error("timeout"), { name: "timeout" })),
      INDEX_BUDGET_MS
    )
  })
  try {
    return await Promise.race([Promise.resolve().then(source), late])
  } catch (error) {
    // no person data: the error's kind only (a LabError's name is its code)
    console.error(
      "[offer-search] lab status failed:",
      error instanceof Error ? error.name : typeof error
    )
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The lab's index status, asked at most once per INDEX_TTL_MS per source: the page polls the view
 * every few seconds, and a lab that hangs must not hold each poll up.
 */
function indexStatus(source: IndexSource, now: number): Promise<LabStatus | null> {
  const known = indexAnswers.get(source)
  if (known && now - known.at < INDEX_TTL_MS) return known.status
  const status = askIndex(source)
  indexAnswers.set(source, { at: now, status })
  return status
}

export type OfferSearchViewDeps = {
  /** The lab's GET /api/status; the lab client's by default. Its answers are cached per function */
  index?: IndexSource
  /** The clock of the index cache, in ms */
  now?: () => number
}

export async function getOfferSearchView(
  userId: number,
  deps: OfferSearchViewDeps = {}
): Promise<OfferSearchView> {
  // the switch: a search needs the jobs lab (JOB_SEARCH_URL and JOB_SEARCH_TOKEN)
  const config = jobSearchConfig()
  const enabled = config !== null
  const source = deps.index ?? (config ? labIndexSource(config) : null)
  const [profile, last, index] = await Promise.all([
    db.candidateProfile.findUnique({ where: { userId } }),
    db.offerSearch.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } }),
    enabled && source ? indexStatus(source, (deps.now ?? Date.now)()) : null,
  ])
  const profileFilters = filtersFromProfile(profile)
  if (!last) {
    return {
      enabled,
      index,
      proposed: profileFilters,
      profileFilters,
      differsFromProfile: false,
      search: null,
    }
  }
  // a search stored before the filters were bounded like the profile may not parse: the form then
  // proposes the profile's filters instead of failing the page
  const stored = SearchFilters.safeParse(last.filters)
  const filters = stored.success ? stored.data : profileFilters
  const rows = (await loadResults(last.id, userId)).map(viewOf)
  return {
    enabled,
    index,
    proposed: filters,
    profileFilters,
    differsFromProfile: filtersDiffer(filters, profileFilters),
    search: {
      id: last.id,
      status: last.status,
      errorCode: last.errorCode,
      filters,
      counts: last.counts as SearchCounts,
      createdAt: last.createdAt,
      finishedAt: last.finishedAt,
      // ranks are written when the search ends; until then the evaluated ones show as they come.
      // The order is rankResults' (decision, then score), the order the run ranked by, so ranked
      // ones come in their rank order. byRank only settles ties: ranked ones in rank order, and
      // one evaluated on demand (no rank) after the ranked ones with its decision and score
      shown: rankResults(
        rows.filter((row) => row.outcome === "ok" && row.decision !== "skip").sort(byRank)
      ),
      pending: rows
        .filter((row) => row.outcome === "not-evaluated")
        .sort((a, b) => (b.labScore ?? -1) - (a.labScore ?? -1)),
      weaker: rankResults(rows.filter((row) => row.outcome === "weaker")),
      unreadable: rows.filter((row) => row.outcome === "unreadable"),
    },
  }
}

/**
 * "Search" on the form. With `saveToProfile` the filters' profile fields go to the profile, checked
 * against the profile's own schema first, and written only once this search has started: not
 * with the switch off (OfferSearchError "off"), not for filters with no role and no skill
 * ("no-roles") and not when another search is still running
 * (its filters are the ones in use). The run reads only salaryTarget from the profile, which the
 * patch leaves alone, so writing just after the start changes nothing in the run.
 */
export async function startSearchFromForm(
  userId: number,
  input: { filters: SearchFilters; saveToProfile: boolean },
  locale: CvLanguage,
  deps: Partial<SearchDeps> = {}
): Promise<{ searchId: string; started: boolean }> {
  const patch = input.saveToProfile ? profilePatch(input.filters) : null
  const result = await startOfferSearch(userId, input.filters, locale, deps)
  if (patch && result.started) {
    await db.candidateProfile.upsert({
      where: { userId },
      create: { ...patch, userId },
      update: patch,
    })
  }
  return result
}

/**
 * Add, Dismiss and Evaluate need the switch, as the page does: with it off they answer
 * OfferSearchError("off") before reading anything, and no model runs.
 */
export type ResultDeps = {
  /** Whether the jobs lab's switch is on; jobSearchConfig() by default */
  enabled?: boolean
}

function requireSwitch(deps: ResultDeps): void {
  const enabled = deps.enabled ?? jobSearchConfig() !== null
  if (!enabled) throw new OfferSearchError("off")
}

/** The person's own result, or OfferSearchError("not-found"). */
async function ownResult(userId: number, resultId: string) {
  const row = await db.offerSearchResult.findFirst({
    where: { id: resultId, userId },
    select: { id: true, jobId: true, addedAt: true },
  })
  if (!row) throw new OfferSearchError("not-found")
  return row
}

/**
 * Keeps the offer, evaluates it against the profile (the search's evaluation was made against the
 * filters; the model replies come from the cache) and marks the result added. Idempotent.
 * OfferSearchError("off") with the switch off.
 */
export async function addSearchResult(
  userId: number,
  resultId: string,
  locale: CvLanguage,
  deps: { llm?: LlmClient | null; http?: HttpClient } & ResultDeps = {}
): Promise<{ jobId: string }> {
  requireSwitch(deps)
  const row = await ownResult(userId, resultId)
  if (!row.jobId) throw new OfferSearchError("not-found")
  const { jobId } = row
  await keepOffer(userId, jobId)
  await evaluateOffer(userId, jobId, { locale, llm: deps.llm, http: deps.http })
  await db.offerSearchResult.updateMany({
    where: { id: resultId, userId, addedAt: null },
    data: { addedAt: new Date() },
  })
  return { jobId }
}

/** "Not interested" on a result. OfferSearchError("off") with the switch off. */
export async function dismissSearchResult(
  userId: number,
  resultId: string,
  deps: ResultDeps = {}
): Promise<void> {
  requireSwitch(deps)
  await ownResult(userId, resultId)
  await db.offerSearchResult.updateMany({
    where: { id: resultId, userId, dismissedAt: null },
    data: { dismissedAt: new Date() },
  })
}

/** decision null: a row evaluated with no decision stored (or one no longer known) */
export type EvaluatedResult = {
  outcome: "ok" | "weaker"
  decision: Decision | null
  score: number | null
}

/** An evaluated row (ok or weaker) as it stands, whatever its decision; null for any other. */
const evaluatedOf = (row: {
  outcome: string
  decision: string | null
  score: number | null
}): EvaluatedResult | null => {
  if (row.outcome !== "ok" && row.outcome !== "weaker") return null
  const decision = DECISIONS.find((code) => code === row.decision) ?? null
  return { outcome: row.outcome, decision, score: row.score }
}

/**
 * "Evaluate" on a result the search did not evaluate (outcome "not-evaluated": past
 * EVALUATION_LIMIT, or its evaluation failed). It is weighed as the run weighs offers, against the
 * search's filters (evaluateForSearch), and becomes "ok", or "weaker" for a skip. It gets no rank:
 * the view places it among the shown ones by decision and score. When the search is done, its
 * counts move with it. Idempotent: one already evaluated is given back as it is, without a model
 * run. Another person's result, a dismissed one, or one that was not read into an offer is
 * OfferSearchError("not-found"); one whose search is still running is "running" (the run is
 * evaluating its own, one model run at a time); with the switch off, "off".
 */
export async function evaluateSearchResult(
  userId: number,
  resultId: string,
  locale: CvLanguage,
  deps: { llm?: LlmClient | null; http?: HttpClient } & ResultDeps = {}
): Promise<EvaluatedResult> {
  requireSwitch(deps)
  const row = await db.offerSearchResult.findFirst({
    where: { id: resultId, userId, dismissedAt: null },
    select: {
      outcome: true,
      jobId: true,
      decision: true,
      score: true,
      searchId: true,
      search: { select: { filters: true, status: true } },
    },
  })
  if (!row) throw new OfferSearchError("not-found")
  const already = evaluatedOf(row)
  if (already) return already
  if (!FINISHED.includes(row.search.status)) throw new OfferSearchError("running")
  // a search stored before the filters were bounded like the profile may not parse: there is no
  // search to weigh it against
  const filters = SearchFilters.safeParse(row.search.filters)
  if (row.outcome !== "not-evaluated" || !row.jobId || !filters.success) {
    throw new OfferSearchError("not-found")
  }
  const person = await searchPerson(userId, filters.data)
  const { decision, score, evaluation } = await evaluateForSearch(
    userId,
    row.jobId,
    person,
    locale,
    deps
  )
  const outcome = decision === "skip" ? "weaker" : "ok"
  const written = await db.$transaction(async (tx) => {
    // one writer of the search's counts at a time (two results evaluated at once)
    await tx.$executeRaw`SELECT 1 FROM "OfferSearch" WHERE id = ${row.searchId} FOR UPDATE`
    // only a row still not evaluated: a second call that ran at the same time writes nothing
    const { count } = await tx.offerSearchResult.updateMany({
      where: { id: resultId, userId, outcome: "not-evaluated", dismissedAt: null },
      data: { outcome, reason: null, decision, score, evaluation, rank: null },
    })
    if (!count) return false
    const search = await tx.offerSearch.findUnique({
      where: { id: row.searchId },
      select: { status: true, counts: true },
    })
    // only a done search's counts move: a failed one's stay as it left them, and a running one
    // (refused above before its model run) writes its own counts from memory
    if (search?.status === "done") {
      const counts = search.counts as SearchCounts
      const moved: SearchCounts = {
        ...counts,
        evaluated: counts.evaluated + 1,
        notEvaluated: Math.max(0, counts.notEvaluated - 1),
        shown: counts.shown + (outcome === "ok" ? 1 : 0),
        weaker: counts.weaker + (outcome === "weaker" ? 1 : 0),
      }
      await tx.offerSearch.update({ where: { id: row.searchId }, data: { counts: moved } })
    }
    return true
  })
  if (written) return { outcome, decision, score }
  // another call evaluated it meanwhile (its result stands), or it was dismissed or erased
  const now = await db.offerSearchResult.findFirst({
    where: { id: resultId, userId, dismissedAt: null },
    select: { outcome: true, decision: true, score: true },
  })
  const stands = now ? evaluatedOf(now) : null
  if (!stands) throw new OfferSearchError("not-found")
  return stands
}
