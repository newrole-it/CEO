import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import { keepOffer } from "../src/server/offers/service"
import { filtersFromProfile, personFromFilters } from "../src/server/offer-search/filters"
import {
  browseListing,
  currentListing,
  getListingView,
  personKeyOf,
  type ListingDeps,
} from "../src/server/offer-search/listing"
import { OfferSearchError } from "../src/server/offer-search/errors"
import { INDEX_BUDGET_MS, INDEX_TTL_MS, indexStatus } from "../src/server/offer-search/index-status"
import {
  LabError,
  type BrowseMatch,
  type BrowseReply,
  type LabErrorCode,
  type LabStatus,
} from "../src/server/job-search/client"
import type { SearchFilters } from "../src/shared/offer-search"

/**
 * "Find work" as a listing (src/server/offer-search/listing.ts): the lab's browse reply for the
 * person's filters, minus the offers they have or dismissed, joined to the evaluations kept on
 * their listing search. The lab is a fake: nothing here reaches the network.
 */

const db = new PrismaClient({ adapter: pgAdapter() })
const stamp = `offer-listing-${Date.now()}`

after(async () => {
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.job.deleteMany({ where: { originalUrl: { contains: stamp } } })
  await db.company.deleteMany({ where: { normalizedName: { contains: stamp } } })
  await db.$disconnect()
})

let counter = 0

async function makeUser(profile = true) {
  counter += 1
  const user = await db.user.create({
    data: { email: `u${counter}-${stamp}@example.com`, name: "Test Listing", role: "USER" },
  })
  if (profile) {
    await db.candidateProfile.create({
      data: {
        userId: user.id,
        currentTitle: "Platform Engineer",
        skills: ["Kubernetes"],
        seniority: "senior",
        salaryFloor: 20000,
        salaryCurrency: "PLN",
        salaryPeriod: "month",
        remotePreference: "remote",
        homeCity: "Łódź",
      },
    })
  }
  return user
}

async function makeJob(url: string) {
  counter += 1
  const key = `${stamp}-${counter}`
  const company = await db.company.create({
    data: { name: `Acme ${key}`, normalizedName: `acme-${key}` },
  })
  return db.job.create({
    data: {
      companyId: company.id,
      sourceType: "LEVER",
      title: "Senior Platform Engineer",
      normalizedTitle: "senior platform engineer",
      summary: "",
      descriptionText: "Kubernetes.",
      locationText: "Polska",
      workplaceType: "REMOTE",
      originalUrl: url,
      canonicalUrl: url,
      contentHash: `hash-${key}`,
      identityKey: `job-${key}`,
      fingerprint: `fp-${key}`,
    },
  })
}

const FILTERS: SearchFilters = {
  ...filtersFromProfile(null),
  roles: ["Senior Platform Engineer"],
  level: "senior",
  skills: ["Kubernetes"],
  places: ["Łódź"],
  country: "PL",
  workMode: "remote",
  minPay: { amount: 20000, currency: "PLN", period: "month", contract: "b2b" },
}

const urlOf = (name: string) => `https://example.com/jobs/${stamp}-${name}`

/** One match as the lab's POST /api/browse gives it (client.ts BrowseMatch). */
function match(name: string, extra: Partial<BrowseMatch> = {}): BrowseMatch {
  return {
    id: `lab-${name}`,
    url: urlOf(name),
    title: "Senior Platform Engineer",
    company: "Acme",
    viaIntermediary: false,
    location: "Polska",
    workMode: "remote",
    countries: ["PL"],
    remoteRegions: ["PL"],
    seniority: "senior",
    salaryMin: 22000,
    salaryMax: 27000,
    salaryCurrency: "PLN",
    payListed: true,
    publishedAt: null,
    firstSeenAt: "2026-11-20T00:00:00.000Z",
    jobStatus: "ACTIVE",
    score: 85,
    band: "strong",
    reason: "Platform role, remote",
    lines: [{ kind: "ok", text: "Kubernetes" }],
    ...extra,
  }
}

type FakeLab = NonNullable<ListingDeps["lab"]> & { calls: { locale: string; filters: unknown }[] }

/** A lab whose browse answers `matches` (or throws a LabError with `fail`) and records each call. */
function labOf(matches: BrowseMatch[], fail?: LabErrorCode): FakeLab {
  const lab: FakeLab = {
    calls: [],
    async browse(locale, filters) {
      lab.calls.push({ locale, filters })
      if (fail) throw new LabError(fail)
      const reply: BrowseReply = {
        country: filters.country,
        expansion: "example",
        total: matches.length,
        matches,
      }
      return reply
    },
  }
  return lab
}

