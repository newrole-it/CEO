import { testDb as db } from "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { RELEVANCE_FLOOR } from "@newrole/job-index/index/query"
import { RUN_SEARCH } from "@newrole/job-index/queue"
import { eraseRequester, readSearch, startSearch, type LabFilters } from "../src/server/search-api"

const stamp = `api${Date.now()}`
const alice = `${stamp}_alice_requester`
const bob = `${stamp}_bob_requester`
const now = new Date("2026-11-27T12:00:00.000Z")
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)

const filters: LabFilters = {
  roles: ["Head of Engineering", "Director of Engineering"],
  level: "head",
  skills: ["Kafka", "Kubernetes"],
  excluded: ["Sales"],
  places: ["Warszawa", "Kraków"],
  relocation: true,
  workMode: "hybrid",
  minPay: { amount: 30000, currency: "PLN", period: "month", contract: "b2b" },
  contracts: ["b2b", "uop"],
  industries: ["fintech"],
  industryMode: "prefer",
  languages: ["English", "Polish"],
  freshnessDays: 14,
}

const runIds: string[] = []
/** Runs of the tests that do not take part in runIds' order */
const otherRunIds: string[] = []

after(async () => {
  for (const id of [...runIds, ...otherRunIds]) {
    await db.backgroundTask.deleteMany({
      where: { type: RUN_SEARCH, payload: { path: ["searchRunId"], equals: id } },
    })
  }
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.job.deleteMany({ where: { identityKey: { contains: stamp } } })
  await db.company.deleteMany({ where: { name: { contains: stamp } } })
  await db.$disconnect()
})

let company: { id: string } | null = null
let jobCount = 0

async function job(data: Partial<Parameters<typeof db.job.create>[0]["data"]> = {}) {
  company ??= await db.company.create({
    data: { name: `Acme ${stamp}`, normalizedName: `acme-${stamp}` },
  })
  jobCount += 1
  const key = `${stamp}-${jobCount}`
  return db.job.create({
    data: {
      companyId: company.id,
      sourceType: "LEVER",
      title: "Head of Engineering",
      normalizedTitle: "head of engineering",
      summary: "Head of Engineering",
      descriptionText: "Lead engineering teams.",
      locationText: "Warszawa, Polska",
      countryCode: "PL",
      countries: ["PL"],
      workplaceType: "HYBRID",
      originalUrl: `https://jobs.lever.co/acme/${key}`,
      canonicalUrl: `https://jobs.lever.co/acme/${key}`,
      contentHash: `hash-${key}`,
      identityKey: key,
      fingerprint: `fp-${key}`,
      publishedAt: daysAgo(2),
      firstSeenAt: daysAgo(1),
      ...data,
    } as Parameters<typeof db.job.create>[0]["data"],
  })
}

async function match(
  run: { id: string; savedSearchId: string },
  jobId: string,
  score: number,
  lines: { kind: string; text: string }[] = []
) {
  await db.jobMatch.create({
    data: {
      jobId,
      savedSearchId: run.savedSearchId,
      searchRunId: run.id,
      score,
      reason: `Reason ${score}`,
      scoreBreakdown: {
        band: score >= 80 ? "strong" : score >= 60 ? "good" : "weak",
        profile: { why: `Reason ${score}`, lines },
      },
    },
  })
}

async function runOf(runId: string) {
  const run = await db.searchRun.findUniqueOrThrow({ where: { id: runId } })
  return { id: run.id, savedSearchId: run.savedSearchId }
}

test("a start creates the requester's rows, a queued run and a RUN_SEARCH task", async () => {
  const started = await startSearch(db, { requester: alice, locale: "pl", filters })
  assert.equal(started.started, true)
  assert.equal(typeof started.runId, "string")
  runIds.push(started.runId)

  const user = await db.user.findUniqueOrThrow({
    where: { email: `${alice}@requester.invalid` },
    include: { candidateProfile: true, searches: { include: { runs: true } } },
  })
  assert.equal(user.locale, "pl")
  assert.equal(user.name, null)
  assert.equal(user.candidateProfile?.seniority, "head")
  assert.deepEqual(user.candidateProfile?.skills, ["Kafka", "Kubernetes"])
  assert.equal(user.searches.length, 1)
  const search = user.searches[0]
  assert.equal(search.phrase, "Head of Engineering / Director of Engineering")
  assert.equal(search.locationHint, "Warszawa")
  assert.equal(search.workMode, "HYBRID")
  assert.deepEqual(search.excludedKeywords, ["Sales"])
  assert.deepEqual(search.targetTitles, [])
  assert.deepEqual(search.includedKeywords, [])
  assert.deepEqual(search.seniority, [])
  assert.equal(search.runs.length, 1)
  assert.equal(search.runs[0].id, started.runId)
  assert.equal(search.runs[0].status, "QUEUED")
  assert.deepEqual(search.runs[0].filters, filters)

  const tasks = await db.backgroundTask.findMany({
    where: { type: RUN_SEARCH, payload: { path: ["searchRunId"], equals: started.runId } },
  })
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].status, "PENDING")
})

