import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import type { OfferReading } from "../src/server/applications/read-offer"
import { createCv } from "../src/server/cv/service"
import { filtersFromProfile } from "../src/server/offer-search/filters"
import { browseListing, currentListing, getListingView } from "../src/server/offer-search/listing"
import {
  addListingOffer,
  dismissListingOffer,
  evaluateListingUrl,
  listingEvaluations,
  startListingEvaluation,
  type ListingEvalDeps,
} from "../src/server/offer-search/listing-evaluate"
import { OfferSearchError } from "../src/server/offer-search/errors"
import type { BrowseMatch, BrowseReply } from "../src/server/job-search/client"
import type { HttpClient, HttpResponse } from "../src/server/security/safe-fetch"
import type { SearchFilters } from "../src/shared/offer-search"
import { syntheticCv } from "@newrole/cv-core/fixtures"
import type { LlmClient } from "@newrole/llm/common"

/**
 * "Find work" as a listing, its evaluation (src/server/offer-search/listing-evaluate.ts): listed
 * offers read live, screened and evaluated against the listing's filters, in the background for
 * the top of the list and on demand; Add and Dismiss by url. Nothing here starts the claude binary,
 * a model or the network: lab, read, llm and http are fakes.
 */

const db = new PrismaClient({ adapter: pgAdapter() })
const stamp = `offer-listing-eval-${Date.now()}`

after(async () => {
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.job.deleteMany({ where: { originalUrl: { contains: stamp } } })
  await db.company.deleteMany({
    where: { OR: [{ name: { contains: stamp } }, { normalizedName: { contains: stamp } }] },
  })
  await db.$disconnect()
})

let counter = 0

async function makeUser() {
  counter += 1
  const user = await db.user.create({
    data: { email: `u${counter}-${stamp}@example.com`, name: "Test Listing Eval", role: "USER" },
  })
  await db.candidateProfile.create({
    data: {
      userId: user.id,
      seniority: "senior",
      salaryFloor: 20000,
      salaryTarget: 25000,
      salaryCurrency: "PLN",
      salaryPeriod: "month",
      salaryContract: "b2b",
      remotePreference: "remote",
      homeCity: "Łódź",
    },
  })
  await createCv({ userId: user.id, from: "content", content: syntheticCv(2), title: "Główne" })
  return user
}

