import { testDb } from "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import type { PrismaClient } from "@newrole/jobs-lab-db"
import { configureJobIndex } from "@newrole/job-index/host"
import { POST } from "../src/app/api/search/route"
import { POST as BROWSE } from "../src/app/api/browse/route"
import { GET } from "../src/app/api/search/[runId]/route"
import { DELETE } from "../src/app/api/requester/[id]/route"

// The search routes are tested only for the answers that come before the database: they call
// labDb(), which would bind the lab's own database, not the test one. /api/browse only reads, so its
// 200 is tested too, with labDb()'s client (kept on globalThis, src/server/engine.ts) set to the
// test database's and no model for the expansion cache's background call.
configureJobIndex({ db: testDb, llm: () => null })
;(globalThis as unknown as { labPrisma?: PrismaClient }).labPrisma = testDb
after(() => testDb.$disconnect())
const token = "test-search-token"
const requester = "requester_0123456789"

function request(url: string, init: RequestInit & { auth?: string } = {}) {
  const headers = new Headers(init.headers)
  if (init.auth !== undefined) headers.set("authorization", init.auth)
  return new Request(`http://127.0.0.1:43125${url}`, { ...init, headers })
}

const params = <T>(value: T) => ({ params: Promise.resolve(value) })

async function withToken<T>(value: string | undefined, body: () => Promise<T>): Promise<T> {
  const before = process.env.JOB_SEARCH_TOKEN
  if (value === undefined) delete process.env.JOB_SEARCH_TOKEN
  else process.env.JOB_SEARCH_TOKEN = value
  try {
    return await body()
  } finally {
    if (before === undefined) delete process.env.JOB_SEARCH_TOKEN
    else process.env.JOB_SEARCH_TOKEN = before
  }
}

test("without JOB_SEARCH_TOKEN every search route is 404", async () => {
  await withToken(undefined, async () => {
    const auth = `Bearer ${token}`
    assert.equal((await POST(request("/api/search", { method: "POST", auth }))).status, 404)
    assert.equal(
      (await GET(request(`/api/search/x?requester=${requester}`, { auth }), params({ runId: "x" })))
        .status,
      404
    )
    assert.equal(
      (
        await DELETE(request(`/api/requester/${requester}`, { method: "DELETE", auth }), {
          params: Promise.resolve({ id: requester }),
        })
      ).status,
      404
    )
  })
})

test("without the right bearer token every search route is 401", async () => {
  await withToken(token, async () => {
    for (const auth of [undefined, "Bearer wrong", token]) {
      const post = await POST(request("/api/search", { method: "POST", auth }))
      assert.equal(post.status, 401)
      assert.deepEqual(await post.json(), { error: "unauthorized" })
      const get = await GET(
        request(`/api/search/x?requester=${requester}`, { auth }),
        params({ runId: "x" })
      )
      assert.equal(get.status, 401)
      const del = await DELETE(request(`/api/requester/${requester}`, { method: "DELETE", auth }), {
        params: Promise.resolve({ id: requester }),
      })
      assert.equal(del.status, 401)
    }
  })
})

test("a malformed request is 400 with a code", async () => {
  await withToken(token, async () => {
    const auth = `Bearer ${token}`
    const notJson = await POST(request("/api/search", { method: "POST", auth, body: "{" }))
    assert.equal(notJson.status, 400)
    assert.deepEqual(await notJson.json(), { code: "bad-request" })
    const short = await POST(
      request("/api/search", {
        method: "POST",
        auth,
        body: JSON.stringify({ requester: "short", locale: "pl", filters: {} }),
      })
    )
    assert.equal(short.status, 400)
    assert.deepEqual(await short.json(), { code: "bad-request" })
    const get = await GET(request("/api/search/x?requester=bad", { auth }), params({ runId: "x" }))
    assert.equal(get.status, 400)
    const del = await DELETE(request("/api/requester/bad", { method: "DELETE", auth }), {
      params: Promise.resolve({ id: "bad" }),
    })
    assert.equal(del.status, 400)
  })
})

const browseFilters = {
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

const browseBody = (body: unknown, auth?: string) =>
  request("/api/browse", { method: "POST", auth, body: JSON.stringify(body) })

test("/api/browse is 404 without JOB_SEARCH_TOKEN", async () => {
  await withToken(undefined, async () => {
    const reply = await BROWSE(
      browseBody({ locale: "pl", filters: browseFilters }, `Bearer ${token}`)
    )
    assert.equal(reply.status, 404)
  })
})

test("/api/browse is 401 without the right bearer token", async () => {
  await withToken(token, async () => {
    for (const auth of [undefined, "Bearer wrong", token]) {
      const reply = await BROWSE(browseBody({ locale: "pl", filters: browseFilters }, auth))
      assert.equal(reply.status, 401)
      assert.deepEqual(await reply.json(), { error: "unauthorized" })
    }
  })
})

test("/api/browse is 400 with a code on a bad body", async () => {
  await withToken(token, async () => {
    const auth = `Bearer ${token}`
    const notJson = await BROWSE(request("/api/browse", { method: "POST", auth, body: "{" }))
    assert.equal(notJson.status, 400)
    assert.deepEqual(await notJson.json(), { code: "bad-request" })
    for (const body of [
      { locale: "pl", filters: {} },
      { locale: "pl", filters: { ...browseFilters, country: "Poland" } },
      { locale: "pl", filters: browseFilters, requester: requester },
      { filters: browseFilters },
    ]) {
      const reply = await BROWSE(browseBody(body, auth))
      assert.equal(reply.status, 400, JSON.stringify(body))
      assert.deepEqual(await reply.json(), { code: "bad-request" })
    }
  })
})

test("/api/browse answers a listing", async () => {
  const key = `routes${Date.now()}`
  const company = await testDb.company.create({
    data: { name: `Acme ${key}`, normalizedName: `acme-${key}` },
  })
  const offer = await testDb.job.create({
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
      workplaceType: "REMOTE",
      originalUrl: `https://jobs.lever.co/acme/${key}`,
      canonicalUrl: `https://jobs.lever.co/acme/${key}`,
      contentHash: `hash-${key}`,
      identityKey: key,
      fingerprint: `fp-${key}`,
      publishedAt: new Date(),
    },
  })
  try {
    await withToken(token, async () => {
      const reply = await BROWSE(
        browseBody({ locale: "pl", filters: browseFilters }, `Bearer ${token}`)
      )
      assert.equal(reply.status, 200)
      const json = await reply.json()
      assert.deepEqual(Object.keys(json).sort(), ["country", "expansion", "matches", "total"])
      assert.equal(json.country, "PL")
      assert.ok(["llm", "example", "minimal"].includes(json.expansion))
      assert.equal(typeof json.total, "number")
      assert.ok(json.matches.length <= 200)
      const match = json.matches.find((item: { id: string }) => item.id === offer.id)
      assert.deepEqual(Object.keys(match).sort(), [
        "band",
        "company",
        "countries",
        "firstSeenAt",
        "id",
        "jobStatus",
        "lines",
        "location",
        "payListed",
        "publishedAt",
        "reason",
        "remoteRegions",
        "salaryCurrency",
        "salaryMax",
        "salaryMin",
        "score",
        "seniority",
        "title",
        "url",
        "viaIntermediary",
        "workMode",
      ])
    })
  } finally {
    await testDb.company.delete({ where: { id: company.id } })
  }
})