test("a second start with the same filters while the run is queued or running returns that run", async () => {
  const first = await startSearch(db, { requester: alice, locale: "pl", filters })
  assert.equal(first.started, false)
  const user = await db.user.findUniqueOrThrow({ where: { email: `${alice}@requester.invalid` } })
  const runs = await db.searchRun.findMany({ where: { savedSearch: { userId: user.id } } })
  assert.equal(runs.length, 1)
  assert.equal(first.runId, runs[0].id)

  for (const status of ["RUNNING", "RETRYING"] as const) {
    await db.searchRun.update({ where: { id: first.runId }, data: { status } })
    // the same filters with their keys in another order: jsonb stores them in its own order
    const reordered = Object.fromEntries(Object.entries(filters).reverse()) as LabFilters
    const again = await startSearch(db, { requester: alice, locale: "en", filters: reordered })
    assert.deepEqual(again, { runId: first.runId, started: false })
  }
  const search = await db.savedSearch.findFirstOrThrow({ where: { userId: user.id } })
  assert.equal(search.phrase, "Head of Engineering / Director of Engineering", "unchanged mid-run")
  const tasks = await db.backgroundTask.count({
    where: { type: RUN_SEARCH, payload: { path: ["searchRunId"], equals: first.runId } },
  })
  assert.equal(tasks, 1)
})

test("a start with other filters while a run is active supersedes that run", async () => {
  const dave = `${stamp}_dave_requester`
  const tasksOf = (runId: string) =>
    db.backgroundTask.count({
      where: {
        type: RUN_SEARCH,
        status: "PENDING",
        payload: { path: ["searchRunId"], equals: runId },
      },
    })
  for (const status of ["QUEUED", "RUNNING", "RETRYING"] as const) {
    const first = await startSearch(db, { requester: dave, locale: "pl", filters })
    otherRunIds.push(first.runId)
    assert.equal(first.started, true)
    await db.searchRun.update({ where: { id: first.runId }, data: { status } })
    const other: LabFilters = { ...filters, roles: [`Other role ${status}`] }
    const next = await startSearch(db, { requester: dave, locale: "en", filters: other })
    otherRunIds.push(next.runId)
    assert.equal(next.started, true, status)
    assert.notEqual(next.runId, first.runId)

    const old = await db.searchRun.findUniqueOrThrow({ where: { id: first.runId } })
    assert.equal(old.status, "FAILED")
    assert.equal(old.errorSummary, "superseded")
    assert.ok(old.finishedAt)
    assert.equal(await tasksOf(first.runId), 0, "the superseded run's pending task is gone")
    assert.equal(await tasksOf(next.runId), 1)
    const fresh = await db.searchRun.findUniqueOrThrow({
      where: { id: next.runId },
      include: { savedSearch: true },
    })
    assert.equal(fresh.status, "QUEUED")
    assert.deepEqual(fresh.filters, other)
    assert.equal(fresh.savedSearch.phrase, `Other role ${status}`)

    // the same filters again: the new run is the one returned
    const again = await startSearch(db, { requester: dave, locale: "en", filters: other })
    assert.deepEqual(again, { runId: next.runId, started: false })
    await db.searchRun.update({ where: { id: next.runId }, data: { status: "SUCCEEDED" } })
  }
  await eraseRequester(db, dave)
})

