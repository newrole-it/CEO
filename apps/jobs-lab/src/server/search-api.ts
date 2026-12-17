import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import type { Job, Prisma, PrismaClient } from "@newrole/jobs-lab-db"
import { enqueueSearch, RUN_SEARCH } from "@newrole/job-index/queue"
import { RELEVANCE_FLOOR } from "@newrole/job-index/index/query"
import { monthlyBasePln } from "@newrole/job-index/jobs/offer-facts"
import { bandFor } from "@newrole/job-index/profile/rank"

/**
 * newrole.it's Find work searches the lab's index over HTTP (src/app/api/search, requester).
 * The lab receives the accepted filters, a locale and an opaque requester id: never a name, an
 * e-mail, a CV or profile text. The requester becomes a lab User with a synthetic e-mail, its
 * filters a CandidateProfile and one SavedSearch, and each start a SearchRun the engine's worker
 * runs (RUN_SEARCH).
 */

/** The most matches one read returns. */
export const MATCH_LIMIT = 100

// Bounds as newrole.it's SearchFilters (apps/resume-engine-optimization/src/shared/offer-search.ts),
// a copy of its shape: the lab imports nothing from newrole.it.
const item = z.string().trim().min(1).max(80)

export const LabFilters = z
  .object({
    roles: z.array(item).max(5),
    /** ISO 3166-1 alpha-2, or null (or left out) for anywhere: the listing's location rules (browse.ts). */
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable()
      .optional(),
    level: z.string().trim().min(1).max(40).nullable(),
    skills: z.array(item).max(12),
    excluded: z.array(item).max(12),
    places: z.array(item).max(6),
    relocation: z.boolean(),
    workMode: z.enum(["remote", "hybrid", "onsite", "any"]),
    minPay: z
      .object({
        amount: z.number().min(0).max(10_000_000).nullable(),
        currency: z.string().trim().min(1).max(8).nullable(),
        period: z.enum(["month", "year"]),
        contract: z.enum(["uop", "b2b"]).nullable(),
      })
      .strict(),
    contracts: z.array(item).max(6),
    industries: z.array(item).max(6),
    industryMode: z.enum(["stick", "prefer", "any"]),
    languages: z.array(item).max(4),
    freshnessDays: z.union([z.literal(7), z.literal(14), z.literal(30)]),
  })
  .strict()
  .refine((filters) => filters.roles.length > 0 || filters.skills.length > 0, {
    message: "roles or skills",
  })
export type LabFilters = z.infer<typeof LabFilters>

export const Requester = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/)

export const Locale = z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)

export const StartBody = z
  .object({
    requester: Requester,
    locale: Locale,
    filters: LabFilters,
  })
  .strict()
export type StartBody = z.infer<typeof StartBody>

export type LabStatus = "queued" | "running" | "succeeded" | "failed"

export type LabMatch = {
  url: string
  title: string
  company: string
  viaIntermediary: boolean
  location: string | null
  workMode: "remote" | "hybrid" | "onsite" | "unknown"
  countries: string[]
  seniority: string | null
  salaryMin: number | null
  salaryMax: number | null
  salaryCurrency: string | null
  /** The posting itself states the pay (not copied from another source, OfferView's payFromOther). */
  payListed: boolean
  publishedAt: string | null
  firstSeenAt: string
  jobStatus: "ACTIVE" | "POSSIBLY_CLOSED"
  score: number
  band: string
  reason: string
  lines: { kind: string; text: string }[]
}

export type LabRun = { status: LabStatus; phase: string; progress: number; matches: LabMatch[] }

const ACTIVE_RUN = ["QUEUED", "RUNNING", "RETRYING"] as const

export function requesterEmail(requester: string): string {
  return `${requester}@requester.invalid`
}

/** The engine's search phrase: the roles, or the skills when there are no roles. */
export function phraseOf(filters: LabFilters): string {
  return (filters.roles.length ? filters.roles : filters.skills).join(" / ")
}

/**
 * The requester's CandidateProfile, which the engine ranks against (profile/rank.ts toSignals).
 * Only what the filters say: no headline, titles or years, which would be profile text.
 */
export function filtersToProfile(filters: LabFilters) {
  return {
    headline: null,
    currentTitle: null,
    pastTitles: [],
    yearsExperience: null,
    seniority: filters.level,
    skills: filters.skills,
    industries: filters.industries,
    industryMode: filters.industryMode,
    locations: filters.places,
    homeCity: filters.places[0] ?? null,
    relocation: filters.relocation,
    remotePreference: filters.workMode,
    salaryFloor: filters.minPay.amount,
    salaryTarget: null,
    salaryCurrency: filters.minPay.currency,
    salaryPeriod: filters.minPay.period,
    salaryContract: filters.minPay.contract,
    contracts: filters.contracts,
    languages: filters.languages,
  } satisfies Prisma.CandidateProfileUncheckedUpdateInput
}

