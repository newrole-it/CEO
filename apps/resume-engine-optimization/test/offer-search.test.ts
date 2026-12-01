import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import type { OfferReading } from "../src/server/applications/read-offer"
import { createCv } from "../src/server/cv/service"
import { keepOffer } from "../src/server/offers/service"
import { filtersFromProfile } from "../src/server/offer-search/filters"
import {
  addSearchResult as addResult,
  dismissSearchResult as dismissResult,
  evaluateSearchResult as evaluateResult,
  getOfferSearchView,
  INDEX_BUDGET_MS,
  INDEX_TTL_MS,
  startSearchFromForm,
} from "../src/server/offer-search/service"
import {
  EVALUATION_LIMIT,
  LAB_POLL_MS,
  LAB_POLL_RETRIES,
  LAB_QUEUED_MS,
  LAB_TIMEOUT_MS,
  OfferSearchError,
  READ_LIMIT,
  recoverInterruptedSearches,
  runOfferSearch,
  startOfferSearch,
  type SearchCounts,
  type SearchDeps,
  type SearchLab,
} from "../src/server/offer-search/run"
import {
  LabError,
  requesterId,
  type LabErrorCode,
  type LabMatch,
  type LabRun,
  type LabStatus,
} from "../src/server/job-search/client"
import type { HttpClient, HttpResponse } from "../src/server/security/safe-fetch"
import type { SearchFilters } from "../src/shared/offer-search"
import { parseEvaluation } from "@newrole/cv-core/evaluation"
import { syntheticCv } from "@newrole/cv-core/fixtures"
import type { LlmClient } from "@newrole/llm/common"

/**
 * "Find work" (src/server/offer-search/run.ts): the jobs lab's matches are read live, screened by
 * rules, evaluated against the search's filters and ranked, each result written as it is done.
 * Nothing here starts the claude binary, a model or the network: lab, read, llm and http are fakes.
 */

const db = new PrismaClient({ adapter: pgAdapter() })
const stamp = `offer-search-${Date.now()}`

// Add, Dismiss and Evaluate with the jobs lab's switch on (only-test-db turns it off); the tests of
// the switch itself call addResult, dismissResult and evaluateResult
const ON = { enabled: true }
const addSearchResult = (...[userId, id, locale, extra]: Parameters<typeof addResult>) =>
  addResult(userId, id, locale, { ...ON, ...extra })
const dismissSearchResult = (...[userId, id, extra]: Parameters<typeof dismissResult>) =>
  dismissResult(userId, id, { ...ON, ...extra })
const evaluateSearchResult = (...[userId, id, locale, extra]: Parameters<typeof evaluateResult>) =>
  evaluateResult(userId, id, locale, { ...ON, ...extra })

after(async () => {
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.job.deleteMany({ where: { originalUrl: { contains: stamp } } })
  await db.company.deleteMany({
    where: { OR: [{ name: { contains: stamp } }, { normalizedName: { contains: stamp } }] },
  })
  await db.$disconnect()
})

let counter = 0

const OFFER_TEXT = [
  "Senior Platform Engineer",
  "Wymagamy: Kubernetes w produkcji, PostgreSQL. Mile widziane: Terraform.",
  "Praca zdalna.",
].join("\n")

const PERSON_NAME = "Zofia Testowa-Szukająca"
const FACT_TEXT = "Prowadziłam migrację klastra w banku Omega"

