import { testDb as db } from "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { configureJobIndex } from "@newrole/job-index/host"
import { bandFor } from "@newrole/job-index/profile/rank"
import type { PrismaClient } from "@newrole/jobs-lab-db"
import { BROWSE_PHRASE_MAX, browseIndex, type BrowseMatch } from "../src/server/browse"
import { POST } from "../src/app/api/browse/route"
import type { LabFilters } from "../src/server/search-api"

// No model in these tests: the expansion cache's background call asks the engine's host for one.
configureJobIndex({ db, llm: () => null })

const stamp = `browse${Date.now()}`
const now = new Date()
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)

const filters: LabFilters = {
  roles: ["Head of Engineering"],
  country: "PL",
  level: null,
  skills: [],
  excluded: [],
  places: [],
  relocation: false,
  workMode: "remote",
  minPay: { amount: null, currency: null, period: "month", contract: null },
  contracts: [],
  industries: [],
  industryMode: "any",
  languages: [],
  freshnessDays: 30,
}

let jobCount = 0

after(async () => {
  await db.job.deleteMany({ where: { identityKey: { contains: stamp } } })
  await db.company.deleteMany({ where: { name: { contains: stamp } } })
  await db.$disconnect()
})

type JobData = Partial<Parameters<typeof db.job.create>[0]["data"]>

