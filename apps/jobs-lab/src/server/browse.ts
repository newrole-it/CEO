import { z } from "zod"
import type { PrismaClient } from "@newrole/jobs-lab-db"
import { profileFitOf, RELEVANCE_FLOOR, toRaw } from "@newrole/job-index/index/query"
import { preparePostings } from "@newrole/job-index/matching/pipeline"
import { rankPostings, type ScoringOptions } from "@newrole/job-index/matching/scoring"
import {
  ExpansionLLMOutputSchema,
  QueryExpansionInputSchema,
} from "@newrole/job-index/matching/query-expansion.schema"
import { liveMatchingConfig, liveProfile, titleIsRelevant } from "@newrole/job-index/matching/live"
import {
  bandFor,
  payBelowFloor,
  seniorityGap,
  toSignals,
  type ProfileFit,
} from "@newrole/job-index/profile/rank"
import { placeAllowed } from "./browse-place"
import { expansionCache } from "./expansion-cache"
import {
  filtersToProfile,
  LabFilters,
  Locale,
  phraseOf,
  titleExcluded,
  toLabMatch,
  type LabMatch,
} from "./search-api"

/**
 * newrole.it's Find work listing (POST /api/browse): the whole index scored against the filters at
 * once, as the engine's publishIndexedMatches (index/query.ts) scores a run, but without the model
 * and without writing anything. No requester: nothing about the person is kept.
 */

/** The most matches one listing returns. */
export const BROWSE_LIMIT = 200

export const BrowseBody = z.object({ locale: Locale, filters: LabFilters }).strict()
export type BrowseBody = z.infer<typeof BrowseBody>

export type BrowseMatch = LabMatch & { id: string; remoteRegions: string[] }

export type BrowseReply = {
  country: string | null
  expansion: "llm" | "example" | "minimal"
  total: number
  matches: BrowseMatch[]
}

/**
 * The longest phrase the expansion takes: its input, and the titles it makes of the phrase when
 * there is no model (canonicalRole and relatedTitles, query-expansion.schema.ts).
 */
export const BROWSE_PHRASE_MAX = Math.min(
  QueryExpansionInputSchema.shape.phrase.maxLength ?? Infinity,
  ExpansionLLMOutputSchema.shape.canonicalRole.shape.titleEn.maxLength ?? Infinity,
  ExpansionLLMOutputSchema.shape.canonicalRole.shape.titlePl.maxLength ?? Infinity,
  ExpansionLLMOutputSchema.shape.relatedTitles.element.shape.title.maxLength ?? Infinity
)

/**
 * The phrases to expand, one expansion each. Each role on its own: joined, the roles would read as
 * one title to the expansion without the model. Without roles, the skills as phraseOf joins them
 * (one expansion, not one per skill: up to 12 skills would start as many model calls), with as many
 * whole skills from the start as fit BROWSE_PHRASE_MAX, or the first cut to it, because a longer
 * phrase fails the expansion. A role longer than the limit is cut to it. Repeats count once.
 */