async function makeUser() {
  counter += 1
  const user = await db.user.create({
    data: { email: `u${counter}-${stamp}@example.com`, name: PERSON_NAME, role: "USER" },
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
  await db.candidateFact.create({ data: { userId: user.id, text: FACT_TEXT } })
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

/**
 * A model that answers the evaluation's two steps and calls `onCall` before each answer. An offer
 * whose text holds SKIP_MARKER gets a match that makes it a "skip".
 */
function fakeLlm(onCall?: (count: number) => Promise<void>): LlmClient & { purposes: string[] } {
  let skipNext = false
  const llm = {
    model: "fake",
    purposes: [] as string[],
    async completeJson(args: Parameters<LlmClient["completeJson"]>[0]) {
      llm.purposes.push(args.purpose)
      await onCall?.(llm.purposes.length)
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

/** Every request gets a 404, so the evaluation's live read falls back to the index; asked are kept. */
const asked: string[] = []
const notFound = async (url: string): Promise<HttpResponse> => {
  asked.push(url)
  return { url, status: 404, body: "", contentType: "text/html" }
}
const http404: HttpClient = { get: notFound, post: notFound }

const TEST_SECRET = "offer-search-test-secret"

/** One lab match as the lab's GET /api/search/:runId gives it; the score falls with the index. */
function labMatch(url: string, extra: Partial<LabMatch> = {}): LabMatch {
  return {
    url,
    title: "Senior Platform Engineer",
    company: "Acme",
    viaIntermediary: false,
    location: "Polska",
    workMode: "remote",
    countries: ["PL"],
    seniority: "senior",
    salaryMin: 22000,
    salaryMax: 27000,
    salaryCurrency: "PLN",
    payListed: true,
    publishedAt: null,
    firstSeenAt: "2026-11-20T00:00:00.000Z",
    jobStatus: "ACTIVE",
    score: 80,
    band: "strong",
    reason: "Platform role, remote",
    lines: [{ kind: "ok", text: "Kubernetes" }],
    ...extra,
  }
}

type FakeLab = SearchLab & { starts: unknown[][]; reads: string[] }

/**
 * A lab that starts run "run-1" and answers each read with the next of `polls`, then with the
 * run succeeded and the matches. `fail` makes start throw that LabError.
 */
function labOf(
  found: (string | LabMatch)[],
  options: { polls?: Partial<LabRun>[]; fail?: LabErrorCode; onRead?: () => Promise<void> } = {}
): FakeLab {
  const matches = found.map((entry, index) =>
    typeof entry === "string" ? labMatch(entry, { score: 90 - index }) : entry
  )
  const polls = [...(options.polls ?? [])]
  const lab: FakeLab = {
    starts: [],
    reads: [],
    async start(...args) {
      lab.starts.push(args)
      if (options.fail) throw new LabError(options.fail)
      return { runId: "run-1", started: true }
    },
    async read(requester, runId) {
      lab.reads.push(`${requester}:${runId}`)
      await options.onRead?.()
      const next = polls.shift()
      if (next) return { status: "running", phase: "index", progress: 0, matches: [], ...next }
      return { status: "succeeded", phase: "done", progress: 100, matches }
    },
  }
  return lab
}

const unreadable = (url: string): OfferReading => ({
  url,
  outcome: "unreadable",
  facts: null,
  note: "fetch failed",
})

function deps(overrides: Partial<SearchDeps>): SearchDeps {
  return {
    lab: labOf([]),
    requester: (userId) => requesterId(userId, TEST_SECRET),
    sleep: async () => {},
    read: async (url) => unreadable(url),
    llm: fakeLlm(),
    http: http404,
    now: () => new Date(),
    ...overrides,
  }
}

async function newSearch(userId: number, filters: SearchFilters = FILTERS) {
  return db.offerSearch.create({ data: { userId, filters } })
}

async function statusOf(searchId: string) {
  return (await db.offerSearch.findUniqueOrThrow({ where: { id: searchId } })).status
}

async function settled(searchId: string) {
  for (let i = 0; i < 200; i++) {
    const row = await db.offerSearch.findUniqueOrThrow({ where: { id: searchId } })
    if (row.status === "done" || row.status === "failed") return row
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error("the search did not finish")
}

test("a search reads, screens, evaluates and ranks", async () => {
  const user = await makeUser()
  const jobA = await makeJob()
  const jobC = await makeJob({ salaryMin: 8000, salaryMax: 9000 })
  const urlB = `https://example.com/careers/${stamp}-b`
  const urlD = `https://example.com/careers/${stamp}-d`
  const search = await newSearch(user.id)
  const seen: string[] = []

  // seen inside the fakes, asserted after the run: an assertion thrown in a fake would be caught
  // by the run as that link's failure
  let decisionOfAWhenBStarts: string | null | undefined
  let screenedWhenDRead: unknown
  const llm = fakeLlm(async (count) => {
    seen.push(`llm:${await statusOf(search.id)}`)
    if (count === 3) {
      const rowA = await db.offerSearchResult.findFirst({
        where: { searchId: search.id, jobId: jobA.id },
      })
      decisionOfAWhenBStarts = rowA?.decision
    }
  })
  const readings: Record<string, OfferReading> = {
    [jobA.originalUrl]: {
      url: jobA.originalUrl,
      outcome: "read",
      facts: {
        jobId: jobA.id,
        company: "Acme",
        title: jobA.title,
        location: "Polska",
        salaryText: "22 000–27 000 PLN",
      },
      text: OFFER_TEXT,
    },
    [urlB]: {
      url: urlB,
      outcome: "read",
      facts: {
        jobId: null,
        company: `Beta ${stamp}`,
        title: "Senior Platform Engineer",
        location: "Polska",
        salaryText: null,
      },
      text: OFFER_TEXT,
      byModel: true,
    },
    [jobC.originalUrl]: {
      url: jobC.originalUrl,
      outcome: "read",
      facts: {
        jobId: jobC.id,
        company: "Acme",
        title: jobC.title,
        location: "Polska",
        salaryText: "8 000–9 000 PLN",
      },
    },
    [urlD]: unreadable(urlD),
  }

  let progressWhilePolled: unknown
  const lab = labOf(
    [
      labMatch(jobA.originalUrl, {
        score: 91.6,
        band: "strong",
        reason: "Kubernetes and remote",
        lines: [
          { kind: "ok", text: "Kubernetes" },
          { kind: "pay", text: "22–27k PLN" },
        ],
        payListed: true,
        jobStatus: "ACTIVE",
      }),
      labMatch(urlB, { score: 70, band: "good", payListed: false, jobStatus: "POSSIBLY_CLOSED" }),
      labMatch(jobC.originalUrl, { score: 60 }),
      labMatch(urlD, { score: 50 }),
    ],
    {
      polls: [
        { phase: "expand", progress: 10 },
        { phase: "index", progress: 55 },
      ],
      onRead: async () => {
        seen.push(`lab:${await statusOf(search.id)}`)
        const now = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
        const counts = now.counts as SearchCounts
        if (counts.labPhase === "expand")
          progressWhilePolled = [counts.labPhase, counts.labProgress]
      },
    }
  )
  const waits: number[] = []

  await runOfferSearch(
    search.id,
    deps({
      lab,
      sleep: async (ms) => void waits.push(ms),
      read: async (url) => {
        seen.push(`read:${await statusOf(search.id)}`)
        if (url === urlD) {
          const now = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
          screenedWhenDRead = (now.counts as SearchCounts).screened
        }
        return readings[url] ?? unreadable(url)
      },
      llm,
    }),
    "pl"
  )

  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "done")
  assert.equal(row.errorCode, null)
  assert.ok(row.finishedAt)
  assert.deepEqual([...new Set(seen)], ["lab:searching", "read:reading", "llm:evaluating"])
  assert.equal(lab.starts.length, 1)
  assert.equal(lab.reads.length, 3, "polled until the run succeeded")
  assert.deepEqual(waits, [LAB_POLL_MS, LAB_POLL_MS], "a wait between two reads of the run")
  assert.equal(LAB_POLL_MS, 3_000)
  assert.deepEqual(progressWhilePolled, ["expand", 10], "the lab's phase is on the search")
  assert.equal(row.source, "lab")
  assert.equal(row.labRunId, "run-1")
  assert.ok(decisionOfAWhenBStarts, "A's result is written before B is evaluated")
  assert.deepEqual(
    screenedWhenDRead,
    { "pay-below": 1 },
    "the counts move as links are read, not only when the status changes"
  )

  const results = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  const byUrl = new Map(results.map((result) => [result.url, result]))
  assert.equal(results.length, 4)

  const a = byUrl.get(jobA.originalUrl)!
  const b = byUrl.get(urlB)!
  const c = byUrl.get(jobC.originalUrl)!
  const d = byUrl.get(urlD)!
  assert.equal(a.outcome, "ok")
  assert.equal(b.outcome, "ok")
  assert.ok(a.decision && b.decision)
  assert.ok(a.evaluation && b.evaluation)
  assert.deepEqual([a.rank, b.rank].sort(), [1, 2])
  assert.equal(a.factsByModel, false)
  assert.equal(b.factsByModel, true)
  assert.ok(b.jobId, "the page's reading is stored as an offer")
  const jobB = await db.job.findUniqueOrThrow({ where: { id: b.jobId! } })
  assert.equal(jobB.sourceType, "WEB_SEARCH")

  // the lab's fields, per link, on the rows
  assert.deepEqual(
    [a.labScore, a.labBand, a.labReason, a.payListed, a.labStatus],
    [92, "strong", "Kubernetes and remote", true, "ACTIVE"]
  )
  assert.deepEqual(a.labLines, [
    { kind: "ok", text: "Kubernetes" },
    { kind: "pay", text: "22–27k PLN" },
  ])
  assert.deepEqual(
    [b.labScore, b.labBand, b.payListed, b.labStatus],
    [70, "good", false, "POSSIBLY_CLOSED"]
  )
  assert.equal(c.labScore, 60, "a screened-out row carries its lab fields too")
  assert.equal(d.labScore, 50, "an unreadable row carries its lab fields too")

  assert.equal(c.outcome, "screened-out")
  assert.equal(c.reason, "pay-below")
  assert.equal(c.decision, null)
  assert.equal(d.outcome, "unreadable")
  assert.equal(d.reason, "unreadable")
  assert.equal(d.jobId, null)
  assert.equal(d.score, null)

  const counts = row.counts as SearchCounts
  assert.equal(counts.found, 4)
  assert.equal(counts.known, 0)
  assert.equal(counts.read, 3)
  assert.equal(counts.unreadable, 1)
  assert.deepEqual(counts.screened, { "pay-below": 1 })
  assert.equal(counts.evaluated, 2)
  assert.equal(counts.shown, 2)
  assert.equal(counts.weaker, 0)
  assert.deepEqual(llm.purposes, ["offer-analysis", "cv-match", "offer-analysis", "cv-match"])

  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 0)
  assert.equal(
    await db.userOffer.count({ where: { jobId: { in: [jobA.id, jobB.id, jobC.id] } } }),
    0,
    "nothing enters anyone's Offers"
  )
  assert.equal(await db.offerEvaluation.count({ where: { userId: user.id } }), 0)
  assert.ok(
    asked.some((url) => url.includes(`${stamp}-b`)),
    "the evaluation reads through the injected http, not the network"
  )
})

test("past the limits: 30 evaluated, every evaluated non-skip ranked, a skip is weaker", async () => {
  const user = await makeUser()
  // found first, so it is evaluated: its text makes the evaluation say "skip"
  const skipped = await makeJob({ descriptionText: `${SKIP_MARKER}. Wymagamy Kubernetes.` })
  const fine: Awaited<ReturnType<typeof makeJob>>[] = []
  for (let i = 0; i < EVALUATION_LIMIT; i++) fine.push(await makeJob())
  const jobs = [skipped, ...fine]
  const search = await newSearch(user.id)
  const byUrl = new Map(jobs.map((job) => [job.originalUrl, job]))

  await runOfferSearch(
    search.id,
    deps({
      lab: labOf(jobs.map((job) => job.originalUrl)),
      read: async (url) => {
        const job = byUrl.get(url)!
        return {
          url,
          outcome: "read",
          facts: {
            jobId: job.id,
            company: "Acme",
            title: job.title,
            location: null,
            salaryText: null,
          },
        }
      },
    }),
    "pl"
  )

  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "done")
  const counts = row.counts as SearchCounts
  assert.equal(EVALUATION_LIMIT, 30)
  assert.equal(counts.found, EVALUATION_LIMIT + 1)
  assert.equal(counts.evaluated, EVALUATION_LIMIT)
  assert.equal(counts.notEvaluated, 1)
  // no cap on the list: the 29 that fit are all ranked, only the skip is weaker
  assert.equal(counts.shown, EVALUATION_LIMIT - 1)
  assert.equal(counts.weaker, 1)

  const results = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  const of = (job: { originalUrl: string }) =>
    results.find((result) => result.url === job.originalUrl)!
  assert.equal(of(skipped).decision, "skip")
  assert.equal(of(skipped).outcome, "weaker")
  assert.equal(of(skipped).rank, null)
  const last = of(fine.at(-1)!)
  assert.deepEqual([last.outcome, last.reason, last.decision], ["not-evaluated", "limit", null])
  const ranked = results.filter((result) => result.rank != null).sort((a, b) => a.rank! - b.rank!)
  assert.deepEqual(
    ranked.map((result) => result.rank),
    Array.from({ length: EVALUATION_LIMIT - 1 }, (_, i) => i + 1)
  )
  assert.equal(ranked[0]?.decision, "apply")
  assert.ok(ranked.every((result) => result.outcome === "ok" && result.decision !== "skip"))
  assert.equal(results.filter((result) => result.outcome === "weaker").length, counts.weaker)
})

test("a skip is never ranked, an apply is", async () => {
  const user = await makeUser()
  const skipped = await makeJob({ descriptionText: `${SKIP_MARKER}. Wymagamy Kubernetes.` })
  const fits = await makeJob()
  const search = await newSearch(user.id)
  const jobs = new Map([skipped, fits].map((job) => [job.originalUrl, job]))
  await runOfferSearch(
    search.id,
    deps({
      lab: labOf([skipped.originalUrl, fits.originalUrl]),
      read: async (url) => {
        const job = jobs.get(url)!
        return {
          url,
          outcome: "read",
          facts: {
            jobId: job.id,
            company: "Acme",
            title: job.title,
            location: null,
            salaryText: null,
          },
        }
      },
    }),
    "pl"
  )
  const results = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  const of = (job: { originalUrl: string }) =>
    results.find((result) => result.url === job.originalUrl)
  assert.deepEqual(
    [of(skipped)?.decision, of(skipped)?.outcome, of(skipped)?.rank],
    ["skip", "weaker", null]
  )
  assert.deepEqual([of(fits)?.decision, of(fits)?.outcome, of(fits)?.rank], ["apply", "ok", 1])
  const counts = (await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } }))
    .counts as SearchCounts
  assert.deepEqual([counts.shown, counts.weaker], [1, 1])
})

test("a page is stored under the posting's own link, a job board's without its text", async () => {
  const user = await makeUser()
  const posting = `https://example.com/careers/${stamp}-posting`
  const applyPage = `${posting}/apply`
  const board = `https://justjoin.it/job-offer/${stamp}-acme-senior-platform-engineer`
  const boardText = "Tekst ogłoszenia z tablicy, którego nie przechowujemy"
  const pageText = "Tekst ze strony pracodawcy: Kubernetes i PostgreSQL"
  const search = await newSearch(user.id)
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

  await runOfferSearch(
    search.id,
    deps({ lab: labOf([applyPage, board]), read: async (url) => readings[url]! }),
    "pl"
  )

  const results = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  const page = results.find((result) => result.url === applyPage)
  const fromBoard = results.find((result) => result.url === board)
  assert.ok(page?.jobId && fromBoard?.jobId, "both are stored as offers, under the found links")
  const pageJob = await db.job.findUniqueOrThrow({ where: { id: page.jobId } })
  assert.equal(pageJob.originalUrl, posting)
  assert.ok(pageJob.descriptionText.includes("Kubernetes i PostgreSQL"))
  // the end-to-end guarantee: payloadToJob also leaves an aggregator's text out (the same hosts as
  // readOnlyWhenTailoring), so this holds even if run.ts's own check went missing
  const boardJob = await db.job.findUniqueOrThrow({ where: { id: fromBoard.jobId } })
  assert.ok(!boardJob.descriptionText.includes(boardText), "a job board's text is not stored")
  assert.ok(!boardJob.summary.includes(boardText))
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 0)
})