test("a run of another requester reads as missing", async () => {
  const aliceRun = runIds[0]
  const other = await startSearch(db, { requester: bob, locale: "en", filters })
  runIds.push(other.runId)
  assert.equal(other.started, true)
  assert.equal(await readSearch(db, aliceRun, bob, now), null)
  assert.equal(await readSearch(db, other.runId, alice, now), null)
  assert.equal(await readSearch(db, "no-such-run", alice, now), null)
  assert.ok(await readSearch(db, aliceRun, alice, now))
})

test("a running run maps to running and returns no matches until it succeeded", async () => {
  const run = await runOf(runIds[0])
  await db.searchRun.update({
    where: { id: run.id },
    data: { status: "RETRYING", phase: "retrying", progress: 22 },
  })
  const early = await job({ title: "Head of Engineering (early)" })
  await match(run, early.id, 70)
  const read = await readSearch(db, run.id, alice, now)
  assert.ok(read)
  assert.equal(read.status, "running")
  assert.equal(read.phase, "retrying")
  assert.equal(read.progress, 22)
  assert.deepEqual(read.matches, [], "newrole.it reads the matches once the run succeeded")
  const queued = await readSearch(db, runIds[1], bob, now)
  assert.equal(queued?.status, "queued")
  assert.deepEqual(queued?.matches, [])
})

test("a succeeded run returns its matches best first, with lines", async () => {
  const run = await runOf(runIds[0])
  const best = await job({
    title: "Director of Engineering",
    locationText: "Kraków, Polska",
    workplaceType: "REMOTE",
    countries: ["PL", "DE"],
    seniorityLevel: "director",
    salaryMin: 30000,
    salaryMax: 40000,
    salaryCurrency: "PLN",
    viaIntermediary: true,
    status: "POSSIBLY_CLOSED",
    publishedAt: null,
    firstSeenAt: daysAgo(3),
  })
  const copiedPay = await job({
    title: "VP Engineering",
    salaryMin: 25000,
    salaryMax: 30000,
    salaryCurrency: "PLN",
    salarySourceUrl: "https://example.com/salary",
  })
  const lines = [
    { kind: "ok", text: "Kafka, Kubernetes" },
    { kind: "warn", text: "Director, not Head" },
  ]
  await match(run, best.id, 91, lines)
  await match(run, copiedPay.id, 64)
  await db.searchRun.update({
    where: { id: run.id },
    data: { status: "SUCCEEDED", phase: "done", progress: 100 },
  })

  const read = await readSearch(db, run.id, alice, now)
  assert.ok(read)
  assert.equal(read.status, "succeeded")
  assert.equal(read.phase, "done")
  assert.equal(read.progress, 100)
  assert.deepEqual(
    read.matches.map((item) => item.score),
    [91, 70, 64]
  )
  assert.deepEqual(read.matches[0], {
    url: best.canonicalUrl,
    title: "Director of Engineering",
    company: `Acme ${stamp}`,
    viaIntermediary: true,
    location: "Kraków, Polska",
    workMode: "remote",
    countries: ["PL", "DE"],
    seniority: "director",
    salaryMin: 30000,
    salaryMax: 40000,
    salaryCurrency: "PLN",
    payListed: true,
    publishedAt: null,
    firstSeenAt: daysAgo(3).toISOString(),
    jobStatus: "POSSIBLY_CLOSED",
    score: 91,
    band: "strong",
    reason: "Reason 91",
    lines,
  })
  const vp = read.matches[2]
  assert.equal(vp.payListed, false, "pay copied from another source is not listed by the posting")
  assert.equal(vp.publishedAt, daysAgo(2).toISOString())
  assert.deepEqual(vp.lines, [])
  assert.equal(read.matches[1].payListed, false, "no pay, nothing listed")
})