async function job(data: JobData = {}) {
  jobCount += 1
  const key = `${stamp}-${jobCount}`
  // One company per offer: the matching pipeline merges the same title at the same company and
  // place as one posting (@newrole/matching dedupe), which would hide the offers these tests compare.
  const company = await db.company.create({
    data: { name: `Firm${jobCount} ${stamp}`, normalizedName: `firm${jobCount}-${stamp}` },
  })
  return db.job.create({
    data: {
      companyId: company.id,
      sourceType: "LEVER",
      title: "Head of Engineering",
      normalizedTitle: "head of engineering",
      summary: "Head of Engineering",
      descriptionText: "Lead engineering teams.",
      locationText: "Remote, Poland",
      countryCode: "PL",
      countries: ["PL"],
      remoteRegions: [],
      workplaceType: "REMOTE",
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

/** Only this file's offers: the test database may hold other rows. */
function mine(matches: BrowseMatch[]): BrowseMatch[] {
  return matches.filter((match) => match.company.endsWith(` ${stamp}`))
}

const browse = (over: Partial<LabFilters> = {}) =>
  browseIndex(db, { locale: "pl", filters: { ...filters, ...over } }, now)

test("lists a PL remote offer and leaves out a US remote one", async () => {
  const pl = await job()
  const us = await job({
    locationText: "Remote, United States",
    countryCode: "US",
    countries: ["US"],
  })
  const eu = await job({
    locationText: "Remote, EU",
    countryCode: null,
    countries: [],
    remoteRegions: ["EU"],
  })
  try {
    const reply = await browse()
    assert.equal(reply.country, "PL")
    assert.ok(["llm", "example", "minimal"].includes(reply.expansion))
    const ids = mine(reply.matches).map((match) => match.id)
    assert.ok(ids.includes(pl.id))
    assert.ok(ids.includes(eu.id))
    assert.ok(!ids.includes(us.id))
    assert.ok(reply.total >= ids.length)

    const match = mine(reply.matches).find((item) => item.id === pl.id)!
    assert.equal(match.url, pl.canonicalUrl)
    assert.equal(match.title, "Head of Engineering")
    assert.equal(match.workMode, "remote")
    assert.deepEqual(match.countries, ["PL"])
    assert.deepEqual(match.remoteRegions, [])
    assert.equal(match.jobStatus, "ACTIVE")
    assert.equal(match.band, bandFor(match.score))
    assert.equal(typeof match.reason, "string")
    assert.ok(Array.isArray(match.lines))
    assert.equal(match.publishedAt, pl.publishedAt!.toISOString())
    assert.deepEqual(mine(reply.matches).find((item) => item.id === eu.id)!.remoteRegions, ["EU"])
  } finally {
    await db.job.deleteMany({ where: { id: { in: [pl.id, us.id, eu.id] } } })
  }
})

test("drops offers below 40 and sorts by score", async () => {
  const strong = await job({
    descriptionText: "Lead engineering teams. Kafka, Kubernetes and Go.",
    salaryMin: 40000,
    salaryMax: 50000,
    salaryCurrency: "PLN",
  })
  const plain = await job({ title: "Head of Data Engineering" })
  // The expansion of "Head of Engineering" excludes "Intern" in titles: the matching caps the score
  // of such a title below 40 (scoring.ts, excluded_title), while it stays relevant by its words.
  const weak = await job({ title: "Head of Engineering Intern" })
  try {
    const reply = await browse({ skills: ["Kafka", "Kubernetes"] })
    const all = reply.matches
    for (const match of all) assert.ok(match.score >= 40, `${match.title} ${match.score}`)
    for (let i = 1; i < all.length; i += 1) {
      assert.ok(all[i - 1].score >= all[i].score, "best fit first")
      if (all[i - 1].score === all[i].score) {
        assert.ok((all[i - 1].publishedAt ?? "") >= (all[i].publishedAt ?? ""), "newest first")
      }
    }
    const ids = mine(all).map((match) => match.id)
    assert.ok(ids.includes(strong.id))
    assert.ok(ids.includes(plain.id))
    assert.ok(!ids.includes(weak.id))
    assert.ok(ids.indexOf(strong.id) < ids.indexOf(plain.id))
    assert.equal(reply.total, all.length)
  } finally {
    await db.job.deleteMany({ where: { id: { in: [strong.id, plain.id, weak.id] } } })
  }
})

test("freshness and excluded words apply", async () => {
  const fresh = await job()
  const stale = await job({ publishedAt: daysAgo(40), firstSeenAt: daysAgo(40) })
  const undatedFresh = await job({ publishedAt: null, firstSeenAt: daysAgo(3) })
  const undatedStale = await job({ publishedAt: null, firstSeenAt: daysAgo(40) })
  const sales = await job({ title: "Head of Engineering, Sales Platform" })
  const closed = await job({ status: "POSSIBLY_CLOSED" })
  try {
    const reply = await browse({ excluded: ["sales"] })
    const ids = mine(reply.matches).map((match) => match.id)
    assert.ok(ids.includes(fresh.id))
    assert.ok(ids.includes(undatedFresh.id))
    assert.ok(!ids.includes(stale.id))
    assert.ok(!ids.includes(undatedStale.id))
    assert.ok(!ids.includes(sales.id))
    assert.ok(!ids.includes(closed.id), "ACTIVE offers only")

    const week = mine((await browse({ freshnessDays: 7 })).matches).map((match) => match.id)
    assert.ok(week.includes(fresh.id))
    assert.ok(week.includes(sales.id), "nothing excluded")
  } finally {
    const ids = [fresh, stale, undatedFresh, undatedStale, sales, closed].map((item) => item.id)
    await db.job.deleteMany({ where: { id: { in: ids } } })
  }
})

test("seniority two steps away and stated pay below the floor are left out", async () => {
  const head = await job({ seniorityLevel: "head" })
  // director and vp are within one step of head (SENIORITY_RANK); senior is four below.
  const vp = await job({ title: "VP of Engineering, Head of Engineering", seniorityLevel: "vp" })
  const senior = await job({ seniorityLevel: "senior" })
  const cheap = await job({
    seniorityLevel: "head",
    salaryMin: 8000,
    salaryMax: 10000,
    salaryCurrency: "PLN",
  })
  const straddle = await job({
    seniorityLevel: "head",
    salaryMin: 20000,
    salaryMax: 35000,
    salaryCurrency: "PLN",
  })
  const unstated = await job({ seniorityLevel: "head" })
  try {
    const reply = await browse({
      level: "head",
      minPay: { amount: 30000, currency: "PLN", period: "month", contract: "b2b" },
    })
    const ids = mine(reply.matches).map((match) => match.id)
    assert.ok(ids.includes(head.id))
    assert.ok(ids.includes(vp.id))
    assert.ok(!ids.includes(senior.id))
    assert.ok(!ids.includes(cheap.id), "pay top below the floor")
    assert.ok(ids.includes(straddle.id), "pay top above the floor")
    assert.ok(ids.includes(unstated.id), "no pay stated")

    const noLevel = mine((await browse({ level: null })).matches).map((match) => match.id)
    assert.ok(noLevel.includes(senior.id))
    assert.ok(noLevel.includes(cheap.id))
  } finally {
    const ids = [head, vp, senior, cheap, straddle, unstated].map((item) => item.id)
    await db.job.deleteMany({ where: { id: { in: ids } } })
  }
})

test("writes nothing", async () => {
  const offer = await job()
  const counts = () =>
    Promise.all([
      db.user.count(),
      db.candidateProfile.count(),
      db.savedSearch.count(),
      db.searchRun.count(),
      db.jobMatch.count(),
    ])
  try {
    const before = await counts()
    const reply = await browse()
    assert.ok(mine(reply.matches).some((match) => match.id === offer.id))
    assert.deepEqual(await counts(), before)
  } finally {
    await db.job.delete({ where: { id: offer.id } })
  }
})

test("country null lists both", async () => {
  const pl = await job()
  const us = await job({
    locationText: "Remote, United States",
    countryCode: "US",
    countries: ["US"],
  })
  try {
    const reply = await browse({ country: null })
    assert.equal(reply.country, null)
    const ids = mine(reply.matches).map((match) => match.id)
    assert.ok(ids.includes(pl.id))
    assert.ok(ids.includes(us.id))

    const missing = { ...filters } as Partial<LabFilters>
    delete missing.country
    const unset = await browseIndex(db, { locale: "en", filters: missing as LabFilters }, now)
    assert.equal(unset.country, null)
    assert.ok(mine(unset.matches).some((match) => match.id === us.id))
  } finally {
    await db.job.deleteMany({ where: { id: { in: [pl.id, us.id] } } })
  }
})

test("a long phrase does not fail", async () => {
  const roles = [
    "Head of Engineering",
    "Director of Software Engineering and Platform",
    "VP of Engineering and Technology",
  ]
  assert.ok(roles.join(" / ").length > BROWSE_PHRASE_MAX)
  const offer = await job()
  // The route reads labDb()'s client from globalThis (src/server/engine.ts): the test database's.
  const lab = globalThis as unknown as { labPrisma?: PrismaClient }
  const before = { client: lab.labPrisma, token: process.env.JOB_SEARCH_TOKEN }
  lab.labPrisma = db
  process.env.JOB_SEARCH_TOKEN = "test-browse-token"
  try {
    const reply = await POST(
      new Request("http://127.0.0.1:43125/api/browse", {
        method: "POST",
        headers: { authorization: "Bearer test-browse-token" },
        body: JSON.stringify({ locale: "pl", filters: { ...filters, roles } }),
      })
    )
    assert.equal(reply.status, 200)
    const json = (await reply.json()) as { matches: BrowseMatch[] }
    assert.ok(mine(json.matches).some((match) => match.id === offer.id))
  } finally {
    lab.labPrisma = before.client
    if (before.token === undefined) delete process.env.JOB_SEARCH_TOKEN
    else process.env.JOB_SEARCH_TOKEN = before.token
    await db.job.delete({ where: { id: offer.id } })
  }
})

test("place within the filters costs no score: on-site US with country null", async () => {
  const remote = await job()
  const newYork = await job({
    locationText: "New York, NY, United States",
    countryCode: "US",
    countries: ["US"],
    workplaceType: "ONSITE",
  })
  try {
    const reply = await browse({ country: null, workMode: "any" })
    const listed = mine(reply.matches)
    const onsite = listed.find((match) => match.id === newYork.id)
    assert.ok(onsite, "the on-site New York offer is listed")
    const home = listed.find((match) => match.id === remote.id)!
    assert.equal(onsite.score, home.score, "the same offer scores the same wherever it is")
  } finally {
    await db.job.deleteMany({ where: { id: { in: [remote.id, newYork.id] } } })
  }
})

test("place within the filters costs no score: on-site PL outside the default cities", async () => {
  const warsaw = await job({ locationText: "Warszawa, Polska", workplaceType: "ONSITE" })
  const lublin = await job({ locationText: "Lublin, Polska", workplaceType: "ONSITE" })
  try {
    const reply = await browse({ country: "PL", workMode: "onsite" })
    const listed = mine(reply.matches)
    const inLublin = listed.find((match) => match.id === lublin.id)
    assert.ok(inLublin, "the on-site Lublin offer is listed")
    const inWarsaw = listed.find((match) => match.id === warsaw.id)!
    assert.equal(inLublin.score, inWarsaw.score)
  } finally {
    await db.job.deleteMany({ where: { id: { in: [warsaw.id, lublin.id] } } })
  }
})

test("each role counts", async () => {
  const head = await job()
  const scientist = await job({ title: "Data Scientist", normalizedTitle: "data scientist" })
  try {
    const first = mine((await browse({ roles: ["Head of Engineering"] })).matches)
    assert.ok(!first.some((match) => match.id === scientist.id), "not relevant to the first role")

    const both = await browse({ roles: ["Head of Engineering", "Data Scientist"] })
    const ids = mine(both.matches).map((match) => match.id)
    assert.ok(ids.includes(head.id))
    assert.ok(ids.includes(scientist.id), "an offer matching only the second role is listed")
  } finally {
    await db.job.deleteMany({ where: { id: { in: [head.id, scientist.id] } } })
  }
})

test("equal scores: newest first, by publication or else first sight", async () => {
  // Same freshness bucket (scoring.ts freshnessMatch: up to 3 days; undated is its own), so the
  // scores tie. The newer of each pair is created second: an order by id alone would put it last.
  const dated = await job({ publishedAt: daysAgo(3), firstSeenAt: daysAgo(1) })
  const datedNewer = await job({ publishedAt: daysAgo(1), firstSeenAt: daysAgo(1) })
  const undated = await job({ publishedAt: null, firstSeenAt: daysAgo(10) })
  const undatedNewer = await job({ publishedAt: null, firstSeenAt: daysAgo(2) })
  try {
    const listed = mine((await browse()).matches)
    const at = (id: string) => listed.findIndex((match) => match.id === id)
    const score = (id: string) => listed[at(id)].score
    assert.equal(score(dated.id), score(datedNewer.id))
    assert.ok(at(datedNewer.id) < at(dated.id))
    assert.equal(score(undated.id), score(undatedNewer.id))
    assert.ok(at(undatedNewer.id) < at(undated.id))
  } finally {
    const ids = [dated, datedNewer, undated, undatedNewer].map((item) => item.id)
    await db.job.deleteMany({ where: { id: { in: ids } } })
  }
})