test("a closed offer is counted and not evaluated", async () => {
  const user = await makeUser()
  const job = await makeJob({ status: "CLOSED" })
  const search = await newSearch(user.id)
  const llm = fakeLlm()
  await runOfferSearch(
    search.id,
    deps({
      lab: labOf([job.originalUrl]),
      read: async (url) => ({
        url,
        outcome: "read",
        facts: {
          jobId: job.id,
          company: "Acme",
          title: job.title,
          location: null,
          salaryText: null,
        },
      }),
      llm,
    }),
    "pl"
  )
  const [result] = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  assert.equal(result?.outcome, "closed")
  assert.equal(result?.jobId, job.id)
  assert.equal(result?.rank, null, "a closed offer is not on the list")
  assert.equal(result?.labStatus, "ACTIVE", "the lab still listed it; the live read closed it")
  assert.deepEqual(llm.purposes, [])
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal((row.counts as SearchCounts).closed, 1)
})

test("links the person already has or dismissed are skipped", async () => {
  const user = await makeUser()
  const kept = await makeJob()
  await keepOffer(user.id, kept.id)
  const dismissedUrl = `https://example.com/careers/${stamp}-dismissed`
  const earlier = await newSearch(user.id)
  await db.offerSearch.update({ where: { id: earlier.id }, data: { status: "done" } })
  await db.offerSearchResult.create({
    data: {
      searchId: earlier.id,
      userId: user.id,
      url: dismissedUrl,
      outcome: "unreadable",
      dismissedAt: new Date(),
    },
  })
  const fresh = `https://example.com/careers/${stamp}-fresh`
  const search = await newSearch(user.id)
  const read: string[] = []

  await runOfferSearch(
    search.id,
    deps({
      // the same postings spelled another way: www., a tracking parameter, a trailing slash
      lab: labOf([
        kept.originalUrl.replace("https://", "https://www.") + "?utm_source=x",
        `${dismissedUrl}/`,
        fresh,
      ]),
      read: async (url) => {
        read.push(url)
        return unreadable(url)
      },
    }),
    "pl"
  )

  assert.deepEqual(read, [fresh])
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "done")
  assert.equal((row.counts as SearchCounts).known, 2)
  assert.equal((row.counts as SearchCounts).found, 3)
})

for (const code of ["lab-unreachable", "lab-auth", "lab-failed", "lab-bad-reply"] as const) {
  test(`a lab that answers ${code} on start fails the search with that code`, async () => {
    const user = await makeUser()
    const search = await newSearch(user.id)
    const read: string[] = []
    const lab = labOf([], { fail: code })
    await runOfferSearch(
      search.id,
      deps({ lab, read: async (url) => (read.push(url), unreadable(url)) }),
      "pl"
    )
    const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
    assert.equal(row.status, "failed")
    assert.equal(row.errorCode, code)
    assert.ok(row.finishedAt)
    assert.deepEqual(lab.reads, [])
    assert.deepEqual(read, [])
  })
}

test("a run the lab no longer knows fails the search as lab-not-found", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const lab = labOf([])
  lab.read = async () => {
    throw new LabError("lab-not-found")
  }
  await runOfferSearch(search.id, deps({ lab }), "pl")
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual([row.status, row.errorCode], ["failed", "lab-not-found"])
  assert.ok(row.finishedAt)
})

test("a lab run that fails fails the search as lab-failed", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const lab = labOf([], { polls: [{ status: "failed", phase: "index" }] })
  await runOfferSearch(search.id, deps({ lab }), "pl")
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual([row.status, row.errorCode], ["failed", "lab-failed"])
})

test("a lab run still going after 20 minutes fails the search as lab-timeout", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const lab = labOf([`https://example.com/careers/${stamp}-late`], {
    polls: Array.from({ length: 1000 }, () => ({ phase: "index", progress: 40 })),
  })
  // the clock moves a minute per poll: the run is given up on at 20 minutes, not before
  let minutes = 0
  const start = Date.now()
  const read: string[] = []
  await runOfferSearch(
    search.id,
    deps({
      lab,
      now: () => new Date(start + minutes * 60_000),
      sleep: async () => void (minutes += 1),
      read: async (url) => (read.push(url), unreadable(url)),
    }),
    "pl"
  )
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual([row.status, row.errorCode], ["failed", "lab-timeout"])
  assert.equal(LAB_TIMEOUT_MS, 20 * 60_000)
  assert.equal(lab.reads.length, 21, "read at minute 0 to 20, given up at 20")
  assert.deepEqual(read, [], "nothing is read from a run that timed out")
})

test("a lab run still queued after 3 minutes fails the search as lab-queued", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const lab = labOf([`https://example.com/careers/${stamp}-queued`], {
    polls: Array.from({ length: 1000 }, () => ({ status: "queued" as const, phase: "queued" })),
  })
  // the clock moves a minute per poll: given up on at 3 minutes, not before
  let minutes = 0
  const start = Date.now()
  const read: string[] = []
  await runOfferSearch(
    search.id,
    deps({
      lab,
      now: () => new Date(start + minutes * 60_000),
      sleep: async () => void (minutes += 1),
      read: async (url) => (read.push(url), unreadable(url)),
    }),
    "pl"
  )
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual([row.status, row.errorCode], ["failed", "lab-queued"])
  assert.ok(row.finishedAt)
  assert.equal(LAB_QUEUED_MS, 3 * 60_000)
  assert.equal(lab.reads.length, 4, "read at minute 0 to 3, given up at 3")
  assert.deepEqual(read, [])
})