async function makeJob(data: Record<string, unknown> = {}) {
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
      descriptionText: "Wymagamy Kubernetes i PostgreSQL.",
      locationText: "Polska",
      workplaceType: "REMOTE",
      salaryMin: 22000,
      salaryMax: 27000,
      salaryCurrency: "PLN/month",
      publishedAt: new Date(),
      originalUrl: `https://example.com/jobs/${key}`,
      canonicalUrl: `https://example.com/jobs/${key}`,
      contentHash: `hash-${key}`,
      identityKey: `job-${key}`,
      fingerprint: `fp-${key}`,
      ...data,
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

const analysisReply = {
  role: "Buduje platformę.",
  seniority: "Senior",
  requirements: [
    { text: "Kubernetes w produkcji", importance: "required", kind: "tool", keyword: "Kubernetes" },
    { text: "PostgreSQL", importance: "required", kind: "tool", keyword: "PostgreSQL" },
  ],
  keywords: [{ term: "Kubernetes", type: "hard", importance: "required" }],
  responsibilities: [],
  redFlags: [],
  signals: [],
}

const matchReply = {
  requirements: [
    { id: "r1", status: "met", evidence: "Node.js, PostgreSQL, Kubernetes, API" },
    { id: "r2", status: "met", evidence: "Node.js, PostgreSQL, Kubernetes, API" },
  ],
  strengths: [
    {
      title: "Kubernetes w produkcji",
      why: "Prowadzi klastry od lat.",
      evidence: "Node.js, PostgreSQL, Kubernetes, API",
    },
  ],
  emphasize: [],
  talkingPoints: [],
}

/** A required item the person lacks at the critical level: the evaluation's decision is "skip". */
const skipMatchReply = {
  ...matchReply,
  requirements: [
    { id: "r1", status: "missing", gap: "critical" },
    { id: "r2", status: "met", evidence: "Node.js, PostgreSQL, Kubernetes, API" },
  ],
}
const SKIP_MARKER = "Wymagamy licencji pilota"

/** A model that answers the evaluation's two steps; an offer whose text holds SKIP_MARKER is a skip. */
function fakeLlm(): LlmClient & { purposes: string[] } {
  let skipNext = false
  const llm = {
    model: "fake",
    purposes: [] as string[],
    async completeJson(args: Parameters<LlmClient["completeJson"]>[0]) {
      llm.purposes.push(args.purpose)
      let reply: unknown = null
      if (args.purpose === "offer-analysis") {
        skipNext = args.user.includes(SKIP_MARKER)
        reply = analysisReply
      } else if (args.purpose === "cv-match") {
        reply = skipNext ? skipMatchReply : matchReply
      }
      if (reply == null) return null
      return { data: args.schema.parse(reply), tokenInput: 0, tokenOutput: 0, cached: false }
    },
    async completeText() {
      return null
    },
  }
  return llm as LlmClient & { purposes: string[] }
}

/** Every request gets a 404, so the evaluation's live read falls back to the index. */
const notFound = async (url: string): Promise<HttpResponse> => ({
  url,
  status: 404,
  body: "",
  contentType: "text/html",
})
const http404: HttpClient = { get: notFound, post: notFound }

/** One match as the lab's POST /api/browse gives it (client.ts BrowseMatch). */
function match(url: string, extra: Partial<BrowseMatch> = {}): BrowseMatch {
  return {
    id: `lab-${url}`,
    url,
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

type FakeLab = NonNullable<ListingEvalDeps["lab"]> & { calls: number }

function labOf(urls: string[]): FakeLab {
  const lab: FakeLab = {
    calls: 0,
    async browse(_locale, filters) {
      lab.calls += 1
      const reply: BrowseReply = {
        country: filters.country,
        expansion: "example",
        total: urls.length,
        matches: urls.map((url, index) => match(url, { score: 90 - index / 10 })),
      }
      return reply
    },
  }
  return lab
}

type Job = Awaited<ReturnType<typeof makeJob>>

/** Reads each job's link as the job itself (readOffer finds it in the index); records each read. */
function readerOf(jobs: Job[]) {
  const byUrl = new Map(jobs.map((job) => [job.originalUrl, job]))
  const reads: string[] = []
  const read = async (url: string): Promise<OfferReading> => {
    reads.push(url)
    const job = byUrl.get(url)
    if (!job) return { url, outcome: "unreadable", facts: null, note: "fetch failed" }
    return {
      url,
      outcome: "read",
      facts: { jobId: job.id, company: "Acme", title: job.title, location: null, salaryText: null },
    }
  }
  return { read, reads }
}

function depsOf(lab: FakeLab, read: ListingEvalDeps["read"], llm = fakeLlm()) {
  return { lab, read, llm, http: http404, now: () => new Date() }
}

/** The person's listing search, made current with FILTERS (as a filter change does). */
async function listed(userId: number, lab: FakeLab, filters: SearchFilters = FILTERS) {
  await browseListing(userId, filters, "pl", { lab })
  const current = await currentListing(userId)
  assert.ok(current)
  return current
}

async function settled(userId: number, lab: FakeLab) {
  for (let i = 0; i < 2000; i++) {
    if (!(await listingEvaluations(userId, { lab })).running) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error("the background evaluation did not finish")
}

const rowsOf = (searchId: string) =>
  db.offerSearchResult.findMany({ where: { searchId }, orderBy: { createdAt: "asc" } })

const listOf = async (userId: number, lab: FakeLab) => {
  const view = await getListingView(userId, "pl", { lab })
  assert.equal(view.result.kind, "list")
  if (view.result.kind !== "list") throw new Error("not a list")
  return view.result
}

test("evaluates the top until 10 good or 20 tried", async () => {
  const user = await makeUser()
  // 25 rows: the first 15 evaluate as "skip", the rest fit
  const jobs: Job[] = []
  for (let i = 0; i < 25; i++) {
    jobs.push(
      await makeJob(i < 15 ? { descriptionText: `${SKIP_MARKER}. Wymagamy Kubernetes.` } : {})
    )
  }
  const lab = labOf(jobs.map((job) => job.originalUrl))
  const { read, reads } = readerOf(jobs)
  const search = await listed(user.id, lab)
  const llm = fakeLlm()

  assert.deepEqual(startListingEvaluation(user.id, "pl", depsOf(lab, read, llm)), {
    started: true,
  })
  await settled(user.id, lab)

  // 15 skips and 5 that fit: 20 tried, fewer than 10 good, so it stops there
  assert.deepEqual(
    reads,
    jobs.slice(0, 20).map((job) => job.originalUrl),
    "read in list order, the last 5 not at all"
  )
  const rows = await rowsOf(search.id)
  assert.equal(rows.length, 20)
  const of = (job: Job) => rows.find((row) => row.url === job.originalUrl)
  assert.ok(jobs.slice(0, 15).every((job) => of(job)?.outcome === "weaker"))
  assert.ok(jobs.slice(0, 15).every((job) => of(job)?.decision === "skip"))
  assert.ok(jobs.slice(15, 20).every((job) => of(job)?.outcome === "ok"))
  assert.ok(jobs.slice(15, 20).every((job) => of(job)?.decision !== "skip"))
  // the lab's fields, as the run writes them
  assert.deepEqual([of(jobs[0]!)?.labBand, of(jobs[0]!)?.labScore], ["strong", 90])
  assert.equal(of(jobs[0]!)?.jobId, jobs[0]!.id)
  // the listing search's counts stay its person key
  const after = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual(Object.keys(after.counts as object), ["personKey"])

  const { byUrl, running } = await listingEvaluations(user.id, { lab })
  assert.equal(running, false)
  assert.equal(Object.keys(byUrl).length, 20)
  assert.equal(byUrl[jobs[15]!.originalUrl]?.decision, "apply")
  const list = await listOf(user.id, lab)
  assert.equal(list.rows.length, 10, "5 evaluated that fit, 5 not evaluated")
  assert.equal(list.weaker.length, 15)

  // run again: 20 already tried for these filters, nothing more is read
  assert.deepEqual(startListingEvaluation(user.id, "pl", depsOf(lab, read, llm)), {
    started: true,
  })
  await settled(user.id, lab)
  assert.equal(reads.length, 20)

  // already evaluated: its outcome comes back without a read or a model run
  const purposes = llm.purposes.length
  assert.equal(
    await evaluateListingUrl(user.id, jobs[15]!.originalUrl, "pl", depsOf(lab, read, llm)),
    "ok"
  )
  assert.equal(reads.length, 20)
  assert.equal(llm.purposes.length, purposes)
  // one not evaluated yet, on demand
  assert.equal(
    await evaluateListingUrl(user.id, jobs[22]!.originalUrl, "pl", depsOf(lab, read, llm)),
    "ok"
  )
  assert.deepEqual(reads.at(-1), jobs[22]!.originalUrl)

  // all fit: it stops at 10 good
  const other = await makeUser()
  const fits: Job[] = []
  for (let i = 0; i < 12; i++) fits.push(await makeJob())
  const fitLab = labOf(fits.map((job) => job.originalUrl))
  const fitReader = readerOf(fits)
  const fitSearch = await listed(other.id, fitLab)
  startListingEvaluation(other.id, "pl", depsOf(fitLab, fitReader.read))
  await settled(other.id, fitLab)
  assert.equal(fitReader.reads.length, 10)
  assert.equal((await rowsOf(fitSearch.id)).filter((row) => row.outcome === "ok").length, 10)
})

test("a closed offer becomes closed and leaves the list", async () => {
  const user = await makeUser()
  const closed = await makeJob({ status: "CLOSED" })
  const open = await makeJob()
  const lab = labOf([closed.originalUrl, open.originalUrl])
  const { read } = readerOf([closed, open])
  const llm = fakeLlm()
  const search = await listed(user.id, lab)

  assert.equal(
    await evaluateListingUrl(user.id, closed.originalUrl, "pl", depsOf(lab, read, llm)),
    "closed"
  )
  assert.deepEqual(llm.purposes, [], "no model run for a closed offer")
  const [row] = await rowsOf(search.id)
  assert.deepEqual([row?.outcome, row?.jobId, row?.labStatus], ["closed", closed.id, "ACTIVE"])
  assert.deepEqual(
    (await listOf(user.id, lab)).rows.map((entry) => entry.url),
    [open.originalUrl]
  )

  // another listing search (a pay that weighs evaluations differently): still off the list
  await listed(user.id, lab, { ...FILTERS, minPay: { ...FILTERS.minPay, amount: 21000 } })
  const current = await currentListing(user.id)
  assert.notEqual(current?.id, search.id)
  assert.deepEqual(
    (await listOf(user.id, lab)).rows.map((entry) => entry.url),
    [open.originalUrl]
  )
})

test("screened-out leaves the list", async () => {
  const user = await makeUser()
  const lowPay = await makeJob({ salaryMin: 8000, salaryMax: 9000 })
  const lab = labOf([lowPay.originalUrl])
  const { read } = readerOf([lowPay])
  const llm = fakeLlm()
  const search = await listed(user.id, lab)
  assert.equal(
    await evaluateListingUrl(user.id, lowPay.originalUrl, "pl", depsOf(lab, read, llm)),
    "screened-out"
  )
  assert.deepEqual(llm.purposes, [])
  const [row] = await rowsOf(search.id)
  assert.deepEqual([row?.outcome, row?.reason], ["screened-out", "pay-below"])
  const list = await listOf(user.id, lab)
  assert.deepEqual([list.rows, list.weaker], [[], []])
})

test("unreadable stays and can be evaluated again", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const lab = labOf([job.originalUrl])
  const search = await listed(user.id, lab)
  const llm = fakeLlm()
  const down = readerOf([])
  assert.equal(
    await evaluateListingUrl(user.id, job.originalUrl, "pl", depsOf(lab, down.read, llm)),
    "unreadable"
  )
  const [row] = await rowsOf(search.id)
  assert.deepEqual([row?.outcome, row?.reason, row?.jobId], ["unreadable", "unreadable", null])
  const list = await listOf(user.id, lab)
  assert.deepEqual(
    list.rows.map((entry) => [entry.url, entry.evaluation?.outcome]),
    [[job.originalUrl, "unreadable"]]
  )
  // a read that throws is unreadable too, not a failure of the call
  const throwing = async (): Promise<OfferReading> => {
    throw new Error("socket hang up")
  }
  assert.equal(
    await evaluateListingUrl(user.id, job.originalUrl, "pl", depsOf(lab, throwing, llm)),
    "unreadable"
  )

  const up = readerOf([job])
  assert.equal(
    await evaluateListingUrl(user.id, job.originalUrl, "pl", depsOf(lab, up.read, llm)),
    "ok"
  )
  const [again] = await rowsOf(search.id)
  assert.deepEqual([again?.outcome, again?.reason, again?.jobId], ["ok", null, job.id])
  assert.equal((await rowsOf(search.id)).length, 1)

  // a link not on the listing is not read: not-listed, which the page answers by dropping the row
  await assert.rejects(
    evaluateListingUrl(user.id, `${job.originalUrl}-elsewhere`, "pl", depsOf(lab, up.read, llm)),
    (error) => error instanceof OfferSearchError && error.code === "not-listed"
  )
  assert.equal(up.reads.length, 1)
})

test("one background run per person", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const lab = labOf([job.originalUrl])
  await listed(user.id, lab)
  const { read: readJob } = readerOf([job])
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let reads = 0
  const read = async (url: string) => {
    reads += 1
    await gate
    return readJob(url)
  }
  assert.deepEqual(startListingEvaluation(user.id, "pl", depsOf(lab, read)), { started: true })
  assert.deepEqual(startListingEvaluation(user.id, "pl", depsOf(lab, read)), { started: false })
  assert.equal((await listingEvaluations(user.id, { lab })).running, true)
  // another person's run is their own
  const other = await makeUser()
  await listed(other.id, lab)
  assert.deepEqual(startListingEvaluation(other.id, "pl", depsOf(lab, readJob)), {
    started: true,
  })
  release()
  await settled(user.id, lab)
  await settled(other.id, lab)
  assert.equal(reads, 1)
  assert.equal((await listingEvaluations(user.id, { lab })).byUrl[job.originalUrl]?.outcome, "ok")

  // a run whose listing changes stops before the next row
  const jobs = [await makeJob(), await makeJob()]
  const twoLab = labOf(jobs.map((entry) => entry.originalUrl))
  const third = await makeUser()
  await listed(third.id, twoLab)
  const { read: readTwo } = readerOf(jobs)
  const tried: string[] = []
  const changing = async (url: string) => {
    tried.push(url)
    await browseListing(third.id, { ...FILTERS, roles: ["SRE"] }, "pl", { lab: twoLab })
    return readTwo(url)
  }
  startListingEvaluation(third.id, "pl", depsOf(twoLab, changing))
  await settled(third.id, twoLab)
  assert.deepEqual(tried, [jobs[0]!.originalUrl])
})

test("dismissed during evaluation stays dismissed", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const lab = labOf([job.originalUrl])
  const search = await listed(user.id, lab)
  const { read: readJob } = readerOf([job])
  // the person dismisses it between the live read and the write
  const read = async (url: string) => {
    const reading = await readJob(url)
    await dismissListingOffer(user.id, url, { lab })
    return reading
  }
  await evaluateListingUrl(user.id, job.originalUrl, "pl", depsOf(lab, read))
  const [row] = await rowsOf(search.id)
  assert.ok(row?.dismissedAt, "the dismissal stands")
  assert.equal(row?.url, job.originalUrl)
  const { byUrl } = await listingEvaluations(user.id, { lab })
  assert.equal(byUrl[job.originalUrl], undefined)
  const list = await listOf(user.id, lab)
  assert.deepEqual([list.rows, list.weaker], [[], []])
  await assert.rejects(
    evaluateListingUrl(user.id, job.originalUrl, "pl", depsOf(lab, readJob)),
    (error) => error instanceof OfferSearchError && error.code === "not-found"
  )

  // a dismissal with no evaluation yet writes a row that only says so
  const other = await makeJob()
  const otherLab = labOf([other.originalUrl])
  const second = await listed(user.id, otherLab, {
    ...FILTERS,
    minPay: { ...FILTERS.minPay, amount: 21000 },
  })
  assert.notEqual(second.id, search.id)
  await dismissListingOffer(user.id, other.originalUrl, { lab: otherLab })
  await dismissListingOffer(user.id, other.originalUrl, { lab: otherLab })
  const [dismissed] = await rowsOf(second.id)
  assert.deepEqual([dismissed?.outcome, dismissed?.jobId], ["not-evaluated", null])
  assert.ok(dismissed?.dismissedAt)
  assert.equal((await listOf(user.id, otherLab)).rows.length, 0)
})

test("add without an evaluation reads, keeps and marks added", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const lab = labOf([job.originalUrl])
  const search = await listed(user.id, lab)
  const { read, reads } = readerOf([job])
  const deps = depsOf(lab, read)

  assert.deepEqual(await addListingOffer(user.id, job.originalUrl, "pl", deps), { jobId: job.id })
  assert.deepEqual(reads, [job.originalUrl])
  const [row] = await rowsOf(search.id)
  // read live and kept, not evaluated against the listing's filters: one evaluation, the profile's
  assert.deepEqual(
    [row?.outcome, row?.jobId, row?.decision, row?.evaluation, row?.labBand],
    ["not-evaluated", job.id, null, null, "strong"]
  )
  assert.ok(row?.addedAt)
  assert.equal(await db.userOffer.count({ where: { userId: user.id, jobId: job.id } }), 1)
  assert.equal(await db.offerEvaluation.count({ where: { userId: user.id, jobId: job.id } }), 1)

  // again: no second read, the same row
  const addedAt = row.addedAt
  assert.deepEqual(await addListingOffer(user.id, job.originalUrl, "pl", deps), { jobId: job.id })
  assert.equal(reads.length, 1)
  const [same] = await rowsOf(search.id)
  assert.deepEqual(same?.addedAt, addedAt)
  // kept: it leaves the list
  assert.deepEqual((await listOf(user.id, lab)).rows, [])

  // a closed one is not added
  const closed = await makeJob({ status: "CLOSED" })
  const closedLab = labOf([closed.originalUrl])
  await listed(user.id, closedLab)
  await assert.rejects(
    addListingOffer(user.id, closed.originalUrl, "pl", depsOf(closedLab, readerOf([closed]).read)),
    (error) => error instanceof OfferSearchError && error.code === "not-found"
  )
  assert.equal(await db.userOffer.count({ where: { userId: user.id, jobId: closed.id } }), 0)

  // a link the lab no longer lists for the filters: not-listed, nothing read or written
  const gone = await makeJob()
  const goneReader = readerOf([gone])
  const before = (await rowsOf(search.id)).length
  await assert.rejects(
    addListingOffer(user.id, gone.originalUrl, "pl", depsOf(closedLab, goneReader.read)),
    (error) => error instanceof OfferSearchError && error.code === "not-listed"
  )
  assert.deepEqual(goneReader.reads, [])
  assert.equal((await rowsOf(search.id)).length, before)
  assert.equal(await db.userOffer.count({ where: { userId: user.id, jobId: gone.id } }), 0)
})