export function browsePhrases(filters: LabFilters): string[] {
  const fit = (text: string) => text.slice(0, BROWSE_PHRASE_MAX).trim()
  if (filters.roles.length) {
    const seen = new Set<string>()
    return filters.roles.map(fit).filter((role) => {
      const key = role.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
  for (let count = filters.skills.length; count > 0; count -= 1) {
    const phrase = phraseOf({ ...filters, skills: filters.skills.slice(0, count) })
    if (phrase.length <= BROWSE_PHRASE_MAX) return [phrase]
  }
  return [fit(filters.skills[0])]
}

/** The reply's expansion: the least informed of the phrases' (a model's for some, then not all). */
const SOURCE_RANK = { minimal: 0, example: 1, llm: 2 } as const

/**
 * The place was decided by placeAllowed (browse-place.ts, the listing's location rules), so the
 * matching's own location score, which knows neither the filters' country nor their cities, must
 * not take points off or add its location_ineligible penalty: every offer that got here scores the
 * same for its place.
 */
const PLACE_CHECKED: ScoringOptions = {
  location: () => ({ value: 1, reason: "place within the filters (listing location rules)" }),
}

/** Full rows are read in slices of this many ids. */
const SLICE = 1000
const DAY = 24 * 60 * 60 * 1000

/**
 * The listing for `body.filters`. Each phrase's expansion (browsePhrases) comes from the cache and
 * never waits for the model (expansion-cache.ts). Candidates are the ACTIVE offers published (or,
 * undated, first seen) within freshnessDays whose title one of the expansions finds relevant and
 * holds no excluded word, whose place fits (browse-place.ts) and whose level, when both are known,
 * is at most one step from the filters'. The matching pipeline scores each offer with every
 * expansion that found its title relevant (liveProfile with the filters' country, place scored as
 * fitting) and keeps the best; then the filters, as a profile in memory, rank it (industry by rules
 * only). An offer whose stated pay tops out below the floor, or whose score is below
 * RELEVANCE_FLOOR, is left out. Best fit first, then newest (published, else first seen); `total`
 * counts every offer that passed, `matches` holds the first BROWSE_LIMIT.
 */
export async function browseIndex(
  db: PrismaClient,
  body: BrowseBody,
  now: Date = new Date()
): Promise<BrowseReply> {
  const { filters } = body
  const country = filters.country ?? null
  const expansions = await Promise.all(
    browsePhrases(filters).map((phrase) =>
      expansionCache.get({ phrase, locationHint: filters.places[0] })
    )
  )
  const source = expansions.reduce(
    (worst, item) => (SOURCE_RANK[item.source] < SOURCE_RANK[worst] ? item.source : worst),
    expansions[0].source
  )

  // The filters that need only the row go first, before the pipeline dedupes, so a duplicate that
  // fails them cannot stand in for one that passes.
  const cutoff = new Date(now.getTime() - filters.freshnessDays * DAY)
  const heads = await db.job.findMany({
    where: {
      status: "ACTIVE",
      OR: [{ publishedAt: { gte: cutoff } }, { publishedAt: null, firstSeenAt: { gte: cutoff } }],
    },
    select: {
      id: true,
      title: true,
      workplaceType: true,
      countries: true,
      remoteRegions: true,
      locationText: true,
      seniorityLevel: true,
    },
  })
  const where = {
    country,
    workMode: filters.workMode,
    places: filters.places,
    relocation: filters.relocation,
  }
  /** For each candidate, the expansions (by index) that find its title relevant. */
  const relevantTo = new Map<string, number[]>()
  for (const job of heads) {
    const which = expansions.flatMap((item, index) =>
      titleIsRelevant(job.title, item.expansion) ? [index] : []
    )
    if (!which.length) continue
    if (titleExcluded(job.title, filters.excluded)) continue
    if (!placeAllowed(job, where)) continue
    const gap = seniorityGap(filters.level, job.title, job.seniorityLevel)
    if (gap !== null && gap >= 2) continue
    relevantTo.set(job.id, which)
  }
  const candidates = [...relevantTo.keys()]

  const jobs = []
  for (let start = 0; start < candidates.length; start += SLICE) {
    jobs.push(
      ...(await db.job.findMany({
        where: { status: "ACTIVE", id: { in: candidates.slice(start, start + SLICE) } },
        include: { company: true },
      }))
    )
  }
  const raws = jobs.flatMap((job) => {
    const raw = toRaw(job, now)
    return raw ? [raw] : []
  })
  if (!raws.length) return { country, expansion: source, total: 0, matches: [] }

  const config = liveMatchingConfig()
  const { postings } = preparePostings(raws, config)
  const best = new Map<string, number>()
  expansions.forEach((item, index) => {
    const mine = postings.filter((posting) => relevantTo.get(posting.id)?.includes(index))
    if (!mine.length) return
    const profile = liveProfile(item.expansion, { country })
    for (const score of rankPostings(mine, profile, now, PLACE_CHECKED)) {
      best.set(score.postingId, Math.max(best.get(score.postingId) ?? 0, score.score))
    }
  })
  const signals = toSignals(filtersToProfile(filters), body.locale)
  const jobById = new Map(jobs.map((job) => [job.id, job]))

  const passed: { job: (typeof jobs)[number]; fit: ProfileFit }[] = []
  for (const posting of postings) {
    const queryScore = best.get(posting.id)
    const job = jobById.get(posting.id)
    if (queryScore === undefined || queryScore < RELEVANCE_FLOOR || !job) continue
    const fit = await profileFitOf({ queryScore, posting, job, signals, config, llm: null })
    if (fit.score < RELEVANCE_FLOOR) continue
    if (payBelowFloor(fit, signals, config)) continue
    passed.push({ job, fit })
  }
  const newest = (job: { publishedAt: Date | null; firstSeenAt: Date }) =>
    (job.publishedAt ?? job.firstSeenAt).getTime()
  passed.sort(
    (a, b) =>
      b.fit.score - a.fit.score || newest(b.job) - newest(a.job) || a.job.id.localeCompare(b.job.id)
  )

  return {
    country,
    expansion: source,
    total: passed.length,
    matches: passed.slice(0, BROWSE_LIMIT).map(({ job, fit }) => ({
      ...toLabMatch(job, {
        score: fit.score,
        band: bandFor(fit.score),
        reason: fit.why,
        lines: fit.lines.map((line) => ({ kind: line.kind, text: line.text })),
      }),
      id: job.id,
      remoteRegions: job.remoteRegions,
    })),
  }
}