test("a lab run queued for a while that then runs is not given up on", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const lab = labOf([], {
    polls: [
      { status: "queued", phase: "queued" },
      { status: "queued", phase: "queued" },
      { status: "running", phase: "scoring" },
      { status: "running", phase: "scoring" },
      { status: "running", phase: "scoring" },
      { status: "running", phase: "scoring" },
    ],
  })
  let minutes = 0
  const start = Date.now()
  await runOfferSearch(
    search.id,
    deps({
      lab,
      now: () => new Date(start + minutes * 60_000),
      sleep: async () => void (minutes += 1),
    }),
    "pl"
  )
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual([row.status, row.errorCode], ["done", null])
})

test("a lab read that fails twice in a row is retried and the search completes", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const search = await newSearch(user.id)
  const lab = labOf([job.originalUrl])
  const answer = lab.read
  const failures: LabErrorCode[] = ["lab-unreachable", "lab-bad-reply"]
  lab.read = async (...args) => {
    const failure = failures.shift()
    if (failure) {
      lab.reads.push("failed")
      throw new LabError(failure)
    }
    return answer(...args)
  }
  await runOfferSearch(search.id, deps({ lab, read: async () => readingOf(job) }), "pl")
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual([row.status, row.errorCode], ["done", null])
  assert.equal(lab.reads.length, 3)
  const results = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  assert.deepEqual(
    results.map((result) => [result.jobId, result.outcome]),
    [[job.id, "ok"]]
  )
})

test("lab reads that keep failing fail the search after LAB_POLL_RETRIES; a success resets the count", async () => {
  assert.equal(LAB_POLL_RETRIES, 5)
  for (const code of ["lab-unreachable", "lab-failed", "lab-bad-reply"] as const) {
    const user = await makeUser()
    const search = await newSearch(user.id)
    const lab = labOf([])
    let reads = 0
    // 5 failures, one answer (still running), then failures for ever: the 6th in a row fails it
    lab.read = async () => {
      reads += 1
      if (reads === LAB_POLL_RETRIES + 1) {
        return { status: "running", phase: "scoring", progress: 50, matches: [] }
      }
      throw new LabError(code)
    }
    await runOfferSearch(search.id, deps({ lab }), "pl")
    const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
    assert.deepEqual([row.status, row.errorCode], ["failed", code], code)
    assert.equal(reads, 2 * (LAB_POLL_RETRIES + 1), code)
  }
})

for (const code of ["lab-auth", "lab-not-found"] as const) {
  test(`a lab read answering ${code} fails the search at once`, async () => {
    const user = await makeUser()
    const search = await newSearch(user.id)
    const lab = labOf([])
    let reads = 0
    lab.read = async () => {
      reads += 1
      throw new LabError(code)
    }
    await runOfferSearch(search.id, deps({ lab }), "pl")
    const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
    assert.deepEqual([row.status, row.errorCode], ["failed", code])
    assert.equal(reads, 1)
  })
}

test("a search erased while the lab runs stops quietly", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const errors: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => void errors.push(args)
  const lab = labOf([`https://example.com/careers/${stamp}-erased`], {
    polls: [{ phase: "index" }, { phase: "index" }],
    onRead: async () => {
      await db.offerSearch.deleteMany({ where: { id: search.id } })
    },
  })
  const read: string[] = []
  try {
    await runOfferSearch(
      search.id,
      deps({ lab, read: async (url) => (read.push(url), unreadable(url)) }),
      "pl"
    )
  } finally {
    console.error = original
  }
  assert.equal(lab.reads.length, 1, "no read of the run after the erase")
  assert.deepEqual(read, [])
  assert.deepEqual(errors, [])
  assert.equal(await db.offerSearch.count({ where: { id: search.id } }), 0)
})

test("the best lab matches are read first, at most READ_LIMIT", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  // given worst first: the run reads them best first
  const urls = Array.from(
    { length: READ_LIMIT + 5 },
    (_, i) => `https://example.com/careers/${stamp}-many-${i}`
  )
  const lab = labOf(urls.map((url, i) => labMatch(url, { score: i })))
  const read: string[] = []
  await runOfferSearch(
    search.id,
    deps({ lab, read: async (url) => (read.push(url), unreadable(url)) }),
    "pl"
  )
  assert.equal(READ_LIMIT, 60)
  assert.deepEqual(read, urls.slice(5).reverse())
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "done")
  const counts = row.counts as SearchCounts
  assert.deepEqual([counts.matched, counts.found], [READ_LIMIT + 5, READ_LIMIT])
  assert.equal(await db.offerSearchResult.count({ where: { searchId: search.id } }), READ_LIMIT)
})

test("an empty lab run is a done search with nothing", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  await runOfferSearch(search.id, deps({ lab: labOf([]) }), "pl")
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "done")
  assert.equal((row.counts as SearchCounts).found, 0)
  assert.equal(await db.offerSearchResult.count({ where: { searchId: search.id } }), 0)
})

test("an unexpected error fails the search as internal", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const errors: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => void errors.push(args)
  try {
    await runOfferSearch(
      search.id,
      deps({
        now: () => {
          throw new Error(`clock broke for ${PERSON_NAME}`)
        },
      }),
      "pl"
    )
  } finally {
    console.error = original
  }
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "failed")
  assert.equal(row.errorCode, "internal")
  assert.equal(errors.length, 1)
  assert.ok(!JSON.stringify(errors).includes(PERSON_NAME))
})

test("a link that throws while read is unreadable, logged without person data", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id)
  const errors: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => void errors.push(args)
  try {
    await runOfferSearch(
      search.id,
      deps({
        lab: labOf([`https://example.com/careers/${stamp}-throws`]),
        read: async () => {
          throw new Error(`cannot read for ${PERSON_NAME}`)
        },
      }),
      "pl"
    )
  } finally {
    console.error = original
  }
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "done")
  assert.equal((row.counts as SearchCounts).unreadable, 1)
  assert.equal(errors.length, 1)
  assert.ok(String(errors[0]?.[0]).includes(search.id))
  assert.ok(!JSON.stringify(errors).includes(PERSON_NAME))
})

test("one search at a time", async () => {
  const user = await makeUser()
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let running = false
  const lab = labOf([], { fail: "lab-unreachable" })
  const start = lab.start
  lab.start = async (...args) => {
    running = true
    await held
    return start(...args)
  }
  const first = await startOfferSearch(user.id, FILTERS, "pl", deps({ lab }))
  assert.equal(first.started, true)
  for (let i = 0; i < 200 && !running; i++) await new Promise((r) => setTimeout(r, 10))
  assert.equal(await statusOf(first.searchId), "searching")

  const second = await startOfferSearch(user.id, FILTERS, "pl", deps({}))
  assert.deepEqual(second, { searchId: first.searchId, started: false })
  assert.equal(await db.offerSearch.count({ where: { userId: user.id } }), 1)

  release()
  const row = await settled(first.searchId)
  assert.equal(row.status, "failed")
  assert.equal(row.errorCode, "lab-unreachable")
  assert.equal(lab.starts.length, 1, "the second start did not reach the lab")
  const stored = await db.offerSearch.findUniqueOrThrow({ where: { id: first.searchId } })
  assert.deepEqual(stored.filters, FILTERS)
})

/** Runs `body` with JOB_SEARCH_URL and JOB_SEARCH_TOKEN set to `env` (undefined: unset). */
async function withSwitch<T>(
  env: { url?: string; token?: string },
  body: () => Promise<T>
): Promise<T> {
  const saved = { url: process.env.JOB_SEARCH_URL, token: process.env.JOB_SEARCH_TOKEN }
  const put = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  put("JOB_SEARCH_URL", env.url)
  put("JOB_SEARCH_TOKEN", env.token)
  try {
    return await body()
  } finally {
    put("JOB_SEARCH_URL", saved.url)
    put("JOB_SEARCH_TOKEN", saved.token)
  }
}