function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** A title holding one of the excluded words or phrases as a whole word, ignoring case and accents. */
export function titleExcluded(title: string, excluded: string[]): boolean {
  const folded = fold(title)
  return excluded.some((word) => {
    const needle = fold(word.trim())
    if (!needle) return false
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(needle)}(?=$|[^\\p{L}\\p{N}])`, "u").test(folded)
  })
}

/** Why a run was given up on for a newer start with other filters (SearchRun.errorSummary). */
export const SUPERSEDED = "superseded"

/** The same filters, whatever the order of their keys (jsonb keeps its own); unreadable ones differ. */
function sameFilters(stored: Prisma.JsonValue | null, filters: LabFilters): boolean {
  const parsed = LabFilters.safeParse(stored)
  return parsed.success && isDeepStrictEqual(parsed.data, filters)
}

/**
 * Start a search. The requester's search still queued or running is returned instead (started:
 * false) when it runs the same filters, with its profile and saved search left as that run reads
 * them. One with other filters is superseded: it fails as SUPERSEDED, its RUN_SEARCH task still
 * waiting goes, and a new run starts (a task a worker already holds runs on). A transaction-scoped
 * advisory lock on the requester makes two starts at once one run.
 */
export async function startSearch(
  db: PrismaClient,
  body: StartBody
): Promise<{ runId: string; started: boolean }> {
  const { requester, locale, filters } = body
  const email = requesterEmail(requester)
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))`
    const active = await tx.searchRun.findMany({
      where: { status: { in: [...ACTIVE_RUN] }, savedSearch: { user: { email } } },
      orderBy: { startedAt: "desc" },
      select: { id: true, filters: true },
    })
    const same = active.find((run) => sameFilters(run.filters, filters))
    if (same) return { runId: same.id, started: false }
    if (active.length) {
      const ids = active.map((run) => run.id)
      await tx.searchRun.updateMany({
        where: { id: { in: ids } },
        data: { status: "FAILED", errorSummary: SUPERSEDED, finishedAt: new Date() },
      })
      await tx.backgroundTask.deleteMany({
        where: {
          type: RUN_SEARCH,
          status: "PENDING",
          OR: ids.map((id) => ({ payload: { path: ["searchRunId"], equals: id } })),
        },
      })
    }

    const user = await tx.user.upsert({
      where: { email },
      create: { email, locale },
      update: { locale },
      select: { id: true },
    })
    const profile = filtersToProfile(filters)
    await tx.candidateProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...profile },
      update: profile,
    })
    const phrase = phraseOf(filters)
    const search = {
      name: phrase,
      phrase,
      locationHint: filters.places[0] ?? null,
      workMode: filters.workMode.toUpperCase(),
      excludedKeywords: filters.excluded,
      // The engine fills these from its expansion of the phrase (search/pipeline.ts).
      targetTitles: [],
      includedKeywords: [],
      seniority: [],
      isActive: true,
    }
    const existing = await tx.savedSearch.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    })
    const saved = existing
      ? await tx.savedSearch.update({ where: { id: existing.id }, data: search })
      : await tx.savedSearch.create({ data: { userId: user.id, ...search } })
    const run = await tx.searchRun.create({
      data: {
        savedSearchId: saved.id,
        status: "QUEUED",
        phase: "queued",
        progress: 0,
        filters: filters as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    })
    await enqueueSearch(run.id, tx)
    return { runId: run.id, started: true }
  })
}

const STATUS: Record<string, LabStatus> = {
  QUEUED: "queued",
  RUNNING: "running",
  RETRYING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
}

const WORK_MODE: Record<string, LabMatch["workMode"]> = {
  REMOTE: "remote",
  HYBRID: "hybrid",
  ONSITE: "onsite",
}

function storedFilters(
  value: Prisma.JsonValue | null
): Pick<LabFilters, "excluded" | "freshnessDays"> | null {
  const parsed = LabFilters.safeParse(value)
  return parsed.success ? parsed.data : null
}

function breakdownOf(value: Prisma.JsonValue): {
  band: string | null
  lines: { kind: string; text: string }[]
} {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value : {}
  const band = typeof record.band === "string" ? record.band : null
  const profile = record.profile
  const raw =
    profile && typeof profile === "object" && !Array.isArray(profile) ? profile.lines : null
  const lines = Array.isArray(raw)
    ? raw.flatMap((line) =>
        line &&
        typeof line === "object" &&
        !Array.isArray(line) &&
        typeof line.kind === "string" &&
        typeof line.text === "string"
          ? [{ kind: line.kind, text: line.text }]
          : []
      )
    : []
  return { band, lines }
}