test("with no listing search yet, Dismiss, Add and Oceń keep the profile's filters as one first", async () => {
  const jobs = [await makeJob(), await makeJob(), await makeJob()]
  const lab = labOf(jobs.map((job) => job.originalUrl))
  const { read } = readerOf(jobs)
  /** A person whose profile proposes a role and a skill, who has opened the page only. */
  const opened = async () => {
    const user = await makeUser()
    const profile = await db.candidateProfile.update({
      where: { userId: user.id },
      data: { currentTitle: "Senior Platform Engineer", skills: ["Kubernetes"] },
    })
    // getListingView writes nothing: the page shows the profile's filters, with no listing search
    const view = await getListingView(user.id, "pl", { lab })
    assert.equal(view.result.kind, "list")
    assert.equal(await currentListing(user.id), null)
    return { user, proposed: filtersFromProfile(profile) }
  }
  const keptAs = async (userId: number, proposed: SearchFilters) => {
    const current = await currentListing(userId)
    assert.ok(current, "a listing search now exists")
    assert.deepEqual(current.filters, proposed, "with the filters the page showed")
    assert.equal(await db.offerSearch.count({ where: { userId, source: "listing" } }), 1)
    return current
  }

  const first = await opened()
  await dismissListingOffer(first.user.id, jobs[0]!.originalUrl, { lab })
  const dismissedOn = await keptAs(first.user.id, first.proposed)
  const [dismissed] = await rowsOf(dismissedOn.id)
  assert.ok(dismissed?.dismissedAt)
  assert.ok(
    !(await listOf(first.user.id, lab)).rows.some((row) => row.url === jobs[0]!.originalUrl)
  )

  const second = await opened()
  assert.deepEqual(
    await addListingOffer(second.user.id, jobs[1]!.originalUrl, "pl", depsOf(lab, read)),
    { jobId: jobs[1]!.id }
  )
  const addedOn = await keptAs(second.user.id, second.proposed)
  assert.ok((await rowsOf(addedOn.id))[0]?.addedAt)

  const third = await opened()
  assert.equal(
    await evaluateListingUrl(third.user.id, jobs[2]!.originalUrl, "pl", depsOf(lab, read)),
    "ok"
  )
  const evaluatedOn = await keptAs(third.user.id, third.proposed)
  assert.equal((await rowsOf(evaluatedOn.id))[0]?.outcome, "ok")
})