test("with the switch off no search starts", async () => {
  const user = await makeUser()
  for (const env of [{}, { url: "http://127.0.0.1:9" }, { token: "t" }]) {
    await withSwitch(env, () =>
      assert.rejects(
        startOfferSearch(user.id, FILTERS, "pl", { read: async (url) => unreadable(url) }),
        (error: unknown) => error instanceof OfferSearchError && error.code === "off"
      )
    )
  }
  assert.equal(await db.offerSearch.count({ where: { userId: user.id } }), 0)
})

test("a search with no roles and no skills is refused before the lab", async () => {
  const user = await makeUser()
  const lab = labOf([])
  await assert.rejects(
    startOfferSearch(user.id, { ...FILTERS, roles: [], skills: [] }, "pl", deps({ lab })),
    (error: unknown) => error instanceof OfferSearchError && error.code === "no-roles"
  )
  assert.deepEqual(lab.starts, [])
  assert.equal(await db.offerSearch.count({ where: { userId: user.id } }), 0)
  // roles alone, or skills alone, are enough
  const roles = await startOfferSearch(user.id, { ...FILTERS, skills: [] }, "pl", deps({ lab }))
  assert.equal((await settled(roles.searchId)).status, "done")
  const skills = await startOfferSearch(user.id, { ...FILTERS, roles: [] }, "pl", deps({ lab }))
  assert.equal((await settled(skills.searchId)).status, "done")
  assert.equal(lab.starts.length, 2)
})

test("a stored search with no roles and no skills fails without calling the lab", async () => {
  const user = await makeUser()
  const search = await newSearch(user.id, { ...FILTERS, roles: [], skills: [] })
  const lab = labOf([])
  await runOfferSearch(search.id, deps({ lab }), "pl")
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.deepEqual([row.status, row.errorCode], ["failed", "no-roles"])
  assert.deepEqual(lab.starts, [])
})

test("recoverInterruptedSearches fails what was running before the boot", async () => {
  const user = await makeUser()
  const bootedAt = new Date()
  const stuck = await db.offerSearch.create({
    data: {
      userId: user.id,
      filters: FILTERS,
      status: "reading",
      createdAt: new Date(bootedAt.getTime() - 60_000),
    },
  })
  const done = await newSearch(user.id)
  await db.offerSearch.update({ where: { id: done.id }, data: { status: "done" } })
  // started by this server, after it booted: still running
  const other = await makeUser()
  const fresh = await db.offerSearch.create({
    data: {
      userId: other.id,
      filters: FILTERS,
      status: "searching",
      createdAt: new Date(bootedAt.getTime() + 1_000),
    },
  })

  assert.ok((await recoverInterruptedSearches(bootedAt)) >= 1)
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: stuck.id } })
  assert.equal(row.status, "failed")
  assert.equal(row.errorCode, "interrupted")
  assert.ok(row.finishedAt)
  assert.equal(await statusOf(done.id), "done")
  assert.equal(await statusOf(fresh.id), "searching", "a search started after the boot goes on")
  await db.offerSearch.update({ where: { id: fresh.id }, data: { status: "done" } })

  const next = await startOfferSearch(user.id, FILTERS, "pl", deps({ lab: labOf([]) }))
  assert.equal(next.started, true)
  assert.notEqual(next.searchId, stuck.id)
  assert.equal((await settled(next.searchId)).status, "done")
})

/** The profile fields "Also save to my profile" writes, as they are in the database. */
const profileFields = async (userId: number) =>
  db.candidateProfile.findUniqueOrThrow({
    where: { userId },
    select: { remotePreference: true, salaryFloor: true, salaryCurrency: true, homeCity: true },
  })

/** FILTERS changed in the fields "Also save to my profile" writes. */
const EDITED: SearchFilters = {
  ...FILTERS,
  workMode: "onsite",
  places: ["Gdańsk"],
  minPay: { ...FILTERS.minPay, amount: 31000, currency: "EUR" },
}

test("save to profile with the switch off writes nothing to the profile", async () => {
  const user = await makeUser()
  const before = await profileFields(user.id)
  await withSwitch({}, () =>
    assert.rejects(
      startSearchFromForm(user.id, { filters: EDITED, saveToProfile: true }, "pl", {
        read: async (url) => unreadable(url),
      }),
      (error: unknown) => error instanceof OfferSearchError && error.code === "off"
    )
  )
  assert.deepEqual(await profileFields(user.id), before)
  assert.equal(await db.offerSearch.count({ where: { userId: user.id } }), 0)
})

test("save to profile while a search runs writes nothing to the profile", async () => {
  const user = await makeUser()
  const before = await profileFields(user.id)
  const running = await db.offerSearch.create({
    data: { userId: user.id, filters: FILTERS, status: "reading" },
  })
  const result = await startSearchFromForm(
    user.id,
    { filters: EDITED, saveToProfile: true },
    "pl",
    deps({ lab: labOf([]) })
  )
  assert.deepEqual(result, { searchId: running.id, started: false })
  assert.deepEqual(await profileFields(user.id), before)
  await db.offerSearch.update({ where: { id: running.id }, data: { status: "done" } })
})

test("save to profile on a search that starts writes the profile fields", async () => {
  const user = await makeUser()
  const result = await startSearchFromForm(
    user.id,
    { filters: EDITED, saveToProfile: true },
    "pl",
    deps({ lab: labOf([]) })
  )
  assert.equal(result.started, true)
  assert.deepEqual(await profileFields(user.id), {
    remotePreference: "onsite",
    salaryFloor: 31000,
    salaryCurrency: "EUR",
    homeCity: "Gdańsk",
  })
  assert.equal((await settled(result.searchId)).status, "done")
})

/** A reading of a Job the person can read: company, title, the offer's text. */
const readingOf = (job: { id: string; originalUrl: string; title: string }): OfferReading => ({
  url: job.originalUrl,
  outcome: "read",
  facts: {
    jobId: job.id,
    company: "Acme",
    title: job.title,
    location: "Polska",
    salaryText: "22 000–27 000 PLN",
  },
  text: OFFER_TEXT,
})

test("a result row that cannot be written fails that link, not the search", async () => {
  const user = await makeUser()
  const jobA = await makeJob()
  const jobB = await makeJob()
  const search = await newSearch(user.id)
  const readings = new Map([jobA, jobB].map((job) => [job.originalUrl, readingOf(job)]))
  // A's offer disappears while it is evaluated: its row (jobId A) can no longer be written
  const llm = fakeLlm(async (count) => {
    if (count === 2) await db.job.delete({ where: { id: jobA.id } })
  })
  const errors: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => void errors.push(args)
  try {
    await runOfferSearch(
      search.id,
      deps({
        lab: labOf([jobA.originalUrl, jobB.originalUrl]),
        read: async (url) => readings.get(url)!,
        llm,
      }),
      "pl"
    )
  } finally {
    console.error = original
  }
  const row = await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } })
  assert.equal(row.status, "done")
  assert.equal(row.errorCode, null)
  const results = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  assert.deepEqual(
    results.map((result) => [result.url, result.outcome, result.rank]),
    [[jobB.originalUrl, "ok", 1]]
  )
  const counts = row.counts as SearchCounts
  assert.deepEqual([counts.evaluated, counts.notEvaluated, counts.shown], [1, 1, 1])
  assert.equal(errors.length, 1)
  assert.ok(String(errors[0]?.[0]).includes(search.id))
  assert.ok(String(errors[0]?.[0]).includes("write"))
  assert.ok(!JSON.stringify(errors).includes(PERSON_NAME))
})

test("a result dismissed while the search runs takes no ranking slot", async () => {
  const user = await makeUser()
  const jobA = await makeJob()
  const jobB = await makeJob()
  const search = await newSearch(user.id)
  const readings = new Map([jobA, jobB].map((job) => [job.originalUrl, readingOf(job)]))
  // A is evaluated and shown on the page; the person dismisses it while B is evaluated
  const llm = fakeLlm(async (count) => {
    if (count !== 3) return
    const rowA = await db.offerSearchResult.findFirstOrThrow({
      where: { searchId: search.id, jobId: jobA.id },
    })
    await dismissSearchResult(user.id, rowA.id)
  })
  await runOfferSearch(
    search.id,
    deps({
      lab: labOf([jobA.originalUrl, jobB.originalUrl]),
      read: async (url) => readings.get(url)!,
      llm,
    }),
    "pl"
  )
  const results = await db.offerSearchResult.findMany({ where: { searchId: search.id } })
  const of = (job: { id: string }) => results.find((result) => result.jobId === job.id)
  assert.ok(of(jobA)?.dismissedAt)
  assert.equal(of(jobA)?.rank, null)
  assert.equal(of(jobB)?.rank, 1)
  const counts = (await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } }))
    .counts as SearchCounts
  assert.deepEqual([counts.evaluated, counts.shown, counts.weaker], [2, 1, 0])
})