const listingsOf = (userId: number) =>
  db.offerSearch.findMany({ where: { userId, source: "listing" }, orderBy: { createdAt: "asc" } })

const listOf = (view: Awaited<ReturnType<typeof getListingView>>) => {
  assert.equal(view.result.kind, "list")
  if (view.result.kind !== "list") throw new Error("not a list")
  return view.result
}

test("lists lab matches minus the person's offers and dismissed ones", async () => {
  const user = await makeUser()
  // an offer the person keeps (Offers), found by the lab under a link that differs only by "www."
  const kept = await makeJob(urlOf("kept"))
  await keepOffer(user.id, kept.id)
  const lab = labOf([
    match("kept", { url: urlOf("kept").replace("https://", "https://www.") }),
    match("dismissed-earlier"),
    match("evaluated"),
    match("fresh"),
    match("closed"),
    match("screened"),
    match("dismissed-here"),
  ])
  // a dismissal in an older search (the run flow) hides the link too
  const old = await db.offerSearch.create({
    data: { userId: user.id, filters: FILTERS, source: "lab", status: "done" },
  })
  await db.offerSearchResult.create({
    data: {
      searchId: old.id,
      userId: user.id,
      url: urlOf("dismissed-earlier"),
      outcome: "ok",
      dismissedAt: new Date(),
    },
  })

  const first = await browseListing(user.id, FILTERS, "pl", { lab })
  assert.equal(first.enabled, true)
  assert.deepEqual(
    listOf(first).rows.map((row) => row.id),
    ["lab-evaluated", "lab-fresh", "lab-closed", "lab-screened", "lab-dismissed-here"]
  )
  assert.deepEqual(lab.calls[0], { locale: "pl", filters: FILTERS })

  const current = await currentListing(user.id)
  assert.ok(current)
  const job = await makeJob(urlOf("evaluated"))
  const row = (url: string, data: Record<string, unknown>) =>
    db.offerSearchResult.create({
      data: { searchId: current.id, userId: user.id, url, outcome: "ok", ...data },
    })
  await row(urlOf("evaluated"), { jobId: job.id, decision: "apply", score: 82 })
  await row(urlOf("closed"), { outcome: "closed" })
  await row(urlOf("screened"), { outcome: "screened-out", reason: "pay-below" })
  await row(urlOf("dismissed-here"), { outcome: "not-evaluated", dismissedAt: new Date() })

  const view = await getListingView(user.id, "pl", { lab })
  const list = listOf(view)
  assert.deepEqual(
    list.rows.map((entry) => entry.id),
    ["lab-evaluated", "lab-fresh"]
  )
  assert.deepEqual(list.weaker, [])
  assert.equal(list.country, "PL")
  assert.equal(list.expansion, "example")
  const [evaluated, fresh] = list.rows
  assert.equal(evaluated?.evaluation?.decision, "apply")
  assert.equal(evaluated?.evaluation?.score, 82)
  assert.equal(evaluated?.evaluation?.jobId, job.id)
  assert.equal(evaluated?.url, urlOf("evaluated"))
  assert.deepEqual(evaluated?.remoteRegions, ["PL"])
  assert.equal(fresh?.evaluation, null)
  assert.deepEqual(view.filters, FILTERS)
})

test("keeps the filters and reuses the search for the same person key", async () => {
  const user = await makeUser()
  const lab = labOf([match("a")])
  await browseListing(user.id, FILTERS, "pl", { lab })
  const first = await listingsOf(user.id)
  assert.equal(first.length, 1)
  assert.equal(first[0]?.status, "done")
  assert.deepEqual(first[0]?.counts, { personKey: personKeyOf(FILTERS) })

  // roles do not weigh an evaluation: the same search, its filters updated
  const otherRoles: SearchFilters = { ...FILTERS, roles: ["Site Reliability Engineer"] }
  const second = await browseListing(user.id, otherRoles, "pl", { lab })
  assert.deepEqual(second.filters, otherRoles)
  const reused = await listingsOf(user.id)
  assert.equal(reused.length, 1)
  assert.equal(reused[0]?.id, first[0]?.id)
  assert.deepEqual(reused[0]?.filters, otherRoles)
  assert.ok(reused[0]!.finishedAt! >= first[0]!.finishedAt!)

  // the pay weighs it: a second listing search, now the current one
  const otherPay: SearchFilters = { ...otherRoles, minPay: { ...FILTERS.minPay, amount: 30000 } }
  await browseListing(user.id, otherPay, "pl", { lab })
  const both = await listingsOf(user.id)
  assert.equal(both.length, 2)
  const current = await currentListing(user.id)
  assert.equal(current?.id, both[1]?.id)
  assert.deepEqual(current?.filters, otherPay)
  const view = await getListingView(user.id, "pl", { lab })
  assert.deepEqual(view.filters, otherPay)
  assert.deepEqual(lab.calls.at(-1)?.filters, otherPay)

  // back to the first pay: the first search again, current once more
  await browseListing(user.id, otherRoles, "pl", { lab })
  assert.equal((await listingsOf(user.id)).length, 2)
  assert.equal((await currentListing(user.id))?.id, first[0]?.id)
})