test("off when the switch is off", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const lab = labOf([job.originalUrl])
  await listed(user.id, lab)
  const { read, reads } = readerOf([job])
  const off = { read, llm: fakeLlm(), http: http404, now: () => new Date() }
  const isOff = (error: unknown) => error instanceof OfferSearchError && error.code === "off"
  await assert.rejects(evaluateListingUrl(user.id, job.originalUrl, "pl", off), isOff)
  await assert.rejects(addListingOffer(user.id, job.originalUrl, "pl", off), isOff)
  await assert.rejects(dismissListingOffer(user.id, job.originalUrl), isOff)
  await assert.rejects(listingEvaluations(user.id), isOff)
  assert.throws(() => startListingEvaluation(user.id, "pl", off), isOff)
  assert.deepEqual(reads, [])
  const current = await currentListing(user.id)
  assert.equal(await db.offerSearchResult.count({ where: { searchId: current!.id } }), 0)
})

test("a listed row carries the lab's fields and the evaluation's details for the expanded row", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const lines = [
    { kind: "ok", text: "Kubernetes, PostgreSQL" },
    { kind: "pay", text: "22–27k PLN" },
  ]
  const found = match(job.originalUrl, {
    score: 77.4,
    band: "good",
    reason: "Platform role, remote",
    lines,
    payListed: false,
    jobStatus: "POSSIBLY_CLOSED",
    firstSeenAt: "2026-11-21T08:30:00.000Z",
    viaIntermediary: true,
  })
  const lab: FakeLab = {
    calls: 0,
    async browse(_locale, filters) {
      lab.calls += 1
      return { country: filters.country, expansion: "example", total: 1, matches: [found] }
    },
  }
  const { read } = readerOf([job])
  const search = await listed(user.id, lab)
  assert.equal(await evaluateListingUrl(user.id, job.originalUrl, "pl", depsOf(lab, read)), "ok")

  const [row] = (await listOf(user.id, lab)).rows
  const shown = row?.evaluation
  assert.ok(shown)
  assert.deepEqual(
    [shown.labScore, shown.labBand, shown.labReason, shown.payListed, shown.labStatus],
    [77, "good", "Platform role, remote", false, "POSSIBLY_CLOSED"]
  )
  assert.deepEqual(shown.labLines, lines)
  const stored = await db.offerSearchResult.findFirstOrThrow({ where: { searchId: search.id } })
  assert.deepEqual(
    [stored.labFirstSeenAt?.toISOString(), stored.viaIntermediary],
    ["2026-11-21T08:30:00.000Z", true]
  )
  assert.deepEqual(
    [shown.firstSeenAt?.toISOString(), shown.viaIntermediary],
    ["2026-11-21T08:30:00.000Z", true]
  )
  assert.equal(shown.workplace, "REMOTE")
  assert.equal(shown.role, "Buduje platformę.")
  assert.deepEqual(shown.strengths, [
    {
      title: "Kubernetes w produkcji",
      why: "Prowadzi klastry od lat.",
      evidence: "Node.js, PostgreSQL, Kubernetes, API",
    },
  ])
  assert.deepEqual(shown.gaps, [])
  assert.deepEqual(shown.requirements, [
    { text: "Kubernetes w produkcji", importance: "required", status: "met" },
    { text: "PostgreSQL", importance: "required", status: "met" },
  ])
})