for (const erasedAt of ["before the evaluation", "between two reads"] as const) {
  test(`a search erased ${erasedAt} stops quietly, with no more model runs`, async () => {
    const user = await makeUser()
    const jobA = await makeJob()
    const jobB = await makeJob()
    const search = await newSearch(user.id)
    const readings = new Map([jobA, jobB].map((job) => [job.originalUrl, readingOf(job)]))
    // the person deletes the profile (eraseProfile deletes the searches) while a link is read
    const erasingUrl = erasedAt === "between two reads" ? jobA.originalUrl : jobB.originalUrl
    const read: string[] = []
    const llm = fakeLlm()
    const errors: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => void errors.push(args)
    try {
      await runOfferSearch(
        search.id,
        deps({
          lab: labOf([jobA.originalUrl, jobB.originalUrl]),
          read: async (url) => {
            read.push(url)
            if (url === erasingUrl) await db.offerSearch.delete({ where: { id: search.id } })
            return readings.get(url)!
          },
          llm,
        }),
        "pl"
      )
    } finally {
      console.error = original
    }
    assert.deepEqual(
      read,
      erasedAt === "between two reads" ? [jobA.originalUrl] : [jobA.originalUrl, jobB.originalUrl],
      "no link is read after the erase"
    )
    assert.deepEqual(llm.purposes, [], "no model runs after the erase")
    assert.deepEqual(errors, [], "nothing logged: the erase is not a failure")
    assert.equal(await db.offerSearch.count({ where: { id: search.id } }), 0)
    assert.equal(await db.offerSearchResult.count({ where: { searchId: search.id } }), 0)
  })
}

test("the lab gets only the requester id, the locale and the filters", async () => {
  const user = await makeUser()
  const lab = labOf([])
  const token = `token-${stamp}`
  // the switch on, the lab injected: the requester id comes from the token, as in production
  const { searchId } = await withSwitch({ url: "http://127.0.0.1:9", token }, () =>
    startOfferSearch(user.id, FILTERS, "en", { ...deps({ lab }), requester: undefined })
  )
  assert.equal((await settled(searchId)).status, "done")
  assert.equal(lab.starts.length, 1)
  const [args] = lab.starts
  assert.equal(args?.length, 3)
  const [requester, locale, filters] = args ?? []
  assert.equal(requester, requesterId(user.id, token))
  assert.match(String(requester), /^[0-9a-f]{32}$/)
  assert.equal(locale, "en", "the search's locale")
  assert.deepEqual(filters, FILTERS)
  assert.deepEqual(lab.reads, [`${requesterId(user.id, token)}:run-1`])
  const sent = JSON.stringify(args)
  const cv = syntheticCv(2)
  for (const secret of [
    PERSON_NAME,
    user.email,
    FACT_TEXT,
    cv.header.name,
    cv.header.email,
    "Przykładowa Firma",
    `"${user.id}"`,
  ]) {
    assert.ok(!sent.includes(secret), `the lab does not get ${secret}`)
  }
})

/** One search over one offer the person can read, run to its end; the offer's result row. */
async function searchedOne(userId: number, filters: SearchFilters = FILTERS) {
  const job = await makeJob()
  const search = await newSearch(userId, filters)
  const reading: OfferReading = {
    url: job.originalUrl,
    outcome: "read",
    facts: {
      jobId: job.id,
      company: "Acme",
      title: job.title,
      location: "Polska",
      salaryText: "22 000–27 000 PLN",
    },
    text: OFFER_TEXT,
  }
  await runOfferSearch(
    search.id,
    deps({ lab: labOf([job.originalUrl]), read: async () => reading }),
    "pl"
  )
  const result = await db.offerSearchResult.findFirstOrThrow({ where: { searchId: search.id } })
  return { job, search, result }
}

test("add keeps the offer and evaluates it against the profile", async () => {
  const user = await makeUser()
  // the search asks for more than the profile's floor of 20000
  const { job, result } = await searchedOne(user.id, {
    ...FILTERS,
    minPay: { ...FILTERS.minPay, amount: 21000 },
  })
  assert.equal(result.outcome, "ok")
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 0)

  const added = await addSearchResult(user.id, result.id, "pl", { llm: fakeLlm(), http: http404 })
  assert.deepEqual(added, { jobId: job.id })
  assert.equal(await db.userOffer.count({ where: { userId: user.id, jobId: job.id } }), 1)
  const row = await db.offerSearchResult.findUniqueOrThrow({ where: { id: result.id } })
  assert.ok(row.addedAt)
  const stored = await db.offerEvaluation.findUniqueOrThrow({
    where: { userId_jobId: { userId: user.id, jobId: job.id } },
  })
  const evaluation = parseEvaluation(stored.result)
  assert.ok(evaluation)
  const pay = evaluation.dimensions.pay as { expected?: { floor?: number | null } }
  assert.equal(pay.expected?.floor, 20000, "the profile's floor, not the search's 21000")
})

test("add twice is one offer", async () => {
  const user = await makeUser()
  const { result } = await searchedOne(user.id)
  const llm = fakeLlm()
  await addSearchResult(user.id, result.id, "pl", { llm, http: http404 })
  const first = await db.offerSearchResult.findUniqueOrThrow({ where: { id: result.id } })
  await addSearchResult(user.id, result.id, "pl", { llm, http: http404 })
  const second = await db.offerSearchResult.findUniqueOrThrow({ where: { id: result.id } })
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 1)
  assert.equal(second.addedAt?.getTime(), first.addedAt?.getTime())
})

test("another person's result is not found", async () => {
  const owner = await makeUser()
  const other = await makeUser()
  const { result, search } = await searchedOne(owner.id)
  const unlinked = await db.offerSearchResult.create({
    data: {
      searchId: search.id,
      userId: owner.id,
      url: `https://example.com/${stamp}-x`,
      outcome: "unreadable",
    },
  })
  const code = async (run: () => Promise<unknown>) =>
    run().then(
      () => null,
      (error: unknown) => (error instanceof OfferSearchError ? error.code : "other")
    )
  assert.equal(
    await code(() => addSearchResult(other.id, result.id, "pl", { llm: fakeLlm() })),
    "not-found"
  )
  assert.equal(
    await code(() => addSearchResult(owner.id, unlinked.id, "pl", { llm: fakeLlm() })),
    "not-found"
  )
  assert.equal(
    await code(() => addSearchResult(owner.id, "nope", "pl", { llm: fakeLlm() })),
    "not-found"
  )
  assert.equal(await code(() => dismissSearchResult(other.id, result.id)), "not-found")
  assert.equal(await db.userOffer.count({ where: { userId: other.id } }), 0)
})

test("dismissed results are left out of the view", async () => {
  const user = await makeUser()
  const { result, search } = await searchedOne(user.id)
  const before = await getOfferSearchView(user.id)
  assert.equal(before.search?.id, search.id)
  assert.equal(before.search?.shown.length, 1)
  const shown = before.search!.shown[0]
  assert.equal(shown.id, result.id)
  assert.equal(shown.rank, 1)
  assert.equal(
    shown.company,
    "Acme " +
      (
        await db.company.findFirstOrThrow({ where: { jobs: { some: { id: result.jobId! } } } })
      ).name.slice(5)
  )
  assert.equal(shown.required, 2)
  assert.equal(shown.met, 2)
  assert.deepEqual(shown.gaps, [])
  assert.deepEqual(
    [shown.salaryMin, shown.salaryMax, shown.salaryCurrency],
    [22000, 27000, "PLN/month"]
  )
  assert.equal(shown.topGap, null)

  await dismissSearchResult(user.id, result.id)
  await dismissSearchResult(user.id, result.id)
  const after = await getOfferSearchView(user.id)
  assert.equal(after.search?.shown.length, 0)
  assert.equal(after.search?.weaker.length, 0)
  assert.equal(after.search?.unreadable.length, 0)
})