/** One offer as newrole.it reads it, with the score, band, reason and lines it was given. */
export function toLabMatch(
  job: Job & { company: { name: string } },
  fit: Pick<LabMatch, "score" | "band" | "reason" | "lines">
): LabMatch {
  return {
    url: job.canonicalUrl || job.originalUrl,
    title: job.title,
    company: job.company.name,
    viaIntermediary: job.viaIntermediary,
    location: job.locationText,
    workMode: WORK_MODE[job.workplaceType] ?? "unknown",
    countries: job.countries,
    seniority: job.seniorityLevel,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryCurrency: job.salaryCurrency,
    payListed: monthlyBasePln(job).listed && !job.salarySourceUrl,
    publishedAt: job.publishedAt?.toISOString() ?? null,
    firstSeenAt: job.firstSeenAt.toISOString(),
    jobStatus: job.status === "POSSIBLY_CLOSED" ? "POSSIBLY_CLOSED" : "ACTIVE",
    score: fit.score,
    band: fit.band,
    reason: fit.reason,
    lines: fit.lines,
  }
}

const PAGE = 200

/**
 * A requester's run: its status, phase and progress, and, once it SUCCEEDED, its matches at or
 * above RELEVANCE_FLOOR, best first, at most MATCH_LIMIT, CLOSED offers left out. Before that the
 * matches are empty: newrole.it reads them only after the run succeeded, and polls every few
 * seconds meanwhile. The engine applies neither freshness nor the requester's excluded words (it
 * overwrites SavedSearch.excludedKeywords with its expansion's), so they are applied here from the
 * filters stored on the run: an offer published (or, undated, first seen) more than freshnessDays
 * before `now` is left out, and so is a title holding an excluded word. Null when the run is not
 * this requester's.
 */
export async function readSearch(
  db: PrismaClient,
  runId: string,
  requester: string,
  now: Date = new Date()
): Promise<LabRun | null> {
  const run = await db.searchRun.findFirst({
    where: { id: runId, savedSearch: { user: { email: requesterEmail(requester) } } },
    select: { id: true, status: true, phase: true, progress: true, filters: true },
  })
  if (!run) return null
  const status = STATUS[run.status] ?? "running"
  const head = { status, phase: run.phase, progress: run.progress }
  if (status !== "succeeded") return { ...head, matches: [] }

  const filters = storedFilters(run.filters)
  const fresh: Prisma.JobWhereInput = filters
    ? (() => {
        const cutoff = new Date(now.getTime() - filters.freshnessDays * 24 * 60 * 60 * 1000)
        return {
          OR: [
            { publishedAt: { gte: cutoff } },
            { publishedAt: null, firstSeenAt: { gte: cutoff } },
          ],
        }
      })()
    : {}
  const excluded = filters?.excluded ?? []
  const matches: LabMatch[] = []
  for (let skip = 0; matches.length < MATCH_LIMIT; skip += PAGE) {
    const page = await db.jobMatch.findMany({
      where: {
        searchRunId: run.id,
        score: { gte: RELEVANCE_FLOOR },
        job: { status: { in: ["ACTIVE", "POSSIBLY_CLOSED"] }, ...fresh },
      },
      orderBy: [{ score: "desc" }, { id: "asc" }],
      skip,
      take: PAGE,
      include: { job: { include: { company: { select: { name: true } } } } },
    })
    for (const row of page) {
      const job = row.job
      if (titleExcluded(job.title, excluded)) continue
      const breakdown = breakdownOf(row.scoreBreakdown)
      matches.push(
        toLabMatch(job, {
          score: row.score,
          band: breakdown.band ?? bandFor(row.score),
          reason: row.reason,
          lines: breakdown.lines,
        })
      )
      if (matches.length === MATCH_LIMIT) break
    }
    if (page.length < PAGE) break
  }
  return { ...head, matches }
}

/** An erase deletes a requester's every run and match in one transaction: more time than the default 5 s. */
const ERASE_TRANSACTION = { timeout: 60_000, maxWait: 10_000 }

/**
 * Erase a requester: its User, and through the schema's cascades its CandidateProfile, SavedSearch,
 * SearchRuns, JobMatches, SearchLogs, DiscoveryRuns, OfferFeedback and WatchedCompanies.
 * JobObservations keep the offer and lose the run (SetNull). The RUN_SEARCH tasks still waiting for
 * its runs go too, in one delete; a task a worker already holds fails on the missing run. Offers
 * stay in the index.
 */
export async function eraseRequester(db: PrismaClient, requester: string): Promise<void> {
  const email = requesterEmail(requester)
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))`
    const runs = await tx.searchRun.findMany({
      where: { savedSearch: { user: { email } } },
      select: { id: true },
    })
    if (runs.length) {
      await tx.backgroundTask.deleteMany({
        where: {
          type: RUN_SEARCH,
          status: "PENDING",
          OR: runs.map((run) => ({ payload: { path: ["searchRunId"], equals: run.id } })),
        },
      })
    }
    await tx.user.deleteMany({ where: { email } })
  }, ERASE_TRANSACTION)
}