test("freshness and excluded words weigh the listing search's key, excluded in any order", async () => {
  // the key holds what the screen reads besides the person: freshness and excluded words (folded)
  const excluded: SearchFilters = { ...FILTERS, excluded: ["Junior", "Łódź Intern"] }
  assert.equal(
    personKeyOf(excluded),
    personKeyOf({ ...FILTERS, excluded: [" lodz intern", "JUNIOR", "junior"] })
  )
  assert.notEqual(personKeyOf(excluded), personKeyOf(FILTERS))
  assert.notEqual(personKeyOf({ ...FILTERS, freshnessDays: 7 }), personKeyOf(FILTERS))
  const parsed = JSON.parse(personKeyOf(excluded)) as Record<string, unknown>
  assert.deepEqual(parsed.person, personFromFilters(excluded, null))

  // a row screened out as too old under 7 days stays hidden there, and is listed again at 30
  const user = await makeUser()
  const lab = labOf([match("old")])
  const week: SearchFilters = { ...FILTERS, freshnessDays: 7 }
  await browseListing(user.id, week, "pl", { lab })
  const weekSearch = await currentListing(user.id)
  assert.ok(weekSearch)
  await db.offerSearchResult.create({
    data: {
      searchId: weekSearch.id,
      userId: user.id,
      url: urlOf("old"),
      outcome: "screened-out",
      reason: "too-old",
    },
  })
  assert.deepEqual(listOf(await getListingView(user.id, "pl", { lab })).rows, [])
  await browseListing(user.id, FILTERS, "pl", { lab })
  const month = await currentListing(user.id)
  assert.notEqual(month?.id, weekSearch.id)
  assert.deepEqual(
    listOf(await getListingView(user.id, "pl", { lab })).rows.map((row) => row.id),
    ["lab-old"]
  )

  // the same with an excluded word dropped; the same words in another order are the same search
  await browseListing(user.id, excluded, "pl", { lab })
  const withWords = await currentListing(user.id)
  await browseListing(user.id, { ...excluded, excluded: ["łódź intern", "Junior"] }, "pl", { lab })
  assert.equal((await currentListing(user.id))?.id, withWords?.id)
  assert.notEqual(withWords?.id, month?.id)
})

test("old filters read country as null", async () => {
  const user = await makeUser()
  const profile = await db.candidateProfile.findUniqueOrThrow({ where: { userId: user.id } })
  const { country: _country, ...oldFilters } = FILTERS
  // a search of the run flow is not the listing: the page proposes the profile's filters
  await db.offerSearch.create({
    data: { userId: user.id, filters: oldFilters, source: "lab", status: "done" },
  })
  const lab = labOf([match("a")])
  assert.equal(await currentListing(user.id), null)
  const proposed = await getListingView(user.id, "en", { lab })
  assert.deepEqual(proposed.filters, filtersFromProfile(profile))
  assert.equal(proposed.filters.country, "PL")
  assert.equal(proposed.differsFromProfile, false)
  assert.equal((lab.calls[0]?.filters as SearchFilters).country, "PL")
  assert.equal(lab.calls[0]?.locale, "en")

  // a listing search stored without a country reads it as null (anywhere)
  await db.offerSearch.create({
    data: {
      userId: user.id,
      filters: oldFilters,
      source: "listing",
      status: "done",
      counts: { personKey: JSON.stringify(personFromFilters(FILTERS, null)) },
      finishedAt: new Date(),
    },
  })
  const view = await getListingView(user.id, "en", { lab })
  assert.equal(view.filters.country, null)
  assert.equal((lab.calls[1]?.filters as SearchFilters).country, null)
  assert.equal(listOf(view).rows.length, 1)
})