test("the view lists weaker and unreadable ones, and counts the rest", async () => {
  const user = await makeUser()
  const { search } = await searchedOne(user.id)
  await db.offerSearchResult.createMany({
    data: [
      {
        searchId: search.id,
        userId: user.id,
        url: `https://example.com/${stamp}-u`,
        outcome: "unreadable",
        reason: "partial",
      },
      {
        searchId: search.id,
        userId: user.id,
        url: `https://example.com/${stamp}-c`,
        outcome: "closed",
      },
      {
        searchId: search.id,
        userId: user.id,
        url: `https://example.com/${stamp}-w`,
        outcome: "weaker",
        decision: "skip",
        score: 10,
      },
    ],
  })
  const view = await getOfferSearchView(user.id)
  assert.equal(view.search?.shown.length, 1)
  assert.deepEqual(
    view.search?.weaker.map((r) => r.decision),
    ["skip"]
  )
  assert.deepEqual(
    view.search?.unreadable.map((r) => r.reason),
    ["partial"]
  )
  assert.deepEqual(view.search?.shown[0].gaps, [])
})

test("the view proposes the last search's filters", async () => {
  const user = await makeUser()
  const empty = await getOfferSearchView(user.id)
  assert.equal(empty.search, null)
  assert.deepEqual(
    empty.proposed,
    filtersFromProfile(await db.candidateProfile.findUnique({ where: { userId: user.id } }))
  )
  assert.equal(empty.differsFromProfile, false)
  assert.deepEqual(empty.profileFilters, empty.proposed)

  const filters = { ...FILTERS, minPay: { ...FILTERS.minPay, amount: 33000 } }
  const search = await newSearch(user.id, filters)
  const view = await getOfferSearchView(user.id)
  assert.deepEqual(view.proposed, filters)
  assert.equal(view.differsFromProfile, true)
  assert.equal(view.profileFilters.minPay.amount, 20000)
  assert.equal(view.search?.id, search.id)
  assert.equal(view.enabled, false, "the switch is off in flow tests")
})

test("while a search runs, evaluated results are shown without their rank", async () => {
  const user = await makeUser()
  const search = await db.offerSearch.create({
    data: { userId: user.id, filters: FILTERS, status: "evaluating" },
  })
  const row = (key: string, decision: string, score: number) => ({
    searchId: search.id,
    userId: user.id,
    url: `https://example.com/${stamp}-${key}`,
    outcome: "ok",
    decision,
    score,
  })
  await db.offerSearchResult.createMany({
    data: [row("run-c", "consider", 55), row("run-s", "skip", 90), row("run-a", "apply", 70)],
  })
  const view = await getOfferSearchView(user.id)
  assert.deepEqual(
    view.search?.shown.map((r) => [r.decision, r.rank]),
    [
      ["apply", null],
      ["consider", null],
    ]
  )
})

test("the view carries the lab's fields and the evaluation's details for the expanded row", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const search = await newSearch(user.id)
  const lines = [
    { kind: "ok", text: "Kubernetes, PostgreSQL" },
    { kind: "pay", text: "22–27k PLN" },
  ]
  await runOfferSearch(
    search.id,
    deps({
      lab: labOf([
        labMatch(job.originalUrl, {
          score: 77.4,
          band: "good",
          reason: "Platform role, remote",
          lines,
          payListed: false,
          jobStatus: "POSSIBLY_CLOSED",
          firstSeenAt: "2026-11-21T08:30:00.000Z",
          viaIntermediary: true,
        }),
      ]),
      read: async (url) => ({
        url,
        outcome: "read",
        facts: {
          jobId: job.id,
          company: "Acme",
          title: job.title,
          location: null,
          salaryText: null,
        },
        text: OFFER_TEXT,
      }),
    }),
    "pl"
  )
  const view = await getOfferSearchView(user.id)
  const shown = view.search?.shown[0]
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
  assert.deepEqual(view.search?.pending, [])
})

/** A result the search found but did not evaluate (past EVALUATION_LIMIT), with its lab score. */
async function pendingResult(
  searchId: string,
  userId: number,
  labScore: number | null,
  job?: { id: string; originalUrl: string }
) {
  const offer = job ?? (await makeJob())
  return db.offerSearchResult.create({
    data: {
      searchId,
      userId,
      url: offer.originalUrl,
      jobId: offer.id,
      outcome: "not-evaluated",
      reason: "limit",
      labScore,
    },
  })
}

test("the view lists the results not evaluated yet, best lab score first", async () => {
  const user = await makeUser()
  const { search, result } = await searchedOne(user.id)
  const low = await pendingResult(search.id, user.id, 40)
  const none = await pendingResult(search.id, user.id, null)
  const high = await pendingResult(search.id, user.id, 70)
  const view = await getOfferSearchView(user.id)
  assert.deepEqual(
    view.search?.pending.map((row) => row.id),
    [high.id, low.id, none.id]
  )
  assert.deepEqual(
    view.search?.pending.map((row) => [row.outcome, row.reason, row.decision, row.rank]),
    [
      ["not-evaluated", "limit", null, null],
      ["not-evaluated", "limit", null, null],
      ["not-evaluated", "limit", null, null],
    ]
  )
  assert.deepEqual(
    view.search?.shown.map((row) => row.id),
    [result.id]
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
  const off = await getOfferSearchView(user.id, { index })
  assert.deepEqual([off.enabled, off.index, asks], [false, null, 0])

  const lab = { url: "http://127.0.0.1:9", token: `token-${stamp}` }
  const on = await withSwitch(lab, () => getOfferSearchView(user.id, { index }))
  assert.deepEqual([on.enabled, on.index, asks], [true, status, 1])
  // asked once a minute per process: the page polls every few seconds
  const cached = await withSwitch(lab, () => getOfferSearchView(user.id, { index }))
  assert.deepEqual([cached.index, asks], [status, 1])
  const later = Date.now() + INDEX_TTL_MS + 1
  const stale = await withSwitch(lab, () =>
    getOfferSearchView(user.id, { index, now: () => later })
  )
  assert.deepEqual([stale.index, asks], [status, 2])

  for (const failure of [new LabError("lab-unreachable"), new Error("boom")]) {
    const down = await withSwitch(lab, () =>
      getOfferSearchView(user.id, {
        index: async () => {
          throw failure
        },
      })
    )
    assert.deepEqual([down.enabled, down.index], [true, null], failure.name)
  }
})

test("evaluating a result not evaluated yet weighs it against the search's filters, once", async () => {
  const user = await makeUser()
  // the search asks for more than the profile's floor of 20000
  const { search, result } = await searchedOne(user.id, {
    ...FILTERS,
    minPay: { ...FILTERS.minPay, amount: 21000 },
  })
  const pending = await pendingResult(search.id, user.id, 50)
  const before = (await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } }))
    .counts as SearchCounts
  await db.offerSearch.update({
    where: { id: search.id },
    data: { counts: { ...before, notEvaluated: 1 } },
  })

  const llm = fakeLlm()
  const done = await evaluateSearchResult(user.id, pending.id, "pl", { llm, http: http404 })
  assert.deepEqual(llm.purposes, ["offer-analysis", "cv-match"])
  assert.equal(done.outcome, "ok")
  assert.equal(done.decision, "apply")
  const row = await db.offerSearchResult.findUniqueOrThrow({ where: { id: pending.id } })
  assert.deepEqual(
    [row.outcome, row.reason, row.decision, row.score, row.rank, row.labScore],
    ["ok", null, "apply", done.score, null, 50]
  )
  const evaluation = parseEvaluation(row.evaluation)
  assert.ok(evaluation)
  const pay = evaluation.dimensions.pay as { expected?: { floor?: number | null } }
  assert.equal(pay.expected?.floor, 21000, "the search's floor, not the profile's 20000")
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 0, "not added")

  const view = await getOfferSearchView(user.id)
  assert.deepEqual(
    view.search?.shown.map((r) => [r.id, r.rank]),
    [
      [result.id, 1],
      [pending.id, null],
    ]
  )
  assert.deepEqual(view.search?.pending, [])
  const counts = view.search!.counts
  assert.deepEqual(
    [counts.evaluated, counts.notEvaluated, counts.shown, counts.weaker],
    [before.evaluated + 1, 0, before.shown + 1, before.weaker]
  )

  const again = fakeLlm()
  const second = await evaluateSearchResult(user.id, pending.id, "pl", {
    llm: again,
    http: http404,
  })
  assert.deepEqual(second, done)
  assert.deepEqual(again.purposes, [], "no second model run")
  const after = (await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } }))
    .counts as SearchCounts
  assert.deepEqual(after, counts)
})

