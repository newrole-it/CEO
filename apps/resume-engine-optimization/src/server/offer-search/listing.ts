import db, { type Prisma } from "db"
import { fold } from "@newrole/matching/text"
import { urlKey } from "src/server/applications/logic"
import type { CvLanguage } from "src/server/cv/service"
import {
  createLabClient,
  jobSearchConfig,
  LabError,
  type BrowseMatch,
  type LabClient,
  type LabErrorCode,
  type LabStatus,
} from "src/server/job-search/client"
import { SearchFilters } from "src/shared/offer-search"
import { filtersFromProfile, personFromFilters, profileDiff } from "./filters"
import { indexStatus, labIndexSource, type IndexSource } from "./index-status"
import { knownOf } from "./known"
import { OfferSearchError } from "./errors"
import { resultSelect, viewOf, type SearchResultView } from "./service"

/**
 * "Find work" as a listing: the jobs lab's index browsed for the person's filters (POST
 * /api/browse, synchronous, no model), minus the offers the person already has or dismissed, each
 * joined to the evaluation newrole.it keeps for it. Only the filters and the locale go to the lab.
 *
 * Listing searches need no table of their own: they are OfferSearch rows with source "listing",
 * status "done", counts { personKey } and finishedAt the last time they were used. One per
 * personKey (what weighs an evaluation, personFromFilters, and what the screen reads besides:
 * freshness and excluded words), so an evaluation kept on its OfferSearchResult rows is reused
 * while that stays the same. The current one is the latest used.
 */

export const LISTING_SOURCE = "listing"

/** A lab match, with newrole.it's evaluation of it on the current listing search when there is one. */
export type ListingRow = BrowseMatch & { evaluation: SearchResultView | null }

export type ListingResult =
  | {
      kind: "list"
      /** The country the lab filtered by (null: anywhere) */
      country: string | null
      /** Which phrase expansion the lab used: llm | example | minimal; "none" with the switch off */
      expansion: string
      /** Band good or strong (≥ 60), not evaluated as a skip; in the lab's order */
      rows: ListingRow[]
      /** Band weak (40–59), and any the evaluation marked "skip"; in the lab's order */
      weaker: ListingRow[]
    }
  /** The filters name no role and no skill: the lab cannot rank without a phrase */
  | { kind: "needs-role" }
  | { kind: "error"; code: LabErrorCode }

export type ListingView = {
  /** The switch: JOB_SEARCH_URL and JOB_SEARCH_TOKEN are both set (or a lab is given) */
  enabled: boolean
  /** How complete the lab's index is (GET /api/status); null with the switch off or the lab unreachable */
  index: LabStatus | null
  /** The filters listed: the current listing search's, else proposed from the profile */
  filters: SearchFilters
  /** What the profile alone would propose, to compare an edited form with */
  profileFilters: SearchFilters
  differsFromProfile: boolean
  result: ListingResult
}

export type ListingDeps = {
  /** The lab's POST /api/browse; the lab client's by default (null with the switch off) */
  lab?: Pick<LabClient, "browse">
  /** The lab's GET /api/status; the lab client's by default. Its answers are cached per function */
  index?: IndexSource
}

// pg_advisory_xact_lock namespace for one person's listing searches (others: applications 7303,
// cv 7419)
const LOCK_NAMESPACE = 7527

/** The bands the lab gives (its bandFor): strong ≥ 80, good ≥ 60, weak ≥ 40, poor below. */
const LISTED_BANDS = new Set(["strong", "good"])
const WEAKER_BANDS = new Set(["weak"])
/** Rows the live read or the rules screen dropped: the posting says it is closed or does not fit. */
const DROPPED_OUTCOMES = new Set(["closed", "screened-out"])

/** The lab refuses filters with neither roles nor skills. */
const searchable = (filters: SearchFilters) => filters.roles.length > 0 || filters.skills.length > 0

/**
 * What weighs an evaluation of these filters, as one string (the listing search's key): the person
 * the evaluation weighs for (personFromFilters), and what the screen reads besides (screen.ts
 * screenOffer): the freshness, and the excluded words as it compares them (folded), each once and
 * in any order. A row screened out as too old or for an excluded word is then not reused once the
 * person relaxes those filters.
 */
export const personKeyOf = (filters: SearchFilters) =>
  JSON.stringify({
    person: personFromFilters(filters, null),
    freshnessDays: filters.freshnessDays,
    excluded: [...new Set(filters.excluded.map((word) => fold(word.trim())))]
      .filter(Boolean)
      .sort(),
  })