test("a page is stored under the posting's own link, a job board's without its text", async () => {
  const user = await makeUser()
  const posting = `https://example.com/careers/${stamp}-posting`
  const applyPage = `${posting}/apply`
  const board = `https://justjoin.it/job-offer/${stamp}-acme-senior-platform-engineer`
  const boardText = "Tekst ogłoszenia z tablicy, którego nie przechowujemy"
  const pageText = "Tekst ze strony pracodawcy: Kubernetes i PostgreSQL"
  const readings: Record<string, OfferReading> = {
    // readOffer gives back the posting itself for an /apply link (normalizePostingUrl)
    [applyPage]: {
      url: posting,
      outcome: "read",
      facts: {
        jobId: null,
        company: `Gamma ${stamp}`,
        title: "Senior Platform Engineer",
        location: null,
        salaryText: null,
      },
      text: pageText,
      byModel: true,
    },
    [board]: {
      url: board,
      outcome: "read",
      facts: {
        jobId: null,
        company: `Delta ${stamp}`,
        title: "Senior Platform Engineer",
        location: null,
        salaryText: null,
      },
      text: boardText,
    },
  }
  const lab = labOf([applyPage, board])
  const search = await listed(user.id, lab)
  const deps = depsOf(lab, async (url) => readings[url]!)
  await evaluateListingUrl(user.id, applyPage, "pl", deps)
  await evaluateListingUrl(user.id, board, "pl", deps)

  const results = await rowsOf(search.id)
  const page = results.find((result) => result.url === applyPage)
  const fromBoard = results.find((result) => result.url === board)
  assert.ok(page?.jobId && fromBoard?.jobId, "both are stored as offers, under the found links")
  assert.equal(page.factsByModel, true)
  const pageJob = await db.job.findUniqueOrThrow({ where: { id: page.jobId } })
  assert.equal(pageJob.originalUrl, posting)
  assert.ok(pageJob.descriptionText.includes("Kubernetes i PostgreSQL"))
  // the end-to-end guarantee: payloadToJob also leaves an aggregator's text out (the same hosts as
  // readOnlyWhenTailoring), so this holds even if ingested's own check went missing
  const boardJob = await db.job.findUniqueOrThrow({ where: { id: fromBoard.jobId } })
  assert.ok(!boardJob.descriptionText.includes(boardText), "a job board's text is not stored")
  assert.ok(!boardJob.summary.includes(boardText))
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 0)
})