test("needs-role without roles or skills", async () => {
  const lab = labOf([match("a")])
  const blank = await makeUser(false)
  const proposed = await getListingView(blank.id, "pl", { lab })
  assert.deepEqual(proposed.result, { kind: "needs-role" })
  assert.deepEqual(proposed.filters, filtersFromProfile(null))

  const user = await makeUser()
  const empty: SearchFilters = { ...FILTERS, roles: [], skills: [] }
  const view = await browseListing(user.id, empty, "pl", { lab })
  assert.deepEqual(view.result, { kind: "needs-role" })
  // the form's state is kept all the same
  assert.deepEqual((await currentListing(user.id))?.filters, empty)
  assert.equal(lab.calls.length, 0)
})

test("lab down gives a code, not a throw", async () => {
  const user = await makeUser()
  const down = labOf([], "lab-unreachable")
  const view = await browseListing(user.id, FILTERS, "pl", { lab: down })
  assert.deepEqual(view.result, { kind: "error", code: "lab-unreachable" })
  assert.deepEqual(view.filters, FILTERS)
  assert.deepEqual((await currentListing(user.id))?.filters, FILTERS)

  const refused = await getListingView(user.id, "pl", { lab: labOf([], "lab-auth") })
  assert.deepEqual(refused.result, { kind: "error", code: "lab-auth" })
  assert.deepEqual(refused.filters, FILTERS)
})

test("weaker holds band 40–59 and skip decisions", async () => {
  const user = await makeUser()
  const lab = labOf([
    match("strong", { score: 88, band: "strong" }),
    match("good", { score: 70, band: "good" }),
    match("skipped", { score: 66, band: "good" }),
    match("weak", { score: 50, band: "weak" }),
    match("poor", { score: 30, band: "poor" }),
  ])
  await browseListing(user.id, FILTERS, "pl", { lab })
  const current = await currentListing(user.id)
  assert.ok(current)
  await db.offerSearchResult.create({
    data: {
      searchId: current.id,
      userId: user.id,
      url: urlOf("skipped"),
      outcome: "weaker",
      decision: "skip",
      score: 30,
    },
  })
  const list = listOf(await getListingView(user.id, "pl", { lab }))
  assert.deepEqual(
    list.rows.map((row) => row.id),
    ["lab-strong", "lab-good"]
  )
  assert.deepEqual(
    list.weaker.map((row) => row.id),
    ["lab-skipped", "lab-weak"]
  )
  assert.equal(list.weaker[0]?.evaluation?.decision, "skip")
})

test("another person's evaluations are not joined", async () => {
  const user = await makeUser()
  const other = await makeUser()
  const lab = labOf([match("shared"), match("hidden-by-other")])
  await browseListing(user.id, FILTERS, "pl", { lab })
  await browseListing(other.id, FILTERS, "pl", { lab })
  const theirs = await currentListing(other.id)
  assert.ok(theirs)
  await db.offerSearchResult.create({
    data: {
      searchId: theirs.id,
      userId: other.id,
      url: urlOf("shared"),
      outcome: "ok",
      decision: "apply",
      score: 90,
    },
  })
  await db.offerSearchResult.create({
    data: {
      searchId: theirs.id,
      userId: other.id,
      url: urlOf("hidden-by-other"),
      outcome: "not-evaluated",
      dismissedAt: new Date(),
    },
  })
  const mine = listOf(await getListingView(user.id, "pl", { lab }))
  assert.deepEqual(
    mine.rows.map((row) => [row.id, row.evaluation]),
    [
      ["lab-shared", null],
      ["lab-hidden-by-other", null],
    ]
  )
  const theirView = listOf(await getListingView(other.id, "pl", { lab }))
  assert.deepEqual(
    theirView.rows.map((row) => [row.id, row.evaluation?.decision ?? null]),
    [["lab-shared", "apply"]]
  )
})