/**
 * The person's current listing search: the one used last. Null when there is none, or when its
 * stored filters no longer parse (the page then proposes the profile's filters).
 */
export async function currentListing(
  userId: number
): Promise<{ id: string; filters: SearchFilters } | null> {
  return currentIn(db, userId)
}

type Tx = Prisma.TransactionClient

/** One writer per person at a time: taken inside each transaction that writes a listing search. */
const lockPerson = (tx: Tx, userId: number) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE}::int, ${userId}::int)`

/** The current listing search as currentListing reads it, through the given client. */
async function currentIn(
  client: Tx | typeof db,
  userId: number
): Promise<{ id: string; filters: SearchFilters } | null> {
  const row = await client.offerSearch.findFirst({
    where: { userId, source: LISTING_SOURCE, finishedAt: { not: null } },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    select: { id: true, filters: true },
  })
  if (!row) return null
  // filters stored before `country` existed read it as null (anywhere)
  const filters = SearchFilters.safeParse(row.filters)
  return filters.success ? { id: row.id, filters: filters.data } : null
}

/**
 * The filters kept as the person's current listing search, inside a transaction holding the
 * person's lock: the one with the same personKey, its filters replaced and marked used now, else a
 * new one.
 */
async function saveIn(tx: Tx, userId: number, filters: SearchFilters): Promise<string> {
  const personKey = personKeyOf(filters)
  const same = await tx.offerSearch.findFirst({
    where: {
      userId,
      source: LISTING_SOURCE,
      counts: { path: ["personKey"], equals: personKey },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  })
  const now = new Date()
  if (same) {
    await tx.offerSearch.update({
      where: { id: same.id },
      data: { filters, finishedAt: now },
    })
    return same.id
  }
  const created = await tx.offerSearch.create({
    data: {
      userId,
      filters,
      source: LISTING_SOURCE,
      status: "done",
      counts: { personKey },
      finishedAt: now,
    },
    select: { id: true },
  })
  return created.id
}

/** Keeps the filters as the person's current listing search (saveIn). One writer per person at a time. */
async function saveListing(userId: number, filters: SearchFilters): Promise<string> {
  return db.$transaction(async (tx) => {
    await lockPerson(tx, userId)
    return saveIn(tx, userId, filters)
  })
}

/**
 * The person's current listing search; when there is none (the page opened on the profile's
 * filters, and getListingView writes nothing), the filters the page shows then, proposed from the
 * profile, are kept as one first, as a filter change keeps them (saveListing). A listing search
 * another request kept meanwhile wins. OfferSearchError("not-found") when the profile's filters do
 * not pass the schema (the page cannot list them either).
 */
export async function ensureListing(
  userId: number
): Promise<{ id: string; filters: SearchFilters }> {
  const current = await currentListing(userId)
  if (current) return current
  const profile = await db.candidateProfile.findUnique({ where: { userId } })
  const proposed = SearchFilters.safeParse(filtersFromProfile(profile))
  if (!proposed.success) throw new OfferSearchError("not-found")
  const filters = proposed.data
  return db.$transaction(async (tx) => {
    await lockPerson(tx, userId)
    const kept = await currentIn(tx, userId)
    if (kept) return kept
    return { id: await saveIn(tx, userId, filters), filters }
  })
}

/** The lab to browse: the one given, else the lab client with the switch on, else null. */
export function labOf(deps: Pick<ListingDeps, "lab">): Pick<LabClient, "browse"> | null {
  if (deps.lab) return deps.lab
  const config = jobSearchConfig()
  return config ? createLabClient(config) : null
}

/** The lab's matches for the filters, minus known ones, joined to the listing search's rows. */
async function listFor(
  userId: number,
  searchId: string | null,
  filters: SearchFilters,
  locale: CvLanguage,
  lab: Pick<LabClient, "browse"> | null
): Promise<ListingResult> {
  return (await listingOf(userId, searchId, filters, locale, lab)).result
}

/**
 * The listing for the filters, and every link the lab matched for them (exactly as it sent them,
 * before anything was left out): the background evaluation counts the rows tried for these filters
 * among them.
 */
export async function listingOf(
  userId: number,
  searchId: string | null,
  filters: SearchFilters,
  locale: CvLanguage,
  lab: Pick<LabClient, "browse"> | null
): Promise<{ result: ListingResult; urls: Set<string> }> {
  // the switch off: the page shows its "off" state from `enabled`; nothing is asked
  if (!lab) {
    return {
      result: { kind: "list", country: filters.country, expansion: "none", rows: [], weaker: [] },
      urls: new Set(),
    }
  }
  if (!searchable(filters)) return { result: { kind: "needs-role" }, urls: new Set() }
  let reply: Awaited<ReturnType<LabClient["browse"]>>
  try {
    reply = await lab.browse(locale, filters)
  } catch (error) {
    if (error instanceof LabError) {
      return { result: { kind: "error", code: error.code }, urls: new Set() }
    }
    throw error
  }
  const [known, closed, results] = await Promise.all([
    knownOf(userId),
    // a posting a live read found closed, under any of the person's searches: closed postings
    // rarely reopen, and the lab may list it until its next re-read
    db.offerSearchResult.findMany({
      where: { userId, outcome: "closed" },
      select: { url: true },
    }),
    searchId
      ? db.offerSearchResult.findMany({
          where: { searchId, userId, url: { in: reply.matches.map((match) => match.url) } },
          select: { ...resultSelect, dismissedAt: true },
        })
      : [],
  ])
  const closedKeys = new Set(closed.map((row) => urlKey(row.url) ?? row.url))
  const byUrl = new Map(results.map((row) => [row.url, row]))
  const seen = new Set<string>()
  const rows: ListingRow[] = []
  const weaker: ListingRow[] = []
  for (const match of reply.matches) {
    // the same posting once, and none the person has (Offers, applications), dismissed, or found
    // closed
    const key = urlKey(match.url) ?? match.url
    if (seen.has(key) || known.urls.has(key) || closedKeys.has(key)) continue
    seen.add(key)
    const row = byUrl.get(match.url)
    if (row && (row.dismissedAt || DROPPED_OUTCOMES.has(row.outcome))) continue
    const evaluation = row ? viewOf(row) : null
    const entry: ListingRow = { ...match, evaluation }
    // below 40 ("poor", or a band the lab does not give) is never shown
    if (!LISTED_BANDS.has(match.band) && !WEAKER_BANDS.has(match.band)) continue
    const skipped = evaluation?.decision === "skip"
    if (LISTED_BANDS.has(match.band) && !skipped) rows.push(entry)
    else weaker.push(entry)
  }
  return {
    result: { kind: "list", country: reply.country, expansion: reply.expansion, rows, weaker },
    urls: new Set(reply.matches.map((match) => match.url)),
  }
}

/** The view around a listing: the switch, the index status, the filters against the profile's. */
async function viewFor(
  userId: number,
  locale: CvLanguage,
  deps: ListingDeps,
  pick: (profileFilters: SearchFilters) => Promise<{
    searchId: string | null
    filters: SearchFilters
  }>
): Promise<ListingView> {
  const lab = labOf(deps)
  const enabled = lab !== null
  const config = jobSearchConfig()
  const source = deps.index ?? (config ? labIndexSource(config) : null)
  const [profile, index] = await Promise.all([
    db.candidateProfile.findUnique({ where: { userId } }),
    enabled && source ? indexStatus(source, Date.now()) : null,
  ])
  const profileFilters = filtersFromProfile(profile)
  const { searchId, filters } = await pick(profileFilters)
  return {
    enabled,
    index,
    filters,
    profileFilters,
    differsFromProfile: profileDiff(filters, profile),
    result: await listFor(userId, searchId, filters, locale, lab),
  }
}

/**
 * The page on open: the person's current listing search's filters, else the ones proposed from
 * the profile, and the lab's listing for them. Writes nothing. A lab failure is a code in the
 * result, never a throw.
 */
export async function getListingView(
  userId: number,
  locale: CvLanguage,
  deps: ListingDeps = {}
): Promise<ListingView> {
  return viewFor(userId, locale, deps, async (profileFilters) => {
    const current = await currentListing(userId)
    return current
      ? { searchId: current.id, filters: current.filters }
      : { searchId: null, filters: profileFilters }
  })
}

/**
 * A filter change: the filters are kept as the person's current listing search (also with no role
 * and no skill: they are the form's state), then listed. OfferSearchError("off") with the switch
 * off, before anything is written. A lab failure is a code in the result, never a throw.
 */
export async function browseListing(
  userId: number,
  filters: SearchFilters,
  locale: CvLanguage,
  deps: ListingDeps = {}
): Promise<ListingView> {
  const lab = labOf(deps)
  if (!lab) throw new OfferSearchError("off")
  const accepted = SearchFilters.parse(filters)
  return viewFor(userId, locale, { ...deps, lab }, async () => ({
    searchId: await saveListing(userId, accepted),
    filters: accepted,
  }))
}