test("closed offers, matches below the floor, stale offers and excluded titles are left out", async () => {
  const run = await runOf(runIds[0])
  const closed = await job({ title: "Head of Engineering (closed)", status: "CLOSED" })
  const low = await job({ title: "Head of Engineering (low)" })
  const stale = await job({ title: "Head of Engineering (stale)", publishedAt: daysAgo(20) })
  const staleSeen = await job({
    title: "Head of Engineering (stale, never dated)",
    publishedAt: null,
    firstSeenAt: daysAgo(15),
  })
  const excluded = await job({ title: "Head of Sales Engineering" })
  const excludedFolded = await job({ title: "Head of SALES Engineering" })
  const wordOnly = await job({ title: "Head of Salesforce Engineering" })
  await match(run, closed.id, 95)
  await match(run, low.id, RELEVANCE_FLOOR - 1)
  await match(run, stale.id, 95)
  await match(run, staleSeen.id, 95)
  await match(run, excluded.id, 95)
  await match(run, excludedFolded.id, 95)
  await match(run, wordOnly.id, 50)
  const atFloor = await job({ title: "Head of Engineering (floor)" })
  await match(run, atFloor.id, RELEVANCE_FLOOR)

  const read = await readSearch(db, run.id, alice, now)
  assert.ok(read)
  const titles = read.matches.map((item) => item.title)
  for (const left of [
    "Head of Engineering (closed)",
    "Head of Engineering (low)",
    "Head of Engineering (stale)",
    "Head of Engineering (stale, never dated)",
    "Head of Sales Engineering",
    "Head of SALES Engineering",
  ]) {
    assert.ok(!titles.includes(left), `${left} is left out`)
  }
  assert.ok(
    titles.includes("Head of Salesforce Engineering"),
    "a whole word is excluded, not a part"
  )
  assert.ok(titles.includes("Head of Engineering (floor)"), "the floor itself is kept")
  const scores = read.matches.map((item) => item.score)
  assert.deepEqual(
    scores,
    [...scores].sort((a, b) => b - a)
  )
})

test("a new start after the run finished creates a new run", async () => {
  const next = await startSearch(db, {
    requester: alice,
    locale: "en",
    filters: { ...filters, roles: [], skills: ["Go", "Rust"], places: [] },
  })
  runIds.push(next.runId)
  assert.equal(next.started, true)
  assert.notEqual(next.runId, runIds[0])
  const user = await db.user.findUniqueOrThrow({
    where: { email: `${alice}@requester.invalid` },
    include: { searches: true, candidateProfile: true },
  })
  assert.equal(user.locale, "en")
  assert.equal(user.searches.length, 1, "one saved search per requester")
  assert.equal(user.searches[0].phrase, "Go / Rust")
  assert.equal(user.searches[0].locationHint, null)
  assert.deepEqual(user.candidateProfile?.skills, ["Go", "Rust"])
})

test("two starts at once make one run", async () => {
  const carol = `${stamp}_carol_requester`
  const both = await Promise.all([
    startSearch(db, { requester: carol, locale: "en", filters }),
    startSearch(db, { requester: carol, locale: "en", filters }),
  ])
  runIds.push(both[0].runId)
  assert.equal(both[0].runId, both[1].runId)
  assert.deepEqual(both.map((item) => item.started).sort(), [false, true])
  assert.equal(
    await db.searchRun.count({
      where: { savedSearch: { user: { email: `${carol}@requester.invalid` } } },
    }),
    1
  )
})

test("erase removes the requester's rows only", async () => {
  const user = await db.user.findUniqueOrThrow({ where: { email: `${alice}@requester.invalid` } })
  const searchIds = (await db.savedSearch.findMany({ where: { userId: user.id } })).map(
    (search) => search.id
  )
  const jobsBefore = await db.job.count({ where: { identityKey: { contains: stamp } } })
  await eraseRequester(db, alice)
  assert.equal(await db.user.count({ where: { email: `${alice}@requester.invalid` } }), 0)
  assert.equal(await db.candidateProfile.count({ where: { userId: user.id } }), 0)
  assert.equal(await db.savedSearch.count({ where: { id: { in: searchIds } } }), 0)
  assert.equal(await db.searchRun.count({ where: { savedSearchId: { in: searchIds } } }), 0)
  assert.equal(await db.jobMatch.count({ where: { savedSearchId: { in: searchIds } } }), 0)
  const pending = await db.backgroundTask.count({
    where: {
      type: RUN_SEARCH,
      status: "PENDING",
      OR: [runIds[0], runIds[2]].map((id) => ({
        payload: { path: ["searchRunId"], equals: id },
      })),
    },
  })
  assert.equal(pending, 0, "the erased requester's queued tasks are gone")

  assert.equal(await db.user.count({ where: { email: `${bob}@requester.invalid` } }), 1)
  assert.ok(await readSearch(db, runIds[1], bob, now), "another requester keeps its run")
  assert.equal(
    await db.job.count({ where: { identityKey: { contains: stamp } } }),
    jobsBefore,
    "the index keeps its offers"
  )
  await eraseRequester(db, alice)
})