test("a result evaluated on demand as skip is weaker", async () => {
  const user = await makeUser()
  const { search } = await searchedOne(user.id)
  const job = await makeJob({ descriptionText: `${SKIP_MARKER}. Wymagamy Kubernetes.` })
  const pending = await pendingResult(search.id, user.id, 60, job)
  const done = await evaluateSearchResult(user.id, pending.id, "pl", {
    llm: fakeLlm(),
    http: http404,
  })
  assert.deepEqual([done.outcome, done.decision], ["weaker", "skip"])
  const view = await getOfferSearchView(user.id)
  const weaker = view.search?.weaker.find((r) => r.id === pending.id)
  assert.ok(weaker)
  assert.equal(weaker.rank, null)
  assert.deepEqual(weaker.gaps, [{ text: "Kubernetes w produkcji", level: "critical" }])
  assert.deepEqual(weaker.requirements, [
    { text: "Kubernetes w produkcji", importance: "required", status: "missing" },
    { text: "PostgreSQL", importance: "required", status: "met" },
  ])
  assert.ok(!view.search?.shown.some((r) => r.id === pending.id))
})

test("only the person's own result not evaluated yet can be evaluated", async () => {
  const owner = await makeUser()
  const other = await makeUser()
  const { search, result } = await searchedOne(owner.id)
  const pending = await pendingResult(search.id, owner.id, 50)
  const unreadableRow = await db.offerSearchResult.create({
    data: {
      searchId: search.id,
      userId: owner.id,
      url: `https://example.com/${stamp}-ev-u`,
      outcome: "unreadable",
    },
  })
  const dismissed = await pendingResult(search.id, owner.id, 40)
  await dismissSearchResult(owner.id, dismissed.id)
  const llm = fakeLlm()
  const code = async (run: () => Promise<unknown>) =>
    run().then(
      () => null,
      (error: unknown) => (error instanceof OfferSearchError ? error.code : "other")
    )
  const evaluate = (userId: number, id: string) =>
    code(() => evaluateSearchResult(userId, id, "pl", { llm, http: http404 }))
  assert.equal(await evaluate(other.id, pending.id), "not-found")
  assert.equal(await evaluate(owner.id, unreadableRow.id), "not-found")
  assert.equal(await evaluate(owner.id, dismissed.id), "not-found")
  assert.equal(await evaluate(owner.id, "nope"), "not-found")
  assert.deepEqual(llm.purposes, [])
  const row = await db.offerSearchResult.findUniqueOrThrow({ where: { id: pending.id } })
  assert.equal(row.outcome, "not-evaluated")

  // one the search evaluated already is given back as it is, without a model run
  const kept = await db.offerSearchResult.findUniqueOrThrow({ where: { id: result.id } })
  const same = await evaluateSearchResult(owner.id, result.id, "pl", { llm, http: http404 })
  assert.deepEqual(same, { outcome: "ok", decision: kept.decision, score: kept.score })
  assert.deepEqual(llm.purposes, [])
})

test("a lab that does not answer its index status holds the view up for INDEX_BUDGET_MS at most, once a minute", async () => {
  const user = await makeUser()
  let asks = 0
  const index = () => {
    asks += 1
    return new Promise<LabStatus>(() => {})
  }
  const lab = { url: "http://127.0.0.1:9", token: `token-${stamp}` }
  const started = Date.now()
  const first = await withSwitch(lab, () => getOfferSearchView(user.id, { index }))
  const took = Date.now() - started
  assert.equal(first.index, null)
  assert.equal(INDEX_BUDGET_MS, 2_000)
  assert.ok(took >= INDEX_BUDGET_MS - 50 && took < INDEX_BUDGET_MS + 3_000, `took ${took} ms`)
  const again = Date.now()
  const second = await withSwitch(lab, () => getOfferSearchView(user.id, { index }))
  assert.equal(second.index, null)
  assert.ok(Date.now() - again < INDEX_BUDGET_MS, "the missing answer is reused too")
  assert.equal(asks, 1)
})

test("two evaluations of one result at once move the counts once and agree", async () => {
  const user = await makeUser()
  const { search } = await searchedOne(user.id)
  const pending = await pendingResult(search.id, user.id, 50)
  const before = (await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } }))
    .counts as SearchCounts
  await db.offerSearch.update({
    where: { id: search.id },
    data: { counts: { ...before, notEvaluated: 1 } },
  })
  const [one, two] = await Promise.all([
    evaluateSearchResult(user.id, pending.id, "pl", { llm: fakeLlm(), http: http404 }),
    evaluateSearchResult(user.id, pending.id, "pl", { llm: fakeLlm(), http: http404 }),
  ])
  assert.deepEqual(one, two)
  assert.equal(one.outcome, "ok")
  const counts = (await db.offerSearch.findUniqueOrThrow({ where: { id: search.id } }))
    .counts as SearchCounts
  assert.deepEqual(
    [counts.evaluated, counts.notEvaluated, counts.shown],
    [before.evaluated + 1, 0, before.shown + 1]
  )
})

test("a result evaluated without a decision is given back as it is", async () => {
  const user = await makeUser()
  const { search } = await searchedOne(user.id)
  const job = await makeJob()
  const row = await db.offerSearchResult.create({
    data: {
      searchId: search.id,
      userId: user.id,
      url: job.originalUrl,
      jobId: job.id,
      outcome: "ok",
      decision: null,
      score: null,
    },
  })
  const llm = fakeLlm()
  const done = await evaluateSearchResult(user.id, row.id, "pl", { llm, http: http404 })
  assert.deepEqual(done, { outcome: "ok", decision: null, score: null })
  assert.deepEqual(llm.purposes, [])
})

test("with the switch off, add, dismiss and evaluate answer off, with no model run", async () => {
  const user = await makeUser()
  const { search, result } = await searchedOne(user.id)
  const pending = await pendingResult(search.id, user.id, 50)
  const llm = fakeLlm()
  const code = async (run: () => Promise<unknown>) =>
    run().then(
      () => null,
      (error: unknown) => (error instanceof OfferSearchError ? error.code : "other")
    )
  // off as the flow tests run (no JOB_SEARCH_URL, no JOB_SEARCH_TOKEN), and off when said so
  for (const extra of [{}, { enabled: false }]) {
    assert.equal(await code(() => addResult(user.id, result.id, "pl", { llm, ...extra })), "off")
    assert.equal(await code(() => dismissResult(user.id, result.id, extra)), "off")
    assert.equal(
      await code(() => evaluateResult(user.id, pending.id, "pl", { llm, ...extra })),
      "off"
    )
  }
  assert.deepEqual(llm.purposes, [], "no model run")
  const rows = await db.offerSearchResult.findMany({
    where: { id: { in: [result.id, pending.id] } },
    orderBy: { id: "asc" },
  })
  for (const row of rows) assert.deepEqual([row.addedAt, row.dismissedAt], [null, null])
  assert.equal(rows.find((row) => row.id === pending.id)?.outcome, "not-evaluated", "not evaluated")
  assert.equal(await db.userOffer.count({ where: { userId: user.id } }), 0)
})

test("evaluate waits for the search to finish: running is refused, done or failed evaluates", async () => {
  const user = await makeUser()
  const { search } = await searchedOne(user.id)
  const pending = await pendingResult(search.id, user.id, 50)
  const llm = fakeLlm()
  for (const status of ["queued", "searching", "reading", "evaluating"]) {
    await db.offerSearch.update({ where: { id: search.id }, data: { status } })
    await assert.rejects(
      evaluateSearchResult(user.id, pending.id, "pl", { llm, http: http404 }),
      (error: unknown) => error instanceof OfferSearchError && error.code === "running",
      status
    )
  }
  assert.deepEqual(llm.purposes, [], "no model run while the search runs")
  const row = await db.offerSearchResult.findUniqueOrThrow({ where: { id: pending.id } })
  assert.equal(row.outcome, "not-evaluated")

  await db.offerSearch.update({ where: { id: search.id }, data: { status: "failed" } })
  const done = await evaluateSearchResult(user.id, pending.id, "pl", { llm, http: http404 })
  assert.equal(done.outcome, "ok")
  assert.deepEqual(llm.purposes, ["offer-analysis", "cv-match"])
})