test("a posting found closed under any of the person's searches stays off the list", async () => {
  const user = await makeUser()
  const other = await makeUser()
  // found closed by a live read in a search of the run flow, under a "www." variant of the link
  const old = await db.offerSearch.create({
    data: { userId: user.id, filters: FILTERS, source: "lab", status: "done" },
  })
  await db.offerSearchResult.create({
    data: {
      searchId: old.id,
      userId: user.id,
      url: urlOf("closed-earlier").replace("https://", "https://www."),
      outcome: "closed",
    },
  })
  const lab = labOf([match("closed-earlier"), match("open")])
  const mine = listOf(await browseListing(user.id, FILTERS, "pl", { lab }))
  assert.deepEqual(
    mine.rows.map((row) => row.id),
    ["lab-open"]
  )
  // after a filter change (another listing search) too
  const otherPay: SearchFilters = { ...FILTERS, minPay: { ...FILTERS.minPay, amount: 30000 } }
  const changed = listOf(await browseListing(user.id, otherPay, "pl", { lab }))
  assert.deepEqual(
    changed.rows.map((row) => row.id),
    ["lab-open"]
  )
  // another person's closed row is theirs
  const theirs = listOf(await browseListing(other.id, FILTERS, "pl", { lab }))
  assert.equal(theirs.rows.length, 2)
})

test("with the switch off nothing is asked or kept", async () => {
  const user = await makeUser()
  const view = await getListingView(user.id, "pl")
  assert.equal(view.enabled, false)
  assert.equal(view.index, null)
  await assert.rejects(
    browseListing(user.id, FILTERS, "pl"),
    (error) => error instanceof OfferSearchError && error.code === "off"
  )
  assert.equal((await listingsOf(user.id)).length, 0)
})

test("the same postings spelled another way stay off the list", async () => {
  const user = await makeUser()
  const kept = await makeJob(urlOf("kept-spelled"))
  await keepOffer(user.id, kept.id)
  const old = await db.offerSearch.create({
    data: { userId: user.id, filters: FILTERS, source: "lab", status: "done" },
  })
  await db.offerSearchResult.create({
    data: {
      searchId: old.id,
      userId: user.id,
      url: urlOf("dismissed-spelled"),
      outcome: "unreadable",
      dismissedAt: new Date(),
    },
  })
  // www., a tracking parameter, a trailing slash
  const lab = labOf([
    match("kept-spelled", {
      url: urlOf("kept-spelled").replace("https://", "https://www.") + "?utm_source=x",
    }),
    match("dismissed-spelled", { url: `${urlOf("dismissed-spelled")}/` }),
    match("fresh-spelled"),
  ])
  const list = listOf(await browseListing(user.id, FILTERS, "pl", { lab }))
  assert.deepEqual(
    list.rows.map((row) => row.id),
    ["lab-fresh-spelled"]
  )
})

test("the view's index status comes from the lab with the switch on, else it is null", async () => {
  const user = await makeUser()
  const status: LabStatus = {
    activeOffers: 1234,
    possiblyClosed: 12,
    companies: 87,
    boardsIndexed: 80,
    boardsInCatalog: 120,
    lastCrawlAt: "2026-11-27T06:00:00.000Z",
  }
  let asks = 0
  const index = async () => {
    asks += 1
    return status
  }
  const off = await getListingView(user.id, "pl", { index })
  assert.deepEqual([off.enabled, off.index, asks], [false, null, 0])

  const lab = labOf([match("a")])
  const on = await getListingView(user.id, "pl", { lab, index })
  assert.deepEqual([on.enabled, on.index, asks], [true, status, 1])
  // asked once a minute per process: the page asks for the view again and again
  const cached = await getListingView(user.id, "pl", { lab, index })
  assert.deepEqual([cached.index, asks], [status, 1])
  const stale = await indexStatus(index, Date.now() + INDEX_TTL_MS + 1)
  assert.deepEqual([stale, asks], [status, 2])

  for (const failure of [new LabError("lab-unreachable"), new Error("boom")]) {
    const down = await getListingView(user.id, "pl", {
      lab,
      index: async () => {
        throw failure
      },
    })
    assert.deepEqual([down.enabled, down.index], [true, null], failure.name)
  }
})

test("a lab that does not answer its index status holds the view up for INDEX_BUDGET_MS at most, once a minute", async () => {
  const user = await makeUser()
  let asks = 0
  const index = () => {
    asks += 1
    return new Promise<LabStatus>(() => {})
  }
  const lab = labOf([match("a")])
  const started = Date.now()
  const first = await getListingView(user.id, "pl", { lab, index })
  const took = Date.now() - started
  assert.equal(first.index, null)
  assert.equal(INDEX_BUDGET_MS, 2_000)
  assert.ok(took >= INDEX_BUDGET_MS - 50 && took < INDEX_BUDGET_MS + 3_000, `took ${took} ms`)
  const again = Date.now()
  const second = await getListingView(user.id, "pl", { lab, index })
  assert.equal(second.index, null)
  assert.ok(Date.now() - again < INDEX_BUDGET_MS, "the missing answer is reused too")
  assert.equal(asks, 1)
})
